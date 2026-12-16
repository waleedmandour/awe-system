#!/usr/bin/env node
/**
 * ─── Benchmark harness: offline batch evaluation (G2) ────────────────────────
 *
 * Drives the deployed (or locally running) AWE API against a versioned
 * gold-standard corpus (data/corpus/), with repetition and resumability, and
 * writes machine-readable JSONL records for scripts/analysis/agreement.py.
 *
 * Node >= 18 (uses global fetch). No npm dependencies.
 *
 * Usage:
 *   AWE_BASE_URL=http://localhost:3000 \
 *   AWE_AUTH_TOKEN=<research bearer token, teacher app> \
 *   AWE_API_KEY=<Gemini API key, student app body auth> \
 *   AWE_CORPUS=data/corpus/manifest.json \
 *   node scripts/eval/run-batch.mjs [--mode assess|ocr] [--reps 3] [--tag my-run]
 *
 * Environment:
 *   AWE_BASE_URL    Base URL of the app (default http://localhost:3000)
 *   AWE_AUTH_TOKEN  Optional Bearer token (awe-system2 RESEARCH_TOKEN path)
 *   AWE_API_KEY     Optional Gemini API key sent in the body (awe-system)
 *   AWE_CORPUS      Path to corpus manifest (default data/corpus/manifest.json)
 *   AWE_OUT_DIR     Output directory (default .eval/batch-<timestamp>)
 *
 * The harness sends batchId / essayId / repetition alongside every request;
 * both apps echo them into the server-side evaluation log so the client-side
 * JSONL and the server-side .eval/runs.jsonl can be joined for auditing.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'fs';
import path from 'path';

const BASE_URL = (process.env.AWE_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const AUTH_TOKEN = process.env.AWE_AUTH_TOKEN || '';
const API_KEY = process.env.AWE_API_KEY || '';
const CORPUS = process.env.AWE_CORPUS || 'data/corpus/manifest.json';

// ── CLI args ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
const MODE = argv.includes('--ocr') ? 'ocr' : argValue('--mode', 'assess');
const REPS = argv.includes('--reps') ? Math.max(1, parseInt(argValue('--reps', ''), 10) || 1) : 0;
const TAG = (argValue('--tag', '') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
const RUN_TAG = TAG || new Date().toISOString().replace(/[:.]/g, '-');

const OUT_DIR = process.env.AWE_OUT_DIR || path.join('.eval', `batch-${MODE}-${RUN_TAG}`);
const RESULTS_JSONL = path.join(OUT_DIR, 'results.jsonl');
const STATE_FILE = path.join(OUT_DIR, 'state.json');
const REPORT_FILE = path.join(OUT_DIR, 'report.json');

const REQUEST_TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 5;

function log(msg) {
  console.log(`[run-batch ${new Date().toISOString()}] ${msg}`);
}

function loadCorpus() {
  if (!existsSync(CORPUS)) {
    console.error(`Corpus manifest not found: ${CORPUS}`);
    console.error('Create data/corpus/manifest.json (see data/corpus/README.md and manifest.schema.json).');
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(CORPUS, 'utf-8'));
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    console.error('Manifest has no entries.');
    process.exit(1);
  }
  return manifest;
}

/** Resumability: completed "essayId:rep" keys survive re-runs. */
function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf-8'));
  } catch {
    return { completed: [] };
  }
}
function saveState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

