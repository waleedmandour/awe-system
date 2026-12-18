#!/usr/bin/env node
/**
 * ─── AWE System — Feedback-quality metrics (Stage FB1, audit item 4) ─────────
 *
 * Computes the automatic feedback-quality metrics from run-batch JSONL:
 *   - quote-grounding rate: share of quoted spans in feedback that are
 *     verifiable in the essay (exact match after normalization, or fuzzy
 *     ≥ 0.9 for OCR-level noise),
 *   - unverifiable-quote counts (the ones an evidence-verification layer
 *     would drop),
 *   - feedback coverage (criteria with feedback / criteria scored),
 *   - length statistics.
 *
 * Reads run-batch JSONL records: each line carries request.text (the essay)
 * and response fields (overallFeedback / scores[].feedback). Output: JSON
 * summary (and per-run rows when --out-rows is given). Standalone — no app
 * imports — so it can analyse Arm C and Arm L runs alike.
 *
 * Usage: node scripts/analysis/feedback-quality.mjs --in results.jsonl [--out summary.json] [--fuzzy 0.9]
 */

import { readFileSync, writeFileSync } from 'fs';

// ── normalization + matching (mirror of src/lib/local/verify.ts semantics) ──

function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9'\s]/g, '')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return Math.max(m, n);
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

function similarity(a, b) {
  if (!a.length && !b.length) return 1;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
}

function locateQuote(essayText, quote, fuzzyThreshold) {
  const essay = normalize(essayText);
  const needle = normalize(quote);
  if (needle.length < 3) return { verified: false, similarity: null };
  if (essay.includes(needle)) return { verified: true, similarity: null };
  const windowLow = Math.max(3, Math.floor(needle.length * 0.8));
  const windowHigh = Math.ceil(needle.length * 1.2);
  let best = 0;
  for (let len = windowLow; len <= windowHigh; len += Math.max(1, Math.floor(needle.length * 0.05))) {
    for (let start = 0; start + len <= essay.length; start += 8) {
      best = Math.max(best, similarity(needle, essay.slice(start, start + len)));
      if (best === 1) return { verified: true, similarity: null };
    }
  }
  return { verified: best >= fuzzyThreshold, similarity: best >= fuzzyThreshold ? best : null };
}

// ── extraction ───────────────────────────────────────────────────────────────

function extractQuotes(feedback) {
  const quotes = [];
  for (const match of feedback.match(/"([^"]{4,120})"/g) ?? []) {
    quotes.push(match.slice(1, -1));
  }
  return quotes;
}

function analyseRun(record, fuzzyThreshold) {
  const essayText = record?.request?.text ?? '';
  const feedback =
    typeof record?.response?.overallFeedback === 'string' ? record.response.overallFeedback : '';
  const criteria = Array.isArray(record?.response?.scores) ? record.response.scores : [];
  const feedbackPerCriterion = criteria.filter(
    (s) => typeof s?.feedback === 'string' && s.feedback.trim().length > 0
  );

  const quotes = [...extractQuotes(feedback), ...criteria.flatMap((s) => extractQuotes(s?.feedback ?? ''))];
  const uniqueQuotes = [...new Set(quotes.map((q) => q.trim()))].filter((q) => q.length >= 4);
  const verdicts = uniqueQuotes.map((q) => locateQuote(essayText, q, fuzzyThreshold));
  const verified = verdicts.filter((v) => v.verified).length;

  const lengths = [feedback.length, ...criteria.map((s) => (typeof s?.feedback === 'string' ? s.feedback.length : 0))]
    .filter((n) => n > 0);
  const sorted = [...lengths].sort((a, b) => a - b);

  return {
    essayId: record?.essayId ?? record?.request?.essayId ?? null,
    criteriaScored: criteria.length,
    criteriaWithFeedback: feedbackPerCriterion.length,
    coverage: criteria.length === 0 ? null : Number((feedbackPerCriterion.length / criteria.length).toFixed(4)),
    totalQuotes: uniqueQuotes.length,
    verifiedQuotes: verified,
    groundingRate: uniqueQuotes.length === 0 ? 1 : Number((verified / uniqueQuotes.length).toFixed(4)),
    unverifiableQuotes: uniqueQuotes.length - verified,
    feedbackChars: lengths.reduce((a, b) => a + b, 0),
    medianFeedbackChars: sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : sorted[sorted.length / 2 - 1] ?? 0,
  };
}

function mean(values) {
  return values.length === 0 ? null : Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4));
}

export function analyseFeedbackQuality(records, { fuzzyThreshold = 0.9 } = {}) {
  const rows = records.map((r) => analyseRun(r, fuzzyThreshold));
  const grounded = rows.filter((r) => r.totalQuotes > 0);
  return {
    $id: 'awe-feedback-quality',
    runs: rows.length,
    aggregate: {
      meanGroundingRate: mean(grounded.map((r) => r.groundingRate)),
      meanCoverage: mean(rows.map((r) => r.coverage).filter((v) => v != null)),
      totalQuotes: rows.reduce((s, r) => s + r.totalQuotes, 0),
      totalUnverifiableQuotes: rows.reduce((s, r) => s + r.unverifiableQuotes, 0),
      runsWithUnverifiableQuotes: rows.filter((r) => r.unverifiableQuotes > 0).length,
      meanFeedbackChars: mean(rows.map((r) => r.feedbackChars)),
    },
    rows,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

if (process.argv[1] && process.argv[1].endsWith('feedback-quality.mjs')) {
  const argOf = (name, fallback) => {
    const i = process.argv.indexOf(name);
    return i === -1 ? fallback : process.argv[i + 1];
  };
  const inputPath = argOf('--in', null);
  if (!inputPath) {
    console.error('Usage: node scripts/analysis/feedback-quality.mjs --in results.jsonl [--out summary.json] [--fuzzy 0.9]');
    process.exit(2);
  }
  const records = readFileSync(inputPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  const fuzzy = Number(argOf('--fuzzy', '0.9'));
  const summary = analyseFeedbackQuality(records, { fuzzyThreshold: fuzzy });

  const outPath = argOf('--out', null);
  if (outPath) writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary.aggregate, null, 2));
}
