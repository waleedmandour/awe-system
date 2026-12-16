import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fsp, mkdtempSync } from 'fs';
import path from 'path';
import os from 'os';
import {
  validateAssessmentShape,
  validateManifest,
} from '@/lib/eval-schema';
import {
  logEvaluationRun,
  resolveEvalLogPath,
} from '@/lib/eval-logger';
import { RUBRIC_VERSION_ID } from '@/lib/prompt-version';
import goldenAssessment from './fixtures/golden-assessment.json';

/**
 * ─── Golden-set regression tests (G14) ───────────────────────────────────────
 *
 * Offline, key-free tests that run in CI (`npm test`) and pin down the
 * benchmark contract:
 *  - a golden assessment fixture passes the shared shape validator,
 *  - malformed payloads are rejected with actionable errors,
 *  - the versioned corpus manifest example is schema-valid,
 *  - the evaluation logger round-trips records to JSONL when enabled.
 */

const golden = goldenAssessment as any;

describe('validateAssessmentShape (golden assessment contract)', () => {
  it('accepts the golden assessment fixture', () => {
    const result = validateAssessmentShape(golden);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('rejects a payload with success=false', () => {
    const result = validateAssessmentShape({ ...golden, success: false });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('success'))).toBe(true);
  });

  it('rejects an empty scores array', () => {
    const broken = structuredClone(golden);
    broken.assessment.scores = [];
    const result = validateAssessmentShape(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('non-empty array'))).toBe(true);
  });

  it('rejects a score above maxScore', () => {
    const broken = structuredClone(golden);
    broken.assessment.scores[0].score = broken.assessment.scores[0].maxScore + 1;
    expect(validateAssessmentShape(broken).ok).toBe(false);
  });

  it('rejects scores that are not multiples of 0.5', () => {
    const broken = structuredClone(golden);
    broken.assessment.scores[1].score = 2.3;
    const result = validateAssessmentShape(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('multiple of 0.5'))).toBe(true);
  });

  it('rejects a totalScore that does not match the sum of criterion scores', () => {
    const broken = structuredClone(golden);
    broken.assessment.totalScore += 0.5;
    expect(validateAssessmentShape(broken).ok).toBe(false);
  });

  it('rejects an inconsistent percentage', () => {
    const broken = structuredClone(golden);
    broken.assessment.percentage = 999;
    expect(validateAssessmentShape(broken).ok).toBe(false);
  });

  it('rejects a score entry with an empty criterionName', () => {
    const broken = structuredClone(golden);
    broken.assessment.scores[0].criterionName = '   ';
    expect(validateAssessmentShape(broken).ok).toBe(false);
  });
});

describe('validateManifest (versioned corpus contract)', () => {
  const validManifest = {
    version: '1.0.0',
    entries: [
      {
        id: 'LANC2160-syn-001',
        courseCode: 'LANC2160',
        writingType: 'synthesis',
        text: 'Student essay text…',
        referenceScore: { score: 9, maxScore: 15, raterId: 'expert-01' },
        repetitions: 3,
      },
      {
        id: '0230-scan-001',
        courseCode: '0230',
        images: ['scans/0230-scan-001-p1.jpg'],
        ocrGroundTruth: 'ground-truth/0230-scan-001.txt',
      },
    ],
  };

  it('accepts a manifest with typed and scan entries', () => {
    expect(validateManifest(validManifest)).toEqual({ ok: true, errors: [] });
  });

  it('rejects duplicate essay IDs', () => {
    const broken = structuredClone(validManifest);
    broken.entries[1].id = 'LANC2160-syn-001';
    const result = validateManifest(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('duplicated'))).toBe(true);
  });

  it('rejects scan entries without OCR ground truth', () => {
    const broken = structuredClone(validManifest);
    delete broken.entries[1].ocrGroundTruth;
    const result = validateManifest(broken);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('ocrGroundTruth'))).toBe(true);
  });

  it('rejects entries that are neither text nor scans', () => {
    const broken = structuredClone(validManifest);
    delete broken.entries[0].text;
    expect(validateManifest(broken).ok).toBe(false);
  });

  it('rejects reference scores out of range or off the 0.5 grid', () => {
    const over = structuredClone(validManifest);
    (over.entries[0] as any).referenceScore.score = 16;
    expect(validateManifest(over).ok).toBe(false);

    const offGrid = structuredClone(validManifest);
    (offGrid.entries[0] as any).referenceScore.score = 9.3;
    expect(validateManifest(offGrid).ok).toBe(false);
  });

  it('rejects a manifest without a version', () => {
    const broken = structuredClone(validManifest);
    (broken as any).version = '';
    expect(validateManifest(broken).ok).toBe(false);
  });
});

describe('eval-logger (server-side evaluation logging)', () => {
  let tmpDir: string;
  const prevEnabled = process.env.AWE_EVAL_LOG;
  const prevDir = process.env.AWE_EVAL_DIR;

  beforeAll(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'awe-eval-test-'));
  });

  afterAll(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true });
    if (prevEnabled === undefined) delete process.env.AWE_EVAL_LOG;
    else process.env.AWE_EVAL_LOG = prevEnabled;
    if (prevDir === undefined) delete process.env.AWE_EVAL_DIR;
    else process.env.AWE_EVAL_DIR = prevDir;
  });

  it('returns null and writes nothing when disabled', async () => {
    process.env.AWE_EVAL_LOG = '0';
    process.env.AWE_EVAL_DIR = tmpDir;
    const written = await logEvaluationRun({
      runId: 'disabled-run',
      mode: 'assess',
      response: golden.assessment,
    });
    expect(written).toBeNull();
    const files = await fsp.readdir(tmpDir).catch(() => []);
    expect(files).toEqual([]);
  });

  it('writes and round-trips a JSONL record when enabled', async () => {
    process.env.AWE_EVAL_LOG = '1';
    process.env.AWE_EVAL_DIR = tmpDir;
    const written = await logEvaluationRun({
      runId: 'test-run-1',
      batchId: 'batch-test',
      essayId: 'LANC2160-syn-001',
      repetition: 2,
      mode: 'assess',
      courseCode: 'LANC2160',
      modelId: 'gemini-2.5-flash',
      rubricVersion: RUBRIC_VERSION_ID,
      promptHash: 'deadbeefdeadbeef',
      latencyMs: 1234,
      promptTokens: 100,
      outputTokens: 500,
      totalTokens: 600,
      response: golden.assessment,
    });

    expect(written).toBe(path.join(tmpDir, 'runs.jsonl'));
    const jsonl = await fsp.readFile(written as string, 'utf-8');
    const parsed = JSON.parse(jsonl.trim().split('\n').pop() as string);
    expect(parsed.runId).toBe('test-run-1');
    expect(parsed.mode).toBe('assess');
    expect(parsed.rubricVersion).toBe(RUBRIC_VERSION_ID);
    expect(parsed.createdAt).toBeTruthy();
    expect(parsed.response.scores.length).toBe(golden.assessment.scores.length);
    // Privacy invariant: the logger must never receive essay text.
    expect(JSON.stringify(parsed)).not.toContain('Student essay text');
  });
});
