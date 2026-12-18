/**
 * ─── AWE System — Central AI Model Configuration ────────────────────────────
 *
 * Single source of truth for cloud (Gemini) and local (on-device) model
 * configuration. Both the API routes and the client-side local LLM service
 * read from here, so switching models only requires editing this file.
 */

// ─── Cloud (Google Gemini) ───────────────────────────────────────────────────

export const MODEL_CONFIG = {
  /**
   * Primary model. `gemini-3.5-flash-lite` is the most economical currently
   * active Gemini model: it is FREE-tier eligible, defaults to "minimal"
   * thinking (lowest latency — fits the 10-second serverless cap on Vercel's
   * free tier), has the Flash-Lite lineage's generous free quotas, and the
   * cheapest paid tier ($0.30 / $2.50 per 1M tokens) if a school ever upgrades.
   *
   * NOTE (Oct 2026): the previous primary `gemini-2.5-flash-lite` and fallbacks
   * `gemini-2.5-flash` / `gemini-2.0-flash` are no longer viable for students —
   * 2.5 access is restricted to accounts that used those models before (new
   * student API keys get errors) and gemini-2.0-flash was shut down on
   * June 1, 2026. The whole chain now runs on stable Gemini 3 models.
   */
  current: 'gemini-3.5-flash-lite',
  /** Fallback used when the primary model fails or is rate-limited. */
  fallback: 'gemini-3.8-flash',
  /** Last-resort model (kept for extra resilience) — previous-generation stable Flash. */
  legacyFallback: 'gemini-3.6-flash',

  /**
   * Published Google AI Studio free-tier limits (per API key). Google no
   * longer publishes a static per-model table — exact live limits are shown
   * per project in AI Studio. The values below follow Google's documented
   * free-tier pattern for the 2026 Flash/Flash-Lite generation
   * (Flash-Lite: 15 req/min & 1,000 req/day; Flash: 10 req/min & 1,500 req/day).
   */
  freeTierLimits: {
    'gemini-3.5-flash-lite': { requestsPerMinute: 15, requestsPerDay: 1000 },
    'gemini-3.8-flash': { requestsPerMinute: 10, requestsPerDay: 1500 },
    'gemini-3.6-flash': { requestsPerMinute: 10, requestsPerDay: 1500 },
  } as Record<string, { requestsPerMinute: number; requestsPerDay: number }>,
};

export type ModelId = string;

/**
 * Ordered model tiers for the assessment endpoint. The request tries each
 * tier in order (with rate-limit retries inside each tier) until one returns
 * a valid response.
 */
export const CLOUD_ASSESSMENT_TIERS: ModelId[] = [
  MODEL_CONFIG.current,
  MODEL_CONFIG.fallback,
  MODEL_CONFIG.legacyFallback,
];

/** Models a client may explicitly request via the `modelId` field. */
export const ALLOWED_CLOUD_MODELS: ModelId[] = Array.from(
  new Set([...CLOUD_ASSESSMENT_TIERS, MODEL_CONFIG.fallback])
);

/**
 * Ordered tiers for the OCR endpoint. Both models are vision-capable;
 * flash-lite is tried first for its higher free-tier quota.
 */
export const CLOUD_OCR_TIERS: ModelId[] = [MODEL_CONFIG.current, MODEL_CONFIG.fallback];

// ─── Local (on-device) LLMs ──────────────────────────────────────────────────

export type ChatTemplateId = 'gemma' | 'qwen' | 'chatml' | 'none';
export type DeviceClass = 'S' | 'M' | 'L';

