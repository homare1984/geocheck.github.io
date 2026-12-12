#!/usr/bin/env node
// コラムHTML → Zenn用Markdown変換。articles/geocheck-volN.md へ出力。
// 使い方: node tools/column-to-zenn.mjs

import { writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { extractArticle } from "./lib/column-md.mjs";

const EMOJI = ["🤖", "🔍", "⚙️", "🛡️", "📈", "🧭", "🚀", "🔧", "🧩", "📋"];

mkdirSync("articles", { recursive: true });

const files = readdirSync("web/column").filter((f) => /^vol\d+\.html$/.test(f));
let made = 0;
for (const f of files) {
  const a = extractArticle(`web/column/${f}`);
  if (!a) {
    console.warn(`skip ${f}: article-body not found`);
    continue;
  }
  const out = `---
title: "${a.title.replace(/"/g, '\\"')}"
emoji: "${EMOJI[(a.n - 1) % EMOJI.length]}"
type: "tech"
topics: ["webmcp", "geo", "ai", "chatgpt"]
published: true
published_at: ${a.datePublished}
---

:::message
本記事は [GEOcheck](${a.url}) の転載です。
:::

${a.bodyMd}
`;
  writeFileSync(`articles/geocheck-vol${a.n}.md`, out);
  made++;
}
console.log(`zenn: ${made} articles generated`);
