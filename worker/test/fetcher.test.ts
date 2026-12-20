import { describe, it, expect } from "vitest";
import { fetchUrl } from "../src/fetch/fetcher";
import { FetchError } from "../src/url";
import type { DohQuery } from "../src/security/ssrf";

const publicDoh: DohQuery = async (_n, t) =>
  t === "A" ? [{ type: 1, data: "93.184.216.34" }] : [];

const htmlRes = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });

describe("fetchUrl", () => {
  it("fetches a 200 html page", async () => {
    const res = await fetchUrl("https://example.com/", {
      httpFetch: async () => htmlRes("<html>ok</html>"),
      dohQuery: publicDoh,
    });
    expect(res.status).toBe(200);
    expect(res.finalUrl).toBe("https://example.com/");
  });

  it("rejects literal IP and bad scheme before fetch", async () => {
    await expect(
      fetchUrl("http://2130706433/", { httpFetch: async () => htmlRes(""), dohQuery: publicDoh })
    ).rejects.toMatchObject({ code: "blocked_target" });
    await expect(
      fetchUrl("ftp://example.com/", { httpFetch: async () => htmlRes(""), dohQuery: publicDoh })
    ).rejects.toMatchObject({ code: "blocked_target" });
  });

  it("rejects hostname resolving to private IP", async () => {
    const privDoh: DohQuery = async (_n, t) =>
      t === "A" ? [{ type: 1, data: "10.0.0.1" }] : [];
    await expect(
      fetchUrl("https://internal.example.com/", {
        httpFetch: async () => htmlRes(""),
        dohQuery: privDoh,
      })
    ).rejects.toMatchObject({ code: "blocked_target" });
  });

  it("follows redirects and re-validates each hop", async () => {
    const dohCalls: string[] = [];
    const trackingDoh: DohQuery = async (n, t) => {
      dohCalls.push(`${n}:${t}`);
      return t === "A" ? [{ type: 1, data: "93.184.216.34" }] : [];
    };
    const mock: typeof fetch = async (input) => {
      const u = String(input);
      if (u === "https://a.example.com/")
        return new Response(null, { status: 301, headers: { location: "https://b.example.com/x" } });
      if (u === "https://b.example.com/x") return htmlRes("<html>final</html>");
      throw new Error("unexpected " + u);
    };
    const res = await fetchUrl("https://a.example.com/", {
      httpFetch: mock,
      dohQuery: trackingDoh,
    });
    expect(res.finalUrl).toBe("https://b.example.com/x");
    expect(dohCalls.filter((c) => c.startsWith("a.example.com"))).not.toHaveLength(0);
    expect(dohCalls.filter((c) => c.startsWith("b.example.com"))).not.toHaveLength(0);
  });

  it("stops after maxRedirects", async () => {
    const mock: typeof fetch = async () =>
      new Response(null, { status: 301, headers: { location: "https://loop.example.com/" } });
    await expect(
      fetchUrl("https://loop.example.com/", { httpFetch: mock, dohQuery: publicDoh })
    ).rejects.toMatchObject({ code: "upstream_error" });
  });

  it("rejects redirect to blocked target", async () => {
    const mock: typeof fetch = async (input) => {
      const u = String(input);
      if (u === "https://a.example.com/")
        return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/meta" } });
      throw new Error("should not fetch blocked: " + u);
    };
    await expect(
      fetchUrl("https://a.example.com/", { httpFetch: mock, dohQuery: publicDoh })
    ).rejects.toMatchObject({ code: "blocked_target" });
  });

  it("rejects non-200", async () => {
    await expect(
      fetchUrl("https://example.com/", {
        httpFetch: async () => htmlRes("", 404),
        dohQuery: publicDoh,
      })
    ).rejects.toMatchObject({ code: "upstream_error" });
  });

  it("rejects non-html content-type", async () => {
    await expect(
      fetchUrl("https://example.com/", {
        httpFetch: async () =>
          new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
        dohQuery: publicDoh,
      })
    ).rejects.toMatchObject({ code: "unsupported_content_type" });
  });

  it("enforces size limit during streaming (no Content-Length)", async () => {
    const body = "x".repeat(1024);
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 10; i++) controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    await expect(
      fetchUrl("https://example.com/", {
        httpFetch: async () =>
          new Response(stream, { status: 200, headers: { "content-type": "text/html" } }),
        dohQuery: publicDoh,
        maxBytes: 2048,
      })
    ).rejects.toMatchObject({ code: "payload_too_large" });
  });

  it("maps timeout/abort to upstream_timeout", async () => {
    const mock: typeof fetch = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    await expect(
      fetchUrl("https://example.com/", { httpFetch: mock, dohQuery: publicDoh })
    ).rejects.toMatchObject({ code: "upstream_timeout" });
  });

  it("retries once on upstream_error", async () => {
    let calls = 0;
    const mock: typeof fetch = async () => {
      calls++;
      return htmlRes("", 500);
    };
    await expect(
      fetchUrl("https://example.com/", { httpFetch: mock, dohQuery: publicDoh })
    ).rejects.toMatchObject({ code: "upstream_error" });
    expect(calls).toBe(2);
  });

  it("succeeds on retry after a transient failure", async () => {
    let calls = 0;
    const mock: typeof fetch = async () => {
      calls++;
      if (calls === 1) return htmlRes("", 500);
      return htmlRes("<html><body>ok</body></html>", 200);
    };
    const res = await fetchUrl("https://example.com/", {
      httpFetch: mock,
      dohQuery: publicDoh,
    });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("does not retry on waf_blocked", async () => {
    let calls = 0;
    const mock: typeof fetch = async () => {
      calls++;
      return htmlRes("", 403);
    };
    await expect(
      fetchUrl("https://example.com/", { httpFetch: mock, dohQuery: publicDoh })
    ).rejects.toBeInstanceOf(FetchError);
    expect(calls).toBe(1);
  });
});
