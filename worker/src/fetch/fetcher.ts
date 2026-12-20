// SSRFガード付きURL取得（§15.1, §16）
// - ホスト名静的検証 + DoH事前解決（各リダイレクトホップで実施）
// - redirect: manual, 最大3回
// - ストリーム読み込み中に2MB強制打ち切り（Content-Lengthは信用しない）
// - timeout 10s, text/html系のみ, 取得失敗時リトライしない

import {
  FETCH_TIMEOUT_MS,
  MAX_FETCH_BYTES,
  MAX_REDIRECTS,
} from "../../../shared/constants";
import { FetchError, normalizeUrl } from "../url";
import {
  checkHostname,
  resolveAndCheck,
  realDohQuery,
  type DohQuery,
} from "../security/ssrf";

export interface FetchResult {
  finalUrl: string;
  status: number;
  html: string;
  redirects: string[];
}

export interface FetcherDeps {
  httpFetch?: typeof fetch;
  dohQuery?: DohQuery;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
}

// ブラウザ相当のヘッダで取得する（GEOcheckは「ユーザーに見えるページ」を解析するツールのため）
// 露骨なbot UAはWAF/CDNのボット判定で弾かれ診断失敗の主因になる。
// ツール名はGEOcheck/1.0として末尾に残す（"bot"文字列を含めると弾かれるWAFが多い）
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 GEOcheck/1.0 (+https://geocheck.tech)";
const FETCH_HEADERS = {
  "user-agent": USER_AGENT,
  accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "accept-language": "ja,en-US;q=0.9,en;q=0.8",
  "accept-encoding": "gzip, deflate, br",
  "upgrade-insecure-requests": "1",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
};

export async function fetchUrl(
  rawUrl: string,
  deps: FetcherDeps = {}
): Promise<FetchResult> {
  // workerdではfetchのthis参照が外れるとillegal invocationになるためbindする
  const httpFetch = (deps.httpFetch ?? fetch).bind(globalThis);
  const dohQuery = deps.dohQuery ?? realDohQuery;
  const timeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_FETCH_BYTES;
  const maxRedirects = deps.maxRedirects ?? MAX_REDIRECTS;
  const ua = deps.userAgent ?? USER_AGENT;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new FetchError("invalid_url", `cannot parse URL: ${rawUrl}`);
  }

  // 一時的なネットワークエラー・タイムアウトは1回だけリトライ
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchWithRedirects(parsed, {
        httpFetch,
        dohQuery,
        timeoutMs,
        maxBytes,
        maxRedirects,
        ua,
      });
    } catch (e) {
      const retriable =
        e instanceof FetchError &&
        (e.code === "upstream_error" || e.code === "upstream_timeout");
      if (!retriable || attempt >= 1) throw e;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}

async function fetchWithRedirects(
  startUrl: URL,
  opts: {
    httpFetch: typeof fetch;
    dohQuery: DohQuery;
    timeoutMs: number;
    maxBytes: number;
    maxRedirects: number;
    ua: string;
  }
): Promise<FetchResult> {
  const { httpFetch, dohQuery, timeoutMs, maxBytes, maxRedirects, ua } = opts;
  let current = startUrl;
  const redirects: string[] = [];

  for (let hop = 0; ; hop++) {
    const check = checkHostname(current);
    if (!check.ok) {
      throw new FetchError("blocked_target", check.reason ?? "blocked");
    }
    const dnsCheck = await resolveAndCheck(current.hostname, dohQuery);
    if (!dnsCheck.ok) {
      throw new FetchError("blocked_target", dnsCheck.reason ?? "blocked");
    }

    let res: Response;
    try {
      res = await httpFetch(current.toString(), {
        redirect: "manual",
        headers: { ...FETCH_HEADERS, "user-agent": ua },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const isTimeout = /timeout|timed? ?out|abort/i.test(msg);
      throw new FetchError(
        isTimeout ? "upstream_timeout" : "upstream_error",
        `fetch failed: ${msg}`
      );
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel();
      if (!location) {
        throw new FetchError(
          "upstream_error",
          `redirect ${res.status} without Location`
        );
      }
      if (hop >= maxRedirects) {
        throw new FetchError(
          "upstream_error",
          `too many redirects (>${maxRedirects})`
        );
      }
      redirects.push(current.toString());
      try {
        current = new URL(location, current);
      } catch {
        throw new FetchError(
          "upstream_error",
          `invalid redirect location: ${location}`
        );
      }
      continue;
    }

    if (res.status !== 200) {
      const cfMitigated = res.headers.get("cf-mitigated");
      await res.body?.cancel();
      // 403/503 はWAF・ボット対策による拒否が典型（cf-mitigatedは確定証拠）
      if (res.status === 403 || res.status === 503 || cfMitigated) {
        throw new FetchError(
          "waf_blocked",
          `upstream rejected with status ${res.status}${cfMitigated ? ` (cf-mitigated: ${cfMitigated})` : ""}`
        );
      }
      throw new FetchError(
        "upstream_error",
        `upstream returned status ${res.status}`
      );
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (
      !/text\/html|application\/xhtml\+xml/i.test(contentType)
    ) {
      await res.body?.cancel();
      throw new FetchError(
        "unsupported_content_type",
        `content-type: ${contentType}`
      );
    }

    const html = await readBodyWithLimit(res, maxBytes);
    // 200でもCloudflareチャレンジページが返ることがある（JSチャレンジ）
    const head = html.slice(0, 20_000);
    if (
      /<title>\s*just a moment/i.test(head) ||
      /challenge-platform|_cf_chl|cf-browser-verification/i.test(head)
    ) {
      throw new FetchError(
        "waf_blocked",
        "upstream served a Cloudflare challenge page"
      );
    }
    return {
      finalUrl: current.toString(),
      status: 200,
      html,
      redirects,
    };
  }
}

async function readBodyWithLimit(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new FetchError(
          "payload_too_large",
          `body exceeds ${maxBytes} bytes`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export { normalizeUrl };
