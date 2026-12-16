/**
 * ─── Benchmark instrumentation: rubric/prompt versioning (G6) ─────────────────
 *
 * Every logged evaluation run and every /api/assess response carries this
 * identifier, so scores can always be traced back to the exact rubric wording,
 * response schema, and post-processing rules that produced them.
 *
 * VERSIONING CONTRACT:
 *  - Bump the patch number (v1.0.x) for wording/criterion clarifications that
 *    do not change scoring expectations.
 *  - Bump the minor number (v1.x.0) when criteria, maxima, or off-topic rules
 *    change in ways that can shift scores.
 *  - Record every bump in data/corpus/CHANGELOG.md alongside the corpus
 *    version that was used, so system-vs-human analyses stay attributable.
 */

export const RUBRIC_VERSION = 'awe-squ-rubrics-v1.0.0';
export const RUBRIC_VERSION_DATE = '2026-12-16';
export const RUBRIC_VERSION_ID = `${RUBRIC_VERSION}+${RUBRIC_VERSION_DATE}`;

export const RUBRIC_DESCRIPTION =
  'SQU Foundations & Credit rubrics as implemented in src/app/api/assess/route.ts ' +
  '(Foundation FP0230/FP0340/FP0450/FP0603; FP0560 summary & synthesis; ' +
  'LANC2160 summary & synthesis; LANC1070; LANC2146), including deterministic ' +
  'post-processing (criteria normalization, clamping to 0.5 steps, word-count gates).';
