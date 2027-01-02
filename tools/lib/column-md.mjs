// コラムHTML → Markdown変換の共有ロジック（Zenn/Qiita共通）
// 対応タグ: h2, h3, p, ul/ol/li, pre>code, a, strong/code（既知の記事構造前提）

import { readFileSync } from "node:fs";

export function decode(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'");
}

export function toMd(html) {
  let s = html;
  // コードブロック・インラインコードはプレースホルダに退避。
  // デコード後の `<` が後段のタグ除去で消えるのを防ぐ（Context<T> 等が消えるバグの修正）
  const blocks = [];
  const stash = (md) => {
    blocks.push(md);
    return "\u0000" + (blocks.length - 1) + "\u0000";
  };
  s = s.replace(/<pre><code>([\s\S]*?)<\/code><\/pre>/g, (_, code) =>
    stash("\n```\n" + decode(code).replace(/^\n|\n$/g, "") + "\n```\n")
  );
  s = s.replace(/<code>([\s\S]*?)<\/code>/g, (_, c) =>
    stash("`" + decode(c) + "`")
  );
  // テーブル → Markdownテーブル（セル内の strong/code は変換、他タグは除去）
  s = s.replace(/<table[\s\S]*?<\/table>/g, (tbl) => {
    const cell = (h) =>
      decode(
        h
          .replace(/<strong>([\s\S]*?)<\/strong>/g, "**$1**")
          .replace(/<code>([\s\S]*?)<\/code>/g, "`$1`")
          .replace(/<[^>]+>/g, "")
          .replace(/\s+/g, " ")
          .trim()
      );
    const rows = [];
    for (const tr of tbl.matchAll(/<tr[\s\S]*?>([\s\S]*?)<\/tr>/g)) {
      const cells = [...tr[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(
        (c) => cell(c[1])
      );
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return "";
    const [head, ...body] = rows;
    let md =
      "\n| " + head.join(" | ") + " |\n| " + head.map(() => "---").join(" | ") + " |\n";
    for (const r of body) md += "| " + r.join(" | ") + " |\n";
    return md;
  });
  s = s.replace(/<strong>([\s\S]*?)<\/strong>/g, "**$1**");
  s = s.replace(/<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (m, href, text) => {
    const t = text.replace(/<[^>]+>/g, "").trim();
    const h = href.startsWith("vol")
      ? `https://geocheck.tech/column/${href}`
      : href.startsWith(".")
        ? `https://geocheck.tech/`
        : href;
    return `[${t}](${h})`;
  });
  s = s.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/g, "\n## $1\n");
  s = s.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/g, "\n### $1\n");
  s = s.replace(/<li>([\s\S]*?)<\/li>/g, "- $1\n");
  s = s.replace(/<\/?(ul|ol)>/g, "\n");
  s = s.replace(/<p>([\s\S]*?)<\/p>/g, "\n$1\n");
  s = s.replace(/<[^>]+>/g, "");
  s = decode(s);
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

/** web/column/volN.html → { slug, n, title, datePublished, bodyMd, url } */
export function extractArticle(file) {
  const html = readFileSync(file, "utf8");
  const slug = file.split("/").pop().replace(/\.html$/, "");
  const n = parseInt(slug.match(/\d+/)[0], 10);
  const title = html
    .match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]
    .replace(/<[^>]+>/g, "")
    .trim();
  const bodyMatch = html.match(
    /<div class="article-body">([\s\S]*?)<\/div>\s*<div class="article-cta">/
  );
  const datePublished =
    html.match(/"datePublished":\s*"([^"]+)"/)?.[1] ??
    new Date().toISOString().slice(0, 10);
  if (!title || !bodyMatch) return null;
  return {
    slug,
    n,
    title,
    datePublished,
    bodyMd: toMd(bodyMatch[1]),
    url: `https://geocheck.tech/column/${slug}.html`,
  };
}
