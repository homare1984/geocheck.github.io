import type { RuleResult } from "../../../shared/types";
import type { PageModel } from "../fetch/preprocess";

export function entityRules(page: PageModel): RuleResult[] {
  const rules: RuleResult[] = [];

  rules.push({
    id: "entity.organization_defined",
    category: "entity",
    status: page.orgTextFound ? "pass" : "warn",
    evidence: page.orgTextFound
      ? "organization info detected"
      : "no organization name or Organization schema",
  });

  rules.push({
    id: "entity.author_defined",
    category: "entity",
    status: page.authorText ? "pass" : "warn",
    evidence: page.authorText ?? "no author info",
  });

  rules.push({
    id: "trust.date_published",
    category: "trust",
    status: page.datePublished ? "pass" : "warn",
    evidence: page.datePublished ?? "not found",
  });

  rules.push({
    id: "trust.date_modified",
    category: "trust",
    status: page.dateModified ? "pass" : "warn",
    evidence: page.dateModified ?? "not found",
  });

  rules.push({
    id: "trust.external_links",
    category: "trust",
    status: page.links.external.length >= 1 ? "pass" : "warn",
    evidence: `${page.links.external.length} external link(s)`,
  });

  return rules;
}
