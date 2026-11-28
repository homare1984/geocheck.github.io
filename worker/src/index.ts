// Honoエントリ: POST /api/analyze, POST /api/survey
// パイプライン: CORS → Turnstile → バースト制限 → URL正規化 → キャッシュ
//   → 日次クォータ → SSRFガード付取得 → 前処理 → Rule Engine → LLM(1回リトライ)
//   → JSON-LD生成 → 改善HTML生成 → キャッシュ保存＋クォータ消費 → 返却

import { Hono } from "hono";
import type { Context } from "hono";
import type { AnalysisResult, ApiErrorCode, PageType } from "../../shared/types";
import { LLMOutputSchema } from "../../shared/schemas";
import { PROMPT_VERSION } from "../../shared/constants";
import { FetchError, normalizeUrl } from "./url";
import { fetchUrl } from "./fetch/fetcher";
import { preprocess } from "./fetch/preprocess";
import { runRuleEngine } from "./rules";
import { DeepSeekProvider } from "./llm/deepseek";
import type { LLMProvider } from "./llm/provider";
import { buildUserPrompt } from "./llm/prompts";
import { SYSTEM_PROMPT } from "./security/injection";
import { buildJsonLd, inferSchemaTypes } from "./generate/jsonld";
import { buildImprovedHtml } from "./generate/html";
import { createTwoFilesPatch } from "diff";
import { getCached, putCached } from "./cache";
import {
  checkBurst,
  checkQuota,
  consumeQuota,
  checkGlobalQuota,
  consumeGlobalQuota,
} from "./ratelimit";
import { writeEvent } from "./analytics";

export interface Env {
  CACHE: KVNamespace;
  RATE_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  ANALYTICS?: AnalyticsEngineDataset;
  DEEPSEEK_API_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_BYPASS?: string;
  FRONTEND_ORIGIN?: string;
  LLM_PROVIDER?: LLMProvider; // テスト注入用
}

const app = new Hono<{ Bindings: Env }>();

// CORS: Pagesオリジンのみ許可（*禁止）
// FRONTEND_ORIGIN がループバック（localhost/127.0.0.1）の場合は、
// ローカル開発のため任意ポートのループバックオリジンも許可する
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

function corsAllowed(env: Env, origin: string): string | null {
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
  const allowed = corsAllowed(c.env, origin);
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

app.post("/api/analyze", async (c) => {
  const env = c.env;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";

  let body: { url?: string; turnstileToken?: string };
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

  let normalized: string;
  try {
    if (!body.url || !/^https?:\/\//i.test(body.url)) {
      throw new Error("bad url");
    }
    normalized = normalizeUrl(body.url);
  } catch {
    return err(c, 400, "invalid_url", "invalid or unsupported URL");
  }

  writeEvent(env, "analysis_requested");

  const cached = await getCached(env.CACHE, normalized);
  if (cached) {
    return c.json(cached); // キャッシュヒットはクォータ消費しない
  }

  const globalQuota = await checkGlobalQuota(env.CACHE);
  if (!globalQuota.allowed) {
    return err(
      c,
      503,
      "capacity_exceeded",
      "daily analysis capacity reached, please try again tomorrow",
      { "retry-after": String(globalQuota.retryAfterSec) }
    );
  }

  const quota = await checkQuota(env.CACHE, ip);
  if (!quota.allowed) {
    return err(c, 429, "rate_limited", `daily quota (${quota.limit}) exceeded`, {
      "retry-after": String(quota.retryAfterSec),
    });
  }

  try {
    const fetched = await fetchUrl(body.url!);
    const page = preprocess(fetched.html, fetched.finalUrl);
    const rules = runRuleEngine(page, fetched.finalUrl);
    const warnings = [...page.warnings];

    // LLM: zod検証、失敗時1回リトライ、2回失敗でpartial
    let llmOut: import("../../shared/schemas").LLMOutput | null = null;
    const provider: LLMProvider | undefined =
      env.LLM_PROVIDER ??
      (env.DEEPSEEK_API_KEY
        ? new DeepSeekProvider(env.DEEPSEEK_API_KEY)
        : undefined);
    if (provider) {
      const user = buildUserPrompt(page, rules);
      for (let attempt = 0; attempt < 2 && !llmOut; attempt++) {
        try {
          llmOut = await provider.generateJSON(
            LLMOutputSchema,
            SYSTEM_PROMPT,
            user
          );
        } catch (e) {
          console.error(
            `LLM attempt ${attempt + 1} failed:`,
            e instanceof Error ? e.message : e
          );
        }
      }
      if (!llmOut) warnings.push("LLM解析が利用できないためルール結果のみ返します");
    } else {
      warnings.push("LLMが未設定のためルール結果のみ返します");
    }
    if (!llmOut) {
      warnings.push("推奨Schemaはルールベース推定です");
    }

    // type選定: LLM推奨 → フォールバックでルールベース推定
    const recommendedSchema =
      llmOut?.recommended_schema ?? inferSchemaTypes(page, fetched.finalUrl);
    const missingInformation = [...(llmOut?.missing_information ?? [])];
    const jsonLd = buildJsonLd(
      page,
      recommendedSchema,
      fetched.finalUrl,
      missingInformation
    );
    const improved = buildImprovedHtml(page, jsonLd, fetched.finalUrl);
    const htmlDiff = createTwoFilesPatch(
      "original.html",
      "improved.html",
      fetched.html,
      improved.html
    );

    // Afterスコア: 改善HTML（JSON-LD注入済み）を再解析して適用後ルール結果を算出
    const afterPage = preprocess(improved.html, fetched.finalUrl);
    const afterRules = runRuleEngine(afterPage, fetched.finalUrl);

    const result: AnalysisResult = {
      url: normalized,
      finalUrl: fetched.finalUrl,
      fetchedAt: new Date().toISOString(),
      pageType: (llmOut?.page_type ?? "other") as PageType,
      rules,
      afterRules,
      issues: llmOut?.issues ?? [],
      missingInformation,
      recommendedSchema,
      jsonLd,
      improvedHtml: improved.html,
      htmlDiff,
      improvements: [
        ...improved.changes.map((ch) => ({
          change: `[自動適用] ${ch.change}`,
          reason: ch.reason,
          effect: ch.effect,
        })),
        ...(llmOut?.improvements ?? []),
      ],
      warnings,
      partial: !llmOut,
      cached: false,
      promptVersion: PROMPT_VERSION,
    };

    await consumeQuota(env.CACHE, ip);
    await consumeGlobalQuota(env.CACHE);
    await putCached(env.CACHE, normalized, result);
    writeEvent(env, "analysis_completed", result.pageType);
    return c.json(result);
  } catch (e) {
    if (e instanceof FetchError) {
      writeEvent(env, "analysis_failed", e.code);
      const status =
        e.code === "blocked_target"
          ? 403
          : e.code === "unsupported_content_type"
            ? 415
            : e.code === "payload_too_large"
              ? 413
              : e.code === "upstream_timeout"
                ? 504
                : e.code === "invalid_url"
                  ? 400
                  : 502;
      return err(c, status, e.code, e.message);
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

export default app;
