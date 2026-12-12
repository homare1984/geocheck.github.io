#!/usr/bin/env node
// コラムHTML → Zenn用Markdown変換。articles/geocheck-volN.md へ出力。
// 使い方: node tools/column-to-zenn.mjs
// 対応タグ: h2, h3, p, ul/ol/li, pre>code, a, strong/code（既知の記事構造前提）

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";

const EMOJI = ["🤖", "🔍", "⚙️", "🛡️", "📈", "🧭", "🚀", "🔧", "🧩", "📋"];

function decode(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'");
}

function toMd(html) {
  let s = html;
  s = s.replace(/<pre><code>([\s\S]*?)<\/code><\/pre>/g, (_, code) => {
    return "\n```\n" + decode(code).replace(/^\n|\n$/g, "") + "\n```\n";
  });
  s = s.replace(/<code>([\s\S]*?)<\/code>/g, (_, c) => "`" + decode(c) + "`");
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
  s = s.replace(/<h2 id="[^"]*">([\s\S]*?)<\/h2>/g, "\n## $1\n");
  s = s.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/g, "\n## $1\n");
  s = s.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/g, "\n### $1\n");
  s = s.replace(/<li>([\s\S]*?)<\/li>/g, "- $1\n");
  s = s.replace(/<\/?(ul|ol)>/g, "\n");
  s = s.replace(/<p>([\s\S]*?)<\/p>/g, "\n$1\n");
  s = s.replace(/<[^>]+>/g, "");
  s = decode(s);
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s;
}

mkdirSync("articles", { recursive: true });

const files = readdirSync("web/column").filter((f) => /^vol\d+\.html$/.test(f));
let made = 0;
for (const f of files) {
  const html = readFileSync(`web/column/${f}`, "utf8");
  const n = parseInt(f.match(/\d+/)[0], 10);
  const title = html
    .match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]
    .replace(/<[^>]+>/g, "")
    .trim();
  if (!title) continue;
  const bodyMatch = html.match(/<div class="article-body">([\s\S]*?)<\/div>\s*<div class="article-cta">/);
  if (!bodyMatch) {
    console.warn(`skip ${f}: article-body not found`);
    continue;
  }
  const md = toMd(bodyMatch[1]);
  const pub =
    html.match(/"datePublished":\s*"([^"]+)"/)?.[1] ??
    new Date().toISOString().slice(0, 10);
  const out = `---
title: "${title.replace(/"/g, '\\"')}"
emoji: "${EMOJI[(n - 1) % EMOJI.length]}"
type: "tech"
topics: ["webmcp", "geo", "ai", "chatgpt"]
published: true
published_at: ${pub}
---

:::message
本記事は [GEOcheck](https://geocheck.tech/column/${f}) の転載です。
:::

${md}
`;
  writeFileSync(`articles/geocheck-vol${n}.md`, out);
  made++;
}
console.log(`zenn: ${made} articles generated`);
