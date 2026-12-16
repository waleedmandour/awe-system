#!/usr/bin/env node
/**
 * ─── Mock Gemini API server for offline benchmark dry-runs (G2 support) ──────
 *
 * Emulates just enough of the generateContent API to exercise the COMPLETE
 * assessment pipeline — harness → auth → route → SDK → consensus →
 * deterministic normalization → evaluation logging → export — without any
 * network access to Google. This validates benchmark MACHINERY only:
 * the scores are SYNTHETIC (seeded hash-based) and must never be presented
 * as model quality measurements.
 *
 * Usage:
 *   MOCK_PORT=9777 node scripts/eval/mock-gemini-server.mjs &
 *   # then run the app with the endpoint override:
 *   AWE_GENAI_BASE_URL=http://localhost:9777 GEMINI_API_KEY=mock-key npm run dev
 *   # and the harness as usual (scripts/eval/run-batch.mjs)
 *
 * Behaviour:
 *  - Answers any POST path ending in :generateContent (covers AI Studio and
 *    Vertex AI/Express path shapes of both SDK generations).
 *  - Extracts the canonical criterion names from the request's
 *    generationConfig.responseSchema (the enum constraint the app declares),
 *    so returned criteria match what the route's post-processing expects.
 *  - Per-criterion maxima are parsed from "(N marks)" near the criterion
 *    name in the prompt; fallback max is 6.
 *  - Scores are deterministic per (prompt, criterion, call index) with a
 *    seeded base level per essay plus small per-call jitter (MOCK_VARIANCE,
 *    default ±0.5 of a half-step scale) so repetition variance, consensus
 *    medians and the reliability statistics have non-degenerate input.
 *  - Reports plausible usageMetadata and finishReason STOP.
 *
 * Node >= 18, no dependencies.
 */

import http from 'http';
import { createHash } from 'crypto';

const PORT = parseInt(process.env.MOCK_PORT || '9777', 10);
const VARIANCE = parseFloat(process.env.MOCK_VARIANCE || '0.5');

let callCounter = 0;

/** Collect every string enum in the schema; the longest one is the criteria list. */
function criteriaFromSchema(schema) {
  const enums = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.enum) && node.enum.length >= 2 && node.enum.every((v) => typeof v === 'string')) {
      enums.push(node.enum);
    }
    for (const key of ['items', 'properties']) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    }
    if (Array.isArray(node.anyOf)) node.anyOf.forEach(walk);
    if (Array.isArray(node.oneOf)) node.oneOf.forEach(walk);
  })(schema);
  if (enums.length === 0) return null;
  return enums.sort((a, b) => b.length - a.length)[0];
}

/** Parse "(N marks)" maxima from the prompt, matched loosely to criterion names. */
function maximaFromPrompt(prompt, names) {
  const marks = [];
  const re = /\((\d{1,2})\s*marks?\)/gi;
  let m;
  while ((m = re.exec(prompt)) !== null) marks.push(parseInt(m[1], 10));
  // Heuristic: the rubric lists maxima in the same order as the criteria.
  return names.map((_, i) => (i < marks.length ? marks[i] : marks[marks.length - 1] ?? 6));
}

function seededScore(seedBase, criterion, callIdx, max) {
  const h = createHash('sha256').update(`${seedBase}:${criterion}:${callIdx}`).digest();
  const base = h[0] / 255; // stable per essay
  const jitter = (h[1] / 255 - 0.5) * 2 * VARIANCE;
  const raw = (0.3 + 0.55 * base + jitter) * max;
  return Math.round(Math.max(0, Math.min(max, raw)) * 2) / 2;
}

/**
 * Canonical criteria sets of the AWE apps (prisma of truth: the routes'
 * FOUNDATION_RUBRICS / CREDIT_CRITERIA). Selected by signature phrases in the
 * prompt when the responseSchema carries no enum of criterion names.
 */
