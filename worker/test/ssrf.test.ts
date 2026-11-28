import { describe, it, expect } from "vitest";
import {
  parseIPv4,
  isLiteralIPv4,
  isPrivateIPv4,
  isPrivateIPv6,
  checkHostname,
  resolveAndCheck,
  type DohQuery,
} from "../src/security/ssrf";

describe("parseIPv4 (inet_aton forms)", () => {
  it("parses dotted decimal", () => {
    expect(parseIPv4("127.0.0.1")).toBe(0x7f000001);
    expect(parseIPv4("93.184.216.34")).toBe(0x5db8d822);
  });
  it("parses decimal integer form", () => {
    expect(parseIPv4("2130706433")).toBe(0x7f000001);
  });
  it("parses short forms", () => {
    expect(parseIPv4("127.1")).toBe(0x7f000001);
    expect(parseIPv4("10.0.1")).toBe(0x0a000001);
  });
  it("parses hex and octal forms", () => {
    expect(parseIPv4("0x7f.0x0.0x0.0x1")).toBe(0x7f000001);
    expect(parseIPv4("0177.0.0.1")).toBe(0x7f000001);
  });
  it("rejects non-IP strings", () => {
    expect(parseIPv4("example.com")).toBeNull();
    expect(parseIPv4("999.0.0.1")).toBeNull();
    expect(parseIPv4("1.2.3.4.5")).toBeNull();
  });
});

describe("isPrivateIPv4", () => {
  const priv = ["127.0.0.1", "10.0.0.1", "172.16.5.5", "192.168.1.1", "169.254.169.254", "0.0.0.0"];
  const pub = ["93.184.216.34", "8.8.8.8", "1.1.1.1"];
  it("detects private ranges", () => {
    for (const ip of priv) expect(isPrivateIPv4(parseIPv4(ip)!)).toBe(true);
  });
  it("allows public ranges", () => {
    for (const ip of pub) expect(isPrivateIPv4(parseIPv4(ip)!)).toBe(false);
  });
});

describe("isPrivateIPv6", () => {
  it("detects private/loopback/link-local", () => {
    expect(isPrivateIPv6("::1")).toBe(true);
    expect(isPrivateIPv6("::")).toBe(true);
    expect(isPrivateIPv6("fd00::1")).toBe(true);
    expect(isPrivateIPv6("fc00::1")).toBe(true);
    expect(isPrivateIPv6("fe80::1")).toBe(true);
    expect(isPrivateIPv6("::ffff:10.0.0.1")).toBe(true);
    expect(isPrivateIPv6("::ffff:127.0.0.1")).toBe(true);
  });
  it("allows public", () => {
    expect(isPrivateIPv6("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateIPv6("::ffff:8.8.8.8")).toBe(false);
  });
});

describe("checkHostname", () => {
  const blocked = [
    "http://localhost/",
    "http://foo.localhost/",
    "http://internal.local/",
    "http://metadata.google.internal/",
    "http://10.0.0.1/",
    "http://2130706433/", // decimal IP
    "http://0x7f000001/", // hex IP
    "http://127.1/", // short IP
    "http://[::1]/",
    "ftp://example.com/",
    "file:///etc/passwd",
  ];
  for (const u of blocked) {
    it(`rejects ${u}`, () => {
      expect(checkHostname(new URL(u)).ok).toBe(false);
    });
  }
  it("allows normal https", () => {
    expect(checkHostname(new URL("https://example.com/path")).ok).toBe(true);
  });
});

describe("resolveAndCheck", () => {
  const doh = (a: string[], aaaa: string[] = []): DohQuery => async (_n, t) =>
    (t === "A" ? a : aaaa).map((data) => ({ type: t === "A" ? 1 : 28, data }));

  it("rejects private A record", async () => {
    const r = await resolveAndCheck("internal.example.com", doh(["10.0.0.1"]));
    expect(r.ok).toBe(false);
  });
  it("rejects metadata IP", async () => {
    const r = await resolveAndCheck("x.example.com", doh(["169.254.169.254"]));
    expect(r.ok).toBe(false);
  });
  it("rejects private AAAA record", async () => {
    const r = await resolveAndCheck("x.example.com", doh([], ["fd00::1"]));
    expect(r.ok).toBe(false);
  });
  it("allows public records", async () => {
    const r = await resolveAndCheck(
      "example.com",
      doh(["93.184.216.34"], ["2606:2800:220::1"])
    );
    expect(r.ok).toBe(true);
  });
});
