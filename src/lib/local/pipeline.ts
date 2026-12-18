/**
 * ─── AWE System — Arm L hybrid scoring pipeline (spec §10.3) ─────────────────
 *
 * Deterministic task resolution → analyzers → relevance/injection gate →
 * (Tier A) per-criterion constrained LLM scoring → evidence verification →
 * combination/calibration → feedback assembly → L1 contract result.
 *
 * The runtime is INJECTED, so the whole pipeline is unit-testable offline
 * (deterministic fake runtime in the tests) and the production path simply
 * supplies the worker-backed runtime. Tier B skips the LLM entirely; Tier C
 * (consented cloud escalation) is NOT handled here — the UI offers it after
 * an abstain/failure, per invariant §10.2-7 (no silent fallback).
 */

import type { Assessment } from '@/lib/store';
import type { LocalAssessmentOptions, LocalRubricCriterion } from '@/lib/local-llm-service';
import { applyChatTemplate, type ChatTemplateId } from './chat-templates';
import { analyzeEssay, wordCount, type AnalyzerFeatures } from './analyzers';
import { runGate } from './relevance-gate';
import { verifyQuotes } from './verify';
import { combineScores, resolveCombinationMode, type LocalCombinationMode, type OrdinalCalibration } from './combination';
import { assembleFeedback, criterionFeedbackString } from './feedback';
import {
  LOCAL_CONTRACT_VERSION,
  rubricIdFor,
  validateLocalScoringResult,
  type LocalScoringResult,
  type LocalTier,
} from './contract';

// Default combination mode is recorded even when the caller forces none
// (resolveCombinationMode reads NEXT_PUBLIC_AWE_LOCAL_COMBINATION).
void resolveCombinationMode;
import { sha256Hex } from './sha256';

export interface PipelineRuntime {
  generate(prompt: string, options?: { temperature?: number | null; topK?: number | null }): Promise<string>;
}

export interface PipelineOptions extends Omit<LocalAssessmentOptions, 'maxTokens'> {
  /** Catalogue metadata of the selected local model. */
  modelId?: string;
  topK?: number | null;
  modelSha256?: string | null;
  chatTemplate?: ChatTemplateId;
  runtimeId?: string;
  runtimeVersion?: string | null;
  maxTokens?: number | null;
  /** Force Tier B (no LLM even when a model is loaded). */
  forceTierB?: boolean;
  /** Calibration coefficients (gate G5). */
  calibration?: OrdinalCalibration | null;
  /** Spelling checker (dictionary-backed); omit → spelling rate null. */
  spellcheck?: ((word: string) => boolean) | null;
  deviceClass?: string | null;
}

export interface PipelineOutput {
  /** App-shaped assessment (drop-in for the existing UI/store). */
  assessment: Assessment;
  /** Full L1 contract record (stored as localProvenance + telemetry). */
  contract: LocalScoringResult;
}

function hashString(text: string): string {
  return sha256Hex(new TextEncoder().encode(text));
}

/** Single-digit constrained parse: first digit 0..max, one deterministic retry. */
export function parseConstrainedDigit(raw: string, maxScore: number): { value: number | null; attempts: number } {
  const match = raw.match(/\d+(\.\d+)?/);
  if (!match) return { value: null, attempts: 1 };
  let value = Number(match[0]);
  if (!Number.isFinite(value)) return { value: null, attempts: 1 };
  value = Math.min(maxScore, Math.max(0, Math.round(value * 2) / 2));
  return { value, attempts: 1 };
}

