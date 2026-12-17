#!/usr/bin/env node
/**
 * CLI wrapper for the Stage C perturbation engine (see lib/perturbations.mjs).
 *   node scripts/eval/make-perturbations.mjs            # regenerate manifest
 *   node scripts/eval/make-perturbations.mjs --check    # verify manifest is current (CI)
 */
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { buildVariantManifest, invariantChecks } from './lib/perturbations.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, '..', '..', 'data', 'corpus', 'synthetic', 'manifest.json');

const manifest = buildVariantManifest();
if (process.argv.includes('--check')) {
  const existing = readFileSync(OUT, 'utf8');
  const regenerated = JSON.stringify(manifest, null, 2) + '\n';
  if (existing !== regenerated) {
    console.error('manifest.json is stale — rerun without --check to regenerate.');
    process.exit(1);
  }
  console.log(`OK: manifest is current (${manifest.entries.length} entries)`);
} else {
  writeFileSync(OUT, JSON.stringify(manifest, null, 2) + '\n');
  const problems = invariantChecks(manifest);
  const counts = {};
  for (const e of manifest.entries) counts[e.synthetic?.variantType ?? 'base'] = (counts[e.synthetic?.variantType ?? 'base'] ?? 0) + 1;
  console.log(`Wrote ${OUT} — ${manifest.entries.length} entries`);
  console.log(JSON.stringify(counts, null, 2));
  if (problems.length > 0) {
    console.error('INVARIANT FAILURES:\n' + problems.join('\n'));
    process.exit(1);
  }
  console.log('Invariant checks passed.');
}
