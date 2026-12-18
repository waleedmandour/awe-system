#!/usr/bin/env node
/**
 * ─── AWE System — Self-hosted runtime fetcher (audit risk 3) ─────────────────
 *
 * The MediaPipe tasks-genai WASM binaries are ~27 MB per variant — too large
 * to commit. They are fetched at INSTALL time into public/vendor/ (gitignored,
 * same-origin at runtime) and verified against the SHA-256 hashes pinned in
 * benchmark/runtime-manifest.json. The small ESM bundle (genai_bundle.mjs, 60
 * KB) IS committed. Result: no third-party CDN is ever contacted at RUNTIME,
 * and every byte of runtime code is hash-verified (audit risk 3: the worker
 * previously imported code from jsdelivr/unpkg with an unpkg fallback and no
 * integrity check).
 *
 * Usage: node scripts/fetch-runtime-assets.mjs [--force]
 * Hooked as `postinstall` in package.json (dev, CI and deployment builds all
 * get the same verified files).
 *
 * Offline installs: the script exits 0 with a warning when files are already
 * present and hash-verified; it fails the install only when files are MISSING
 * and cannot be fetched — deployments without network never build correctly
 * anyway.
 */

import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const VERSION = '0.10.29';
const VENDOR_DIR = join(ROOT, 'public', 'vendor', 'mediapipe', VERSION);
const WASM_DIR = join(VENDOR_DIR, 'wasm');
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'benchmark', 'runtime-manifest.json'), 'utf8'));
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-genai@${VERSION}`;

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function verifyFile(role, absolutePath, expected) {
  if (!existsSync(absolutePath)) return false;
  const actual = sha256File(absolutePath);
  if (actual !== expected) {
    throw new Error(
      `Runtime integrity check FAILED for ${role}: expected ${expected.slice(0, 12)}…, file hashes to ${actual.slice(0, 12)}… — delete the file and re-run to refetch from the pinned source.`
    );
  }
  return true;
}

async function fetchFile(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, buf);
}

let fetched = 0;
let verified = 0;
for (const asset of MANIFEST.assets) {
  const dest = join(ROOT, asset.path);
  mkdirSync(dirname(dest), { recursive: true });
  if (verifyFile(asset.path, dest, asset.sha256)) {
    verified += 1;
    continue;
  }
  if (process.argv.includes('--verify-only')) {
    throw new Error(`Missing runtime asset ${asset.path} — run: node scripts/fetch-runtime-assets.mjs`);
  }
  const url = asset.source ?? `${CDN}/${asset.path.replace(`public/vendor/mediapipe/${VERSION}/`, '')}`;
  await fetchFile(url, dest);
  verifyFile(asset.path, dest, asset.sha256);
  fetched += 1;
}

console.log(
  `Runtime assets OK (${VERSION}): ${verified} verified, ${fetched} fetched — all SHA-256 matches benchmark/runtime-manifest.json`
);
