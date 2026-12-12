// MCP (Model Context Protocol) エンドポイント: POST /mcp
// JSON-RPC 2.0 / Streamable HTTP 最小実装（ステートレス）。
// analyze_website ツールをエージェント（Claude Code, ChatGPT Codex 等）に公開する。
// 認証なし公開ツールのため、日次のMCP専用クォータでコストを制限する。

import type { Context } from "hono";
import type { Env, AnalyzeInput } from "./analyze";
import { runAnalysis, AnalyzeError } from "./analyze";
import { FetchError } from "./url";
import { jstDate, secondsUntilNextJstDay } from "./ratelimit";
import { writeEvent } from "./analytics";

const PROTOCOL_VERSION = "2025-06-18";
const DEFAULT_MCP_DAILY_LIMIT = 30;

const TOOLS = [
  {
    name: "analyze_website",
    description:
      "Analyze a website for GEO (AI-search citability) and WebMCP (AI-agent operability) readiness. " +
      "Returns scores, detected issues, and auto-generated improvement code " +
      "(JSON-LD, improved HTML, WebMCP tool attributes / registerTool code).",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description:
            "URL of the page to analyze (required unless html is given). " +
            "When html is given, used as the canonical page URL for relative path resolution.",
        },
        html: {
          type: "string",
          description:
            "Raw HTML to analyze instead of fetching url. Use for draft/local pages.",
        },
        refresh: {
          type: "boolean",
          description: "Bypass the result cache and run a fresh analysis.",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
] as const;

interface JsonRpcReq {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

function rpcResult(id: JsonRpcReq["id"], result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(
  id: JsonRpcReq["id"],
  code: number,
  message: string,
  data?: unknown
) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, data } };
}

/** MCP専用日次クォータ（エージェント呼び出し用。サイトUIのIPクォータとは別系統） */
async function checkMcpQuota(env: Env): Promise<boolean> {
  const limit = parseInt(env.MCP_DAILY_LIMIT ?? "", 10) || DEFAULT_MCP_DAILY_LIMIT;
  const key = `quota:mcp:${jstDate()}`;
  const used = parseInt((await env.CACHE.get(key)) ?? "0", 10) || 0;
  if (used >= limit) return false;
  await env.CACHE.put(key, String(used + 1), {
    expirationTtl: secondsUntilNextJstDay() + 3600,
  });
  return true;
}

export async function handleMcp(c: Context<{ Bindings: Env }>) {
  const env = c.env;
  let req: JsonRpcReq;
  try {
    req = await c.req.json();
  } catch {
    return c.json(rpcError(null, -32700, "parse error"), 400);
  }

  // 通知（idなし）は202で受理
  if (req.id === undefined || req.id === null) {
    return c.body(null, 202);
  }

  switch (req.method) {
    case "initialize":
      return c.json(
        rpcResult(req.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "geocheck", version: "1.0.0" },
          instructions:
            "GEOcheck analyzes websites for GEO (AI-search citability) and " +
            "WebMCP (AI-agent operability), and generates improvement code. " +
            "Call analyze_website with a URL or raw HTML.",
        })
      );

    case "ping":
      return c.json(rpcResult(req.id, {}));

    case "tools/list":
      return c.json(rpcResult(req.id, { tools: TOOLS }));

    case "tools/call": {
      const name = req.params?.name;
      if (name !== "analyze_website") {
        return c.json(rpcError(req.id, -32602, `unknown tool: ${name}`));
      }
      if (!(await checkMcpQuota(env))) {
        return c.json(
          rpcError(req.id, -32000, "daily MCP quota exceeded", {
            code: "rate_limited",
          }),
          429
        );
      }
      const args = (req.params?.arguments ?? {}) as AnalyzeInput;
      const input: AnalyzeInput = {
        type: typeof args.html === "string" ? "html" : "url",
        url: typeof args.url === "string" ? args.url : undefined,
        html: typeof args.html === "string" ? args.html : undefined,
        refresh: args.refresh === true,
      };
      writeEvent(env, "mcp_call", "analyze_website");
      try {
        const result = await runAnalysis(env, input);
        writeEvent(env, "analysis_completed", `mcp:${result.pageType}`);
        return c.json(
          rpcResult(req.id, {
            content: [
              { type: "text", text: JSON.stringify(result, null, 2) },
            ],
          })
        );
      } catch (e) {
        writeEvent(env, "analysis_failed", "mcp");
        const message =
          e instanceof AnalyzeError || e instanceof FetchError
            ? `${e.code}: ${e.message}`
            : `internal_error: ${e instanceof Error ? e.message : String(e)}`;
        return c.json(
          rpcResult(req.id, {
            content: [{ type: "text", text: message }],
            isError: true,
          })
        );
      }
    }

    default:
      return c.json(rpcError(req.id, -32601, `method not found: ${req.method}`));
  }
}
