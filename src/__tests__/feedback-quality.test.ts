import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'fs';
import path from 'path';
import os from 'os';
import { analyseFeedbackQuality } from '../../scripts/analysis/feedback-quality.mjs';

/**
 * ─── FB1 feedback-quality tooling (audit item: "add the missing
 * feedback-quality tooling") ──────────────────────────────────────────────────
 *
 * The tool computes quote-grounding and coverage metrics from run-batch JSONL.
 * The fixture here is built from the SYNTHETIC corpus essays (tooling test —
 * the algorithmic components themselves are validated against real
 * public-domain text in external-data.test.ts).
 */

const ROOT = path.join(__dirname, '..', '..');

function makeRecord(essayText: string, overall: string, perCriterion: { feedback: string }[]) {
  return {
    essayId: `fb-${Math.random().toString(36).slice(2, 8)}`,
    request: { text: essayText },
    response: {
      overallFeedback: overall,
      scores: perCriterion.map((c, i) => ({ criterionName: `Criterion ${i}`, score: 3, maxScore: 6, feedback: c.feedback })),
    },
  };
}

const ESSAY =
  'My daily routine is built around consistency. I wake up at half past five and review vocabulary while the kettle boils.';

describe('feedback-quality metrics', () => {
  it('measures grounding, coverage and lengths on constructed records', () => {
    const records = [
      makeRecord(
        ESSAY,
        'Well organised. Evidence seen: "I wake up at half past five". Keep going.',
        [{ feedback: 'Direct quote: "review vocabulary".' }, { feedback: 'No quotes here.' }]
      ),
      makeRecord(
        ESSAY,
        'The essay claims "I sailed across the Atlantic twice" which never appears.',
        [{ feedback: 'Invented: "the kettle sings at dawn".' }, { feedback: 'ok' }]
      ),
    ];
    const summary = analyseFeedbackQuality(records);
    expect(summary.runs).toBe(2);
    expect(summary.rows[0].totalQuotes).toBe(2);
    expect(summary.rows[0].groundingRate).toBe(1);
    expect(summary.rows[0].coverage).toBe(1);
    expect(summary.rows[1].totalQuotes).toBe(2);
    expect(summary.rows[1].groundingRate).toBe(0);
    expect(summary.rows[1].unverifiableQuotes).toBe(2);
    expect(summary.aggregate.totalUnverifiableQuotes).toBe(2);
    expect(summary.aggregate.meanGroundingRate).toBeCloseTo(0.5, 2);
    expect(summary.aggregate.runsWithUnverifiableQuotes).toBe(1);
  });

  it('CLI runs end-to-end on a JSONL file and writes the summary', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fb-quality-'));
    const jsonl = path.join(dir, 'results.jsonl');
    const records = [
      makeRecord(ESSAY, 'Quote: "I wake up at half past five".', [{ feedback: 'x' }, { feedback: 'y' }, { feedback: 'z' }, { feedback: 'w' }]),
    ];
    writeFileSync(jsonl, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const outPath = path.join(dir, 'summary.json');
    const stdout = execFileSync(process.execPath, [
      path.join(ROOT, 'scripts', 'analysis', 'feedback-quality.mjs'),
      '--in', jsonl,
      '--out', outPath,
    ], { encoding: 'utf8' });
    expect(stdout).toContain('"meanGroundingRate": 1');
    const written = JSON.parse(readFileSync(outPath, 'utf8'));
    expect(written.$id).toBe('awe-feedback-quality');
    expect(written.runs).toBe(1);
    expect(written.rows[0].coverage).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });
});