async function postJson(endpoint, payload) {
  const headers = { 'Content-Type': 'application/json' };
  if (AUTH_TOKEN) headers['Authorization'] = `Bearer ${AUTH_TOKEN}`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(`${BASE_URL}${endpoint}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (res.status === 429) {
        const retryAfter = parseFloat(res.headers.get('retry-after') || '') || 30 * attempt;
        log(`429 rate limited — waiting ${retryAfter}s (attempt ${attempt}/${MAX_ATTEMPTS})`);
        clearTimeout(timer);
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        continue;
      }

      const bodyText = await res.text();
      let body;
      try {
        body = JSON.parse(bodyText);
      } catch {
        body = { raw: bodyText.slice(0, 2000) };
      }
      return { status: res.status, body };
    } catch (err) {
      if (err?.name === 'AbortError') {
        log(`Request timeout after ${REQUEST_TIMEOUT_MS}ms (attempt ${attempt}/${MAX_ATTEMPTS})`);
      } else {
        log(`Network error: ${err?.message} (attempt ${attempt}/${MAX_ATTEMPTS})`);
      }
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, 10_000 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: 0, body: { error: 'all attempts failed' } };
}

/** Character Error Rate via Levenshtein distance (OCR ground-truth comparison). */
function cer(reference, hypothesis) {
  const r = reference.replace(/\s+/g, ' ').trim();
  const h = hypothesis.replace(/\s+/g, ' ').trim();
  if (!r.length) return h.length ? 1 : 0;
  const prev = new Array(h.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= r.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= h.length; j++) {
      const temp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (r[i - 1] === h[j - 1] ? 0 : 1));
      diag = temp;
    }
  }
  return prev[h.length] / r.length;
}

async function runAssessEntry(entry, rep, batchId) {
  const payload = {
    text: entry.text,
    courseCode: entry.courseCode,
    writingType: entry.writingType ?? undefined,
    topic: entry.topic ?? undefined,
    sourceTextId: entry.sourceTextId ?? undefined,
    batchId,
    essayId: entry.id,
    repetition: rep,
  };
  if (API_KEY) payload.apiKey = API_KEY;
  return postJson('/api/assess', payload);
}

async function runOcrEntry(entry, rep, batchId) {
  const images = (entry.images || []).map((p) => {
    const abs = path.isAbsolute(p) ? p : path.resolve(path.dirname(path.resolve(CORPUS)), p);
    if (!existsSync(abs)) throw new Error(`Scan file not found: ${p}`);
    const mime = abs.endsWith('.png') ? 'image/png' : abs.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    return { base64: readFileSync(abs).toString('base64'), mimeType: mime };
  });
  const payload = { images, batchId, essayId: entry.id, repetition: rep };
  return postJson('/api/ocr', payload);
}

async function main() {
  const manifest = loadCorpus();
  const state = loadState();
  const done = new Set(state.completed);
  mkdirSync(OUT_DIR, { recursive: true });

  const batchId = `batch-${MODE}-${RUN_TAG}`;
  const results = [];

  log(`Mode=${MODE} corpus="${manifest.version}" entries=${manifest.entries.length} reps=${REPS || 'per-manifest'}`);
  log(`Base URL: ${BASE_URL}`);
  log(`Output:   ${RESULTS_JSONL}`);

  for (const entry of manifest.entries) {
    if (MODE === 'ocr' && !entry.images) continue;
    if (MODE === 'assess' && entry.images && !entry.text) continue;

    const reps = REPS || Math.max(1, parseInt(entry.repetitions ?? '1', 10) || 1);
    for (let rep = 1; rep <= reps; rep++) {
      const key = `${entry.id}:${rep}`;
      if (done.has(key)) {
        log(`Skipping completed ${key}`);
        continue;
      }

      const t0 = Date.now();
      let outcome;
      try {
        outcome = MODE === 'ocr' ? await runOcrEntry(entry, rep, batchId) : await runAssessEntry(entry, rep, batchId);
      } catch (err) {
        outcome = { status: 0, body: { error: err?.message || String(err) } };
      }
      const latencyMs = Date.now() - t0;

      const record = {
        batchId,
        essayId: entry.id,
        repetition: rep,
        mode: MODE,
        corpusVersion: manifest.version,
        rubricVersion: outcome.body?.meta?.rubricVersion ?? null,
        httpStatus: outcome.status,
        latencyMs,
        request: { courseCode: entry.courseCode, writingType: entry.writingType ?? null },
        usage: outcome.body?.usage ?? null,
        response: outcome.body?.assessment ?? outcome.body?.text ?? outcome.body ?? null,
        cer: null,
      };

      if (MODE === 'ocr' && entry.ocrGroundTruth) {
        const gtPath = path.isAbsolute(entry.ocrGroundTruth)
          ? entry.ocrGroundTruth
          : path.resolve(path.dirname(path.resolve(CORPUS)), entry.ocrGroundTruth);
        try {
          const gt = readFileSync(gtPath, 'utf-8');
          const hyp = typeof record.response === 'string' ? record.response : record.response?.text ?? '';
          record.cer = cer(gt, hyp);
        } catch (err) {
          log(`Ground truth missing for ${entry.id}: ${err?.message}`);
        }
      }

      writeFileSync(RESULTS_JSONL, JSON.stringify(record) + '\n', { flag: 'a' });
      results.push(record);
      state.completed.push(key);
      saveState(state);

      log(`${outcome.status === 200 ? 'OK ' : 'ERR'} ${key} status=${outcome.status} latency=${latencyMs}ms` +
        (record.cer !== null ? ` cer=${record.cer.toFixed(4)}` : ''));
    }
  }

  // ── Aggregate report (over ALL runs recorded for this batchId, so resumed
  //    invocations merge with earlier ones instead of producing an empty
  //    report when everything was already completed) ─────────────────────────
  try {
    const prior = [];
    for (const line of readFileSync(RESULTS_JSONL, 'utf-8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.batchId === batchId) prior.push(rec);
      } catch { /* skip malformed line */ }
    }
    if (prior.length > results.length) {
      results.length = 0;
      results.push(...prior);
    }
  } catch { /* results file absent — aggregate this invocation only */ }

  const byEssay = new Map();
  for (const r of results) {
    if (r.httpStatus !== 200) continue;
    if (!byEssay.has(r.essayId)) byEssay.set(r.essayId, []);
    const total = r.response?.totalScore;
    if (typeof total === 'number') byEssay.get(r.essayId).push(total);
  }
  const report = {
    batchId,
    mode: MODE,
    corpusVersion: manifest.version,
    baseUrl: BASE_URL,
    generatedAt: new Date().toISOString(),
    runs: results.length,
    failures: results.filter((r) => r.httpStatus !== 200).length,
    meanTotalPerEssay: Object.fromEntries(
      [...byEssay.entries()].map(([id, totals]) => [
        id,
        { mean: totals.reduce((a, b) => a + b, 0) / totals.length, sd: sd(totals), reps: totals.length },
      ])
    ),
    meanCer: MODE === 'ocr' && results.some((r) => r.cer !== null)
      ? results.filter((r) => r.cer !== null).reduce((a, r) => a + r.cer, 0) / results.filter((r) => r.cer !== null).length
      : null,
  };
  writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2));
  log(`Done. ${report.runs} runs, ${report.failures} failures. Report: ${REPORT_FILE}`);
}

function sd(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
