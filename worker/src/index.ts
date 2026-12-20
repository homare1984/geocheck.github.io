// Honoエントリ: POST /api/analyze, POST /api/survey, POST /api/event,
//               POST /mcp, GET /api/monitor|report/latest, cron(週次)
// パイプライン: CORS → Turnstile → バースト制限 → runAnalysis（analyze.ts）

import { Hono } from "hono";
import type { Context } from "hono";
import type { ApiErrorCode } from "../../shared/types";
import { FetchError } from "./url";
import { checkBurst } from "./ratelimit";
import { writeEvent, type AnalyticsEvent } from "./analytics";
import {
  runAnalysis,
  AnalyzeError,
  fetchErrorStatus,
  type AnalyzeInput,
  type Env,
} from "./analyze";
import { handleMcp } from "./mcp";
import { runMonitor } from "./cron/monitor";
import { runGscReport } from "./cron/gsc";

export type { Env };

const app = new Hono<{ Bindings: Env }>();

// CORS: Pagesオリジンのみ許可（*禁止）
// FRONTEND_ORIGIN がループバック（localhost/127.0.0.1）の場合は、
// ローカル開発のため任意ポートのループバックオリジンも許可する。
// /mcp はブラウザ版MCPクライアント用に任意オリジンを許可する。
function isLoopbackUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)
    );
  } catch {
    return false;
  }
}

function corsAllowed(env: Env, origin: string, path: string): string | null {
  if (path === "/mcp") return origin || "*";
  const list = (env.FRONTEND_ORIGIN ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.includes(origin)) return origin;
  if (list.some(isLoopbackUrl) && isLoopbackUrl(origin)) return origin;
  return null;
}

app.use("*", async (c, next) => {
  const origin = c.req.header("origin") ?? "";
  const allowed = corsAllowed(c.env, origin, c.req.path);
  if (c.req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: allowed
        ? {
            "access-control-allow-origin": allowed,
            "access-control-allow-methods": "POST, GET, OPTIONS",
            "access-control-allow-headers": "content-type",
            "access-control-max-age": "86400",
          }
        : {},
    });
  }
  await next();
  if (allowed) {
    c.res.headers.set("access-control-allow-origin", allowed);
    c.res.headers.set("vary", "Origin");
  }
});

function err(
  c: Context,
  status: number,
  code: ApiErrorCode,
  message: string,
  headers: Record<string, string> = {}
) {
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.json({ error: { code, message } }, status as never);
}

async function verifyTurnstile(
  env: Env,
  token: string | undefined,
  ip: string
): Promise<boolean> {
  // Secret未設定環境（dev/test）はスキップ。本番は必須。
  if (!env.TURNSTILE_SECRET) return true;
  if (env.TURNSTILE_BYPASS && token === env.TURNSTILE_BYPASS) return true;
  if (!token) return false;
  try {
    const res = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          secret: env.TURNSTILE_SECRET,
          response: token,
          remoteip: ip,
        }),
        signal: AbortSignal.timeout(5_000),
      }
    );
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

app.get("/api/health", (c) => c.json({ ok: true }));

// 監視・GSCレポートの最新結果を返す（自サイトデータのみ・機密なし）
app.get("/api/monitor/latest", async (c) => {
  const data = await c.env.CACHE.get("monitor:latest", "json");
  return data ? c.json(data) : c.json({ error: "no data yet" }, 404);
});
app.get("/api/report/latest", async (c) => {
  const data = await c.env.CACHE.get("gsc:latest", "json");
  return data ? c.json(data) : c.json({ error: "no data yet" }, 404);
});

app.post("/api/survey", async (c) => {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (!(await checkBurst(c.env, `survey:${ip}`))) {
    return err(c, 429, "rate_limited", "too many requests");
  }
  let body: { answer?: string };
  try {
    body = await c.req.json();
  } catch {
    return err(c, 400, "invalid_url", "invalid body");
  }
  const answer = body.answer === "yes" || body.answer === "no" ? body.answer : null;
  if (!answer) return err(c, 400, "invalid_url", "answer must be yes|no");
  writeEvent(c.env, "survey_response", answer);
  return c.json({ ok: true });
});

// 軽量計測イベント（CTAクリック・AI流入検知）。クォータ消費なし。
const EVENT_ALLOWLIST: ReadonlySet<string> = new Set([
  "cta_click",
  "page_view",
  "ai_referral",
]);
app.post("/api/event", async (c) => {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  if (!(await checkBurst(c.env, `event:${ip}`))) {
    return c.body(null, 429);
  }
  // sendBeaconはtext/plainで送られるため、本文をテキストとして受けてJSON.parseする
  let body: { event?: string; attr?: string };
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return c.body(null, 400);
  }
  if (!body.event || !EVENT_ALLOWLIST.has(body.event)) {
    return c.body(null, 400);
  }
  writeEvent(
    c.env,
    body.event as AnalyticsEvent,
    String(body.attr ?? "").slice(0, 200)
  );
  return c.body(null, 204);
});

// MCP (Model Context Protocol): エージェント向けツール公開
app.post("/mcp", handleMcp);
app.get("/mcp", (c) => c.body(null, 405)); // SSE stream非対応（stateless）

app.post("/api/analyze", async (c) => {
  const env = c.env;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";

  let body: AnalyzeInput & { turnstileToken?: string };
  try {
    body = await c.req.json();
  } catch {
    return err(c, 400, "invalid_url", "request body must be JSON");
  }

  if (!(await verifyTurnstile(env, body.turnstileToken, ip))) {
    return err(c, 403, "turnstile_failed", "Turnstile verification failed");
  }

  if (!(await checkBurst(env, ip))) {
    return err(c, 429, "rate_limited", "too many requests");
  }

  writeEvent(env, "analysis_requested");

  try {
    const result = await runAnalysis(env, body, { ip });
    writeEvent(env, "analysis_completed", result.pageType);
    return c.json(result);
  } catch (e) {
    if (e instanceof AnalyzeError) {
      writeEvent(env, "analysis_failed", e.code);
      return err(c, e.status, e.code, e.message, e.headers);
    }
    if (e instanceof FetchError) {
      writeEvent(env, "analysis_failed", e.code);
      return err(c, fetchErrorStatus(e), e.code, e.message);
    }
    writeEvent(env, "analysis_failed", "internal_error");
    return err(
      c,
      500,
      "internal_error",
      e instanceof Error ? e.message : String(e)
    );
  }
});

// 週次cron（毎週月曜 0:00 UTC = 9:00 JST）: AI引用監視 + GSCレポート
async function scheduled(
  _event: ScheduledEvent,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  ctx.waitUntil(
    (async () => {
      try {
        await runMonitor(env);
      } catch (e) {
        console.error("monitor failed:", e);
      }
    })()
  );
  ctx.waitUntil(
    (async () => {
      try {
        await runGscReport(env);
      } catch (e) {
        console.error("gsc-report failed:", e);
      }
    })()
  );
}

export default { fetch: app.fetch.bind(app), scheduled };
