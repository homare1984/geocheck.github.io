// SSRF対策: ホスト名検証 + DoH事前解決 + プライベートIP判定
//
// 残存リスク（仕様 §15.1）: DoHで検査したIPとfetchが実際に解決するIPは
// 一致が保証されないため、DNSリバインディングは原理的に防げない。
// MVPではこのリスクを許容する（Workersではfetch先IPのピン留めが不可能）。

export interface DohAnswer {
  type: number; // 1=A, 28=AAAA, 5=CNAME, etc.
  data: string;
}

export type DohQuery = (name: string, type: "A" | "AAAA") => Promise<DohAnswer[]>;

const BLOCKED_HOSTNAME_PATTERNS = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^metadata$/i,
  /^metadata\.google\.internal$/i,
];

/** inet_aton 準拠のIPv4パーサ（10進/8進/16進/省略形をすべて処理）。失敗時null */
export function parseIPv4(input: string): number | null {
  const parts = input.split(".");
  if (parts.length === 0 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (p === "") return null;
    let n: number;
    if (/^0x[0-9a-f]+$/i.test(p)) {
      n = parseInt(p, 16);
    } else if (/^0[0-7]+$/.test(p) && p.length > 1) {
      n = parseInt(p, 8);
    } else if (/^[0-9]+$/.test(p)) {
      n = parseInt(p, 10);
    } else {
      return null;
    }
    if (n > 0xffffffff) return null;
    nums.push(n);
  }
  // inet_aton: 最後のパートが残りの全バイトを占める
  // 1パート→32bit, 2パート→a(8bit)+b(24bit), 3パート→a.b(8bit)+c(16bit)
  const last = nums[nums.length - 1];
  const head = nums.slice(0, -1);
  if (head.some((n) => n > 0xff)) return null;
  const lastBits = (4 - head.length) * 8;
  if (last >= 2 ** lastBits) return null;
  let ip = 0;
  for (const n of head) ip = ip * 256 + n;
  ip = ip * 2 ** lastBits + last;
  return ip >>> 0;
}

export function isLiteralIPv4(host: string): boolean {
  return parseIPv4(host) !== null;
}

/** hostがIPv6リテラルか（URLパーサは [::1] の括弧を外す場合がある） */
export function isLiteralIPv6(host: string): boolean {
  return host.includes(":") || host.startsWith("[");
}

function inRange(ip: number, base: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ip & mask) === (base & mask);
}

const IPV4_BASE = (a: number, b: number, c: number, d: number) =>
  (((a * 256 + b) * 256 + c) * 256 + d) >>> 0;

export function isPrivateIPv4(ip: number): boolean {
  const ranges: [number, number][] = [
    [IPV4_BASE(0, 0, 0, 0), 8], // 0.0.0.0/8
    [IPV4_BASE(10, 0, 0, 0), 8],
    [IPV4_BASE(100, 64, 0, 0), 10], // CGNAT
    [IPV4_BASE(127, 0, 0, 0), 8],
    [IPV4_BASE(169, 254, 0, 0), 16], // link-local / metadata
    [IPV4_BASE(172, 16, 0, 0), 12],
    [IPV4_BASE(192, 168, 0, 0), 16],
    [IPV4_BASE(198, 18, 0, 0), 15], // benchmark
    [IPV4_BASE(224, 0, 0, 0), 4], // multicast
    [IPV4_BASE(240, 0, 0, 0), 4], // reserved
  ];
  return ranges.some(([base, prefix]) => inRange(ip, base, prefix));
}

