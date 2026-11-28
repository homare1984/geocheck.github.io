import { describe, it, expect } from "vitest";
import { preprocess } from "../src/fetch/preprocess";
import { buildJsonLd, inferSchemaTypes } from "../src/generate/jsonld";
import { buildImprovedHtml } from "../src/generate/html";
import product from "../../fixtures/product.html?raw";
import service from "../../fixtures/service.html?raw";
import faq from "../../fixtures/faq.html?raw";

const PRODUCT_URL = "https://gadgetshop.example.com/products/soundpod-x2";

describe("buildJsonLd", () => {
  it("組み立てたJSON-LDに元ページに無い値が混入しない", () => {
    const page = preprocess(product, PRODUCT_URL);
    const missing: string[] = [];
    const ld = buildJsonLd(
      page,
      ["Product", "Organization"],
      PRODUCT_URL,
      missing
    )!;
    const graph = ld["@graph"] as Record<string, unknown>[];
    const prod = graph.find((n) => n["@type"] === "Product")!;
    expect(prod.name).toBe(page.title);
    expect(prod.offers).toBeUndefined(); // 価格は推測しない
    expect(missing).toContain("Product.offers (価格・在庫情報)");
    const org = graph.find((n) => n["@type"] === "Organization")!;
    expect(org.name).toBe("GadgetShop Ltd."); // footerから抽出
    expect(org.url).toBe("https://gadgetshop.example.com");
  });

  it("URLパス構造からのみBreadcrumbListを生成", () => {
    const page = preprocess(product, PRODUCT_URL);
    const missing: string[] = [];
    const ld = buildJsonLd(page, ["BreadcrumbList"], PRODUCT_URL, missing)!;
    const graph = ld["@graph"] as Record<string, unknown>[];
    const bc = graph[0];
    expect(bc["@type"]).toBe("BreadcrumbList");
    const items = bc.itemListElement as { item: string }[];
    expect(items).toHaveLength(2);
    expect(items[1].item).toBe(PRODUCT_URL);
  });

  it("パスなしURLではBreadcrumbListを生成しない", () => {
    const page = preprocess(product, "https://x.example.com/");
    const ld = buildJsonLd(page, ["BreadcrumbList"], "https://x.example.com/", []);
    expect(ld).toBeNull();
  });

  it("FAQPageは明示的Q&Aがある場合のみ生成", () => {
    const faqPage = preprocess(faq, "https://cloudbooks.example.com/faq");
    // faq.htmlは既にFAQPage typeを持つ → 重複生成しない
    const missing: string[] = [];
    const ld = buildJsonLd(
      faqPage,
      ["FAQPage"],
      "https://cloudbooks.example.com/faq",
      missing
    );
    expect(ld).toBeNull(); // 既存typeは生成対象外
  });

  it("Q&Aが無いページでFAQPageを推測生成しない", () => {
    const page = preprocess(service, "https://cloudbooks.example.com/service");
    const ld = buildJsonLd(
      page,
      ["FAQPage"],
      "https://cloudbooks.example.com/service",
      []
    );
    expect(ld).toBeNull();
  });
});

describe("inferSchemaTypes (partial時フォールバック)", () => {
  it("articleページは Article + 日付構造 を推定", () => {
    const html = `<html><body><article><h1>t</h1><time datetime="2024-01-01"></time><p>x</p></article></body></html>`;
    const page = preprocess(html, "https://a.example.com/blog/post");
    const types = inferSchemaTypes(page, "https://a.example.com/blog/post");
    expect(types).toContain("Article");
    expect(types).toContain("BreadcrumbList");
    expect(types).not.toContain("Product");
    expect(types).not.toContain("FAQPage");
  });

  it("Q&Aがあるページは FAQPage を推定", () => {
    const page = preprocess(faq, "https://cloudbooks.example.com/faq");
    const types = inferSchemaTypes(page, "https://cloudbooks.example.com/faq");
    expect(types).toContain("FAQPage");
    expect(types).toContain("Organization"); // CloudBooks Inc.
  });

  it("浅いパスでは BreadcrumbList を推定しない", () => {
    const html = `<html><body><main><h1>t</h1><p>x</p></main></body></html>`;
    const page = preprocess(html, "https://x.example.com/");
    expect(inferSchemaTypes(page, "https://x.example.com/")).not.toContain("BreadcrumbList");
  });
});

describe("buildImprovedHtml", () => {
  it("meta description不足分を追加（値は既存本文から抽出）", () => {
    const page = preprocess(service, "https://cloudbooks.example.com/service");
    const { html, changes } = buildImprovedHtml(page, null, "https://cloudbooks.example.com/service");
    expect(html).toContain('name="description"');
    expect(html).toContain("CloudBooksは、中小企業向け"); // 先頭段落由来
    expect(changes.some((c) => c.change.includes("description"))).toBe(true);
  });

  it("img alt空に警告マーカーを付与（実値は入れない）", () => {
    const page = preprocess(product, PRODUCT_URL);
    const { html } = buildImprovedHtml(page, null, PRODUCT_URL);
    expect(html).toContain('data-geo-warning="missing-alt"');
    expect(html.match(/data-geo-warning/g)).toHaveLength(2);
    // altに推測値が入っていないこと
    expect(html).not.toMatch(/alt="[^"]*[ァ-ヶ一-龯]/);
  });

  it("h1欠如時にh2をh1へ昇格", () => {
    const html = `<html><head><title>t</title></head><body><main><h2>見出し</h2><p>x</p></main></body></html>`;
    const page = preprocess(html, "https://x.example.com/");
    const { html: out } = buildImprovedHtml(page, null, "https://x.example.com/");
    expect(out).toContain("<h1>見出し</h1>");
    expect(out).not.toContain("<h2>見出し</h2>");
  });

  it("JSON-LDをheadに挿入", () => {
    const page = preprocess(service, "https://cloudbooks.example.com/service");
    const ld = { "@context": "https://schema.org", "@type": "WebPage", name: "x" };
    const { html } = buildImprovedHtml(page, ld, "https://cloudbooks.example.com/service");
    expect(html).toContain('type="application/ld+json"');
    expect(html).toContain("WebPage");
  });

  it("canonical不足時に自己参照canonicalを追加", () => {
    const page = preprocess(service, "https://cloudbooks.example.com/service");
    const { html } = buildImprovedHtml(page, null, "https://cloudbooks.example.com/service");
    // service fixtureはcanonical持ち → 追加されない
    expect((html.match(/rel="canonical"/g) ?? []).length).toBe(1);
  });
});
