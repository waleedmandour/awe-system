import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import { isEvalLogEnabled, resolveEvalLogPath } from '@/lib/eval-logger';

/**
 * ─── Benchmark instrumentation: evaluation-log export (G9) ───────────────────
 *
 * GET /api/eval/export → downloads .eval/runs.jsonl as NDJSON.
 *
 * Access rules:
 *  - Disabled with 403 unless AWE_EVAL_LOG=1 (nothing to export otherwise).
 *  - Requires RESEARCH_TOKEN to be configured server-side and presented as
 *    `Authorization: Bearer <token>` or `x-research-token`. The token is
 *    compared in constant time. Human users never need this endpoint — it
 *    exists so researchers can pull machine-readable logs for analysis.
 */
export const dynamic = 'force-dynamic';

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function presentedToken(request: NextRequest): string | null {
  const auth = request.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
  return request.headers.get('x-research-token')?.trim() || null;
}

export async function GET(request: NextRequest) {
  if (!isEvalLogEnabled()) {
    return NextResponse.json(
      { error: 'Evaluation logging is disabled on this server (set AWE_EVAL_LOG=1).' },
      { status: 403 }
    );
  }

  const expected = process.env.RESEARCH_TOKEN;
  if (!expected) {
    return NextResponse.json(
      { error: 'Research access is not configured on this server (set RESEARCH_TOKEN).' },
      { status: 403 }
    );
  }
  const presented = presentedToken(request);
  if (!presented || !constantTimeEquals(presented, expected)) {
    return NextResponse.json({ error: 'Invalid research token.' }, { status: 401 });
  }

  let body: string;
  try {
    body = await fs.readFile(resolveEvalLogPath(), 'utf-8');
  } catch {
    return NextResponse.json(
      { error: 'No evaluation runs recorded yet (the log file does not exist).' },
      { status: 404 }
    );
  }

  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson',
      'Content-Disposition': 'attachment; filename="awe-eval-runs.jsonl"',
      'Cache-Control': 'no-store',
    },
  });
}