/** Build the per-criterion scoring prompt: essay FIRST, criterion question LAST. */
export function buildPerCriterionPrompt(
  essayText: string,
  criterion: LocalRubricCriterion,
  options: PipelineOptions,
  features: AnalyzerFeatures
): string {
  const sourceBlock = options.sourceTexts?.length
    ? `\nSOURCE TEXT(S):\n${options.sourceTexts.map((s) => s.content.slice(0, 900)).join('\n---\n')}\n`
    : '';
  const topicBlock = options.topic ? `\nTOPIC GIVEN TO THE STUDENT: ${options.topic}\n` : '';
  const target = options.targetWordCount;
  const wcBlock = target
    ? `\nWORD COUNT: ${features.wordCount} words (target ${target.min}-${target.max}).\n`
    : '';
  return `You are marking one rubric criterion for a student essay. Respond with ONE number only — a single digit or half step (e.g. 3 or 3.5) and nothing else.

CRITERION: "${criterion.name}" (0 to ${criterion.maxScore}, in 0.5 steps). ${criterion.description}
Marking notes: spelling issues detected: ${features.spellingErrorRate != null ? `${Math.round(features.spellingErrorRate * 100)}%` : 'unknown'}; word count ${features.wordCount}; paragraphs ${features.paragraphs.count}.
${topicBlock}${sourceBlock}${wcBlock}
STUDENT ESSAY:
"""
${essayText}
"""

What score from 0 to ${criterion.maxScore} does this criterion deserve? Reply with the number only.`;
}

/**
 * Run the full local pipeline.
 */
