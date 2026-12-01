// HTML前処理（§7）: linkedomでDOM化し、診断に必要な要素だけを残した
// クリーンなページモデルを構築する。

import { parseHTML } from "linkedom";
import {
  MAX_BODY_CHARS,
  ORG_NAME_PATTERN,
  RULE_THRESHOLDS,
} from "../../../shared/constants";

export interface JsonLdBlock {
  raw: string;
  parsed: unknown | null;
  error?: string;
}

export interface FormFieldModel {
  tag: string;
  name: string | null;
  type: string;
  label: string | null;
  paramDescription: string | null;
  required: boolean;
  options: string[];
}

export interface FormModel {
  index: number;
  id: string | null;
  toolname: string | null;
  tooldescription: string | null;
  toolautosubmit: boolean;
  action: string | null;
  method: string | null;
  fields: FormFieldModel[];
  submitLabel: string | null;
}

export interface PageModel {
  originalHtml: string;
  forms: FormModel[];
  registerToolFound: boolean;
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  lang: string | null;
  viewport: string | null;
  og: { title?: string; description?: string; siteName?: string; image?: string };
  headings: { level: number; text: string }[];
  semantic: { main: boolean; article: boolean; section: boolean; nav: boolean };
  jsonLd: JsonLdBlock[];
  detectedTypes: string[];
  links: { internal: string[]; external: string[] };
  images: { total: number; missingAlt: number };
  datePublished: string | null;
  dateModified: string | null;
  authorText: string | null;
  orgTextFound: boolean;
  faqPairs: { q: string; a: string }[];
  firstParagraph: string | null;
  bodyText: string;
  truncated: boolean;
  isSpa: boolean;
  warnings: string[];
}

const REMOVE_SELECTOR =
  "script:not([type='application/ld+json']), style, iframe, noscript, template, svg";

// 貼り付けHTMLのサニタイズ（§WebMCP入力）:
// script/style/svg/data: URI・on*属性を除去してから解析へ渡す。
// フォーム構造・属性（toolname等を含む）は保持する。
export function sanitizePastedHtml(html: string): string {
  const { document } = parseHTML(html);
  for (const el of document.querySelectorAll(
    "script, style, iframe, noscript, template, svg"
  )) {
    el.remove();
  }
  for (const el of document.querySelectorAll("*")) {
    for (const name of el.getAttributeNames?.() ?? []) {
      if (/^on/i.test(name)) el.removeAttribute(name);
    }
    for (const attr of ["src", "srcset", "href", "data", "poster"]) {
      const v = el.getAttribute(attr);
      if (v && /^data:/i.test(v.trim())) el.setAttribute(attr, "");
    }
  }
  return document.documentElement?.outerHTML ?? "";
}

function normalizeSpace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function jsonLdTypes(value: unknown, acc: Set<string>): void {
  if (Array.isArray(value)) {
    for (const v of value) jsonLdTypes(v, acc);
    return;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const t = obj["@type"];
    if (typeof t === "string") acc.add(t);
    if (Array.isArray(t)) for (const x of t) if (typeof x === "string") acc.add(x);
    if (obj["@graph"]) jsonLdTypes(obj["@graph"], acc);
  }
}

