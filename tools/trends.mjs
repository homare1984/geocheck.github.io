#!/usr/bin/env node
// トレンド監視: WebMCP/GEO関連フィードを巡回し、記事ネタ候補をGitHub Issueに投稿。
// GitHub Actions 週次cronから実行（gh CLI使用、GH_TOKEN必要）。

import { execSync } from "node:child_process";

const FEEDS = [
  "https://github.com/webmachinelearning/webmcp/releases.atom",
  "https://github.com/webmachinelearning/webmcp/commits/main.atom",
  "https://openai.com/news/rss.xml",
  "https://www.anthropic.com/news/rss.xml",
  "https://developer.chrome.com/feeds/blog.xml",
  "https://web.dev/rss.xml",
];

const KEYWORDS =
  /webmcp|web mcp|model context protocol|エージェント|agent|llms\.txt|ai検索|generative engine|geo対策|citation|chatgpt|claude|gemini|perplexity/i;

const items = [];
for (const feed of FEEDS) {
  try {
    const res = await fetch(feed, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) continue;
    const xml = await res.text();
    const list = [...xml.matchAll(/<(entry|item)>([\s\S]*?)<\/(entry|item)>/g)];
    for (const m of list.slice(0, 15)) {
      const e = m[2];
      const title =
        e.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/)?.[1]
          ?.trim() ?? "";
      const link =
        e.match(/<link[^>]*href="([^"]+)"/)?.[1] ??
        e.match(/<link>([^<]+)<\/link>/)?.[1] ??
        "";
      const date =
        e.match(/<(published|updated|pubDate)>([^<]+)<\//)?.[2] ?? "";
      if (title && KEYWORDS.test(title)) {
        items.push({ title: title.replace(/<[^>]+>/g, ""), link, date });
      }
    }
  } catch (e) {
    console.warn(`feed failed: ${feed} (${e.message})`);
  }
}

const date = new Date().toISOString().slice(0, 10);
const body =
  `## 記事ネタ候補（${date} 自動収集）\n\n` +
  (items.length === 0
    ? "該当なし — 今週はキーワードに合致する更新がありませんでした。"
    : items.map((i) => `- [${i.title}](${i.link}) ${i.date}`).join("\n")) +
  `\n\n> tools/trends.mjs による自動生成。ネタを採用する場合はコラムvol.Nとして起稿する。`;

try {
  execSync("gh label create content --force", { encoding: "utf8" });
} catch {
  /* ラベル作成失敗は無視 */
}
try {
  const out = execSync(
    `gh issue create --title "コラムネタ ${date}" --body-file - --label "content"`,
    { input: body, encoding: "utf8" }
  );
  console.log(out);
} catch (e) {
  console.error("issue create failed:", e.message);
  process.exit(1);
}
