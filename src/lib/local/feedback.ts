/**
 * ─── AWE System — Feedback assembly (Arm L, spec §10.3 step 5) ───────────────
 *
 * Feedback is assembled ONLY from verified evidence (Tier A) or rubric-linked
 * templates (Tier B), at most two sentences per criterion. The "correction
 * leakage" rule from the cloud prompt is enforced structurally here: template
 * feedback never contains rewritten student sentences, and LLM comments pass
 * through evidence verification first (FB1's automatic metrics ride on this).
 */

import type { AnalyzerFeatures } from './analyzers';
import type { ContractCriterionScore, ContractEvidenceSpan, FeedbackMode } from './contract';

export interface FeedbackCriterionInput {
  criterionName: string;
  maxScore: number;
  score: number;
  /** LLM justification (Tier A) — used only in llm mode. */
  llmJustification?: string | null;
  /** Verified evidence quotes available for this criterion. */
  verifiedQuotes: string[];
}

export interface FeedbackAssemblyInput {
  mode: FeedbackMode;
  criteria: FeedbackCriterionInput[];
  features: AnalyzerFeatures;
  topic?: string | null;
}

export interface AssembledFeedback {
  perCriterion: Record<string, string>;
  overall: string;
}

function bandLanguage(ratio: number): { strength: string; focus: string } {
  if (ratio >= 0.8) {
    return {
      strength: 'clearly demonstrated in the text',
      focus: 'extend range and precision to reach the top band',
    };
  }
  if (ratio >= 0.6) {
    return {
      strength: 'present and mostly controlled',
      focus: 'add more precise vocabulary and vary sentence openings',
    };
  }
  if (ratio >= 0.4) {
    return {
      strength: 'partially present',
      focus: 'check accuracy against the rubric descriptors before submitting',
    };
  }
  if (ratio >= 0.2) {
    return {
      strength: 'limited',
      focus: 'work through one rubric descriptor at a time with short practice pieces',
    };
  }
  return {
    strength: 'not yet evident in this draft',
    focus: 'focus on the task basics: answer the prompt, use paragraphs, re-read for errors',
  };
}

function templateForCriterion(input: FeedbackCriterionInput, features: AnalyzerFeatures): string {
  const ratio = input.maxScore > 0 ? input.score / input.maxScore : 0;
  const { strength, focus } = bandLanguage(ratio);
  const evidence = input.verifiedQuotes[0];
  const evidenceClause = evidence ? ` Evidence seen: "${truncate(evidence, 60)}".` : ' No direct evidence quote was available.';
  return `${input.criterionName}: ${strength}${evidenceClause} Next step — ${focus} (band ${input.score}/${input.maxScore}).`;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function assembleFeedback(input: FeedbackAssemblyInput): AssembledFeedback {
  const perCriterion: Record<string, string> = {};
  for (const criterion of input.criteria) {
    if (input.mode === 'llm' && criterion.llmJustification && criterion.verifiedQuotes.length > 0) {
      perCriterion[criterion.criterionName] = truncate(criterion.llmJustification, 280);
    } else if (input.mode === 'llm' && criterion.llmJustification) {
      // LLM comment without verifiable evidence → downgraded to a template
      // sentence so no unverifiable claim reaches the student.
      perCriterion[criterion.criterionName] = templateForCriterion(criterion, input.features);
    } else {
      perCriterion[criterion.criterionName] = templateForCriterion(criterion, input.features);
    }
  }

  const sentences: string[] = [];
  const wc = input.features.wordCount;
  const target = input.features.wordCountDirection;
  if (target === 'below') sentences.push(`Your text is ${wc} words — below the target range, so length was reflected in the score.`);
  if (target === 'above') sentences.push(`Your text is ${wc} words — above the target range; the rubric's word-count rule was applied.`);
  if (input.features.spellingErrorRate != null && input.features.spellingErrorRate > 0.08) {
    sentences.push(`A spell-check pass found frequent spelling issues (${Math.round(input.features.spellingErrorRate * 100)}% of words) — proofreading will lift both vocabulary and grammar bands.`);
  }
  if (input.features.paragraphs.count < 2 && wc > 80) {
    sentences.push('Try splitting your writing into two or three paragraphs so each idea stands clearly.');
  }
  if (sentences.length === 0) {
    sentences.push('Overall the markers of the target band are visible in your draft — keep practising against the rubric descriptors.');
  }
  return { perCriterion, overall: sentences.slice(0, 2).join(' ') };
}

/** Convert a LocalScoringResult's per-criterion feedback into the app's Score shape strings. */
export function criterionFeedbackString(perCriterion: Record<string, string>, criterionName: string, evidence: ContractEvidenceSpan[]): string {
  const parts: string[] = [];
  const justification = perCriterion[criterionName];
  if (justification) parts.push(`Justification: ${justification}`);
  const verified = evidence.filter((s) => s.verified).slice(0, 2);
  if (verified.length > 0) {
    parts.push(`Evidence: ${verified.map((s) => `"${truncate(s.quote, 60)}"`).join(', ')}`);
  }
  return parts.join('\n\n') || 'No feedback provided.';
}
