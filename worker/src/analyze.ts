// 解析パイプライン共通化: /api/analyze と MCP (tools/call) の両方から呼ぶ。
// 入力検証 → キャッシュ → グローバルクォータ → IPクォータ → パイプライン本体
//   → クォータ消費＋キャッシュ保存 → AnalysisResult を返す。
// エラーは AnalyzeError（code+status）または FetchError で投げる。

import type { AnalysisResult, ApiErrorCode, PageType } from "../../shared/types";
import { LLMOutputSchema } from "../../shared/schemas";
import { PROMPT_VERSION, MAX_FETCH_BYTES } from "../../shared/constants";
import { FetchError, normalizeUrl } from "./url";
import { fetchUrl } from "./fetch/fetcher";
import { preprocess, sanitizePastedHtml } from "./fetch/preprocess";
import { runRuleEngine } from "./rules";
import { DeepSeekProvider } from "./llm/deepseek";
import type { LLMProvider } from "./llm/provider";
import { buildUserPrompt } from "./llm/prompts";
import { SYSTEM_PROMPT } from "./security/injection";
import { buildJsonLd, inferSchemaTypes } from "./generate/jsonld";
import { buildImprovedHtml } from "./generate/html";
import {
  buildWebmcpCode,
  injectWebmcp,
  type WebmcpToolSpec,
} from "./generate/webmcp";
import { createTwoFilesPatch } from "diff";
import { getCached, putCached } from "./cache";
import {
  checkQuota,
  consumeQuota,
  checkGlobalQuota,
  consumeGlobalQuota,
} from "./ratelimit";

export interface Env {
  CACHE: KVNamespace;
  RATE_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  ANALYTICS?: AnalyticsEngineDataset;
  DEEPSEEK_API_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_BYPASS?: string;
  FRONTEND_ORIGIN?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GCP_SA_JSON?: string;
  GSC_SITE_URL?: string;
  RESEND_API_KEY?: string;
  RESEND_TO?: string;
  MCP_DAILY_LIMIT?: string;
  LLM_PROVIDER?: LLMProvider; // テスト注入用
}

/** HTTP/MCP共通エラー。codeはApiErrorCode、statusはHTTP用（MCP側では無視） */
export class AnalyzeError extends Error {
  constructor(
    public code: ApiErrorCode,
    message: string,
    public status = 400,
    public headers: Record<string, string> = {}
  ) {
    super(message);
  }
}

export interface AnalyzeInput {
  type?: string;
  url?: string;
  html?: string;
  refresh?: boolean;
}

export interface AnalyzeOptions {
  /** 指定時はIP単位の日次クォータを適用（MCP経由は未指定でグローバルのみ） */
  ip?: string;
}