const KNOWN_CRITERIA_SETS = [
  {
    test: /Task Response/,
    criteria: [
      ['Task Response', 6],
      ['Coherence and Cohesion', 6],
      ['Lexical Resource', 6],
      ['Grammatical Range and Accuracy', 6],
    ],
  },
  {
    test: /Task Achievement/,
    criteria: [
      ['Task Achievement', 5],
      ['Coherence & Cohesion', 5],
      ['Lexical Resource', 5],
      ['Grammatical Range & Accuracy', 5],
    ],
  },
];

function knownCriteriaFromPrompt(prompt) {
  for (const set of KNOWN_CRITERIA_SETS) {
    if (set.test.test(prompt)) return set.criteria.map(([name, max]) => ({ name, max }));
  }
  return null;
}

function buildAssessment(body) {
  const contents = Array.isArray(body?.contents) ? body.contents : [];
  const prompt = contents
    .map((c) => (typeof c === 'string' ? c : (c.parts || []).map((p) => p.text || '').join('\n')))
    .join('\n');
  const genCfg = body?.generationConfig || {};
  const known = knownCriteriaFromPrompt(prompt);
  const names = criteriaFromSchema(genCfg.responseSchema) ||
    (known ? known.map((c) => c.name) : ['Content & Task Achievement', 'Organisation', 'Language']);
  const maxima = known
    ? known.map((c) => c.max)
    : maximaFromPrompt(prompt, names);
  const seedBase = createHash('sha256').update(prompt.slice(0, 4000)).digest('hex').slice(0, 16);
  const callIdx = ++callCounter;

  const scores = names.map((name, i) => {
    const max = Math.max(1, Math.min(50, maxima[i] || 6));
    return {
      criterionName: name,
      score: seededScore(seedBase, name, callIdx, max),
      maxScore: max,
      justification: `MOCK dry-run assessment for ${name} — synthetic seeded score, not model output.`,
      strengths: 'MOCK: synthetic strengths statement (mock-gemini-server).',
      mistakes: [{ quote: 'mock quote', explanation: 'MOCK: synthetic mistake explanation (mock-gemini-server).' }],
      suggestions: 'MOCK: synthetic suggestion (mock-gemini-server).',
      feedback: `Justification: MOCK dry-run assessment for ${name}.\nStrengths: MOCK synthetic strengths.\nMistakes: "mock quote": MOCK synthetic explanation.\nSuggestions: MOCK synthetic suggestion.`,
    };
  });

  const total = Math.round(scores.reduce((s, c) => s + c.score, 0) * 2) / 2;
  return {
    assessment: {
      scores,
      totalScore: total,
      overallFeedback: 'MOCK dry-run assessment — synthetic response from scripts/eval/mock-gemini-server.mjs; NOT real model output.',
      offTopicClassification: 'on-topic',
    },
    usageMeta: {
      promptTokenCount: Math.ceil(prompt.length / 4),
      candidatesTokenCount: Math.ceil(JSON.stringify(scores).length / 4),
    },
    callIdx,
  };
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || !req.url?.includes(':generateContent')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 404, message: `mock: unsupported ${req.method} ${req.url}` } }));
    return;
  }
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    try {
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 400, message: 'mock: invalid JSON body' } }));
        return;
      }
      const model = (req.url.match(/models\/([^:]+)/) || [])[1] || 'unknown';
      const { assessment, usageMeta, callIdx } = buildAssessment(body);
      const text = JSON.stringify(assessment);
      console.log(`[mock-gemini #${callIdx}] ${model} ${req.url} → total=${assessment.totalScore} criteria=${assessment.scores.length}`);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: { parts: [{ text }], role: 'model' },
          finishReason: 'STOP',
          index: 0,
        }],
        usageMetadata: {
          promptTokenCount: usageMeta.promptTokenCount,
          candidatesTokenCount: usageMeta.candidatesTokenCount,
          totalTokenCount: usageMeta.promptTokenCount + usageMeta.candidatesTokenCount,
        },
        modelVersion: model,
        mock: true,
      }));
    } catch (err) {
      // A malformed request must never kill the mock server.
      console.error('[mock-gemini] handler error:', err?.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 500, message: `mock: ${err?.message}` } }));
      }
    }
  });
});

server.listen(PORT, () => console.log(`[mock-gemini] listening on :${PORT} — synthetic benchmark responses only`));
