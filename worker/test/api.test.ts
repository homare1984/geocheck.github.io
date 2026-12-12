import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { SELF, env } from "cloudflare:test";
import type { AnalysisResult } from "../../shared/types";
import { globalQuotaKey } from "../src/ratelimit";
import { cacheKey } from "../src/cache";
import { GLOBAL_DAILY_QUOTA } from "../../shared/constants";
import service from "../../fixtures/service.html?raw";

// テストはmain workerと同じisolateで動くため、グローバルfetchをスタブすると
// Worker内の外向きfetch（DoH / 対象サイト / DeepSeek / siteverify）もモックされる。

const GOOD_IP = { type: 1, data: "93.184.216.34" };

const llmPayload = {
  page_type: "service",
  entities: ["CloudBooks"],
  issues: [
    {
      category: "technical",
      severity: "critical",
      issue: "meta description が欠如",
      evidence: "head内にmeta[name=description]なし",
      why_it_matters: "AIがページ要約を生成する際の手がかりを失う",
      recommendation: "120-160字のdescriptionを追加",
      automatically_fixable: true,
    },
  ],
  missing_information: ["運営会社情報"],
  recommended_schema: ["Service", "Organization", "BreadcrumbList"],
  improvements: [
    { change: "meta description追加", reason: "欠如", effect: "要約の安定化" },
  ],
};

let llmCalls = 0;

type RouteHandler = (url: URL) => Response | Promise<Response>;
const routes = new Map<string, RouteHandler>();

function mockSite(host: string, html: string, status = 200, ct = "text/html") {
  routes.set(`https://${host}`, () =>
    new Response(html, { status, headers: { "content-type": ct } })
  );
}

const realFetch = fetch;

beforeEach(() => {
  routes.clear();
  llmCalls = 0;
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const raw =
      typeof input === "string" ? input : (input as Request).url ?? String(input);
    const url = new URL(raw);
    const origin = url.origin;

    if (origin === "https://cloudflare-dns.com") {
      // 特定ホストはprivate IPを返す
      const name = url.searchParams.get("name") ?? "";
      if (name === "internal-priv.example.com") {
        return Response.json({
          Status: 0,
          Answer: [{ type: 1, data: "10.0.0.1" }],
        });
      }
      return Response.json({ Status: 0, Answer: [GOOD_IP] });
    }

    if (origin === "https://api.deepseek.com") {
      llmCalls++;
      return Response.json({
        choices: [{ message: { content: JSON.stringify(llmPayload) } }],
      });
    }

    const handler = routes.get(origin);
    if (handler) return handler(url);

    throw new Error(`unmocked outbound request: ${raw}`);
  });
});

afterEach(() => {
  vi.stubGlobal("fetch", realFetch);
  vi.unstubAllGlobals();
});

function analyze(url: string, ip = "1.2.3.4", origin?: string) {
  return SELF.fetch("https://worker/api/analyze", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": ip,
      ...(origin ? { origin } : {}),
    },
    body: JSON.stringify({ url, turnstileToken: "token" }),
  });
}

function analyzeHtml(html: string, pageUrl?: string, ip = "1.2.3.4") {
  return SELF.fetch("https://worker/api/analyze", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": ip,
    },
    body: JSON.stringify({
      type: "html",
      html,
      url: pageUrl,
      turnstileToken: "token",
    }),
  });
}

