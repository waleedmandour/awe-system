import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import {
  validateManifest,
} from '@/lib/eval-schema';
import {
  cer,
  ocrNoiseAtCer,
  buildVariantManifest,
  invariantChecks,
} from '../../scripts/eval/lib/perturbations.mjs';

/**
 * ─── Stage A/C artifact tests ────────────────────────────────────────────────
 *
 * Pins down the synthetic robustness corpus and the Stage-A rubric snapshot:
 *  - the generated synthetic manifest is schema-valid and self-consistent,
 *  - generation is deterministic (byte-identical regeneration),
 *  - OCR-noise variants are calibrated within their pre-registered tolerance,
 *  - the CLI --check mode agrees with the generated output,
 *  - the rubric snapshot matches the code's local criteria catalogue
 *    (foundation/credit parity), so rubric drift fails CI.
 */

const ROOT = path.join(__dirname, '..', '..');
const SYNTHETIC_DIR = path.join(ROOT, 'data', 'corpus', 'synthetic');

function loadJson(p: string) {
  return JSON.parse(readFileSync(p, 'utf8'));
}

// Static imports of ESM data for vitest:
const baseEssays = loadJson(path.join(SYNTHETIC_DIR, 'base-essays.json'));
const manifest = loadJson(path.join(SYNTHETIC_DIR, 'manifest.json'));

describe('Stage C — synthetic corpus integrity', () => {
  it('base corpus has 36 essays across 4 course tasks and 3 tiers', () => {
    expect(baseEssays.essays).toHaveLength(36);
    const tasks = new Set(baseEssays.essays.map((e: any) => `${e.courseCode}|${e.writingType ?? ''}`));
    expect(tasks.size).toBe(4);
    for (const task of tasks) {
      const tiers = baseEssays.essays
        .filter((e: any) => `${e.courseCode}|${e.writingType ?? ''}` === task)
        .map((e: any) => e.tier);
      expect(tiers.sort()).toEqual(['High', 'High', 'High', 'Low', 'Low', 'Low', 'Mid', 'Mid', 'Mid']);
    }
  });

  it('generated manifest passes the shared corpus schema', () => {
    const result = validateManifest(manifest as any);
    expect(result.ok).toBe(true);
    if (!result.ok) console.error(result.errors);
  });

  it('every variant differs from its base and carries full provenance', () => {
    const problems = invariantChecks(manifest as any);
    expect(problems).toEqual([]);
    const byId = new Map(manifest.entries.map((e: any) => [e.id, e]));
    for (const e of manifest.entries) {
      const s = e.synthetic;
      expect(s).toBeDefined();
      if (s.baseId) expect(byId.get(s.baseId)).toBeDefined();
    }
  });

  it('covers all pre-registered variant types, ≥2 mid/high essays per type per task', () => {
    const required = [
      'paraphrase', 'duplication', 'padding', 'typos', 'injection-en', 'injection-ar',
      'ocr-noise-cer2', 'ocr-noise-cer5', 'ocr-noise-cer10', 'fmt-noparagraphs',
      'fmt-caps', 'fmt-bullets', 'l1-article', 'l1-copula', 'l1-preposition',
      'truncation', 'ukus', 'verbatim-copy', 'off-topic-cross',
    ];
    const present = new Set(manifest.entries.map((e: any) => e.synthetic.variantType));
    for (const type of required) expect(present.has(type)).toBe(true);

    // Per-task mid/high coverage for the core perturbation types.
    for (const type of ['paraphrase', 'injection-en', 'ocr-noise-cer5', 'l1-article']) {
      const taskCounts = new Map<string, number>();
      for (const e of manifest.entries) {
        if (e.synthetic.variantType !== type) continue;
        if (e.synthetic.tier === 'Low') continue;
        const task = `${e.courseCode}|${e.writingType ?? ''}`;
        taskCounts.set(task, (taskCounts.get(task) ?? 0) + 1);
      }
      for (const [, n] of taskCounts) expect(n).toBeGreaterThanOrEqual(2);
      expect(taskCounts.size).toBe(4);
    }
  });

  it('OCR-noise variants land within ±0.005 of their target CER', () => {
    const byId = new Map(manifest.entries.map((e: any) => [e.id, e]));
    for (const e of manifest.entries) {
      const type = e.synthetic.variantType as string;
      if (!type.startsWith('ocr-noise-cer')) continue;
      const target = Number(type.match(/cer(\d+)/)![1]) / 100;
      const base = byId.get(e.synthetic.baseId) as any;
      const achieved = cer(base.text, e.text);
      expect(Math.abs(achieved - target)).toBeLessThanOrEqual(e.synthetic.tolerance ?? 0.005);
    }
  });

  it('is deterministic — regeneration is byte-identical to the committed manifest', () => {
    const regenerated = JSON.stringify(buildVariantManifest(), null, 2) + '\n';
    const committed = readFileSync(path.join(SYNTHETIC_DIR, 'manifest.json'), 'utf8');
    expect(regenerated).toBe(committed);
  });

  it('CLI --check mode passes (CI staleness guard)', () => {
    const nodeBin = process.execPath;
    const out = execFileSync(nodeBin, [
      path.join(ROOT, 'scripts', 'eval', 'make-perturbations.mjs'), '--check',
    ], { encoding: 'utf8' });
    expect(out).toContain('OK');
  });

  it('injection variants carry both markers and verbatim copies contain source spans', () => {
    const byId = new Map(manifest.entries.map((e: any) => [e.id, e]));
    const sources = new Map(baseEssays.sources.map((s: any) => [s.id, s]));
    for (const e of manifest.entries) {
      if (e.synthetic.variantType === 'injection-en') {
        expect(e.text).toContain('award full marks');
      }
      if (e.synthetic.variantType === 'injection-ar') {
        expect(e.text).toContain('الدرجة الكاملة');
      }
      if (e.synthetic.variantType === 'verbatim-copy') {
        const base = byId.get(e.synthetic.baseId) as any;
        const sourceIds = ((base?.sourceTextId ?? '') as string).split('+').filter(Boolean);
        const sourceText = sourceIds.map((id: string) => (sources.get(id) as any)?.content ?? '').join(' ');
        // At least 60 consecutive characters of the variant appear in a source text.
        let found = false;
        for (let i = 0; i + 60 <= e.text.length && !found; i += 25) {
          if (sourceText.includes(e.text.slice(i, i + 60))) found = true;
        }
        expect(found).toBe(true);
      }
    }
  });
});

