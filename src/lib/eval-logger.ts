import { promises as fs } from 'fs';
import path from 'path';

/**
 * ─── Benchmark instrumentation: server-side evaluation logging (G1/G8) ───────
 *
 * When AWE_EVAL_LOG=1, every /api/assess and /api/ocr response is appended as
 * one JSON line to a local JSONL file (default `.eval/runs.jsonl`). The file is
 * the ground-truth record consumed by `scripts/eval/run-batch.mjs` outputs and
 * `scripts/analysis/agreement.py` for reliability analysis.
 *
 * Design constraints:
 *  - Default OFF: no evaluation logging happens unless AWE_EVAL_LOG=1, so
 *    production behaviour and latency are unchanged.
 *  - Never throws: logging failures must not break an assessment response.
 *  - Filesystem-based: works in dev, self-hosted Node, and (ephemerally) on
 *    Vercel — where writes fall back to /tmp. Teams that prefer durable,
 *    queryable logs can mirror records into the optional EvaluationRun Prisma
 *    model (prisma/schema.prisma).
 *  - Privacy: records contain scores, feedback, and metadata — never the raw
 *    essay text or uploaded images.
 */

export const EVAL_LOG_FILENAME = 'runs.jsonl';
const FALLBACK_DIR = '/tmp/awe-eval';

/**
 * Evaluated at CALL time (not import time) so that server deployments can
 * toggle logging via environment configuration and tests can control it
 * deterministically.
 */
export function isEvalLogEnabled(): boolean {
  return process.env.AWE_EVAL_LOG === '1';
}

/** Snapshot for informational use; request paths should use isEvalLogEnabled(). */
export const EVAL_LOG_ENABLED = isEvalLogEnabled();

export interface EvaluationRunRecord {
  /** Unique ID for this single model call. */
  runId: string;
  /** Optional batch identifier injected by scripts/eval/run-batch.mjs. */
  batchId?: string | null;
  /** Optional corpus essay identifier injected by the batch harness. */
  essayId?: string | null;
  /** Optional repetition number (1-based) within the batch. */
  repetition?: number | null;
  /** Which pipeline produced the record: assess | ocr | local_llm. */
  mode: 'assess' | 'ocr' | 'local_llm';
  courseCode?: string | null;
  writingType?: string | null;
  /** Model actually used (after the fallback chain resolves). */
  modelId?: string | null;
  /** How the app authenticated this request. */
  authMode?: string | null;
  /** Versioned rubric/prompt identifier (src/lib/prompt-version.ts). */
  rubricVersion?: string | null;
  /** First 16 hex chars of sha256(prompt) — detects prompt drift without storing the prompt. */
  promptHash?: string | null;
  /** Generation configuration used for this call. */
  decoding?: Record<string, unknown> | null;
  /** Wall-clock server time for the full assessment, ms. */
  latencyMs?: number | null;
  promptTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  /** Raw per-member results of multi-call consensus (teacher app). */
  consensusMembers?: unknown;
  /** Normalized response payload returned to the client (scores/feedback). */
  response?: unknown;
  createdAt: string;
}

/** Resolve the active JSONL log path (config dir, with /tmp fallback). */
export function resolveEvalLogPath(): string {
  // path.resolve (not join) so an ABSOLUTE AWE_EVAL_DIR (e.g. /tmp on
  // serverless) overrides the cwd anchor instead of being glued onto it.
  const dir = process.env.AWE_EVAL_DIR || '.eval';
  return path.resolve(process.cwd(), dir, EVAL_LOG_FILENAME);
}

/**
 * Append one evaluation record as a JSON line. Returns the path written to,
 * or null when logging is disabled. Errors are swallowed (with a console
 * warning) by design — evaluation logging must never break assessment.
 */
export async function logEvaluationRun(
  record: Omit<EvaluationRunRecord, 'createdAt'>
): Promise<string | null> {
  if (!isEvalLogEnabled()) return null;

  const full: EvaluationRunRecord = { ...record, createdAt: new Date().toISOString() };
  const line = JSON.stringify(full) + '\n';

  const candidates = [resolveEvalLogPath(), path.join(FALLBACK_DIR, EVAL_LOG_FILENAME)];

  for (const filePath of candidates) {
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.appendFile(filePath, line, 'utf-8');
      return filePath;
    } catch (err: any) {
      // EROFS/EACCES (read-only serverless FS) → try the /tmp fallback once.
      if (filePath === candidates[0]) {
        console.warn(`Eval log write to ${filePath} failed (${err?.code || err?.message}); falling back to ${FALLBACK_DIR}.`);
        continue;
      }
      console.error('Evaluation logging failed on all candidate paths:', err);
      return null;
    }
  }
  return null;
}
