// JSON-LD生成（§9）: LLMはtype選定のみ。本体は抽出済みの事実から
// 決定論的に組み立てる。元ページに無い値は missingInformation に回し、
// プレースホルダは生成しない。

import type { PageModel } from "../fetch/preprocess";

function extractOrgName(page: PageModel): string | null {
  if (page.og.siteName) return page.og.siteName;
  const text = page.bodyText;
  const ja = text.match(
    /(株式会社[^\s,。、]{1,30}|[^\s,。、]{1,30}(?:株式会社|合同会社|有限会社))/
  );
  if (ja) return ja[0];
  const en = text.match(
    /([A-Z][A-Za-z0-9&.,' -]{1,60}?(?:Corporation|Corp\.?|Inc\.?|LLC|Ltd\.?|Limited|GmbH))/
  );
  if (en) return en[1].trim();
  return null;
}

function breadcrumbFromPath(finalUrl: string) {
  const u = new URL(finalUrl);
  const segments = u.pathname.split("/").filter(Boolean);
  if (segments.length < 1 || u.pathname === "/") return null;
  // パス深度が浅い/意味を持たない場合でも構造からのみ生成（推測語は入れない）
  const items = segments.map((seg, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name: decodeURIComponent(seg).replace(/[-_]/g, " "),
    item: `${u.origin}/${segments.slice(0, i + 1).join("/")}`,
  }));
  if (items.length === 0) return null;
  return { "@type": "BreadcrumbList", itemListElement: items };
}

/**
 * LLM未使用時のフォールバック用 type推定（決定論的）。
 * ページ構造上のシグナルからのみ推定し、内容の推測はしない。
 */
export function inferSchemaTypes(page: PageModel, finalUrl: string): string[] {
  const types = new Set<string>(["WebPage", "WebSite"]);
  if (page.orgTextFound) types.add("Organization");
  if (page.semantic.article || page.datePublished) types.add("Article");
  if (page.faqPairs.length > 0) types.add("FAQPage");
  if (new URL(finalUrl).pathname.split("/").filter(Boolean).length >= 2) {
    types.add("BreadcrumbList");
  }
  // Product/Service はルールベースの信頼できるシグナルが無いため推定しない
  return [...types];
}

export function buildJsonLd(
  page: PageModel,
  recommendedTypes: string[],
  finalUrl: string,
  missingInformation: string[]
): Record<string, unknown> | null {
  const graph: Record<string, unknown>[] = [];
  const existing = new Set(page.detectedTypes);
  const wanted = [...new Set(recommendedTypes)].filter(
    (t) => !existing.has(t) // 既存マークアップと重複するtypeは生成しない
  );

  const orgName = extractOrgName(page);
  const origin = new URL(finalUrl).origin;

  for (const type of wanted) {
    switch (type) {
      case "WebPage": {
        const node: Record<string, unknown> = {
          "@type": "WebPage",
          url: finalUrl,
        };
        if (page.title) node.name = page.title;
        else missingInformation.push("WebPage.name");
        if (page.metaDescription) node.description = page.metaDescription;
        if (page.lang) node.inLanguage = page.lang;
        if (page.datePublished) node.datePublished = page.datePublished;
        if (page.dateModified) node.dateModified = page.dateModified;
        graph.push(node);
        break;
      }
      case "Article": {
        const node: Record<string, unknown> = {
          "@type": "Article",
          mainEntityOfPage: finalUrl,
        };
        if (page.title) node.headline = page.title;
        else missingInformation.push("Article.headline");
        if (page.authorText) node.author = { "@type": "Person", name: page.authorText };
        else missingInformation.push("Article.author");
        if (page.datePublished) node.datePublished = page.datePublished;
        else missingInformation.push("Article.datePublished");
        if (page.dateModified) node.dateModified = page.dateModified;
        graph.push(node);
        break;
      }
      case "Organization": {
        const node: Record<string, unknown> = { "@type": "Organization" };
        if (orgName) node.name = orgName;
        else missingInformation.push("Organization.name");
        node.url = origin;
        missingInformation.push("Organization.sameAs (SNS等の公式アカウントURL)");
        graph.push(node);
        break;
      }
      case "WebSite": {
        const node: Record<string, unknown> = {
          "@type": "WebSite",
          url: origin,
        };
        const name = page.og.siteName ?? orgName ?? page.title;
        if (name) node.name = name;
        else missingInformation.push("WebSite.name");
        graph.push(node);
        break;
      }
      case "Product": {
        const node: Record<string, unknown> = { "@type": "Product" };
        if (page.title) node.name = page.title;
        else missingInformation.push("Product.name");
        if (page.metaDescription) node.description = page.metaDescription;
        if (page.og.image) node.image = page.og.image;
        missingInformation.push("Product.offers (価格・在庫情報)");
        graph.push(node);
        break;
      }
      case "Service": {
        const node: Record<string, unknown> = { "@type": "Service" };
        if (page.title) node.name = page.title;
        else missingInformation.push("Service.name");
        if (page.metaDescription) node.description = page.metaDescription;
        if (orgName) node.provider = { "@type": "Organization", name: orgName };
        else missingInformation.push("Service.provider");
        graph.push(node);
        break;
      }
      case "BreadcrumbList": {
        const b = breadcrumbFromPath(finalUrl);
        if (b) graph.push(b);
        // パス構造がない場合は推測生成しない（§9禁止事項）
        break;
      }
      case "FAQPage": {
        // 本文に明示的なQ&Aがある場合のみ生成（§9禁止事項）
        if (page.faqPairs.length > 0) {
          graph.push({
            "@type": "FAQPage",
            mainEntity: page.faqPairs.map((p) => ({
              "@type": "Question",
              name: p.q,
              acceptedAnswer: { "@type": "Answer", text: p.a },
            })),
          });
        }
        break;
      }
      default:
        // 未知のtypeは組み立てルールがないので生成しない
        missingInformation.push(`schema build rules not defined: ${type}`);
    }
  }

  if (graph.length === 0) return null;
  return { "@context": "https://schema.org", "@graph": graph };
}