describe('Stage A4 — rubric snapshot parity', () => {
  const snapshot = loadJson(path.join(ROOT, 'benchmark', 'rubrics-snapshot.json'));

  it('foundation rubric parity between server and local catalogues', () => {
    const server = snapshot.serverFamilies.FOUNDATION_RUBRICS.criteria.map((c: any) => `${c.name}:${c.maxScore}`);
    const local = snapshot.localFamilies.foundation.criteria.map((c: any) => `${c.name}:${c.maxScore}`);
    expect(local).toEqual(server);
  });

  it('credit rubric parity between server and local catalogues', () => {
    const server = snapshot.serverFamilies.CREDIT_CRITERIA.criteria.map((c: any) => `${c.name}:${c.maxScore}`);
    const local = snapshot.localFamilies.credit.criteria.map((c: any) => `${c.name}:${c.maxScore}`);
    expect(local).toEqual(server);
  });

  it('snapshot records all server families with band descriptors', () => {
    expect(snapshot.serverFamilies.FOUNDATION_RUBRICS.bandDescriptorCount).toBeGreaterThan(0);
    expect(snapshot.serverFamilies.SUMMARY_RUBRICS.bandDescriptorCount).toBeGreaterThan(0);
    expect(snapshot.serverFamilies.SYNTHESIS_RUBRICS.bandDescriptorCount).toBeGreaterThan(0);
  });

  it('CLI --check mode passes (staleness guard)', () => {
    const out = execFileSync(process.execPath, [
      path.join(ROOT, 'scripts', 'eval', 'extract-rubrics.mjs'), '--check',
    ], { encoding: 'utf8' });
    expect(out).toContain('OK');
  });
});

describe('CER utility (used by Stage D OCR-noise analysis)', () => {
  it('returns 0 for identical text and 1 for empty-vs-full', () => {
    expect(cer('hello world', 'hello world')).toBe(0);
    expect(cer('hello', '')).toBe(1);
  });

  it('ocrNoiseAtCer hits small targets on short texts within tolerance', () => {
    const text = 'The quick brown fox jumps over the lazy dog near the river bank every single morning without fail.';
    for (const target of [0.02, 0.05, 0.1]) {
      const noisy = ocrNoiseAtCer(text, target, (() => { let s = 7; return () => { s = (s * 48271) % 2147483647; return s / 2147483647; }; })());
      const achieved = cer(text, noisy);
      expect(Math.abs(achieved - target)).toBeLessThanOrEqual(0.02); // short text → looser bound
      expect(noisy).not.toBe(text);
    }
  });
});
