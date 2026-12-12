#!/usr/bin/env node
// 新規コラム記事のSNS自動投稿。GitHub Actionsから実行。
// 使い方: node tools/social-post.mjs <file1.html> [file2.html...]
//
// Bluesky: BSKY_HANDLE + BSKY_APP_PASSWORD（無料API。Settings→App Passwordsで発行）
// X:       X_API_KEY/SECRET + X_ACCESS_TOKEN/SECRET（有料API。未設定ならスキップ）

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.log("no new articles, skip");
  process.exit(0);
}

const enc = (s) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );

// ---- Bluesky (AT Protocol) ----
async function postBluesky(text, url) {
  const { BSKY_HANDLE, BSKY_APP_PASSWORD } = process.env;
  if (!BSKY_HANDLE || !BSKY_APP_PASSWORD) return "skipped (no secrets)";
  const session = await fetch(
    "https://bsky.social/xrpc/com.atproto.server.createSession",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: BSKY_HANDLE, password: BSKY_APP_PASSWORD }),
    }
  ).then((r) => r.json());
  if (!session.accessJwt) throw new Error(`bsky auth failed: ${JSON.stringify(session)}`);

  // URLをリンクカード（facets）として埋め込む
  const start = text.indexOf(url);
  const facets =
    start >= 0
      ? [
          {
            index: {
              byteStart: Buffer.byteLength(text.slice(0, start)),
              byteEnd: Buffer.byteLength(text.slice(0, start + url.length)),
            },
            features: [{ $type: "app.bsky.richtext.facet#link", uri: url }],
          },
        ]
      : [];

  const res = await fetch("https://bsky.social/xrpc/com.atproto.repo.createRecord", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${session.accessJwt}`,
    },
    body: JSON.stringify({
      repo: session.did,
      collection: "app.bsky.feed.post",
      record: {
        $type: "app.bsky.feed.post",
        text,
        facets,
        createdAt: new Date().toISOString(),
      },
    }),
  });
  const out = await res.json();
  if (!res.ok) throw new Error(`bsky post ${res.status}: ${JSON.stringify(out)}`);
  return `bsky: ${out.uri}`;
}

// ---- X (OAuth 1.0a) ----
function xOauthHeader(url, params) {
  const oauth = {
    oauth_consumer_key: process.env.X_API_KEY,
    oauth_nonce: randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: process.env.X_ACCESS_TOKEN,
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
  const key = `${enc(process.env.X_API_SECRET)}&${enc(process.env.X_ACCESS_SECRET)}`;
  oauth.oauth_signature = createHmac("sha1", key).update(base).digest("base64");
  return (
    "OAuth " +
    Object.keys(oauth)
      .sort()
      .map((k) => `${enc(k)}="${enc(oauth[k])}"`)
      .join(", ")
  );
}

async function postX(text) {
  const { X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET } = process.env;
  if (!X_API_KEY || !X_API_SECRET || !X_ACCESS_TOKEN || !X_ACCESS_SECRET) {
    return "skipped (no secrets)";
  }
  const endpoint = "https://api.x.com/2/tweets";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: xOauthHeader(endpoint, {}),
      "content-type": "application/json",
    },
    body: JSON.stringify({ text }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`x post ${res.status}: ${JSON.stringify(out)}`);
  return `x: ${out.data?.id}`;
}

for (const file of files) {
  const html = readFileSync(file, "utf8");
  const title =
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "").trim() ??
    file;
  const url = `https://geocheck.tech/column/${file.split("/").pop()}`;
  const text = `【新着コラム】${title}\n${url}\n#GEO対策 #WebMCP`;

  for (const post of [postBluesky, postX]) {
    try {
      console.log(`${file}: ${await post(text, url)}`);
    } catch (e) {
      console.error(`${file}: ${e.message}`);
    }
  }
}
