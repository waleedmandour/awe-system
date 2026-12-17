#!/usr/bin/env node
/**
 * ─── AWE System — Baseline Lock Generator (Stage A1) ────────────────────────
 *
 * Writes benchmark/BASELINE.lock: the exact environment a benchmark run was
 * performed against, so any future run can be compared honestly.
 * Content: commit SHA, package-lock hash, Node/npm versions, OS, date, and
 * the pinned model/SDK identifiers. Regenerate whenever the lock is updated
 * (i.e. at the start of each benchmark campaign — never mid-campaign).
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { execSync } from 'child_process';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');
const OUT = join(ROOT, 'benchmark', 'BASELINE.lock');

function sha256File(path) {
  if (!existsSync(path)) return null;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function git(args) {
  try {
    return execSync(`git ${args}`, { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const lock = {
  $id: 'awe-baseline-lock',
  description: 'Stage A1 baseline lock (see benchmark/PATHS.md). Regenerated only at campaign start; CI never rewrites it.',
  repo: git('config --get remote.origin.url')?.replace(/\/\/[^@]*@/, '//***@') ?? 'unknown',
  commit: git('rev-parse HEAD'),
  branch: git('rev-parse --abbrev-ref HEAD'),
  dirty: git('status --porcelain') !== '',
  createdAt: new Date().toISOString(),
  environment: {
    node: process.version,
    npm: execSync('npm --version', { encoding: 'utf8' }).trim(),
    platform: `${process.platform} ${process.arch}`,
  },
  files: {
    packageLockSha256: sha256File(join(ROOT, 'package-lock.json')),
    rubricsSnapshotSha256: sha256File(join(ROOT, 'benchmark', 'rubrics-snapshot.json')),
  },
  pinnedModels: {
    mediapipeTasksGenai: pkg.dependencies?.['@mediapipe/tasks-genai'] ?? null,
    googleGenerativeAi: pkg.dependencies?.['@google/generative-ai'] ?? null,
    cloudTiersSource: 'src/lib/config.ts (CLOUD_ASSESSMENT_TIERS, exact ids, no aliases)',
    cloudTiersSha256: sha256File(join(ROOT, 'src', 'lib', 'config.ts')),
  },
};

writeFileSync(OUT, JSON.stringify(lock, null, 2) + '\n');
console.log(`Wrote ${OUT} — commit ${lock.commit ?? 'unknown'}${lock.dirty ? ' (DIRTY WORKTREE!)' : ''}`);
if (lock.dirty) {
  console.error('Note: the worktree has uncommitted changes; regenerate the lock after committing.');
}
