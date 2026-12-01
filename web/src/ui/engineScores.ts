import type { Category, RuleResult } from "../../../shared/types";

// AIエンジン別「読み取りやすさ」推定スコア（0-100）
// 各エンジンの実際の引用挙動を保証するものではなく、
// Rule Engineの機械的判定結果をエンジン特性に合わせ重み付け集計した推定値。

const ALL_CATEGORIES: Category[] = [
  "technical",
  "structured_data",
  "entity",
  "content",
  "trust",
  "ai_readability",
  "agent_readiness",
];

interface Weights {
  technical: number;
  structured_data: number;
  entity: number;
  content: number;
  trust: number;
  ai_readability: number;
  agent_readiness: number;
}

// エンジンごとの重み（合計1.0）
// Gemini: 構造化データ・リッチリザルト系を重視
// ChatGPT: コンテンツ抽出性とエンティティ明確性を重視
// Claude: 正確性シグナル（trust）と構造を重視
// Grok: 鮮度・一次情報（trust）をやや重視
// DeepSeek: 技術基盤をやや重視
const ENGINE_WEIGHTS: Record<string, Weights> = {
  ChatGPT: {
    technical: 0.25,
    structured_data: 0.2,
    entity: 0.15,
    content: 0.1,
    trust: 0.15,
    ai_readability: 0.05,
    agent_readiness: 0.1,
  },
  Claude: {
    technical: 0.25,
    structured_data: 0.2,
    entity: 0.1,
    content: 0.1,
    trust: 0.2,
    ai_readability: 0.05,
    agent_readiness: 0.1,
  },
  Gemini: {
    technical: 0.2,
    structured_data: 0.25,
    entity: 0.15,
    content: 0.1,
    trust: 0.15,
    ai_readability: 0.05,
    agent_readiness: 0.1,
  },
  Grok: {
    technical: 0.2,
    structured_data: 0.15,
    entity: 0.2,
    content: 0.1,
    trust: 0.2,
    ai_readability: 0.05,
    agent_readiness: 0.1,
  },
  DeepSeek: {
    technical: 0.25,
    structured_data: 0.2,
    entity: 0.1,
    content: 0.15,
    trust: 0.15,
    ai_readability: 0.05,
    agent_readiness: 0.1,
  },
};

export interface EngineScore {
  engine: string;
  score: number; // 0-100
}

function categoryScore(rules: RuleResult[], category: Category): number {
  const rs = rules.filter((r) => r.category === category);
  if (rs.length === 0) return 0.5; // そのカテゴリのルールが無ければ中立
  const points = rs.reduce(
    (acc, r) => acc + (r.status === "pass" ? 1 : r.status === "warn" ? 0.5 : 0),
    0
  );
  return points / rs.length;
}

export function computeEngineScores(rules: RuleResult[]): EngineScore[] {
  return Object.entries(ENGINE_WEIGHTS).map(([engine, weights]) => {
    let score = 0;
    for (const cat of ALL_CATEGORIES) {
      score += weights[cat] * categoryScore(rules, cat);
    }
    return { engine, score: Math.round(score * 100) };
  });
}

export function scoreColor(score: number): string {
  if (score >= 80) return "#45afcc"; // teal
  if (score >= 60) return "#7fc8dc"; // light teal
  if (score >= 40) return "#f09041"; // orange
  return "#ef4444"; // red
}
