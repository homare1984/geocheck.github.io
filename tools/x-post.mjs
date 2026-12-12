#!/usr/bin/env node
// 新規コラム記事を X (Twitter) に投稿。GitHub Actions から実行。
// 使い方: node tools/x-post.mjs <file1.html> [file2.html...]
// Secrets: X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET (OAuth 1.0a)

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.log("no new articles, skip");
  process.exit(0);
}

const {
  X_API_KEY,
  X_API_SECRET,
  X_ACCESS_TOKEN,
  X_ACCESS_SECRET,
} = process.env;
if (!X_API_KEY || !X_API_SECRET || !X_ACCESS_TOKEN || !X_ACCESS_SECRET) {
  console.error("X API secrets not set, skipping post");
  process.exit(0); // シークレット未設定でもワークフローは失敗にしない
}

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

function oauthHeader(url, params) {
  const oauth = {
    oauth_consumer_key: X_API_KEY,
    oauth_nonce: randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: X_ACCESS_TOKEN,
    oauth_version: "1.0",
  };
  const all = { ...params, ...oauth };
  const base =
    "POST&" +
    enc(url) +
    "&" +
    enc(
      Object.keys(all)
        .sort()
        .map((k) => `${enc(k)}=${enc(all[k])}`)
        .join("&")
    );
  const key = `${enc(X_API_SECRET)}&${enc(X_ACCESS_SECRET)}`;
  oauth.oauth_signature = createHmac("sha1", key).update(base).digest("base64");
  return (
    "OAuth " +
    Object.keys(oauth)
      .sort()
      .map((k) => `${enc(k)}="${enc(oauth[k])}"`)
      .join(", ")
  );
}

for (const file of files) {
  const html = readFileSync(file, "utf8");
  const title =
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "").trim() ??
    file;
  const slug = file.split("/").pop();
  const url = `https://geocheck.tech/column/${slug}`;
  const text = `【新着コラム】${title}\n${url}\n#GEO対策 #WebMCP`;

  const endpoint = "https://api.x.com/2/tweets";
  const body = JSON.stringify({ text });
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: oauthHeader(endpoint, {}),
      "content-type": "application/json",
    },
    body,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`x post failed ${res.status}:`, JSON.stringify(out));
    process.exit(1);
  }
  console.log(`posted: ${url} -> ${out.data?.id}`);
}
