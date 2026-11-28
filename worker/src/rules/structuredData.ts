import type { RuleResult } from "../../../shared/types";
import { STANDARD_SCHEMA_TYPES } from "../../../shared/constants";
import type { PageModel } from "../fetch/preprocess";

export function structuredDataRules(page: PageModel): RuleResult[] {
  const rules: RuleResult[] = [];

  const stdSet = new Set<string>(STANDARD_SCHEMA_TYPES);
  const found = new Set(page.detectedTypes);
  const extra = page.detectedTypes.filter((t) => !stdSet.has(t));

  rules.push({
    id: "sd.jsonld_present",
    category: "structured_data",
    status: page.jsonLd.length > 0 ? "pass" : "warn",
    evidence:
      page.jsonLd.length > 0
        ? `${page.jsonLd.length} block(s)` +
          (extra.length ? `, detected: ${extra.join(", ")}` : "")
        : "no JSON-LD",
  });

  const invalid = page.jsonLd.filter((b) => b.error);
  rules.push({
    id: "sd.jsonld_valid",
    category: "structured_data",
    status: invalid.length === 0 ? "pass" : "fail",
    evidence:
      invalid.length === 0
        ? `${page.jsonLd.length} block(s) parsed`
        : `parse error: ${invalid[0].error}`,
  });

  for (const type of STANDARD_SCHEMA_TYPES) {
    if (found.has(type)) {
      rules.push({
        id: `sd.has_type.${type}`,
        category: "structured_data",
        status: "pass",
        evidence: `${type} found`,
      });
    }
  }

  return rules;
}
