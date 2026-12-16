import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import path from 'path';
import { validateManifest } from '@/lib/eval-schema';

/**
 * ─── Corpus module integrity tests (G3/G14) ──────────────────────────────────
 *
 * Ensures the versioned gold-standard corpus module stays loadable and
 * schema-valid. CI runs these offline (no API keys needed), so a broken
 * manifest can never reach the batch harness mid-benchmark.
 */

const CORPUS_DIR = path.resolve(__dirname, '../../data/corpus');

describe('gold-standard corpus module integrity', () => {
  it('ships the governance README and JSON schema', () => {
    expect(existsSync(path.join(CORPUS_DIR, 'README.md'))).toBe(true);
    expect(existsSync(path.join(CORPUS_DIR, 'manifest.schema.json'))).toBe(true);
    const schema = JSON.parse(readFileSync(path.join(CORPUS_DIR, 'manifest.schema.json'), 'utf-8'));
    expect(schema.title).toContain('Corpus Manifest');
    expect(schema.required).toEqual(expect.arrayContaining(['version', 'entries']));
  });

  it('provides a schema-valid structural example manifest', () => {
    const examplePath = path.join(CORPUS_DIR, 'manifest.example.json');
    expect(existsSync(examplePath)).toBe(true);
    const manifest = JSON.parse(readFileSync(examplePath, 'utf-8'));
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest._comment).toContain('EXAMPLE ONLY');
    const result = validateManifest(manifest);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('rejects a corrupted example (tamper check — validator is actually wired in)', () => {
    const manifest = JSON.parse(readFileSync(path.join(CORPUS_DIR, 'manifest.example.json'), 'utf-8'));
    manifest.entries[0].id = manifest.entries[1].id;
    expect(validateManifest(manifest).ok).toBe(false);
  });

  it('validates the ACTIVE manifest when present (fails loudly if it drifted)', () => {
    const activePath = path.join(CORPUS_DIR, 'manifest.json');
    if (!existsSync(activePath)) {
      // Corpus not yet populated — the module must still be complete without it.
      return;
    }
    const manifest = JSON.parse(readFileSync(activePath, 'utf-8'));
    const result = validateManifest(manifest);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });
});
