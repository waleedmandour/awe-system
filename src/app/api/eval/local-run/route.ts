import { NextRequest, NextResponse } from 'next/server';
import { EVAL_LOG_ENABLED, logEvaluationRun } from '@/lib/eval-logger';

/**
 * ─── Benchmark instrumentation: local-LLM run logging (G13) ──────────────────
 *
 * POST /api/eval/local-run — receives PRIVACY-SAFE telemetry from on-device
 * assessments (src/lib/local-llm-service.ts) so local-LLM benchmark runs can
 * be analysed with the same reliability pipeline as cloud runs.
 *
 * Privacy contract (enforced here, not just by the client):
 *  - Only a strict whitelist of fields is accepted: score numbers, criterion
 *    names, model/device metadata. Any payload field outside the whitelist is
 *    silently dropped, and `text`/`essay`-like fields are never read — the
 *    essay and its feedback never leave the browser in local mode.
 *  - The endpoint persists nothing unless AWE_EVAL_LOG=1.
 */
export const dynamic = 'force-dynamic';

/**
 * In-memory rate limiter (per IP). Benchmark spam protection for an
 * unauthenticated telemetry endpoint: 30 requests / minute / IP, and the map
 * is pruned so it cannot grow unbounded.
 */
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt < now) {
    if (rateBuckets.size > 10_000) {
      for (const [k, b] of rateBuckets) if (b.resetAt < now) rateBuckets.delete(k);
    }
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_MAX;
}

export async function POST(request: NextRequest) {
  // AUDIT hardening: (a) same-origin only — browsers always send Origin on
  // cross-site POSTs, so a missing Origin means a non-browser client;
  // (b) per-IP rate limit; (c) request-size cap.
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin && host) {
    try {
      if (new URL(origin).host !== host) {
        return NextResponse.json({ error: 'Cross-origin telemetry rejected.' }, { status: 403 });
      }
    } catch {
      return NextResponse.json({ error: 'Invalid Origin header.' }, { status: 400 });
    }
  }
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';
  if (rateLimited(ip)) {
    return NextResponse.json({ error: 'Too many telemetry requests.' }, { status: 429 });
  }
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > 64 * 1024) {
    return NextResponse.json({ error: 'Telemetry payload too large.' }, { status: 413 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  if (!EVAL_LOG_ENABLED) {
    // Accept-and-drop keeps the client contract simple (always 200).
    return NextResponse.json({ ok: true, logged: false, reason: 'eval-logging-disabled' });
  }

  const str = (v: unknown, maxLen = 200): string | null =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, maxLen) : null;
  const int = (v: unknown): number | null => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

  // Strict whitelist — anything else in the payload is discarded by design.
  const scores = Array.isArray(body.scores)
    ? body.scores.slice(0, 12).map((s: any) => ({
        criterionName: str(s?.criterionName, 120),
        score: Number.isFinite(Number(s?.score)) ? Number(s.score) : null,
        maxScore: Number.isFinite(Number(s?.maxScore)) ? Number(s.maxScore) : null,
      }))
    : null;

  await logEvaluationRun({
    runId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    batchId: str(body.batchId, 120),
    essayId: str(body.essayId, 120),
    repetition: int(body.repetition),
    mode: 'local_llm',
    courseCode: str(body.courseCode, 40),
    writingType: str(body.writingType, 40),
    modelId: str(body.modelId, 200),
    authMode: 'local_on_device',
    latencyMs: int(body.latencyMs),
    response: {
      totalScore: Number.isFinite(Number(body.totalScore)) ? Number(body.totalScore) : null,
      maxScore: Number.isFinite(Number(body.maxScore)) ? Number(body.maxScore) : null,
      percentage: Number.isFinite(Number(body.percentage)) ? Number(body.percentage) : null,
      wordCount: int(body.wordCount),
      scores,
      device: str(body.device, 300),
    },
  });

  return NextResponse.json({ ok: true, logged: true });
}
