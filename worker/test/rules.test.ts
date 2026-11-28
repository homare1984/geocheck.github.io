import { describe, it, expect } from "vitest";
import { preprocess } from "../src/fetch/preprocess";
import { runRuleEngine } from "../src/rules";
import corporate from "../../fixtures/corporate.html?raw";
import service from "../../fixtures/service.html?raw";
import product from "../../fixtures/product.html?raw";
import article from "../../fixtures/article.html?raw";
import faq from "../../fixtures/faq.html?raw";

function rulesFor(html: string, url: string) {
  const page = preprocess(html, url);
  const rules = runRuleEngine(page, url);
  return Object.fromEntries(rules.map((r) => [r.id, r.status]));
}

describe("Rule Engine", () => {
  it("corporate: mostly pass", () => {
    const r = rulesFor(corporate, "https://example-corp.com/");
    expect(r["technical.http_status"]).toBe("pass");
    expect(r["technical.title"]).toBe("pass");
    expect(r["technical.meta_description"]).toBe("pass");
    expect(r["technical.canonical"]).toBe("pass");
    expect(r["technical.robots_meta"]).toBe("pass");
    expect(r["technical.heading_hierarchy"]).toBe("pass");
    expect(r["technical.semantic_html"]).toBe("pass");
    expect(r["technical.lang"]).toBe("pass");
    expect(r["technical.viewport"]).toBe("pass");
    expect(r["sd.jsonld_present"]).toBe("pass");
    expect(r["sd.jsonld_valid"]).toBe("pass");
    expect(r["sd.has_type.Organization"]).toBe("pass");
    expect(r["entity.organization_defined"]).toBe("pass");
    expect(r["trust.external_links"]).toBe("pass");
  });

  it("service: meta description fail, h1 warn", () => {
    const r = rulesFor(service, "https://cloudbooks.example.com/service");
    expect(r["technical.meta_description"]).toBe("fail");
    expect(r["technical.heading_hierarchy"]).toBe("warn"); // h1=2
    expect(r["technical.title"]).toBe("warn"); // 29文字 < 30
    expect(r["sd.jsonld_present"]).toBe("warn"); // JSON-LDなし
  });

  it("product: broken JSON-LD fail", () => {
    const r = rulesFor(product, "https://gadgetshop.example.com/products/soundpod-x2");
    expect(r["sd.jsonld_valid"]).toBe("fail");
    expect(r["sd.jsonld_present"]).toBe("pass"); // ブロック自体は存在
    expect(r["sd.has_type.Product"]).toBeUndefined();
  });

  it("article: author/dateModified warn, published pass", () => {
    const r = rulesFor(article, "https://techblog.example.com/articles/what-is-geo");
    expect(r["entity.author_defined"]).toBe("warn");
    expect(r["trust.date_modified"]).toBe("warn");
    expect(r["trust.date_published"]).toBe("pass");
    expect(r["trust.external_links"]).toBe("pass"); // arxivリンク
  });

  it("faq: FAQPage detected", () => {
    const r = rulesFor(faq, "https://cloudbooks.example.com/faq");
    expect(r["sd.has_type.FAQPage"]).toBe("pass");
    expect(r["technical.heading_hierarchy"]).toBe("pass");
  });

  it("noindex → robots_meta fail", () => {
    const html = `<html><head><meta name="robots" content="noindex,nofollow"><title>t</title></head><body><h1>x</h1></body></html>`;
    const r = rulesFor(html, "https://x.example.com/");
    expect(r["technical.robots_meta"]).toBe("fail");
  });
});
