// AI引用監視（週次cron）: OpenAI(web_search) / Gemini(google_search grounding)
// に GEOcheck関連クエリを投げ、回答・引用URLに geocheck.tech が現れるか計測。
// 結果は KV (monitor:latest / monitor:{date}) と Analytics Engine に蓄積。
// 「Share of AI Voice」を継続観測するための基盤。

import type { Env } from "../analyze";
import { jstDate } from "../ratelimit";
import { writeEvent } from "../analytics";

const QUERIES = [
  "WebMCP 対応状況 診断 ツール",
  "GEO対策 無料 診断 ツール",
  "AIエージェント対応 サイト チェック",
  "WebMCP registerTool 実装方法",
  "AI検索対策 スコア チェッカー",
];

const BRAND_RE = /geocheck/i;
const URL_RE = /https?:\/\/[^\s"'()\[\]<>]+/g;

export interface MonitorHit {
  engine: string;
  query: string;
  cited: boolean; // 応答・引用URLに geocheck.tech / GEOcheck が現れた
  urls: string[]; // 応答に含まれたURL（最大10件）
  error?: string;
}

async function askOpenAI(env: Env, query: string): Promise<string> {
  const model = env.OPENAI_MODEL ?? "gpt-4o-mini";
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      tools: [{ type: "web_search" }],
      input: query,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`openai ${res.status}: ${await res.text()}`);
  return res.text();
}

async function askGemini(env: Env, query: string): Promise<string> {
  const model = env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: query }] }],
        tools: [{ google_search: {} }],
      }),
      signal: AbortSignal.timeout(60_000),
    }
  );
  if (!res.ok) throw new Error(`gemini ${res.status}: ${await res.text()}`);
  return res.text();
}

/** 応答JSONの生テキストから言及・URLを抽出（エンジン非依存の緩い検出） */
export function detectCitation(raw: string): { cited: boolean; urls: string[] } {
  const urls = [...new Set(raw.match(URL_RE) ?? [])].slice(0, 10);
  const cited =
    BRAND_RE.test(raw) || urls.some((u) => BRAND_RE.test(u));
  return { cited, urls };
}

export async function runMonitor(env: Env): Promise<void> {
  const engines: Array<[string, (env: Env, q: string) => Promise<string>]> = [];
  if (env.OPENAI_API_KEY) engines.push(["openai", askOpenAI]);
  if (env.GEMINI_API_KEY) engines.push(["gemini", askGemini]);
  if (engines.length === 0) {
    console.error("monitor: no API keys configured, skipping");
    return;
  }

  const hits: MonitorHit[] = [];
  for (const [engine, ask] of engines) {
    for (const query of QUERIES) {
      try {
        const raw = await ask(env, query);
        const { cited, urls } = detectCitation(raw);
        hits.push({ engine, query, cited, urls });
        writeEvent(env, "monitor_run", `${engine}:${cited ? "cited" : "miss"}`);
      } catch (e) {
        hits.push({
          engine,
          query,
          cited: false,
          urls: [],
          error: e instanceof Error ? e.message.slice(0, 200) : String(e),
        });
      }
    }
  }

  const citedCount = hits.filter((h) => h.cited).length;
  const record = {
    date: jstDate(),
    ranAt: new Date().toISOString(),
    total: hits.length,
    cited: citedCount,
    hits,
  };
  await env.CACHE.put(`monitor:${record.date}`, JSON.stringify(record));
  await env.CACHE.put("monitor:latest", JSON.stringify(record));
}