export interface LocalModelOption {
  id: string;
  name: string;
  type: 'local';
  description: string;
  /** Human-readable download size, e.g. "531 MB". */
  size: string;
  /** Exact byte size when known — used for the storage check before download. */
  sizeBytes?: number;
  /** Direct download URL (MediaPipe-compatible `.task` / `.bin` weights). */
  downloadUrl: string;
  /**
   * Backup download URLs tried in order when `downloadUrl` fails. Used so a
   * single dead link never breaks on-device assessment (for example, a
   * community mirror disappearing). Every URL must be downloadable WITHOUT
   * authentication — gated Hugging Face repos (which need license acceptance)
   * are deliberately avoided.
   */
  fallbackUrls?: string[];
  /** Verified to download & run with MediaPipe LLM Inference for Web. */
  verified: boolean;
  /** Show an "Experimental" badge in the UI. */
  experimental?: boolean;
  /**
   * Expected SHA-256 of the weight file. When set, the downloader verifies the
   * stream incrementally and DELETES a mismatching download. `null` means
   * "not yet pinned" — the supervisor or a SQU-hosted mirror must supply the
   * hash before Arm L benchmarking (spec §10.2-6); the integrity machinery is
   * active either way.
   */
  sha256?: string | null;
  /**
   * Chat template applied to prompts for this model (spec §10.2-4). Small
   * instruct models degrade silently without their trained turn markers.
   */
  chatTemplate: ChatTemplateId;
  /**
   * Total token budget the runtime is configured with. MUST NOT exceed the
   * bundle's compiled KV cache: the `ekv1280` litert-community conversions
   * carry a 1,280-token cache, so requesting more silently degrades. The
   * audit's global `maxTokens: 2048` exceeded this (V9).
   */
  maxTokens: number;
  /**
   * Device class from the spec's L3 model selection: S = iPhone-13-viable
   * (≤0.6 GB), M = 0.6–1.2 GB, L = ≥1.5 GB / Pro devices only.
   */
  deviceClass: DeviceClass;
  /** Provenance of the download source (spec §10.2-6: prefer first-party). */
  sourceType: 'official' | 'third-party-mirror' | 'self-hosted';
  /** Runtime this bundle targets (default: the pinned MediaPipe runtime). */
  runtimeId?: string;
}

/**
 * On-device model catalog. Models run fully in the browser via MediaPipe
 * LLM Inference (WebAssembly/WebGL) — essays never leave the device and
 * assessment keeps working offline after the one-time download.
 *
 * IMPORTANT — every URL below is verified to download WITHOUT authentication:
 *
 * - Google's official `litert-community` Gemma repos on Hugging Face are
 *   LICENSE-GATED (`gated: auto` → HTTP 401 for anonymous downloads), so the
 *   app cannot fetch them seamlessly. The Gemma 3 1B web conversion is
 *   therefore served from public, ungated mirrors of Google's release, with
 *   two byte-identical backup mirrors as fallbacks.
 * - The Qwen 2.5 and TinyLlama `.task` conversions are published UNGATED by
 *   Google's own litert-community account (Apache-2.0 / research licenses),
 *   so they download seamlessly and are the most stable sources.
 *
 * To swap a model for your own hosted weights, point `downloadUrl` at your
 * file (e.g. `/models/<file>.task` after `npm run download-models`).
 */
