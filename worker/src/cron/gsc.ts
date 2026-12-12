// GSC週次レポート（週次cron）: サービスアカウントJWT → Search Console API
// で直近7日のクエリ/ページ別クリック・表示回数を取得し、前週比と共に
// Resend API でメール送信。結果JSONは KV (gsc:latest) にも保存。

import type { Env } from "../analyze";
import { jstDate } from "../ratelimit";
import { writeEvent } from "../analytics";

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

function b64url(data: ArrayBuffer | Uint8Array | string): string {
  const bytes =
    typeof data === "string"
      ? new TextEncoder().encode(data)
      : data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : data;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToBytes(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----[^-]+-----|\s/g, "");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/** サービスアカウントでOAuthアクセストークン取得（RS256 JWT） */
async function getAccessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/webmasters.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToBytes(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(`${header}.${payload}`)
  );
  const jwt = `${header}.${payload}.${b64url(sig)}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`token ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

interface GscRow {
  keys?: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

async function queryGsc(
  token: string,
  siteUrl: string,
  body: object
): Promise<{ rows?: GscRow[] }> {
  const res = await fetch(
    `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (!res.ok) throw new Error(`gsc ${res.status}: ${await res.text()}`);
  return res.json();
}

function isoDaysAgo(n: number): string {
  return new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
}

function rowsHtml(title: string, rows: GscRow[] | undefined): string {
  const items = (rows ?? [])
    .map(
      (r) =>
        `<tr><td>${(r.keys?.[0] ?? "").replace(/</g, "&lt;")}</td>` +
        `<td style="text-align:right">${r.clicks}</td>` +
        `<td style="text-align:right">${r.impressions}</td>` +
        `<td style="text-align:right">${(r.ctr * 100).toFixed(1)}%</td>` +
        `<td style="text-align:right">${r.position.toFixed(1)}</td></tr>`
    )
    .join("");
  return `<h3>${title}</h3><table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:13px">` +
    `<tr><th>クエリ/ページ</th><th>クリック</th><th>表示</th><th>CTR</th><th>順位</th></tr>${items}</table>`;
}

export async function runGscReport(env: Env): Promise<void> {
  if (!env.GCP_SA_JSON || !env.RESEND_API_KEY || !env.RESEND_TO) {
    console.error("gsc-report: missing secrets (GCP_SA_JSON/RESEND_API_KEY/RESEND_TO)");
    return;
  }
  const sa = JSON.parse(env.GCP_SA_JSON) as ServiceAccount;
  const siteUrl = env.GSC_SITE_URL ?? "https://geocheck.tech/";
  const token = await getAccessToken(sa);

  // GSCのデータは2-3日遅延 → 直近7日 = 10日前〜3日前、前週 = 17日前〜10日前
  const [cur, prev, queries, pages] = await Promise.all([
    queryGsc(token, siteUrl, {
      startDate: isoDaysAgo(10),
      endDate: isoDaysAgo(3),
      dimensions: [],
    }),
    queryGsc(token, siteUrl, {
      startDate: isoDaysAgo(17),
      endDate: isoDaysAgo(10),
      dimensions: [],
    }),
    queryGsc(token, siteUrl, {
      startDate: isoDaysAgo(10),
      endDate: isoDaysAgo(3),
      dimensions: ["query"],
      rowLimit: 15,
    }),
    queryGsc(token, siteUrl, {
      startDate: isoDaysAgo(10),
      endDate: isoDaysAgo(3),
      dimensions: ["page"],
      rowLimit: 15,
    }),
  ]);

  const c = cur.rows?.[0];
  const p = prev.rows?.[0];
  const delta = (a?: number, b?: number) =>
    a !== undefined && b !== undefined && b > 0
      ? `${((((a - b) / b) * 100)).toFixed(0)}%`
      : "—";

  const summaryHtml =
    `<h2>GEOcheck GSC週次レポート (${isoDaysAgo(10)}〜${isoDaysAgo(3)})</h2>` +
    `<p>クリック: <b>${c?.clicks ?? 0}</b>（前週比 ${delta(c?.clicks, p?.clicks)}） / ` +
    `表示: <b>${c?.impressions ?? 0}</b>（前週比 ${delta(c?.impressions, p?.impressions)}） / ` +
    `CTR: <b>${(((c?.ctr ?? 0) * 100)).toFixed(1)}%</b> / ` +
    `平均順位: <b>${(c?.position ?? 0).toFixed(1)}</b></p>`;

  const html =
    summaryHtml +
    rowsHtml("トップクエリ", queries.rows) +
    rowsHtml("トップページ", pages.rows) +
    `<p style="color:#888;font-size:12px">geocheck.tech — geo-analyzer weekly report</p>`;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: "GEOcheck Report <onboarding@resend.dev>",
      to: [env.RESEND_TO],
      subject: `[GEOcheck] GSC週次レポート ${jstDate()}`,
      html,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`resend ${res.status}: ${await res.text()}`);

  await env.CACHE.put(
    "gsc:latest",
    JSON.stringify({
      date: jstDate(),
      current: c ?? null,
      previous: p ?? null,
      topQueries: queries.rows ?? [],
      topPages: pages.rows ?? [],
    })
  );
  writeEvent(env, "gsc_report", String(c?.clicks ?? 0));
}
