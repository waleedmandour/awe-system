/**
 * ─── AWE System — Score combination (Arm L, spec §10.3 step 3) ───────────────
 *
 * AUDIT RISK-2 REWORK (2026-12): the default is CONSTRAINED LLM-ONLY — the
 * deterministic rule bands are NOT blended into student scores by default
 * (the hand-coded thresholds have no empirical basis, and blending compressed
 * scores toward an invented band). Rules remain available ONLY as a
 * pre-registered ABLATION for benchmarking, and as the fallback for
 * criteria the LLM failed to score.
 *
 * Modes (NEXT_PUBLIC_AWE_LOCAL_COMBINATION, default 'llm-only'):
 *   'llm-only'  — LLM score per criterion; rule band only as fallback for
 *                 null LLM scores. THIS IS THE MEASURED ARM.
 *   'blend'     — 0.75×LLM + 0.25×rules (ablation study only).
 *   'rules'     — rules only (ablation; no LLM). Always scoresProvisional.
 *
 * Calibration: an ordinal (proportional-odds) combination will be fitted by
 * benchmark/calibration/fit_ordinal.mjs on the TRAIN split after Stage R
 * (gate G5). Until that exists, supplying coefficients RAISES — nothing is
 * silently "calibrated", and no linear approximation is used (the audit
 * flagged the previous linear implementation as mislabelled).
 */

import type { AnalyzerFeatures } from './analyzers';

export type LocalCombinationMode = 'llm-only' | 'blend' | 'rules';

export function resolveCombinationMode(): LocalCombinationMode {
  const raw =
    (typeof process !== 'undefined' && process.env?.NEXT_PUBLIC_AWE_LOCAL_COMBINATION) || 'llm-only';
  return raw === 'blend' || raw === 'rules' ? raw : 'llm-only';
}

export interface CombinationInput {
  criteria: { name: string; maxScore: number }[];
  features: AnalyzerFeatures;
  /** Per-criterion LLM scores (Tier A), same order as criteria. Null for Tier B. */
  llmScores?: (number | null)[] | null;
  /** Calibration coefficients — NOT SUPPORTED until the G5-gated fitter exists. */
  calibration?: OrdinalCalibration | null;
  /** Overrides NEXT_PUBLIC_AWE_LOCAL_COMBINATION (tests). */
  mode?: LocalCombinationMode;
}

/**
 * Shape of the future G5-gated calibration artefact. Deliberately EMPTY of
 * behaviour: there is no fitted model, no data, and no fitter script yet
 * (audit: the previous linear "calibrated" path was neither ordinal nor
 * fitted). benchmark/calibration/fit_ordinal.mjs must be implemented and
 * supervised (gate G5) before any calibration reaches production.
 */
export interface OrdinalCalibration {
  /** Coefficient set id (e.g. "foundation-0230-ordinal-v1"). */
  id: string;
  /** Proportional-odds thresholds/slopes — format fixed by the fitter. */
  weights: Record<string, number>;
  /** Feature keys the model expects, in order. */
  featureKeys: string[];
  fittedAt: string;
  trainedOn: string;
}

export interface CombinationOutcome {
  criterionScores: number[];
  /** True when the displayed scores are NOT from the measured arm (Tier B or
   *  the rules ablation). The UI must present these as feedback-only. */
  scoresProvisional: boolean;
  /** Which mode actually produced the scores (recorded in the contract). */
  mode: LocalCombinationMode;
  abstain: boolean;
  abstainReason: string | null;
}

function clampHalf(value: number, max: number): number {
  const rounded = Math.round(value * 2) / 2;
  return Math.min(max, Math.max(0, rounded));
}

/**
 * Transparent hand-coded band mapping — ABLATION ONLY (audit risk 2). These
 * thresholds encode judgement calls, not fitted parameters; the grammar band
 * is driven by spelling rate alone. Never shown to students as a score unless
 * the rules ablation is explicitly enabled, and then only as provisional.
 */
