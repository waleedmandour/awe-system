#!/usr/bin/env node
/**
 * ─── Benchmark tooling: OCR accuracy vs ground truth (G12) ───────────────────
 *
 * Computes Character Error Rate (CER) and Word Error Rate (WER) between an
 * OCR output (e.g. /api/ocr responses captured by run-batch.mjs) and a human
 * verified transcription. Ground-truth transcriptions live in the corpus
 * (data/corpus/, `ocrGroundTruth` field per scan entry).
 *
 * Node >= 18, no dependencies.
 *
 * Usage:
 *   node scripts/eval/ocr-accuracy.mjs --reference groundtruth.txt --hypothesis ocr-output.txt
 *   node scripts/eval/ocr-accuracy.mjs --results .eval/batch-ocr-<tag>/results.jsonl
 *     (computes per-essay CER/WER for batch records; requires the corpus
 *      manifest via AWE_CORPUS to locate the ground-truth files)
 *
 * CER = Levenshtein(reference_chars, hypothesis_chars) / len(reference_chars)
 * WER = Levenshtein(reference_words, hypothesis_words) / len(reference_words)
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import path from 'path';

const argv = process.argv.slice(2);
function argValue(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}

function levenshtein(a, b) {
  const prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = temp;
    }
  }
  return prev[b.length];
}

function normalizeText(t) {
  // Collapse whitespace, normalize curly quotes/dashes, strip page artefacts
  return t
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function errorRates(reference, hypothesis) {
  const r = normalizeText(reference);
  const h = normalizeText(hypothesis);
  const rChars = r.replace(/\s+/g, '');
  const hChars = h.replace(/\s+/g, '');
  const rWords = r.split(/\s+/).filter(Boolean);
  const hWords = h.split(/\s+/).filter(Boolean);
  const cer = rChars.length ? levenshtein(rChars, hChars) / rChars.length : (hChars.length ? 1 : 0);
  const wer = rWords.length ? levenshtein(rWords, hWords) / rWords.length : (hWords.length ? 1 : 0);
  return { cer, wer, refChars: rChars.length, hypChars: hChars.length, refWords: rWords.length, hypWords: hWords.length };
}

function main() {
  const refPath = argValue('--reference');
  const hypPath = argValue('--hypothesis');
  const resultsPath = argValue('--results');
  const outPath = argValue('--out');

  if (refPath && hypPath) {
    const stats = errorRates(readFileSync(refPath, 'utf-8'), readFileSync(hypPath, 'utf-8'));
    const report = { reference: refPath, hypothesis: hypPath, ...stats };
    console.log(JSON.stringify(report, null, 2));
    if (outPath) writeFileSync(outPath, JSON.stringify(report, null, 2));
    return;
  }

  if (resultsPath) {
    const corpus = process.env.AWE_CORPUS || 'data/corpus/manifest.json';
    const manifest = JSON.parse(readFileSync(corpus, 'utf-8'));
    const gtByEssay = new Map(
      manifest.entries.filter((e) => e.ocrGroundTruth).map((e) => [e.id, e.ocrGroundTruth])
    );
    const corpusDir = path.dirname(path.resolve(corpus));

    const perEssay = [];
    for (const line of readFileSync(resultsPath, 'utf-8').split('\n').filter(Boolean)) {
      const rec = JSON.parse(line);
      const gtRel = gtByEssay.get(rec.essayId);
      if (!gtRel) continue;
      const gtAbs = path.isAbsolute(gtRel) ? gtRel : path.resolve(corpusDir, gtRel);
      if (!existsSync(gtAbs)) {
        console.error(`missing ground truth for ${rec.essayId}: ${gtRel}`);
        continue;
      }
      const hyp = typeof rec.response === 'string' ? rec.response : rec.response?.text ?? '';
      const stats = errorRates(readFileSync(gtAbs, 'utf-8'), hyp);
      perEssay.push({ essayId: rec.essayId, repetition: rec.repetition, ...stats });
    }

    if (perEssay.length === 0) {
      console.error('No records matched corpus ground truth.');
      process.exit(1);
    }
    const meanCER = perEssay.reduce((a, r) => a + r.cer, 0) / perEssay.length;
    const meanWER = perEssay.reduce((a, r) => a + r.wer, 0) / perEssay.length;
    const report = { resultsFile: resultsPath, essays: perEssay.length, meanCER, meanWER, perEssay };
    console.log(JSON.stringify({ essays: perEssay.length, meanCER, meanWER }, null, 2));
    if (outPath) writeFileSync(outPath, JSON.stringify(report, null, 2));
    else {
      const out = path.join(path.dirname(resultsPath), 'ocr-accuracy.json');
      writeFileSync(out, JSON.stringify(report, null, 2));
      console.log(`Full report: ${out}`);
    }
    return;
  }

  console.error('Provide --reference + --hypothesis, or --results <batch results.jsonl>');
  process.exit(1);
}

main();