describe("POST /api/analyze", () => {
  it("解析→診断→生成のフルフローが通る", async () => {
    mockSite("site-a.example.com", service);
    const res = await analyze("https://site-a.example.com/service");
    expect(res.status).toBe(200);
    const r = (await res.json()) as AnalysisResult;
    expect(r.rules.length).toBeGreaterThan(10);
    expect(r.pageType).toBe("service");
    expect(r.issues.length).toBeGreaterThan(0);
    expect(r.jsonLd).toBeTruthy();
    expect(r.improvedHtml).toContain('name="description"');
    expect(r.htmlDiff).toContain("description");
    expect(r.cached).toBe(false);
    expect(r.partial).toBe(false);
    expect(r.recommendedSchema).toContain("Service");
  });

  it("CORS: 許可オリジンのみACAOを返す", async () => {
    mockSite("site-b.example.com", service);
    const ok = await analyze(
      "https://site-b.example.com/",
      "1.2.3.5",
      "https://pages.example.dev"
    );
    expect(ok.headers.get("access-control-allow-origin")).toBe(
      "https://pages.example.dev"
    );
    const bad = await analyze(
      "https://site-b.example.com/",
      "1.2.3.5",
      "https://evil.example.com"
    );
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("キャッシュヒットはクォータを消費せず、4回目の非キャッシュ解析で429", async () => {
    const ip = "9.9.9.9";
    for (const host of ["q1.example.com", "q2.example.com", "q3.example.com"]) {
      mockSite(host, service);
      const res = await analyze(`https://${host}/`, ip);
      expect(res.status).toBe(200);
    }
    const callsBefore = llmCalls;
    // クォータ3消費済み。キャッシュ済みURLは再解析でき、LLMも呼ばれない
    const cached = await analyze("https://q1.example.com/", ip);
    expect(cached.status).toBe(200);
    const cr = (await cached.json()) as AnalysisResult;
    expect(cr.cached).toBe(true);
    expect(llmCalls).toBe(callsBefore);

    // 新規URLは429
    mockSite("q4.example.com", service);
    const limited = await analyze("https://q4.example.com/", ip);
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as { error: { code: string } };
    expect(body.error.code).toBe("rate_limited");
    expect(limited.headers.get("retry-after")).toBeTruthy();
  });

  it("グローバル日次上限到達時は 503 capacity_exceeded", async () => {
    const kv = (env as unknown as { CACHE: KVNamespace }).CACHE;
    await kv.put(globalQuotaKey(), String(GLOBAL_DAILY_QUOTA));
    try {
      mockSite("cap.example.com", service);
      const res = await analyze("https://cap.example.com/", "8.8.8.8");
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("capacity_exceeded");
      expect(res.headers.get("retry-after")).toBeTruthy();
      // キャッシュ済みURLはグローバル上限の影響を受けない
      const cachedUrl = "https://cap2.example.com/";
      await kv.put(cacheKey(cachedUrl), JSON.stringify({ ok: true }));
      const cachedRes = await analyze(cachedUrl, "8.8.8.8");
      expect(cachedRes.status).toBe(200);
    } finally {
      await kv.delete(globalQuotaKey());
    }
  });

  it("プライベートIP解決ホストは blocked_target", async () => {
    const res = await analyze("https://internal-priv.example.com/", "5.5.5.5");
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("blocked_target");
  });

  it("upstream非200は 502 upstream_error", async () => {
    mockSite("dead.example.com", "oops", 500);
    const res = await analyze("https://dead.example.com/", "6.6.6.6");
    expect(res.status).toBe(502);
  });

  it("非HTMLは 415", async () => {
    mockSite("json.example.com", "{}", 200, "application/json");
    const res = await analyze("https://json.example.com/", "7.7.7.7");
    expect(res.status).toBe(415);
  });

  it("不正URLは 400 invalid_url", async () => {
    const res = await analyze("ftp://x.example.com/", "8.8.8.8");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("invalid_url");
  });

  it("リテラルIPは 403", async () => {
    const res = await analyze("http://2130706433/", "8.8.8.8");
    expect(res.status).toBe(403);
  });

  it("upstream 403は waf_blocked で返る", async () => {
    mockSite("waf.example.com", "blocked", 403);
    const res = await analyze("https://waf.example.com/", "6.6.6.7");
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("waf_blocked");
  });

  const formHtml = `<!DOCTYPE html><html><head><title>お問い合わせ</title>
    <meta name="description" content="テスト用フォームページ"></head><body>
    <form id="contact" action="/contact" method="post">
      <input name="name" type="text"><input name="email" type="email">
      <textarea name="message"></textarea><button type="submit">送信</button>
    </form></body></html>`;

  it("HTML貼り付けモード: 外部fetchなしで解析できagentReadinessが返る", async () => {
    const res = await analyzeHtml(formHtml, "https://site-a.example.com/service", "2.2.2.2");
    expect(res.status).toBe(200);
    const r = (await res.json()) as AnalysisResult;
    expect(r.rules.length).toBeGreaterThan(0);
    expect(r.agentReadiness).toBeTruthy();
    expect(r.agentReadiness?.actions.length ?? 0).toBeGreaterThan(0);
    expect(r.agentReadiness?.htmlCode ?? "").toContain("toolname");
    expect(r.agentReadiness?.jsCode ?? "").toContain("registerTool");
    // 対象サイトへのfetchは発生しない（LLMのみ）
    expect(r.url).toBe("https://site-a.example.com/service");
  });

  it("HTML貼り付け: 空HTMLは 400 invalid_input", async () => {
    const res = await analyzeHtml("   ", undefined, "2.2.2.3");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("invalid_input");
  });

  it("HTML貼り付け: scriptは除去されて解析される", async () => {
    const html = `<html><head><title>T</title></head><body>
      <script>alert(1)</script>
      <form action="/contact" method="post"><input name="email" type="email"></form>
      </body></html>`;
    const res = await analyzeHtml(html, undefined, "2.2.2.4");
    expect(res.status).toBe(200);
    const r = (await res.json()) as AnalysisResult;
    // サニタイズ後もフォームは抽出され、WebMCPコードが生成される
    expect(r.agentReadiness?.htmlCode ?? "").toContain("toolname");
    expect(r.improvedHtml ?? "").not.toContain("alert(1)");
  });
});

describe("POST /api/survey", () => {
  it("yes/no を受け付ける", async () => {
    const res = await SELF.fetch("https://worker/api/survey", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer: "yes" }),
    });
    expect(res.status).toBe(200);
    const bad = await SELF.fetch("https://worker/api/survey", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer: "maybe" }),
    });
    expect(bad.status).toBe(400);
  });
});

