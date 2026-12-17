/**
 * ─── AWE System — Evidence verification (Arm L, spec §10.3 step 4) ───────────
 *
 * Every quoted span a model or template produces must be traceable to the
 * essay. Unverifiable quotes are DROPPED, which yields a measurable quote-
 * grounding rate (Stage FB1 automatic metric) and prevents the classic
 * small-model failure of inventing evidence.
 *
 * Matching: exact match after normalization; otherwise a token-level
 * Levenshtein similarity over sliding windows, accepting fuzzy ≥ 0.9
 * (pre-registered default) so OCR-level noise does not discard true quotes.
 */

export interface EvidenceSpan {
  quote: string;
  verified: boolean;
  /** similarity score when fuzzy-matched (null for exact). */
  similarity: number | null;
  /** Character offset of the match in the normalized essay, when found. */
  offset: number | null;
}

export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9'\s]/g, '')
    .trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return Math.max(m, n);
  let prev = new Array<number>(n + 1);
  let cur = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1)
      );
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/** Token-level similarity in [0,1]: 1 − normalized edit distance on chars. */
export function similarity(a: string, b: string): number {
  if (!a.length && !b.length) return 1;
  const distance = levenshtein(a, b);
  return Number((1 - distance / Math.max(a.length, b.length)).toFixed(4));
}

/**
 * Find the best match for `quote` inside `essay`.
 * Returns null when nothing scores ≥ `fuzzyThreshold`.
 */
export function locateQuote(
  essayText: string,
  quote: string,
  fuzzyThreshold = 0.9
): EvidenceSpan | null {
  const essay = normalizeForMatch(essayText);
  const needle = normalizeForMatch(quote);
  if (needle.length < 3) return null;

  const exact = essay.indexOf(needle);
  if (exact !== -1) {
    return { quote, verified: true, similarity: null, offset: exact };
  }

  // Fuzzy pass: slide a window over the essay, ±20% of the needle length.
  const windowLow = Math.max(3, Math.floor(needle.length * 0.8));
  const windowHigh = Math.ceil(needle.length * 1.2);
  let best = 0;
  let bestOffset: number | null = null;
  for (let len = windowLow; len <= windowHigh; len += Math.max(1, Math.floor(needle.length * 0.05))) {
    for (let start = 0; start + len <= essay.length; start += 8) {
      const candidate = essay.slice(start, start + len);
      const sim = similarity(needle, candidate);
      if (sim > best) {
        best = sim;
        bestOffset = start;
        if (sim === 1) break;
      }
    }
  }
  if (best >= fuzzyThreshold && bestOffset != null) {
    return { quote, verified: true, similarity: best, offset: bestOffset };
  }
  return null;
}

export interface VerificationSummary {
  spans: EvidenceSpan[];
  /** verified / total — the quote-grounding rate (FB1). */
  groundingRate: number;
  totalQuotes: number;
  verifiedQuotes: number;
}

/**
 * Verify a batch of quotes. Order preserved; unverifiable quotes are kept in
 * the summary with verified:false so callers can DROP them from feedback.
 */
export function verifyQuotes(essayText: string, quotes: string[], fuzzyThreshold = 0.9): VerificationSummary {
  const spans = quotes.map((q) => locateQuote(essayText, q, fuzzyThreshold) ?? {
    quote: q,
    verified: false,
    similarity: null,
    offset: null,
  });
  const verifiedQuotes = spans.filter((s) => s.verified).length;
  return {
    spans,
    groundingRate: spans.length === 0 ? 1 : Number((verifiedQuotes / spans.length).toFixed(4)),
    totalQuotes: spans.length,
    verifiedQuotes,
  };
}
