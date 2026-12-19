#!/usr/bin/env node
// コラム記事を Qiita に投稿/更新。GitHub Actions または手動で実行。
// 使い方:
//   node tools/qiita-post.mjs web/column/vol11.html   # 指定記事のみ
//   node tools/qiita-post.mjs --all                   # 全記事（初回シード用）
// Secrets: QIITA_TOKEN（qiita.com/settings/applications で発行・scope: write_qiita）
// 投稿済み記事は articles/qiita-map.json に item id を記録し、再実行時はPATCHで更新。

import { writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { extractArticle } from "./lib/column-md.mjs";

const TOKEN = process.env.QIITA_TOKEN;
if (!TOKEN) {
  console.error("QIITA_TOKEN not set, skipping");
  process.exit(0);
}
const AUTH = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const MAP_PATH = "articles/qiita-map.json";
const map = existsSync(MAP_PATH)
  ? JSON.parse(readFileSync(MAP_PATH, "utf8"))
  : {};

let files = process.argv.slice(2);
const missingOnly = files[0] === "--missing";
if (files[0] === "--all" || missingOnly || files.length === 0) {
  files = readdirSync("web/column")
    .filter((f) => /^vol\d+\.html$/.test(f))
    .map((f) => `web/column/${f}`);
}
// --missing: 未投稿の記事のみ（新規アカウントの日次投稿制限を踏まえた消化用）
if (missingOnly) {
  files = files.filter((f) => !map[f.split("/").pop().replace(/\.html$/, "")]);
}

const TAGS = [{ name: "WebMCP" }, { name: "GEO" }, { name: "AI" }, { name: "ChatGPT" }];

// Qiitaガイドライン上、プロダクト宣伝色の強い記事は限定公開に留める
const PRIVATE_ONLY = new Set(["vol4", "vol10"]);

for (const file of files) {
  const a = extractArticle(file);
  if (!a) {
    console.warn(`skip ${file}`);
    continue;
  }
  // 宣伝フッターは付けない（出典の転載注記のみ）
  const body = `> 本記事は [GEOcheckコラム](${a.url}) の転載です。\n\n${a.bodyMd}`;

  let existing = map[a.slug];
  let endpoint = existing
    ? `https://qiita.com/api/v2/items/${existing}`
    : "https://qiita.com/api/v2/items";
  // Qiita APIはレート制限が厳しいため、429時は待ってリトライ
  let out = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    let res = await fetch(endpoint, {
      method: existing ? "PATCH" : "POST",
      headers: AUTH,
      body: JSON.stringify({
        title: a.title,
        body,
        tags: TAGS,
        private: PRIVATE_ONLY.has(a.slug),
        coediting: false,
      }),
    });
    out = await res.json().catch(() => ({}));
    // 記録済みitemが消えている（アカウント削除等）は新規POSTに切替
    if (res.status === 404 && existing) {
      console.warn(`qiita 404 for ${a.slug}, falling back to new post`);
      existing = null;
      endpoint = "https://qiita.com/api/v2/items";
      delete map[a.slug];
      attempt--;
      continue;
    }
    if (res.ok) break;
    if (res.status === 429 && attempt < 3) {
      console.warn(`qiita 429 for ${a.slug}, retry in 20s`);
      await new Promise((r) => setTimeout(r, 20_000));
      continue;
    }
    console.error(`qiita ${res.status} for ${a.slug}: ${JSON.stringify(out).slice(0, 300)}`);
    out = null;
    // 429が続く＝日次/アカウント投稿制限。残りは次回に回す
    if (res.status === 429) {
      console.warn("rate-limited: 残りの記事は次回実行時に投稿します");
      writeFileSync(MAP_PATH, JSON.stringify(map, null, 2) + "\n");
      process.exit(0);
    }
    break;
  }
  if (!out) continue;
  map[a.slug] = out.id;
  console.log(`${existing ? "updated" : "posted"}: ${a.slug} -> ${out.url ?? out.id}`);
  // 連続投稿の429回避のため記事間にインターバル
  await new Promise((r) => setTimeout(r, 7_000));
}

writeFileSync(MAP_PATH, JSON.stringify(map, null, 2) + "\n");
