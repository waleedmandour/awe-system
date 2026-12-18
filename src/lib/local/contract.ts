/**
 * ─── AWE System — Arm L scoring contract (spec L1) ──────────────────────────
 *
 * One output contract across every local tier (A/B/C) and every runtime.
 * The authoritative prose version is benchmark/local/SCORING_CONTRACT.md;
 * this module is the executable form — validated by
 * src/__tests__/local-pipeline.test.ts before any model benchmarking.
 *
 * Every result records WHAT produced it: tier, model identity + integrity
 * hash, runtime version, decoding parameters, prompt/rubric hashes, attempt
 * counts and latency. Nothing about the score is trustworthy without these.
 */

export const LOCAL_CONTRACT_VERSION = '1.0.0';

export type LocalTier = 'A' | 'B' | 'C';
export type FeedbackMode = 'llm' | 'template';

export interface ContractCriterionScore {
  criterionName: string;
  /** 0.5-step grid, clamped to [0, maxScore]. */
  score: number;
  maxScore: number;
  /** Short justification (LLM-verified or template-generated). */
  justification: string;
}

export interface ContractEvidenceSpan {
  quote: string;
  verified: boolean;
  similarity: number | null;
}

export interface ContractDecoding {
  temperature: number | null;
  topK: number | null;
  seed: number | null;
  /** Total token budget the runtime was configured with. */
  maxTokens: number | null;
}

export interface LocalScoringResult {
  schemaVersion: typeof LOCAL_CONTRACT_VERSION;
  taskId: string;
  rubricId: string;
  rubricHash: string;
  promptHash: string;
  tier: LocalTier;
  modelId: string | null;
  modelSha256: string | null;
  runtimeId: string;
  runtimeVersion: string | null;
  decoding: ContractDecoding;
  attempts: number;
  latencyMs: number;
  deviceClass: string | null;
  feedbackMode: FeedbackMode;
  criterionScores: ContractCriterionScore[];
  totalScore: number;
  maxScore: number;
  evidenceSpans: ContractEvidenceSpan[];
  /** Quote-grounding rate over all attempted evidence (FB1). */
  groundingRate: number;
  abstain: boolean;
  abstainReason: string | null;
  /**
   * True when the numeric scores do NOT come from the measured arm (Tier B
   * analyzers-only, rules ablation, or all-fallback) — audit risk 2: the UI
   * must present feedback WITHOUT presenting a validated score.
   */
  scoresProvisional: boolean;
  /** Which combination mode produced the scores ('llm-only' is the measured arm). */
  combinationMode: 'llm-only' | 'blend' | 'rules';
  relevanceGate: {
    offTopic: boolean;
    injectionSuspected: boolean;
    reasons: string[];
  };
  /** Analyzer feature snapshot (Tier B reproducibility + B1 baseline). */
  analyzers: Record<string, unknown>;
  calibrationUsed: boolean;
  /** Set when Tier C (consented cloud escalation) was requested by the user. */
  escalatedWithConsent?: boolean;
}

export interface ContractValidationResult {
  ok: boolean;
  errors: string[];
}

/** Half-step grid + bounds. */
function validScore(score: number, maxScore: number): boolean {
  return (
    Number.isFinite(score) &&
    score >= 0 &&
    score <= maxScore &&
    Math.abs(score * 2 - Math.round(score * 2)) < 1e-9
  );
}

export function validateLocalScoringResult(result: unknown): ContractValidationResult {
  const errors: string[] = [];
  const r = result as Partial<LocalScoringResult> | null;
  if (!r || typeof r !== 'object') {
    return { ok: false, errors: ['result is not an object'] };
  }
  if (r.schemaVersion !== LOCAL_CONTRACT_VERSION) {
    errors.push(`schemaVersion must be ${LOCAL_CONTRACT_VERSION}`);
  }
  for (const key of ['taskId', 'rubricId', 'rubricHash', 'promptHash'] as const) {
    if (typeof r[key] !== 'string' || !r[key]) errors.push(`${key} must be a non-empty string`);
  }
  if (!['A', 'B', 'C'].includes(r.tier as string)) errors.push('tier must be A|B|C');
  if (!['llm', 'template'].includes(r.feedbackMode as string)) errors.push('feedbackMode must be llm|template');
  if (typeof r.attempts !== 'number' || r.attempts < 1) errors.push('attempts must be ≥ 1');
  if (typeof r.latencyMs !== 'number' || r.latencyMs < 0) errors.push('latencyMs must be ≥ 0');

  if (!Array.isArray(r.criterionScores) || r.criterionScores.length === 0) {
    errors.push('criterionScores must be a non-empty array');
  } else {
    for (const c of r.criterionScores) {
      if (typeof c.criterionName !== 'string' || !c.criterionName) errors.push('criterionScores[].criterionName required');
      if (typeof c.maxScore !== 'number' || c.maxScore <= 0) errors.push('criterionScores[].maxScore must be > 0');
      if (!validScore(c.score as number, c.maxScore as number)) {
        errors.push(`criterionScores[].score ${c.score} invalid for max ${c.maxScore} (0.5 grid, in bounds)`);
      }
      if (typeof c.justification !== 'string') errors.push('criterionScores[].justification must be a string');
    }
    const total = r.criterionScores.reduce((s, c) => s + (c.score ?? 0), 0);
    const max = r.criterionScores.reduce((s, c) => s + (c.maxScore ?? 0), 0);
    if (Math.abs((r.totalScore ?? -1) - total) > 1e-9) errors.push('totalScore must equal the sum of criterion scores');
    if ((r.maxScore ?? -1) !== max) errors.push('maxScore must equal the sum of criterion maxima');
  }

  if (!Array.isArray(r.evidenceSpans)) errors.push('evidenceSpans must be an array');
  if (typeof r.groundingRate !== 'number' || r.groundingRate < 0 || r.groundingRate > 1) {
    errors.push('groundingRate must be within [0,1]');
  }
  if (typeof r.abstain !== 'boolean') errors.push('abstain must be boolean');
  if (r.abstain && !r.abstainReason) errors.push('abstain=true requires abstainReason');
  if (typeof r.scoresProvisional !== 'boolean') errors.push('scoresProvisional must be boolean');
  if (!['llm-only', 'blend', 'rules'].includes(r.combinationMode as string)) {
    errors.push("combinationMode must be 'llm-only' | 'blend' | 'rules'");
  }
  if (r.tier === 'B' && r.scoresProvisional !== true) {
    errors.push('tier B (analyzers-only) results must be marked scoresProvisional');
  }
  if (!r.relevanceGate || typeof r.relevanceGate !== 'object') errors.push('relevanceGate required');
  if (!r.analyzers || typeof r.analyzers !== 'object') errors.push('analyzers snapshot required');
  if (typeof r.calibrationUsed !== 'boolean') errors.push('calibrationUsed must be boolean');
  // modelSha256 is recorded whenever the catalogue pins it; null (unpinned)
  // is permitted in production results, but Arm L benchmark CLAIMS require
  // pinned hashes — enforced by the L6 readiness gate
  // (benchmark/local/READINESS.md), not by the runtime contract.
  if (r.tier === 'A' && !r.modelId) errors.push('tier A requires modelId');

  return { ok: errors.length === 0, errors };
}

/** Stable hash over the canonical rubric identity (prompt-version compatible). */
export function rubricIdFor(courseCode: string | null | undefined, writingType: string | null | undefined): string {
  const normalizedCourse = (courseCode ?? 'generic').toLowerCase();
  const normalizedType = writingType ?? 'essay';
  return `local-${normalizedCourse}-${normalizedType}`;
}
