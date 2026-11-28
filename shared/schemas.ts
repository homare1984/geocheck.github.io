import { z } from "zod";

export const LLMOutputSchema = z.object({
  page_type: z
    .enum(["corporate", "service", "product", "article", "faq", "other"])
    .catch("other"),
  entities: z.array(z.string()),
  issues: z.array(
    z.object({
      category: z.enum([
        "technical",
        "structured_data",
        "entity",
        "content",
        "trust",
        "ai_readability",
      ]),
      severity: z.enum(["critical", "warning", "improvement"]),
      issue: z.string(),
      evidence: z.string(),
      why_it_matters: z.string(),
      recommendation: z.string(),
      automatically_fixable: z.boolean(),
    })
  ),
  missing_information: z.array(z.string()),
  recommended_schema: z.array(z.string()),
  improvements: z.array(
    z.object({
      change: z.string(),
      reason: z.string(),
      effect: z.string(),
    })
  ),
});

export type LLMOutput = z.infer<typeof LLMOutputSchema>;