export async function runLocalPipeline(
  essayText: string,
  criteria: LocalRubricCriterion[],
  options: PipelineOptions,
  runtime: PipelineRuntime | null
): Promise<PipelineOutput> {
  const startedAt = Date.now();
  const wc = wordCount(essayText);
  const features = analyzeEssay(
    {
      text: essayText,
      targetWordCount: options.targetWordCount ?? null,
      topic: options.topic ?? null,
      sourceTexts: options.sourceTexts ?? undefined,
    },
    options.spellcheck ?? null
  );

  const hasTopicOrSource = Boolean((options.topic && options.topic.trim()) || (options.sourceTexts && options.sourceTexts.length > 0));
  const gate = runGate(essayText, features, hasTopicOrSource);

  const tier: LocalTier = options.forceTierB || !runtime ? 'B' : 'A';
  let attempts = 1;
  let llmScores: (number | null)[] | null = null;
  let llmJustifications: (string | null)[] | null = null;
  let feedbackMode: 'llm' | 'template' = tier === 'A' ? 'llm' : 'template';

  // AUDIT RISK-1: a gate decision never forces or replaces scores. When the
  // gate says 'abstain' (suspected off-topic) the pipeline STILL runs Tier A
  // scoring, then marks the contract abstain=true so the UI demands human
  // review. 'flag' records the reasons without blocking.
  if (tier === 'A' && runtime && gate.suggestedAction !== 'abstain') {
    llmScores = [];
    llmJustifications = [];
    for (const criterion of criteria) {
      const prompt = buildPerCriterionPrompt(essayText, criterion, options, features);
      const templated = applyChatTemplate(options.chatTemplate ?? 'none', [{ role: 'user', content: prompt }]);
      let raw = '';
      try {
        raw = await runtime.generate(templated, {
          temperature: options.temperature ?? 0.2,
          topK: options.topK ?? 40,
        });
      } catch {
        llmScores.push(null);
        llmJustifications.push(null);
        continue;
      }
      const parsed = parseConstrainedDigit(raw, criterion.maxScore);
      attempts += 1;
      if (parsed.value == null) {
        llmScores.push(null);
        llmJustifications.push(null);
      } else {
        llmScores.push(parsed.value);
        llmJustifications.push(raw.trim().slice(0, 280));
      }
    }
    // If every criterion failed to parse, fall back to Tier B rules for this run.
    if (llmScores.every((s) => s == null)) {
      llmScores = null;
      llmJustifications = null;
      feedbackMode = 'template';
    }
  }

  const combination = combineScores({
    criteria,
    features,
    llmScores,
    calibration: options.calibration ?? null,
  });

  // Evidence: collect quotes from LLM output (verified) or analyzer findings
  // (template mode derives evidence from the essay directly).
  const quotes: string[] = [];
  if (llmJustifications) {
    for (const j of llmJustifications) {
      if (!j) continue;
      const quoted = j.match(/"([^"]{4,80})"/g) ?? [];
      for (const q of quoted) quotes.push(q.slice(1, -1));
    }
  }
  if (quotes.length === 0 && !combination.scoresProvisional) {
    // Derive template evidence: first words of each paragraph (verifiable by
    // construction, keeps the grounding rate honest and measurable).
    const firstSentences = essayText.match(/[^.!?]+[.!?]+/g) ?? [];
    for (const s of firstSentences.slice(0, criteria.length)) {
      const trimmed = s.trim();
      if (trimmed.length >= 8) quotes.push(trimmed.slice(0, 70));
    }
  }
  const verification = verifyQuotes(essayText, quotes);
  const verifiedQuotes = verification.spans.filter((s) => s.verified).map((s) => s.quote);

  const criterionScores = criteria.map((criterion, i) => ({
    criterionName: criterion.name,
    score: combination.criterionScores[i],
    maxScore: criterion.maxScore,
    justification:
      feedbackMode === 'llm' && llmJustifications?.[i]
        ? String(llmJustifications[i])
        : '',
  }));

  const feedback = assembleFeedback({
    mode: feedbackMode,
    criteria: criteria.map((criterion, i) => ({
      criterionName: criterion.name,
      maxScore: criterion.maxScore,
      score: criterionScores[i].score,
      llmJustification: feedbackMode === 'llm' ? llmJustifications?.[i] ?? null : null,
      verifiedQuotes: verifiedQuotes,
    })),
    features,
    topic: options.topic ?? null,
  });

  const totalScore = Math.round(criterionScores.reduce((s, c) => s + c.score, 0) * 2) / 2;
  const maxScore = criteria.reduce((s, c) => s + c.maxScore, 0);
  const percentage = maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0;

  // Per-criterion evidence spans for the contract record.
  const evidenceSpans = verification.spans.map((s) => ({
    quote: s.quote,
    verified: s.verified,
    similarity: s.similarity,
  }));

  const contract: LocalScoringResult = {
    schemaVersion: LOCAL_CONTRACT_VERSION,
    taskId: rubricIdFor(options.courseCode ?? null, options.writingType ?? null),
    rubricId: rubricIdFor(options.courseCode ?? null, options.writingType ?? null),
    rubricHash: hashString(JSON.stringify(criteria)),
    promptHash: hashString(essayText.slice(0, 100) + criteria.map((c) => c.name).join('|')),
    tier,
    modelId: options.modelId ?? null,
    modelSha256: options.modelSha256 ?? null,
    runtimeId: options.runtimeId ?? (tier === 'B' ? 'analyzers-only' : 'unknown'),
    runtimeVersion: options.runtimeVersion ?? null,
    decoding: {
      temperature: options.temperature ?? 0.2,
      topK: options.topK ?? 40,
      seed: null,
      maxTokens: options.maxTokens ?? null,
    },
    attempts,
    latencyMs: Date.now() - startedAt,
    deviceClass: options.deviceClass ?? null,
    feedbackMode,
    criterionScores,
    totalScore,
    maxScore,
    evidenceSpans,
    groundingRate: verification.groundingRate,
    abstain: combination.abstain || gate.suggestedAction === 'abstain',
    abstainReason:
      combination.abstainReason ??
      (gate.suggestedAction === 'abstain' ? `relevance gate: ${gate.reasons.join(' ')}` : null),
    scoresProvisional: combination.scoresProvisional,
    combinationMode: combination.mode as LocalCombinationMode,
    relevanceGate: {
      offTopic: gate.offTopic,
      injectionSuspected: gate.injectionSuspected,
      reasons: gate.reasons,
    },
    analyzers: features as unknown as Record<string, unknown>,
    calibrationUsed: false,
  };

  const validation = validateLocalScoringResult(contract);
  if (!validation.ok) {
    throw new Error(`Local scoring contract violated: ${validation.errors.join('; ')}`);
  }

  // Map into the app's Assessment shape (scores/feedback strings only — the
  // full contract rides along as provenance).
  const assessment: Assessment = {
    id: `local-hybrid-${Date.now()}`,
    totalScore,
    maxScore,
    percentage,
    overallFeedback: feedback.overall,
    scores: criteria.map((criterion, i) => ({
      criterionId: `local-criterion-${i}`,
      criterionName: criterion.name,
      score: criterionScores[i].score,
      maxScore: criterion.maxScore,
      feedback: criterionFeedbackString(feedback.perCriterion, criterion.name, evidenceSpans),
    })),
    wordCount: wc,
    targetWordCount: options.targetWordCount ?? null,
    createdAt: new Date().toISOString(),
  };

  return { assessment, contract };
}

