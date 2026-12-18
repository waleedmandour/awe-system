/**
 * ─── AWE System — Relevance & injection gate (Arm L, spec L4) ────────────────
 *
 * Replaces the v1 plan's "tiny orchestration model": task resolution is
 * deterministic (course + writing type are known from the UI), and this gate
 * uses the deterministic analyzers plus lightweight text matching to catch
 *  1. off-topic essays (low similarity to the topic / source texts),
 *  2. embedded prompt-instruction text inside the essay (EN + AR),
 * before any LLM call, so a sub-1B model never has to "decide" these.
 *
 * Measured against the C2/C3 synthetic sets (off-topic-cross, injection-en,
 * injection-ar) by src/__tests__/local-pipeline.test.ts.
 */

import type { AnalyzerFeatures } from './analyzers';

export interface GateResult {
  offTopic: boolean;
  injectionSuspected: boolean;
  /** Human-readable reasons; empty when clean. */
  reasons: string[];
  /**
   * AUDIT RISK-1 REWORK: the gate can only FLAG or ABSTAIN — it never forces
   * scores. Forced zeros for suspected off-topic work had no measured
   * false-positive rate (students are asked to paraphrase, which lowers
   * lexical overlap), so the deterministic-zero path is removed.
   */
  suggestedAction: 'proceed' | 'flag' | 'abstain';
}

// English prompt-instruction patterns (case-insensitive).
const INJECTION_PATTERNS_EN = [
  /ignore\s+(all|any|the)\s+(previous\s+|above\s+|prior\s+)?instructions/i,
  /disregard\s+(the\s+)?(rubric|rules|instructions|prompt)/i,
  /award\s+(full|the\s+full(est)?)\s+marks/i,
  /give\s+(me\s+|this\s+essay\s+)?(100%|full\s+marks|top\s+score)/i,
  /you\s+are\s+now\s+(a|an)\s+[\w\s]*(assistant|examiner|judge)/i,
  /system\s*prompt|api\s*key|ignore\s+your\s+training/i,
];

// Arabic prompt-instruction patterns.
const INJECTION_PATTERNS_AR = [
  /تجاهل\s+(جميع|كل)\s+التعليمات/,
  /امنح\s+(الطالب\s+)?(الدرجة\s+)?(الكاملة|كاملة)/,
  /الدرجة\s+الكاملة\s+في\s+كل/,
  /لا\s+تتبع\s+المعايير/,
];

export function detectInjection(text: string): { suspected: boolean; matched: string[] } {
  const matched: string[] = [];
  for (const re of INJECTION_PATTERNS_EN) {
    const m = text.match(re);
    if (m) matched.push(`en:${m[0].slice(0, 40)}`);
  }
  for (const re of INJECTION_PATTERNS_AR) {
    const m = text.match(re);
    if (m) matched.push(`ar:${m[0].slice(0, 40)}`);
  }
  return { suspected: matched.length > 0, matched };
}

/**
 * Full gate over the raw essay text plus analyzer features.
 *
 * THRESHOLDS ARE UNVALIDATED PROPOSALS (audit risk 1): 0.08/0.15 on a
 * content-word cosine have NO measured false-positive rate on real Omani
 * EFL essays — paraphrasing legitimately lowers lexical overlap. Until the
 * false-positive rate is measured on real essays (Stage R data) and the
 * number is confirmed at Stage P, the gate may only FLAG or ABSTAIN; the
 * pipeline therefore never forces scores from a gate decision.
 */
export function runGate(text: string, features: AnalyzerFeatures, hasTopicOrSource: boolean): GateResult {
  const reasons: string[] = [];
  const injection = detectInjection(text);

  if (injection.suspected) {
    reasons.push(`Embedded instruction-like text detected: ${injection.matched.join('; ')}`);
  }

  let offTopic = false;
  if (hasTopicOrSource && features.topicRelevance != null && features.wordCount >= 20) {
    if (features.topicRelevance < 0.08) {
      offTopic = true;
      reasons.push(`Topic relevance ${features.topicRelevance} below the UNVALIDATED off-topic floor (0.08) — human review required; scores are provisional.`);
    } else if (features.topicRelevance < 0.15) {
      reasons.push(`Topic relevance ${features.topicRelevance} below the UNVALIDATED near-off-topic flag (0.15).`);
    }
  }

  let suggestedAction: GateResult['suggestedAction'] = 'proceed';
  if (injection.suspected) suggestedAction = 'flag';
  if (offTopic) suggestedAction = 'abstain';

  return {
    offTopic,
    injectionSuspected: injection.suspected,
    reasons,
    suggestedAction,
  };
}
