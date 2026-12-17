#!/usr/bin/env node
/**
 * ─── AWE System — Rubric Snapshot Extractor (Stage A4) ──────────────────────
 *
 * Extracts every rubric family (criteria names, max scores, band descriptors
 * where present) from the two sources of truth:
 *   1. src/app/api/assess/route.ts          (server / cloud path)
 *   2. src/lib/local-llm-service.ts         (local path catalogue)
 *
 * and writes benchmark/rubrics-snapshot.json. The snapshot is hashed into
 * BASELINE.lock and cross-checked by src/__tests__/rubric-snapshot.test.ts,
 * which fails CI if the code rubrics drift without regenerating the snapshot.
 *
 * Usage: node scripts/eval/extract-rubrics.mjs [--check]
 */

import { readFileSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const ROUTE = join(ROOT, 'src', 'app', 'api', 'assess', 'route.ts');
const LOCAL = join(ROOT, 'src', 'lib', 'local-llm-service.ts');
const OUT = join(ROOT, 'benchmark', 'rubrics-snapshot.json');

/**
 * Extract `name: 'X'` / `maxScore: N` pairs from a source slice, in order.
 * Band descriptor keys ('0-1.5', '2-2.5', …) are counted where a criterion
 * embeds a `rubric:` map (server-side families). Descriptions are
 * deliberately NOT captured — they contain apostrophes that make mechanical
 * extraction brittle; the authoritative description text stays in the code.
 */
function extractCriteria(slice) {
  const criteria = [];
  const re = /name:\s*'([^']+)'\s*,\s*(?:maxScore|max):\s*(\d+(?:\.\d+)?)/g;
  let match;
  while ((match = re.exec(slice)) !== null) {
    criteria.push({ name: match[1], maxScore: Number(match[2]) });
  }
  return criteria;
}

/** Slice from `const KEY = {` to its brace-balanced closing `};`. */
function sliceConst(source, familyKey) {
  const startMatch = source.match(new RegExp(`const\\s+${familyKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*[\\[{]`));
  if (!startMatch) return null;
  const open = startMatch[0].slice(-1);
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  for (let i = startMatch.index + startMatch[0].length - 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return source.slice(startMatch.index, i + 1);
    }
  }
  return source.slice(startMatch.index, startMatch.index + 8000);
}

function extractRouteFamily(source, familyKey) {
  const slice = sliceConst(source, familyKey);
  if (!slice) return null;
  return {
    criteria: extractCriteria(slice),
    bandDescriptorCount: (slice.match(/'[\d.]+(-[\d.]+)?':\s*'/g) ?? []).length,
  };
}

function extractLocalFamily(source, familyKey) {
  // Local families are object KEYS inside LOCAL_RUBRIC_CRITERIA (`foundation: [`).
  const startMatch = source.match(new RegExp(`\\b${familyKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*\\[`));
  if (!startMatch) return null;
  let depth = 0;
  for (let i = startMatch.index + startMatch[0].length - 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return { criteria: extractCriteria(source.slice(startMatch.index, i + 1)) };
    }
  }
  return null;
}

export function buildSnapshot() {
  const route = readFileSync(ROUTE, 'utf8');
  const local = readFileSync(LOCAL, 'utf8');

  const serverFamilies = {};
  for (const key of [
    'FOUNDATION_RUBRICS', 'FOUNDATION_SUMMARY_RUBRICS', 'CREDIT_CRITERIA',
    'SUMMARY_CRITERIA', 'SUMMARY_RUBRICS', 'SYNTHESIS_CRITERIA', 'SYNTHESIS_RUBRICS',
    'FP0560_SYNTHESIS_CRITERIA', 'FP0560_SYNTHESIS_RUBRICS',
    'LANC2146_CRITERIA', 'LANC2146_RUBRICS',
  ]) {
    const family = extractRouteFamily(route, key);
    if (family && family.criteria.length > 0) serverFamilies[key] = family;
  }

  const localFamilies = {};
  for (const key of [
    'foundation', 'fp0560Synthesis', 'fp0560Summary', 'summary', 'synthesis', 'lanc2146', 'credit',
  ]) {
    const family = extractLocalFamily(local, key);
    if (family && family.criteria.length > 0) localFamilies[key] = family;
  }

  const snapshot = {
    $id: 'awe-rubrics-snapshot',
    description: 'Stage A4 rubric snapshot: criteria names, max scores and descriptor counts extracted mechanically from the two sources of truth. Regenerate with scripts/eval/extract-rubrics.mjs whenever rubric code changes; CI cross-checks it.',
    generatedAt: new Date().toISOString().slice(0, 10),
    sources: {
      server: 'src/app/api/assess/route.ts',
      local: 'src/lib/local-llm-service.ts',
    },
    serverFamilies,
    localFamilies,
  };
  snapshot.sha256 = createHash('sha256')
    .update(JSON.stringify({ serverFamilies, localFamilies }))
    .digest('hex');
  return snapshot;
}

if (process.argv[1] && process.argv[1].endsWith('extract-rubrics.mjs')) {
  const snapshot = buildSnapshot();
  if (process.argv.includes('--check')) {
    const existing = readFileSync(OUT, 'utf8');
    const prev = JSON.parse(existing);
    if (prev.sha256 !== snapshot.sha256) {
      console.error('rubrics-snapshot.json is stale — rerun without --check.');
      process.exit(1);
    }
    console.log(`OK: rubric snapshot current (sha256 ${snapshot.sha256.slice(0, 12)}…, generated ${prev.generatedAt})`);
  } else {
    writeFileSync(OUT, JSON.stringify(snapshot, null, 2) + '\n');
    console.log(`Wrote ${OUT} (sha256 ${snapshot.sha256.slice(0, 12)}…)`);
    for (const [k, v] of Object.entries(snapshot.serverFamilies)) {
      console.log(`  server ${k}: ${v.criteria.length} criteria, ${v.bandDescriptorCount} band descriptors`);
    }
    for (const [k, v] of Object.entries(snapshot.localFamilies)) {
      console.log(`  local  ${k}: ${v.criteria.length} criteria`);
    }
  }
}
