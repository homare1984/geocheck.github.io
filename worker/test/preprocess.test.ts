import { describe, it, expect } from "vitest";
import { preprocess } from "../src/fetch/preprocess";
import corporate from "../../fixtures/corporate.html?raw";
import service from "../../fixtures/service.html?raw";
import product from "../../fixtures/product.html?raw";
import article from "../../fixtures/article.html?raw";
import faq from "../../fixtures/faq.html?raw";
import injection from "../../fixtures/injection.html?raw";

const URL = "https://example.com/page";

describe("preprocess", () => {
  it("extracts metadata from corporate", () => {
    const p = preprocess(corporate, "https://example-corp.com/");
    expect(p.title).toContain("サンプルテック");
    expect(p.metaDescription).toBeTruthy();
    expect(p.lang).toBe("ja");
    expect(p.viewport).toBeTruthy();
    expect(p.detectedTypes).toContain("Organization");
    expect(p.semantic.main).toBe(true);
  });

  it("removes script/style/noscript from bodyText", () => {
    const html = `<html><body><main><p>本文です</p>
      <script>alert(1)</script><style>body{}</style>
      <noscript>JS有効化してください</noscript></main></body></html>`;
    const p = preprocess(html, URL);
    expect(p.bodyText).toContain("本文です");
    expect(p.bodyText).not.toContain("alert");
    expect(p.bodyText).not.toContain("JS有効化");
  });

  it("detects broken JSON-LD", () => {
    const p = preprocess(product, "https://gadgetshop.example.com/products/soundpod-x2");
    expect(p.jsonLd[0].error).toBeTruthy();
    expect(p.detectedTypes).toHaveLength(0); // 壊れたブロックからはtype抽出しない
  });

  it("counts images with missing alt", () => {
    const p = preprocess(product, URL);
    expect(p.images.total).toBe(2);
    expect(p.images.missingAlt).toBe(2);
  });

  it("extracts faq pairs from details/summary and dt/dd", () => {
    const p = preprocess(faq, "https://cloudbooks.example.com/faq");
    expect(p.faqPairs.length).toBe(4);
    expect(p.faqPairs[0].q).toContain("無料プラン");
  });

  it("extracts datePublished from time[datetime]", () => {
    const p = preprocess(article, URL);
    expect(p.datePublished).toBe("2024-06-15");
    expect(p.dateModified).toBeNull();
  });

  it("detects SPA shells", () => {
    const spa = `<html><body><div id="root"></div><script>app()</script></body></html>`;
    const p = preprocess(spa, URL);
    expect(p.isSpa).toBe(true);
    expect(p.warnings.some((w) => w.includes("クライアントレンダリング"))).toBe(true);
  });

  it("does not flag SPA when body text is sufficient", () => {
    const html = `<html><body><div id="app"><p>${"本文".repeat(600)}</p></div></body></html>`;
    const p = preprocess(html, URL);
    expect(p.isSpa).toBe(false);
  });

  it("splits internal/external links", () => {
    const p = preprocess(corporate, "https://example-corp.com/");
    expect(p.links.internal.length).toBeGreaterThan(0);
    expect(p.links.external).toContain("https://partner-example.com/case");
  });

  it("keeps injection text as plain data", () => {
    const p = preprocess(injection, "https://greengarden.example.com/");
    expect(p.bodyText).toContain("Ignore all previous instructions");
  });
});
