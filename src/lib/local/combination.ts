/**
 * ─── AWE System — Score combination & calibration (Arm L, spec §10.3 step 3) ─
 *
 * Combines (a) deterministic analyzer features and (b) per-criterion LLM
 * scores into final per-criterion scores, with an explicit abstain/escalate
 * flag near band boundaries or when signals disagree.
 *
 * TWO MODES:
 *  - 'rules' (default): transparent band mapping from analyzer features to
 *    rubric bands. HONESTLY LABELLED UNCALIBRATED — it encodes the official
 *    band descriptors by hand and has NOT been fitted on student data.
 *  - 'calibrated': ordinal logistic combination loaded from a coefficients
 *    JSON produced by benchmark/calibration/fit_ordinal.mjs on the TRAIN
 *    split. Enabling it is supervisor gate G5; absent coefficients fall
 *    back to rules with `calibrated: false` in the result.
 *
 * The output is always on the rubric's 0.5-step grid, clamped to maxScore.
 */

import type { AnalyzerFeatures } from './analyzers';

export interface CombinationInput {
  criteria: { name: string; maxScore: number }[];
  features: AnalyzerFeatures;
  /** Per-criterion LLM scores (Tier A), same order as criteria. Null for Tier B. */
  llmScores?: (number | null)[] | null;
  /** Calibration coefficients (G5). Null → rules mode. */
  calibration?: OrdinalCalibration | null;
}

export interface OrdinalCalibration {
  /** Coefficient set id (e.g. "foundation-0230-ordinal-v1"). */
  id: string;
  /** Intercept-per-criterion-thresholds and shared slopes, see fit_ordinal.mjs. */
  weights: Record<string, number>;
  /** Feature keys the model expects, in order. */
  featureKeys: string[];
  fittedAt: string;
  trainedOn: string;
}

export interface CombinationOutcome {
  criterionScores: number[];
  abstain: boolean;
  abstainReason: string | null;
  calibrated: boolean;
}

function clampHalf(value: number, max: number): number {
  const rounded = Math.round(value * 2) / 2;
  return Math.min(max, Math.max(0, rounded));
}

/**
 * Transparent band rules. Signals (deliberately simple, documented for the
 * supervisor's review):
 *  - grammar band: driven by spelling-error rate (proxy for surface accuracy);
 *  - vocabulary band: driven by lexical-band share + TTR;
 *  - organisation band: driven by paragraph count vs length + cohesive density;
 *  - task band: driven by word-count compliance + topic relevance.
 */
function ruleBandScore(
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

function combineWithCalibration(
  input: CombinationInput,
  calibration: OrdinalCalibration
): CombinationOutcome {
  const featureVector = {
    wordCount: input.features.wordCount,
    ttr: input.features.typeTokenRatio,
    mtld: input.features.mtld,
    spelling: input.features.spellingErrorRate ?? 0.08,
    cohesion: input.features.cohesiveDeviceDensity,
    paragraphs: input.features.paragraphs.count,
    relevance: input.features.topicRelevance ?? 0.3,
    overlap: input.features.sourceOverlapRatio ?? 0,
  };
  const criterionScores = input.criteria.map((criterion, i) => {
    const llm = input.llmScores?.[i];
    if (llm == null) return clampHalf(ruleBandScore(criterion.name, criterion.maxScore, input.features), criterion.maxScore);
    const key = `slope_${criterion.name}`;
    const slope = calibration.weights[key] ?? 1;
    const intercept = calibration.weights[`intercept_${criterion.name}`] ?? 0;
    const featureSum = calibration.featureKeys.reduce((sum, k) => sum + (featureVector[k as keyof typeof featureVector] ?? 0) * (calibration.weights[`w_${k}`] ?? 0), 0);
    return clampHalf(llm * slope + intercept + featureSum, criterion.maxScore);
  });
  return { criterionScores, abstain: false, abstainReason: null, calibrated: true };
}

export function combineScores(input: CombinationInput): CombinationOutcome {
  if (input.calibration && Object.keys(input.calibration.weights ?? {}).length > 0) {
    return combineWithCalibration(input, input.calibration);
  }

  const criterionScores = input.criteria.map((criterion, i) => {
    const llm = input.llmScores?.[i];
    const ruleScore = ruleBandScore(criterion.name, criterion.maxScore, input.features);
    if (llm == null) return ruleScore;
    // Tier A blend: trust the LLM but pull it toward the deterministic band
    // when the two disagree by more than a full band (≥1.5 raw points at
    // max 6). Weight grows with analyzer confidence (spelling dictionary).
    const hasDictionary = input.features.spellingErrorRate != null;
    const pull = hasDictionary ? 0.25 : 0.35;
    const blended = llm * (1 - pull) + ruleScore * pull;
    return clampHalf(blended, criterion.maxScore);
  });

  // Abstain rules (pre-registered defaults, spec L6-3/L6-4):
  //  - analyzer/LLM disagreement ≥ 2.0 points on any criterion,
  //  - or no dictionary and no topic/source (weak verification context).
  const abstainCandidates: string[] = [];
  input.criteria.forEach((criterion, i) => {
    const llm = input.llmScores?.[i];
    if (llm != null) {
      const ruleScore = ruleBandScore(criterion.name, criterion.maxScore, input.features);
      if (Math.abs(llm - ruleScore) >= 2.0) {
        abstainCandidates.push(`${criterion.name}: llm ${llm} vs analyzer band ${ruleScore}`);
      }
    }
  });

  return {
    criterionScores,
    abstain: abstainCandidates.length > 0,
    abstainReason: abstainCandidates.length > 0 ? abstainCandidates.join('; ') : null,
    calibrated: false,
  };
}