export const LOCAL_MODELS: LocalModelOption[] = [
  {
    id: 'gemma-3-1b',
    name: 'Gemma 3 1B web (Local)',
    type: 'local',
    description: "Google's compact open model — fast, runs on most devices",
    size: '~668 MB',
    sizeBytes: 700_383_232,
    // Ungated public mirror of Google's gemma3-1b-it-int4-web.task.
    downloadUrl:
      'https://huggingface.co/darkB/gemma3-1b-it-int4-web-litert/resolve/main/gemma3-1b-it-int4-web.task',
    // NOTE (audit risk 3): no fallback URLs — the previous fallbacks served a
    // DIFFERENT file (the 554,661,243-byte int4.task), which one sha256 pin
    // cannot cover. That conversion is its own entry below.
    verified: true,
    // SHA-256 taken from the source repo's Git LFS OID (HF API tree/main),
    // 2026-12-18. The downloader verifies the stream and DELETES mismatches.
    // Move these files to SQU-hosted storage when available (sourceType).
    sha256: '74f37adc3f94af1eaa0be70875b10060b2a2e45d533bfb7d5e2c08d3e4050cfe',
    chatTemplate: 'gemma',
    maxTokens: 2048,
    deviceClass: 'S',
    sourceType: 'third-party-mirror',
  },
  {
    id: 'gemma-3-1b-int4',
    name: 'Gemma 3 1B int4 (Local)',
    type: 'local',
    description: "Google's compact open model — smaller conversion, two identical mirrors",
    size: '~529 MB',
    sizeBytes: 554_661_243,
    // Two byte-identical mirrors (identical Git LFS OIDs — verified 2026-12-18).
    downloadUrl:
      'https://huggingface.co/K4N4T/gemma3-1B-it-int4.task/resolve/main/gemma3-1B-it-int4.task',
    fallbackUrls: [
      'https://huggingface.co/AfiOne/gemma3-1b-it-int4.task/resolve/main/gemma3-1b-it-int4.task',
    ],
    verified: true,
    sha256: 'e3d981c01aeaaac69a84ffa0d4be13281b3176731063f1bea1c9fe6887bd9dee',
    chatTemplate: 'gemma',
    maxTokens: 2048,
    deviceClass: 'S',
    sourceType: 'third-party-mirror',
  },
  {
    id: 'qwen-2.5-0.5b',
    name: 'Qwen 2.5 0.5B (Local)',
    type: 'local',
    description: "Alibaba's ultra-light model — smallest download, works on older phones",
    size: '~521 MB',
    sizeBytes: 546_660_344,
    // Official Google litert-community conversion, published ungated (Apache-2.0).
    downloadUrl:
      'https://huggingface.co/litert-community/Qwen2.5-0.5B-Instruct/resolve/main/Qwen2.5-0.5B-Instruct_multi-prefill-seq_q8_ekv1280.task',
    verified: true,
    // SHA-256 from litert-community Git LFS OID (HF API tree/main), 2026-12-18.
    sha256: 'e608953f169aeb1bd7b9155fec2559825e08453fc209b84eda3a781ed0452fd2',
    chatTemplate: 'qwen',
    maxTokens: 1280,
    deviceClass: 'S',
    sourceType: 'official',
  },
  {
    id: 'qwen-2.5-1.5b',
    name: 'Qwen 2.5 1.5B (Local)',
    type: 'local',
    description: "Alibaba's larger model — best on-device quality, needs a modern phone",
    size: '~1.5 GB',
    sizeBytes: 1_597_913_616,
    // Official Google litert-community conversion, published ungated (Apache-2.0).
    downloadUrl:
      'https://huggingface.co/litert-community/Qwen2.5-1.5B-Instruct/resolve/main/Qwen2.5-1.5B-Instruct_multi-prefill-seq_q8_ekv1280.task',
    verified: true,
    // SHA-256 from litert-community Git LFS OID (HF API tree/main), 2026-12-18.
    sha256: '8d867a7c93a6acf2892f08e0174e2f6f351ad256b7e3cfb6d6cd9c89794b42e0',
    chatTemplate: 'qwen',
    maxTokens: 1280,
    deviceClass: 'L',
    sourceType: 'official',
  },
  {
    id: 'tinyllama-1.1b',
    name: 'TinyLlama 1.1B (Local)',
    type: 'local',
    description: 'Compact community classic — quick to run, modest essay quality',
    size: '~1.1 GB',
    sizeBytes: 1_148_331_545,
    // Official Google litert-community conversion, published ungated (Apache-2.0).
    downloadUrl:
      'https://huggingface.co/litert-community/TinyLlama-1.1B-Chat-v1.0/resolve/main/TinyLlama-1.1B-Chat-v1.0_multi-prefill-seq_q8_ekv1280.task',
    verified: false,
    experimental: true,
    // SHA-256 from litert-community Git LFS OID (HF API tree/main), 2026-12-18.
    sha256: '0f09dc7f792bb8d49b6629effaee3ed1a99e4506b082cd353471bdf391dee053',
    chatTemplate: 'chatml',
    maxTokens: 1280,
    deviceClass: 'M',
    sourceType: 'official',
  },
];

export function getLocalModel(modelId: string): LocalModelOption | undefined {
  return LOCAL_MODELS.find((m) => m.id === modelId);
}

// ─── MediaPipe runtime ───────────────────────────────────────────────────────

/**
 * WASM runtime for MediaPipe LLM Inference (Web). Pinned to the exact
 * package version in package.json so the JS wrapper and WASM binaries
 * never drift apart.
 */
export const MEDIAPIPE_TASKS_GENAI_VERSION = '0.10.29';
/**
 * Self-hosted runtime (audit risk-3 fix): the WASM binaries are fetched into
 * public/vendor/ at INSTALL time by scripts/fetch-runtime-assets.mjs and
 * SHA-256-verified against benchmark/runtime-manifest.json; the ESM bundle
 * (genai_bundle.mjs) is committed. Both are served SAME-ORIGIN at runtime —
 * the app and worker never contact a third-party CDN, and there is no
 * unpkg fallback.
 */
export const MEDIAPIPE_WASM_BASE = `/vendor/mediapipe/${MEDIAPIPE_TASKS_GENAI_VERSION}/wasm`;
export const MEDIAPIPE_ESM_URL = `/vendor/mediapipe/${MEDIAPIPE_TASKS_GENAI_VERSION}/genai_bundle.mjs`;

// ─── Legacy combined CONFIG export (kept for convenience) ────────────────────

export const CONFIG = {
  cloud: {
    defaultModel: MODEL_CONFIG.current,
    fallbackModel: MODEL_CONFIG.fallback,
    tiers: CLOUD_ASSESSMENT_TIERS,
    freeTierLimits: MODEL_CONFIG.freeTierLimits,
  },
  local: {
    enabled: true,
    defaultModel: 'gemma-3-1b',
    models: LOCAL_MODELS,
  },
};