describe("POST /api/event", () => {
  it("allowlistのイベントを204で受け付ける", async () => {
    const res = await SELF.fetch("https://worker/api/event", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ event: "cta_click", attr: "analyze-btn" }),
    });
    expect(res.status).toBe(204);
  });

  it("allowlist外のイベントは400", async () => {
    const res = await SELF.fetch("https://worker/api/event", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ event: "arbitrary_event" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("POST /mcp", () => {
  it("initializeとtools/listに応答する", async () => {
    const init = await SELF.fetch("https://worker/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(init.status).toBe(200);
    const initBody = (await init.json()) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initBody.result.serverInfo.name).toBe("geocheck");

    const list = await SELF.fetch("https://worker/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listBody = (await list.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listBody.result.tools.map((t) => t.name)).toContain(
      "analyze_website"
    );
  });

  it("通知（idなし）は202を返す", async () => {
    const res = await SELF.fetch("https://worker/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    });
    expect(res.status).toBe(202);
  });

  it("未知のツールは-32602、不正入力はisError", async () => {
    const unknown = await SELF.fetch("https://worker/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "nope", arguments: {} },
      }),
    });
    const unknownBody = (await unknown.json()) as {
      error: { code: number };
    };
    expect(unknownBody.error.code).toBe(-32602);

    const bad = await SELF.fetch("https://worker/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "analyze_website", arguments: { url: "not-a-url" } },
      }),
    });
    const badBody = (await bad.json()) as {
      result: { isError: boolean };
    };
    expect(badBody.result.isError).toBe(true);
  });

  it("tools/callで実際に解析が走る", async () => {
    mockSite("mcp-site.example.com", service);
    const res = await SELF.fetch("https://worker/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "analyze_website",
          arguments: { url: "https://mcp-site.example.com/" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(body.result.isError).toBeUndefined();
    const parsed = JSON.parse(body.result.content[0].text) as AnalysisResult;
    expect(parsed.finalUrl).toBe("https://mcp-site.example.com/");
    expect(parsed.rules).toBeDefined();
  });
});
