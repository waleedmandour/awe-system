/**
 * ─── Benchmark instrumentation: response/manifest shape validators (G3) ──────
 *
 * Offline, dependency-free validators used by:
 *  - the golden-set regression tests (src/__tests__/, run in CI via `npm test`)
 *  - the evaluation logging path (defense in depth — malformed payloads are
 *    still logged, but flagged with validation errors)
 *  - data/corpus manifest integrity checks
 *
 * Keeping these checks in a shared module means the same rules that gate CI
 * also describe what a "well-formed" assessment is for the reliability
 * analysis in scripts/analysis/agreement.py.
 */

export interface ShapeValidationResult {
  ok: boolean;
  errors: string[];
}

function fail(errors: string[], message: string): void {
  errors.push(message);
}

/** Round to the nearest 0.5 (the grading granularity used across the app). */
export function roundToHalf(value: number): number {
  return Math.round(value * 2) / 2;
}

/**
 * Validate the normalized assessment payload returned by /api/assess.
 * `payload` is the full response body: { success, assessment: {...}, ... }.
 */
export function validateAssessmentShape(payload: unknown): ShapeValidationResult {
  const errors: string[] = [];
  if (!payload || typeof payload !== 'object') {
    fail(errors, 'payload is not an object');
    return { ok: false, errors };
  }
  const body = payload as Record<string, any>;

  if (body.success !== true) fail(errors, 'success is not true');
  const assessment = body.assessment;
  if (!assessment || typeof assessment !== 'object') {
    fail(errors, 'assessment is missing or not an object');
    return { ok: false, errors };
  }

  const scores = assessment.scores;
  if (!Array.isArray(scores) || scores.length === 0) {
    fail(errors, 'assessment.scores must be a non-empty array');
    return { ok: false, errors };
  }

  let total = 0;
  let maxTotal = 0;
  scores.forEach((s: any, i: number) => {
    const label = `scores[${i}]`;
    if (!s || typeof s !== 'object') {
      fail(errors, `${label} is not an object`);
      return;
    }
    if (typeof s.criterionName !== 'string' || !s.criterionName.trim()) {
      fail(errors, `${label}.criterionName must be a non-empty string`);
    }
    const maxScore = Number(s.maxScore);
    if (!Number.isFinite(maxScore) || maxScore <= 0) {
      fail(errors, `${label}.maxScore must be a positive number`);
    } else {
      const score = Number(s.score);
      if (!Number.isFinite(score) || score < 0 || score > maxScore) {
        fail(errors, `${label}.score must be within [0, maxScore]`);
      } else if (Math.abs(score - roundToHalf(score)) > 1e-9) {
        fail(errors, `${label}.score must be a multiple of 0.5`);
      }
    }
    if (typeof s.feedback !== 'string' || !s.feedback.trim()) {
      fail(errors, `${label}.feedback must be a non-empty string`);
    }
    total += Number(s.score) || 0;
    maxTotal += Number(s.maxScore) || 0;
  });

  // Totals must equal the sum of the criterion scores (deterministic math).
  const expectedTotal = roundToHalf(total);
  if (Math.abs(Number(assessment.totalScore) - expectedTotal) > 1e-6) {
    fail(errors, `totalScore (${assessment.totalScore}) does not equal sum of scores (${expectedTotal})`);
  }
  if (Math.abs(Number(assessment.maxScore) - maxTotal) > 1e-6) {
    fail(errors, `maxScore (${assessment.maxScore}) does not equal sum of maxScores (${maxTotal})`);
  }

  const percentage = Number(assessment.percentage);
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    fail(errors, 'percentage must be within [0, 100]');
  } else if (maxTotal > 0 && Math.abs(percentage - Math.round((expectedTotal / maxTotal) * 100)) > 1e-6) {
    fail(errors, 'percentage does not match totalScore/maxScore');
  }

  if (typeof assessment.overallFeedback !== 'string' || !assessment.overallFeedback.trim()) {
    fail(errors, 'overallFeedback must be a non-empty string');
  }
  const wordCount = Number(assessment.wordCount);
  if (!Number.isInteger(wordCount) || wordCount <= 0) {
    fail(errors, 'wordCount must be a positive integer');
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Validate a versioned gold-standard corpus manifest (data/corpus/).
 * Entries carry either `text` (typed essays) or `images` (paths to page scans)
 * plus optional reference data: expert referenceScore and OCR ground truth.
 */
export function validateManifest(manifest: unknown): ShapeValidationResult {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object') {
    fail(errors, 'manifest is not an object');
    return { ok: false, errors };
  }
  const m = manifest as Record<string, any>;

  if (typeof m.version !== 'string' || !m.version.trim()) {
    fail(errors, 'version must be a non-empty string (semver of the corpus)');
  }
  if (!Array.isArray(m.entries) || m.entries.length === 0) {
    fail(errors, 'entries must be a non-empty array');
    return { ok: false, errors };
  }

  const seenIds = new Set<string>();
  m.entries.forEach((e: any, i: number) => {
    const label = `entries[${i}]`;
    if (!e || typeof e !== 'object') {
      fail(errors, `${label} is not an object`);
      return;
    }
    if (typeof e.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(e.id)) {
      fail(errors, `${label}.id must match [A-Za-z0-9][A-Za-z0-9_-]*`);
    } else if (seenIds.has(e.id)) {
      fail(errors, `${label}.id "${e.id}" is duplicated — essay IDs must be unique`);
    } else {
      seenIds.add(e.id);
    }

    if (typeof e.courseCode !== 'string' || !e.courseCode.trim()) {
      fail(errors, `${label}.courseCode must be a non-empty string`);
    }

    const hasText = typeof e.text === 'string' && e.text.trim().length > 0;
    const hasImages = Array.isArray(e.images) && e.images.length > 0 && e.images.every((p: unknown) => typeof p === 'string' && p.length > 0);
    if (!hasText && !hasImages) {
      fail(errors, `${label} must carry either non-empty "text" or a non-empty "images" array of paths`);
    }
    if (hasImages && typeof e.ocrGroundTruth !== 'string') {
      fail(errors, `${label} is a scan entry and must include "ocrGroundTruth" (path to the human-verified transcription)`);
    }

    if (e.writingType !== undefined && e.writingType !== null && typeof e.writingType !== 'string') {
      fail(errors, `${label}.writingType must be a string when present`);
    }

    if (e.referenceScore !== undefined && e.referenceScore !== null) {
      const r = e.referenceScore;
      if (!r || typeof r !== 'object') {
        fail(errors, `${label}.referenceScore must be an object`);
      } else {
        const score = Number(r.score);
        const maxScore = Number(r.maxScore);
        if (!Number.isFinite(score) || score < 0) fail(errors, `${label}.referenceScore.score must be >= 0`);
        if (!Number.isFinite(maxScore) || maxScore <= 0) fail(errors, `${label}.referenceScore.maxScore must be > 0`);
        if (Number.isFinite(score) && Number.isFinite(maxScore) && score > maxScore) {
          fail(errors, `${label}.referenceScore.score exceeds referenceScore.maxScore`);
        }
        if (Math.abs(score - roundToHalf(score)) > 1e-9) {
          fail(errors, `${label}.referenceScore.score must be a multiple of 0.5`);
        }
        if (typeof r.raterId !== 'string' || !r.raterId.trim()) {
          fail(errors, `${label}.referenceScore.raterId must identify the expert rater`);
        }
      }
    }

    const reps = e.repetitions ?? 1;
    if (!Number.isInteger(reps) || reps < 1) {
      fail(errors, `${label}.repetitions must be a positive integer`);
    }
  });

  return { ok: errors.length === 0, errors };
}
