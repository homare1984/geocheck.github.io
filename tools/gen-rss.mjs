#!/usr/bin/env node
// コラム一覧 (web/column/index.html) から rss.xml を生成。
// `node tools/gen-rss.mjs` — 記事追加時にPagesデプロイワークフローから実行。

import { readFileSync, writeFileSync } from "node:fs";

const SITE = "https://geocheck.tech";
const html = readFileSync("web/column/index.html", "utf8");

// <a class="col-item" href="volN.html">…<span class="vol">vol.N</span><h2>title</h2><p>desc</p>
const itemRe =
  /<a class="col-item" href="(vol\d+\.html)">[\s\S]*?<span class="vol">(vol\.\d+)<\/span>[\s\S]*?<h2>([\s\S]*?)<\/h2>[\s\S]*?<p>([\s\S]*?)<\/p>/g;

const items = [];
for (const m of html.matchAll(itemRe)) {
  const [, href, vol, title, desc] = m;
  items.push({
    url: `${SITE}/column/${href}`,
    vol,
    title: title.replace(/<[^>]+>/g, "").trim(),
    desc: desc.replace(/<[^>]+>/g, "").trim(),
  });
}

// 記事HTMLの datePublished から pubDate を引く
const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const body = items
  .map((it) => {
    let pub = "";
    try {
      const art = readFileSync(
        `web/column/${it.url.split("/").pop()}`,
        "utf8"
      );
      pub =
        art.match(/"datePublished":\s*"([^"]+)"/)?.[1] ??
        new Date().toISOString().slice(0, 10);
    } catch {
      pub = new Date().toISOString().slice(0, 10);
    }
    return `    <item>
      <title>${esc(it.title)}</title>
      <link>${it.url}</link>
      <guid isPermaLink="true">${it.url}</guid>
      <pubDate>${new Date(pub + "T09:00:00+09:00").toUTCString()}</pubDate>
      <description>${esc(it.desc)}</description>
    </item>`;
  })
  .join("\n");

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>GEOcheck コラム</title>
    <link>${SITE}/column/</link>
    <atom:link href="${SITE}/rss.xml" rel="self" type="application/rss+xml"/>
    <description>AI検索対策（GEO）とAIエージェント対策（WebMCP）の実践コラム</description>
    <language>ja</language>
${body}
  </channel>
</rss>
`;

writeFileSync("web/public/rss.xml", xml);
console.log(`rss.xml: ${items.length} items`);
