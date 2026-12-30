#!/usr/bin/env node
// コラムHTML → Zenn用Markdown変換。articles/geocheck-volN.md へ出力。
// 使い方: node tools/column-to-zenn.mjs

import { writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { extractArticle } from "./lib/column-md.mjs";

const EMOJI = ["🤖", "🔍", "⚙️", "🛡️", "📈", "🧭", "🚀", "🔧", "🧩", "📋"];
// Zennの投稿数レートリミット（24hあたり少数）対策: 公開済みvolのみtrue。
// 段階公開する際はここからvol番号を外してpushする。
const UNPUBLISHED = new Set([3, 4, 5, 6, 7, 8, 9]);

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
published: ${!UNPUBLISHED.has(a.n)}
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
