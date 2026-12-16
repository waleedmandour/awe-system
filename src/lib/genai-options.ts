/**
 * ─── Optional gateway / mock endpoint override for the Gemini SDKs ───────────
 *
 * AWE_GENAI_BASE_URL redirects all Gemini traffic to an alternative endpoint —
 * a private gateway, or scripts/eval/mock-gemini-server.mjs for offline
 * benchmark dry-runs when the Gemini API is unreachable from the host
 * (e.g. region-restricted environments where Google blocks egress).
 *
 * Default behaviour is UNCHANGED: without the env var both SDKs hit Google's
 * official endpoints exactly as before.
 *
 * Supports the two SDK generations used by the AWE apps:
 *  - @google/generative-ai (student app): genaiRequestOptions() → passed as
 *    the second argument of getGenerativeModel() (RequestOptions.baseUrl,
 *    supported since v0.21.0).
 *  - @google/genai (teacher app): genaiHttpOptions() → passed as httpOptions
 *    in the GoogleGenAI constructor (HttpOptions.baseUrl).
 */

export function genaiBaseUrl(): string | null {
  const url = process.env.AWE_GENAI_BASE_URL?.trim();
  return url ? url.replace(/\/+$/, '') : null;
}

/** @google/generative-ai (v0.21+): RequestOptions.baseUrl */
export function genaiRequestOptions(): { baseUrl: string } | undefined {
  const baseUrl = genaiBaseUrl();
  return baseUrl ? { baseUrl } : undefined;
}

/** @google/genai: HttpOptions.baseUrl */
export function genaiHttpOptions(): { baseUrl: string } | undefined {
  const baseUrl = genaiBaseUrl();
  return baseUrl ? { baseUrl } : undefined;
}