export function ruleBandScore(
  criterionName: string,
  maxScore: number,
  f: AnalyzerFeatures
): number {
  const half = (ratio: number) => clampHalf(ratio * maxScore, maxScore);
  const spelling = f.spellingErrorRate ?? 0.08; // assume band mid when no dictionary
  const relevance = f.topicRelevance ?? 0.3;
  const words = f.wordCount;

  switch (criterionName) {
    case 'Grammatical Range and Accuracy':
    case 'Grammatical Range & Accuracy':
    case 'Grammar & Accuracy':
    case 'Language': {
      // ≤5% errors → good; 5-12% → mid; >12% → weak (Foundation-tuned).
      if (spelling <= 0.05) return half(0.65);
      if (spelling <= 0.12) return half(0.45);
      return half(0.22);
    }
    case 'Lexical Resource': {
      const richness = 0.5 * Math.min(1, f.typeTokenRatio / 0.6) + 0.5 * Math.min(1, f.lexicalBandShare / 0.45);
      return half(0.15 + 0.6 * richness);
    }
    case 'Coherence and Cohesion':
    case 'Coherence & Cohesion': {
      const paragraphFit =
        f.paragraphs.count >= 2 && f.paragraphs.meanSentencesPerParagraph >= 2 ? 1 : f.paragraphs.count >= 1 ? 0.6 : 0.3;
      const cohesion = Math.min(1, f.cohesiveDeviceDensity / 6);
      return half(0.1 + 0.55 * (0.5 * paragraphFit + 0.5 * cohesion));
    }
    case 'Task Response':
    case 'Task Achievement':
    default: {
      const lengthSignal = f.wordCountDirection === 'within' ? 1 : f.wordCountDirection === 'above' ? 0.7 : 0.3;
      return half(0.05 + 0.7 * (0.55 * lengthSignal + 0.45 * Math.min(1, relevance / 0.3)) * (words >= 40 ? 1 : 0.6));
    }
  }
}

function combine(input: CombinationInput, mode: LocalCombinationMode): CombinationOutcome {
  const hasLlm = (input.llmScores ?? []).some((s) => s != null);

  const criterionScores = input.criteria.map((criterion, i) => {
    const llm = input.llmScores?.[i];
    const ruleScore = ruleBandScore(criterion.name, criterion.maxScore, input.features);

    if (mode === 'rules') return ruleScore;
    if (llm == null) return ruleScore; // fallback band for an unparseable criterion
    if (mode === 'blend') {
      // Ablation only — pull toward the deterministic band (audit risk 2).
      const hasDictionary = input.features.spellingErrorRate != null;
      const pull = hasDictionary ? 0.25 : 0.35;
      return clampHalf(llm * (1 - pull) + ruleScore * pull, criterion.maxScore);
    }
    // llm-only (default): the constrained LLM score stands as-is, clamped to
    // the rubric grid. No hand-coded band touches the student's score.
    return clampHalf(llm, criterion.maxScore);
  });

  // Abstain rule (PROPOSED default — see benchmark/PREREGISTRATION.md; not yet
  // validated on real essays): analyzer/LLM disagreement ≥ 2.0 points.
  const abstainCandidates: string[] = [];
  if (hasLlm) {
    input.criteria.forEach((criterion, i) => {
      const llm = input.llmScores?.[i];
      if (llm != null) {
        const ruleScore = ruleBandScore(criterion.name, criterion.maxScore, input.features);
        if (Math.abs(llm - ruleScore) >= 2.0) {
          abstainCandidates.push(`${criterion.name}: llm ${llm} vs analyzer band ${ruleScore}`);
        }
      }
    });
  }

  return {
    criterionScores,
    scoresProvisional: !hasLlm || mode === 'rules',
    mode,
    abstain: abstainCandidates.length > 0,
    abstainReason: abstainCandidates.length > 0 ? abstainCandidates.join('; ') : null,
  };
}

export function combineScores(input: CombinationInput): CombinationOutcome {
  if (input.calibration && Object.keys(input.calibration.weights ?? {}).length > 0) {
    // Honest refusal (audit latent-bug fix): no fitter exists, no data exists,
    // and a linear approximation would be mislabelled. Calibration arrives
    // only through gate G5 with a real proportional-odds fit.
    throw new Error(
      'Calibration coefficients supplied but no ordinal fitter exists (benchmark/calibration/fit_ordinal.mjs is gate-G5 pending). Arm L runs uncalibrated; refusing to pretend otherwise.'
    );
  }
  return combine(input, input.mode ?? resolveCombinationMode());
}