export function preprocess(html: string, pageUrl: string): PageModel {
  const { document } = parseHTML(html);
  const warnings: string[] = [];

  const meta = (name: string, attr = "name") =>
    document
      .querySelector(`meta[${attr}="${name}"]`)
      ?.getAttribute("content") ?? null;

  // JSON-LD抽出（script除去より先に）
  const jsonLd: JsonLdBlock[] = [];
  const detectedTypes = new Set<string>();
  for (const s of document.querySelectorAll(
    "script[type='application/ld+json']"
  )) {
    const raw = s.textContent ?? "";
    let parsed: unknown = null;
    let error: string | undefined;
    try {
      parsed = JSON.parse(raw);
      jsonLdTypes(parsed, detectedTypes);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    jsonLd.push({ raw, parsed, error });
  }

  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map(
    (h) => ({
      level: parseInt(h.tagName[1], 10),
      text: normalizeSpace(h.textContent ?? ""),
    })
  );

  const baseHost = new URL(pageUrl).hostname.replace(/^www\./, "");
  const internal: string[] = [];
  const external: string[] = [];
  for (const a of document.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") ?? "";
    try {
      const u = new URL(href, pageUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") continue;
      const host = u.hostname.replace(/^www\./, "");
      (host === baseHost ? internal : external).push(u.toString());
    } catch {
      // 相対パース失敗は無視
    }
  }

  const images = [...document.querySelectorAll("img")];
  const missingAlt = images.filter(
    (i) => !i.hasAttribute("alt") || normalizeSpace(i.getAttribute("alt") ?? "") === ""
  ).length;

  const times = [...document.querySelectorAll("time[datetime]")].map((t) =>
    t.getAttribute("datetime")
  );
  const findJsonLdProp = (prop: string): string | null => {
    for (const b of jsonLd) {
      const walk = (v: unknown): string | null => {
        if (Array.isArray(v)) {
          for (const x of v) {
            const r = walk(x);
            if (r) return r;
          }
          return null;
        }
        if (v && typeof v === "object") {
          const o = v as Record<string, unknown>;
          if (typeof o[prop] === "string") return o[prop] as string;
          if (o["@graph"]) return walk(o["@graph"]);
        }
        return null;
      };
      const r = walk(b.parsed);
      if (r) return r;
    }
    return null;
  };

  const authorEl = document.querySelector(
    "[rel='author'], .author, [class*='author']"
  );
  const authorText =
    meta("author") ??
    findAuthorInJsonLd(jsonLd) ??
    (authorEl ? normalizeSpace(authorEl.textContent ?? "") : null);

  function findAuthorInJsonLd(blocks: JsonLdBlock[]): string | null {
    for (const b of blocks) {
      const walk = (v: unknown): string | null => {
        if (Array.isArray(v)) {
          for (const x of v) {
            const r = walk(x);
            if (r) return r;
          }
          return null;
        }
        if (v && typeof v === "object") {
          const o = v as Record<string, unknown>;
          const a = o["author"];
          if (typeof a === "string") return a;
          if (a && typeof a === "object") {
            const n = (a as Record<string, unknown>)["name"];
            if (typeof n === "string") return n;
          }
          if (o["@graph"]) return walk(o["@graph"]);
        }
        return null;
      };
      const r = walk(b.parsed);
      if (r) return r;
    }
    return null;
  }

  // nav/footerトランケーション（§7）
  for (const sel of ["nav", "footer"]) {
    for (const el of document.querySelectorAll(sel)) {
      const text = normalizeSpace(el.textContent ?? "");
      const hasOrg = ORG_NAME_PATTERN.test(text);
      const limit = hasOrg
        ? RULE_THRESHOLDS.navFooterOrgChars
        : RULE_THRESHOLDS.navFooterChars;
      if (text.length > limit) {
        el.innerHTML = "";
        el.textContent = text.slice(0, limit);
      }
    }
  }

  // 不要要素の除去
  for (const el of document.querySelectorAll(REMOVE_SELECTOR)) el.remove();
  // コメントノード除去
  const walker = document.createTreeWalker(document.body ?? document, 128);
  const comments: { remove(): void }[] = [];
  while (walker.nextNode()) {
    comments.push(walker.currentNode as unknown as { remove(): void });
  }
  for (const c of comments) c.remove();

  const orgTextFound =
    detectedTypes.has("Organization") ||
    ORG_NAME_PATTERN.test(document.body?.textContent ?? "");

  // 明示的Q&A抽出: details/summary, dt/dd
  const faqPairs: { q: string; a: string }[] = [];
  for (const d of document.querySelectorAll("details")) {
    const s = d.querySelector("summary");
    if (s) {
      const q = normalizeSpace(s.textContent ?? "");
      const a = normalizeSpace((d.textContent ?? "").replace(s.textContent ?? "", ""));
      if (q && a) faqPairs.push({ q, a });
    }
  }
  const dts = [...document.querySelectorAll("dt")];
  for (const dt of dts) {
    const dd = dt.nextElementSibling;
    if (dd && dd.tagName === "DD") {
      const q = normalizeSpace(dt.textContent ?? "");
      const a = normalizeSpace(dd.textContent ?? "");
      if (q && a) faqPairs.push({ q, a });
    }
  }

  const firstP = document.querySelector("main p, article p, p");
  const firstParagraph = firstP
    ? normalizeSpace(firstP.textContent ?? "") || null
    : null;

  // WebMCP: フォーム構造とツール宣言の抽出（AIエージェント操作対応の診断材料）
  const forms: FormModel[] = [];
  const labelFor = (el: { getAttribute(n: string): string | null }): string | null => {
    const id = el.getAttribute("id");
    if (id) {
      const l = document.querySelector(`label[for="${id}"]`);
      if (l) return normalizeSpace(l.textContent ?? "") || null;
    }
    return null;
  };
  for (const form of document.querySelectorAll("form")) {
    const fields: FormFieldModel[] = [];
    for (const ctl of form.querySelectorAll("input,select,textarea")) {
      const tag = ctl.tagName.toLowerCase();
      const type = (ctl.getAttribute("type") ?? (tag === "input" ? "text" : tag)).toLowerCase();
      if (["submit", "button", "reset", "hidden", "password", "file"].includes(type)) continue;
      const wrapLabel = ctl.closest("label");
      const label =
        labelFor(ctl) ??
        (wrapLabel ? normalizeSpace(wrapLabel.textContent ?? "") || null : null) ??
        ctl.getAttribute("aria-label") ??
        ctl.getAttribute("aria-description") ??
        ctl.getAttribute("placeholder") ??
        null;
      fields.push({
        tag,
        name: ctl.getAttribute("name"),
        type,
        label,
        paramDescription: ctl.getAttribute("toolparamdescription"),
        required: ctl.hasAttribute("required"),
        options:
          tag === "select"
            ? [...ctl.querySelectorAll("option")].map((o) => normalizeSpace(o.textContent ?? "")).filter(Boolean)
            : [],
      });
    }
    const submitEl =
      form.querySelector("button[type='submit'], button:not([type]), input[type='submit']");
    forms.push({
      index: forms.length,
      id: form.getAttribute("id"),
      toolname: form.getAttribute("toolname"),
      tooldescription: form.getAttribute("tooldescription"),
      toolautosubmit: form.hasAttribute("toolautosubmit"),
      action: form.getAttribute("action"),
      method: form.getAttribute("method"),
      fields,
      submitLabel: submitEl ? normalizeSpace(submitEl.textContent ?? submitEl.getAttribute("value") ?? "") || null : null,
    });
  }
  const registerToolFound =
    /modelContext\s*\.\s*registerTool|registerTool\s*\(/.test(html);

  let bodyText = normalizeSpace(document.body?.textContent ?? "");
  let truncated = false;
  if (bodyText.length > MAX_BODY_CHARS) {
    bodyText = bodyText.slice(0, MAX_BODY_CHARS);
    truncated = true;
    warnings.push("本文トランケート済み");
  }

  const isSpa =
    !!document.querySelector("#root, #app, #__next, #__nuxt") &&
    bodyText.length < RULE_THRESHOLDS.spaBodyMinChars;
  if (isSpa) {
    warnings.push(
      "クライアントレンダリングのため診断精度が低下します"
    );
  }

  return {
    originalHtml: html,
    forms,
    registerToolFound,
    title: document.querySelector("title")?.textContent?.trim() || null,
    metaDescription: meta("description"),
    canonical:
      document.querySelector("link[rel='canonical']")?.getAttribute("href") ??
      null,
    robotsMeta: meta("robots"),
    lang: document.documentElement?.getAttribute("lang") ?? null,
    viewport: meta("viewport"),
    og: {
      title: meta("og:title", "property") ?? undefined,
      description: meta("og:description", "property") ?? undefined,
      siteName: meta("og:site_name", "property") ?? undefined,
      image: meta("og:image", "property") ?? undefined,
    },
    headings,
    semantic: {
      main: !!document.querySelector("main"),
      article: !!document.querySelector("article"),
      section: !!document.querySelector("section"),
      nav: !!document.querySelector("nav"),
    },
    jsonLd,
    detectedTypes: [...detectedTypes],
    links: { internal, external },
    images: { total: images.length, missingAlt },
    datePublished: findJsonLdProp("datePublished") ?? times[0] ?? null,
    dateModified:
      findJsonLdProp("dateModified") ??
      meta("article:modified_time", "property") ??
      null,
    authorText,
    orgTextFound,
    faqPairs,
    firstParagraph,
    bodyText,
    truncated,
    isSpa,
    warnings,
  };
}
