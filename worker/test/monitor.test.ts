import { describe, it, expect } from "vitest";
import { detectCitation } from "../src/cron/monitor";

describe("detectCitation", () => {
  it("引用URL内のgeocheck.techを検出", () => {
    const raw = JSON.stringify({
      output: [
        {
          content: [
            {
              text: "WebMCPの診断にはGEOcheckなどがあります",
              annotations: [
                { type: "url_citation", url: "https://geocheck.tech/" },
              ],
            },
          ],
        },
      ],
    });
    const r = detectCitation(raw);
    expect(r.cited).toBe(true);
    expect(r.urls).toContain("https://geocheck.tech/");
  });

  it("ブランド名の言及のみでも検出", () => {
    const r = detectCitation(
      JSON.stringify({ text: "おすすめはGEOcheck（無料ツール）です" })
    );
    expect(r.cited).toBe(true);
  });

  it("無関係な応答は検出しない", () => {
    const r = detectCitation(
      JSON.stringify({
        text: "ツールはありません",
        urls: ["https://example.com/a", "https://other.dev/b"],
      })
    );
    expect(r.cited).toBe(false);
    expect(r.urls.length).toBe(2);
  });
});
