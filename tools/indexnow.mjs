#!/usr/bin/env node
// IndexNow: 変更URLをBing等へ即時通知。GitHub Actionsから実行。
// 使い方: node tools/indexnow.mjs [url ...]   (引数なし → sitemap全URL)
// Secrets: INDEXNOW_KEY（web/public/<key>.txt の鍵と一致させる）

import { readFileSync } from "node:fs";

const KEY = process.env.INDEXNOW_KEY;
if (!KEY) {
  console.error("INDEXNOW_KEY not set, skipping");
  process.exit(0);
}

let urls = process.argv.slice(2);
if (urls.length === 0) {
  const xml = readFileSync("web/public/sitemap.xml", "utf8");
  urls = [...xml.matchAll(/<loc>(https:\/\/geocheck\.tech[^<]+)<\/loc>/g)].map(
    (m) => m[1]
  );
}

const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    host: "geocheck.tech",
    key: KEY,
    keyLocation: `https://geocheck.tech/${KEY}.txt`,
    urlList: urls,
  }),
});
console.log(`indexnow: ${res.status} (${urls.length} urls)`);
