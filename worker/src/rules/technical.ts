import type { RuleResult } from "../../../shared/types";
import { RULE_THRESHOLDS } from "../../../shared/constants";
import type { PageModel } from "../fetch/preprocess";

const T = RULE_THRESHOLDS;

export function technicalRules(page: PageModel, finalUrl: string): RuleResult[] {
  const rules: RuleResult[] = [];

  // technical.http_status: パイプライン到達時点で200確定（非200はAPIエラー化）
  rules.push({
    id: "technical.http_status",
    category: "technical",
    status: "pass",
    evidence: "200 OK",
  });

  // technical.title
  const title = page.title?.trim() ?? "";
  let titleStatus: RuleResult["status"];
  if (!title) titleStatus = "fail";
  else if (title.length > T.titleWarnMax) titleStatus = "fail";
  else if (title.length >= T.titleMin && title.length <= T.titleMax)
    titleStatus = "pass";
  else titleStatus = "warn";
  rules.push({
    id: "technical.title",
    category: "technical",
    status: titleStatus,
    evidence: title ? `"${title}" (${title.length} chars)` : "missing",
  });

  // technical.meta_description
  const desc = page.metaDescription?.trim() ?? "";
  let descStatus: RuleResult["status"];
  if (!desc) descStatus = "fail";
  else if (desc.length > T.metaWarnMax) descStatus = "fail";
  else if (desc.length >= T.metaMin && desc.length <= T.metaMax)
    descStatus = "pass";
  else descStatus = "warn";
  rules.push({
    id: "technical.meta_description",
    category: "technical",
    status: descStatus,
    evidence: desc ? `${desc.length} chars` : "missing",
  });

  // technical.canonical
  let canonStatus: RuleResult["status"] = "warn";
  let canonEvidence = "missing";
  if (page.canonical) {
    try {
      const canon = new URL(page.canonical, finalUrl).toString();
      const self = new URL(finalUrl).toString();
      if (canon === self) {
        canonStatus = "pass";
        canonEvidence = `self-referencing: ${canon}`;
      } else {
        canonStatus = "warn";
        canonEvidence = `points to different URL: ${canon}`;
      }
    } catch {
      canonStatus = "warn";
      canonEvidence = `invalid canonical: ${page.canonical}`;
    }
  }
  rules.push({
    id: "technical.canonical",
    category: "technical",
    status: canonStatus,
    evidence: canonEvidence,
  });

  // technical.robots_meta
  const robots = page.robotsMeta?.toLowerCase() ?? "";
  const noindex = /\bnoindex\b/.test(robots);
  rules.push({
    id: "technical.robots_meta",
    category: "technical",
    status: noindex ? "fail" : "pass",
    evidence: robots || "not specified (indexable)",
  });

  // technical.heading_hierarchy
  const h1s = page.headings.filter((h) => h.level === 1).length;
  let headStatus: RuleResult["status"];
  let headEvidence: string;
  if (h1s === 0) {
    headStatus = "fail";
    headEvidence = "h1 missing";
  } else if (h1s > 1) {
    headStatus = "warn";
    headEvidence = `${h1s} h1 elements`;
  } else {
    const levels = page.headings.map((h) => h.level);
    let skip = false;
    for (let i = 1; i < levels.length; i++) {
      if (levels[i] > levels[i - 1] + 1) {
        skip = true;
        break;
      }
    }
    headStatus = skip ? "warn" : "pass";
    headEvidence = skip
      ? `level skip in: ${levels.join("→")}`
      : `hierarchy ok: ${levels.join("→")}`;
  }
  rules.push({
    id: "technical.heading_hierarchy",
    category: "technical",
    status: headStatus,
    evidence: headEvidence,
  });

  // technical.semantic_html
  const s = page.semantic;
  let semStatus: RuleResult["status"];
  if (s.main || s.article) semStatus = "pass";
  else if (s.nav || s.section) semStatus = "warn";
  else semStatus = "fail";
  const used = Object.entries(s)
    .filter(([, v]) => v)
    .map(([k]) => k);
  rules.push({
    id: "technical.semantic_html",
    category: "technical",
    status: semStatus,
    evidence: used.length ? `using: ${used.join(", ")}` : "none used",
  });

  // technical.lang
  rules.push({
    id: "technical.lang",
    category: "technical",
    status: page.lang ? "pass" : "fail",
    evidence: page.lang ? `lang="${page.lang}"` : "missing",
  });

  // technical.viewport
  rules.push({
    id: "technical.viewport",
    category: "technical",
    status: page.viewport ? "pass" : "fail",
    evidence: page.viewport ?? "missing",
  });

  return rules;
}