export async function runAnalysis(
  env: Env,
  body: AnalyzeInput,
  opts: AnalyzeOptions = {}
): Promise<AnalysisResult> {
  const inputType = body.type === "html" ? "html" : "url";
  let normalized: string;
  let pastedHtml: string | null = null;
  let pastePageUrl: string | null = null;
  try {
    if (inputType === "html") {
      if (typeof body.html !== "string" || body.html.trim().length === 0) {
        throw new Error("empty html");
      }
      if (new TextEncoder().encode(body.html).byteLength > MAX_FETCH_BYTES) {
        throw new AnalyzeError(
          "payload_too_large",
          "pasted html too large",
          413
        );
      }
      // 任意URL: canonicalや相対パス判定の基準にする
      if (body.url && body.url.trim()) {
        if (!/^https?:\/\//i.test(body.url)) throw new Error("bad url");
        pastePageUrl = normalizeUrl(body.url);
      }
      // 貼り付けHTMLは内容ハッシュでキャッシュ（同一内容はクォータを消費しない）
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode((pastePageUrl ?? "") + "\n" + body.html)
      );
      const hash = [...new Uint8Array(digest)]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      normalized = `html:${hash.slice(0, 32)}`;
      pastedHtml = body.html;
    } else {
      if (!body.url || !/^https?:\/\//i.test(body.url)) {
        throw new Error("bad url");
      }
      normalized = normalizeUrl(body.url);
    }
  } catch (e) {
    if (e instanceof AnalyzeError) throw e;
    throw new AnalyzeError(
      inputType === "html" ? "invalid_input" : "invalid_url",
      "invalid or unsupported URL/HTML input",
      400
    );
  }

  // refresh=true はキャッシュをバイパス（再診断。クォータは消費する）
  const cached = body.refresh === true ? null : await getCached(env.CACHE, normalized);
  if (cached) return cached; // キャッシュヒットはクォータ消費しない

  const globalQuota = await checkGlobalQuota(env.CACHE);
  if (!globalQuota.allowed) {
    throw new AnalyzeError(
      "capacity_exceeded",
      "daily analysis capacity reached, please try again tomorrow",
      503,
      { "retry-after": String(globalQuota.retryAfterSec) }
    );
  }

  if (opts.ip) {
    const quota = await checkQuota(env.CACHE, opts.ip);
    if (!quota.allowed) {
      throw new AnalyzeError(
        "rate_limited",
        `daily quota (${quota.limit}) exceeded`,
        429,
        { "retry-after": String(quota.retryAfterSec) }
      );
    }
  }

  let fetched: { finalUrl: string; html: string };
  let registerToolInRaw = false;
  if (inputType === "html") {
    // 貼り付けHTML: script等を除去してから解析（registerTool検出は原文で行う）
    registerToolInRaw =
      /modelContext\s*\.\s*registerTool|registerTool\s*\(/.test(pastedHtml!);
    fetched = {
      finalUrl: pastePageUrl ?? "https://html-input.invalid/",
      html: sanitizePastedHtml(pastedHtml!),
    };
  } else {
    fetched = await fetchUrl(body.url!);
  }
  const page = preprocess(fetched.html, fetched.finalUrl);
  if (registerToolInRaw) page.registerToolFound = true;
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

  // WebMCP: ツール名・説明はLLMが提案、コード組み立ては決定論的に行う
  const webmcpTools: WebmcpToolSpec[] = (llmOut?.webmcp_tools ?? [])
    .filter(
      (t) =>
        t.form_index === null ||
        (t.form_index >= 0 && t.form_index < page.forms.length)
    )
    .map((t) => ({
      form_index: t.form_index,
      name: t.name,
      description: t.description,
      autosubmit: t.autosubmit,
      read_only: t.read_only,
    }));
  const webmcp = buildWebmcpCode(page, webmcpTools);

  // 改善HTMLにWebMCP対応（宣言型属性＋registerTool）を統合した完成版を生成
  const improvedFinal = injectWebmcp(
    improved.html,
    page.forms,
    webmcp.specs,
    webmcp.jsCode
  );
  const htmlDiff = createTwoFilesPatch(
    "original.html",
    "improved.html",
    fetched.html,
    improvedFinal
  );

  // Afterスコア: 改善HTML（JSON-LD＋WebMCP統合済み）を再解析して適用後ルール結果を算出
  const afterPage = preprocess(improvedFinal, fetched.finalUrl);
  const afterRules = runRuleEngine(afterPage, fetched.finalUrl);

  const result: AnalysisResult = {
    url: inputType === "html" ? (pastePageUrl ?? normalized) : normalized,
    finalUrl: fetched.finalUrl,
    fetchedAt: new Date().toISOString(),
    pageType: (llmOut?.page_type ?? "other") as PageType,
    rules,
    afterRules,
    issues: llmOut?.issues ?? [],
    missingInformation,
    recommendedSchema,
    jsonLd,
    improvedHtml: improvedFinal,
    htmlDiff,
    improvements: [
      ...improved.changes.map((ch) => ({
        change: `[自動適用] ${ch.change}`,
        reason: ch.reason,
        effect: ch.effect,
      })),
      ...(webmcp.htmlCode || webmcp.jsCode
        ? [
            {
              change: "[自動適用] WebMCP対応コードを改善HTMLに統合",
              reason:
                "宣言型属性（toolname等）とregisterTool()を生成HTMLに組み込み済み",
              effect: "AIエージェントがページの操作をツールとして呼び出し可能",
            },
          ]
        : []),
      ...(llmOut?.improvements ?? []),
    ],
    warnings,
    agentReadiness: {
      summary: llmOut?.agent_readiness_summary ?? "",
      actions: webmcp.actions,
      htmlCode: webmcp.htmlCode,
      jsCode: webmcp.jsCode,
    },
    partial: !llmOut,
    cached: false,
    promptVersion: PROMPT_VERSION,
  };

  if (opts.ip) await consumeQuota(env.CACHE, opts.ip);
  await consumeGlobalQuota(env.CACHE);
  await putCached(env.CACHE, normalized, result);
  return result;
}

/** FetchError → HTTPステータス対応表（/api/analyze用） */
export function fetchErrorStatus(e: FetchError): number {
  switch (e.code) {
    case "blocked_target":
      return 403;
    case "waf_blocked":
      return 502;
    case "unsupported_content_type":
      return 415;
    case "payload_too_large":
      return 413;
    case "upstream_timeout":
      return 504;
    case "invalid_url":
      return 400;
    default:
      return 502;
  }
}
