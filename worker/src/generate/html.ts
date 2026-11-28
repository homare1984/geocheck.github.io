// 改善HTML生成（§10）: 決定論的変換のみ。LLM出力は駆動源に使わない。
// 入力は元HTML + Rule Engine/抽出済み事実 + §9の生成JSON-LD。

import { parseHTML } from "linkedom";
import type { PageModel } from "../fetch/preprocess";

export interface HtmlChange {
  change: string;
  reason: string;
  effect: string;
}

export interface ImprovedHtml {
  html: string;
  changes: HtmlChange[];
}

export function buildImprovedHtml(
  page: PageModel,
  jsonLd: Record<string, unknown> | null,
  finalUrl: string
): ImprovedHtml {
  const { document } = parseHTML(page.originalHtml);
  const changes: HtmlChange[] = [];

  const head = document.head ?? document.querySelector("head");
  const target = head ?? document.documentElement;

  // 1. JSON-LD挿入
  if (jsonLd) {
    const script = document.createElement("script");
    script.setAttribute("type", "application/ld+json");
    script.textContent = JSON.stringify(jsonLd, null, 2);
    target.appendChild(script);
    changes.push({
      change: "JSON-LDを<head>に挿入",
      reason: "構造化データが不足していた",
      effect: "AI・検索エンジンがページ内容を機械的に解釈可能になる",
    });
  }

  // 2. meta description（不足時のみ。値は既存コンテンツからの機械的抽出）
  if (!page.metaDescription && page.firstParagraph) {
    const el = document.createElement("meta");
    el.setAttribute("name", "description");
    el.setAttribute("content", page.firstParagraph.slice(0, 120));
    target.appendChild(el);
    changes.push({
      change: "meta descriptionを追加（先頭段落から抽出）",
      reason: "meta descriptionが欠如していた",
      effect: "検索結果・AI要約時の説明文が安定する",
    });
  }

  // 3. canonical（不足時、自己参照）
  if (!page.canonical) {
    const el = document.createElement("link");
    el.setAttribute("rel", "canonical");
    el.setAttribute("href", finalUrl);
    target.appendChild(el);
    changes.push({
      change: `canonicalを追加: ${finalUrl}`,
      reason: "canonicalが欠如していた",
      effect: "正規URLが一意に特定される",
    });
  }

  // 4. OGタグ（不足分のみ）
  const addOg = (prop: string, content: string | undefined | null) => {
    if (!content) return;
    const existing = document.querySelector(`meta[property="${prop}"]`);
    if (existing) return;
    const el = document.createElement("meta");
    el.setAttribute("property", prop);
    el.setAttribute("content", content);
    target.appendChild(el);
    changes.push({
      change: `${prop}を追加`,
      reason: "OGタグが欠如していた",
      effect: "SNS・AI引用時の表示が改善する",
    });
  };
  addOg("og:title", page.og.title ?? page.title);
  addOg("og:description", page.og.description ?? page.metaDescription ?? page.firstParagraph?.slice(0, 120));
  addOg("og:url", finalUrl);
  addOg("og:type", "website");

  // 5. 見出し階層の機械的修正（h1欠如 → 最初のh2を昇格）
  if (!document.querySelector("h1")) {
    const firstH2 = document.querySelector("h2");
    if (firstH2) {
      const h1 = document.createElement("h1");
      for (const attr of [...firstH2.attributes]) {
        h1.setAttribute(attr.name, attr.value);
      }
      h1.innerHTML = firstH2.innerHTML;
      firstH2.replaceWith(h1);
      changes.push({
        change: "最初のh2をh1に昇格",
        reason: "h1が欠如していた",
        effect: "ページ主題が機械的に特定可能になる",
      });
    }
  }

  // 6. img[alt]空 → 警告マーカー（実値は入れない）
  let altMarked = 0;
  for (const img of document.querySelectorAll("img")) {
    const alt = img.getAttribute("alt");
    if (alt === null || alt.trim() === "") {
      img.setAttribute("data-geo-warning", "missing-alt");
      altMarked++;
    }
  }
  if (altMarked > 0) {
    changes.push({
      change: `${altMarked}件のimgに data-geo-warning="missing-alt" を付与`,
      reason: "alt属性が空/欠如していた（値は推測せず警告のみ）",
      effect: "alt未設定箇所が機械的に特定可能になる",
    });
  }

  return { html: document.toString(), changes };
}