/** IPv6アドレス文字列をパースして16byte配列に。失敗時null */
export function parseIPv6(input: string): Uint8Array | null {
  let s = input.replace(/^\[|\]$/g, "").toLowerCase();
  // IPv4-mapped (例: ::ffff:127.0.0.1)
  const v4Match = s.match(/^(.*):(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Match) {
    const v4 = parseIPv4(v4Match[2]);
    if (v4 === null) return null;
    s = `${v4Match[1]}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (g: string) =>
    g === "" ? [] : g.split(":").map((h) => {
      if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
      return parseInt(h, 16);
    });
  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (left === null || right === null) return null;
  const groups =
    halves.length === 2
      ? [...left, ...new Array(8 - left.length - right.length).fill(0), ...right]
      : left;
  if (groups.length !== 8) return null;
  const bytes = new Uint8Array(16);
  groups.forEach((g, i) => {
    bytes[i * 2] = (g as number) >> 8;
    bytes[i * 2 + 1] = (g as number) & 0xff;
  });
  return bytes;
}

export function isPrivateIPv6(addr: string): boolean {
  const bytes = parseIPv6(addr);
  if (!bytes) return true; // パース不能は拒否側に倒す
  // ::1 loopback
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return true;
  // ::  unspecified
  if (bytes.every((b) => b === 0)) return true;
  // ::ffff:a.b.c.d (IPv4-mapped) → IPv4判定に委譲
  if (
    bytes.slice(0, 10).every((b) => b === 0) &&
    bytes[10] === 0xff &&
    bytes[11] === 0xff
  ) {
    const v4 =
      ((bytes[12] << 24) | (bytes[13] << 16) | (bytes[14] << 8) | bytes[15]) >>>
      0;
    return isPrivateIPv4(v4);
  }
  // fc00::/7 (ULA): 上位7bitが 1111110x
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  // fe80::/10 (link-local)
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  // ff00::/8 (multicast)
  if (bytes[0] === 0xff) return true;
  // 64:ff9b::/96 等のNAT64経由回避もプライベート宛になり得るが、
  // 解決先がIPv6リテラルでない限り公開トランスレータ宛。MVPでは許容。
  return false;
}

export interface HostCheckResult {
  ok: boolean;
  reason?: string;
}

/** ホスト名の静的品牌チェック（スキーム・禁止ホスト・リテラルIP） */
export function checkHostname(url: URL): HostCheckResult {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: `scheme not allowed: ${url.protocol}` };
  }
  const host = url.hostname;
  if (BLOCKED_HOSTNAME_PATTERNS.some((p) => p.test(host))) {
    return { ok: false, reason: `blocked hostname: ${host}` };
  }
  if (isLiteralIPv4(host) || isLiteralIPv6(host)) {
    return { ok: false, reason: `literal IP not allowed: ${host}` };
  }
  return { ok: true };
}

/** DoHで名前解決し、全アドレスがプライベートレンジでないことを確認 */
export async function resolveAndCheck(
  host: string,
  dohQuery: DohQuery
): Promise<HostCheckResult> {
  const [aRecords, aaaaRecords] = await Promise.all([
    dohQuery(host, "A"),
    dohQuery(host, "AAAA"),
  ]);
  for (const ans of aRecords) {
    if (ans.type !== 1) continue; // CNAME等はスキップ
    const ip = parseIPv4(ans.data);
    if (ip === null || isPrivateIPv4(ip)) {
      return { ok: false, reason: `private/blocked IPv4: ${ans.data}` };
    }
  }
  for (const ans of aaaaRecords) {
    if (ans.type !== 28) continue;
    if (isPrivateIPv6(ans.data)) {
      return { ok: false, reason: `private/blocked IPv6: ${ans.data}` };
    }
  }
  return { ok: true };
}

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";

/** 実DoHクエリ（application/dns-json） */
export const realDohQuery: DohQuery = async (name, type) => {
  const res = await fetch(
    `${DOH_ENDPOINT}?name=${encodeURIComponent(name)}&type=${type}`,
    {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(5_000),
    }
  );
  if (!res.ok) throw new Error(`DoH query failed: ${res.status}`);
  const json = (await res.json()) as { Answer?: DohAnswer[] };
  return json.Answer ?? [];
};
