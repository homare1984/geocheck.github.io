import type { Category, RuleResult } from "../../../shared/types";
import type { PageModel } from "../fetch/preprocess";
import { technicalRules } from "./technical";
import { structuredDataRules } from "./structuredData";
import { entityRules } from "./entity";
import { webmcpRules } from "./webmcp";

export function runRuleEngine(page: PageModel, finalUrl: string): RuleResult[] {
  return [
    ...webmcpRules(page),
    ...technicalRules(page, finalUrl),
    ...structuredDataRules(page),
    ...entityRules(page),
  ];
}

export interface CategorySummary {
  category: Category;
  pass: number;
  warn: number;
  fail: number;
}

export function summarizeRules(rules: RuleResult[]): CategorySummary[] {
  const map = new Map<Category, CategorySummary>();
  for (const r of rules) {
    const s = map.get(r.category) ?? {
      category: r.category,
      pass: 0,
      warn: 0,
      fail: 0,
    };
    s[r.status]++;
    map.set(r.category, s);
  }
  return [...map.values()];
}
