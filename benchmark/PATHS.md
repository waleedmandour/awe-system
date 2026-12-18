# benchmark/PATHS.md — Verified Path & Environment Inventory

Verified by direct inspection of the checked-out code on **2026-12-17** at
commit `6c0a6a4` (pre-implementation). This file implements invariant 0.2-3 and
Stage A of the execution spec: every path, env var, script and count below was
opened and read, not assumed. Discrepancies are recorded, not silently fixed.

## 1. Stage B status — already implemented (spec was stale here)

The spec's V11 ("no mock server, batch runner, base-URL override, pinned
decoding switch…") described the repo **before** the instrumentation campaign
that landed in commits `2bc6d67 → 6c0a6a4`. Current state:

| Spec item | Status | Where |
|---|---|---|
| B1 instrumentation (provenance logging) | **done** | `src/lib/eval-logger.ts` + assess/OCR routes; fields: model, authMode, rubricVersion, promptHash, decoding, latency, token usage, response; R2 consensus members logged server-side |
| B1 auth bypass for R2 (Arm T) | **done** | `RESEARCH_TOKEN` bearer bypass, constant-time compare, production-safe |
| B2 batch runner (manifest, resumable, rate-limited, JSONL) | **done** | `scripts/eval/run-batch.mjs` ( honours per-entry `repetitions`; `--reps` overrides) |
| B3 mock assessment server | **done** | `scripts/eval/mock-gemini-server.mjs` (deterministic seeded scores, canonical criteria from responseSchema, jitter knob) |
| B4 base-URL override | **done** | `AWE_GENAI_BASE_URL` via `src/lib/genai-options.ts` (both SDK generations) |
| D1 pinned decoding | **done** | `AWE_PINNED_DECODING=1` → temperature 0, seed 42 |
| D2 provider-default condition | **added this campaign** | `AWE_DECODING_CONDITION=as-deployed\|pinned\|provider` (back-compat with `AWE_PINNED_DECODING`) |
| G3 versioned corpus module | **done** | `data/corpus/` + `manifest.schema.json` + golden test |
| G5 agreement analysis | **done** | `scripts/analysis/agreement.py` (stdlib-only; QWK/ICC/α/bootstrap) |
| G9 eval-log export | **done** | `GET /api/eval/export` (R1: open endpoint returns JSONL; R2: RESEARCH_TOKEN-guarded — verified 403 without token) |
| G12 OCR accuracy tooling | **done** | `scripts/eval/ocr-accuracy.mjs` (CER/WER) |
| G13 local-LLM telemetry | **done** | `LocalLLMService.postBenchmarkTelemetry` → `POST /api/eval/local-run` (score-numbers-only whitelist) |

Note: `benchmark/AGENT_PLAN.md` (the spec's v1) does **not** exist in this
repository — it was hosted elsewhere. Layout amendment M1 applies: the
established channels (`scripts/eval/`, `data/corpus/`, `src/__tests__/`,
`scripts/analysis/`) are kept; `benchmark/` holds Stage-A artifacts, Arm L
engineering documents and the pre-registration draft.

## 2. Verified paths (R1 = awe-system)

| Path | Role (verified) |
|---|---|
| `src/app/api/assess/route.ts` | Cloud assessment. ~1500 lines; rubric families FOUNDATION_RUBRICS (4×6, band descriptors), SUMMARY/SYNTHESIS/FP0560/LANC2146 (4×5 + 3×6 summary), CREDIT_CRITERIA (4×5); deterministic post-processing (criteria padding with 0, half-step clamping, word-count gates, off-topic rules, score floors) |
| `src/app/api/ocr/route.ts` | Cloud OCR, same tier pattern |
| `src/app/api/eval/export/route.ts` | Eval-log export |
| `src/app/api/eval/local-run/route.ts` | Local-LLM telemetry receiver (whitelist enforced) |
| `src/lib/local-llm-service.ts` | Local path: MediaPipe `LlmInference`, `maxTokens: 2048`, `topK: 40`, `temperature: 0.2`, no seed, **main thread** (V4 confirmed), strict-examiner prompt with one-line descriptors (V5 confirmed), criteria mirror of server rubrics |
| `src/lib/model-downloader.ts` | Streaming 8 MB-chunk IndexedDB downloader; **no checksum verification** (V9 confirmed); storage estimate pre-download |
| `src/lib/device-check.ts` | Battery + cores + `deviceMemory` (Chromium-only); **no WebGPU check** (V6 confirmed) |
| `src/lib/config.ts` | Model catalogues. Cloud tiers: `gemini-3.5-flash-lite` → `3.8-flash` → `3.6-flash`. Local: Gemma 3 1B int4 (third-party mirrors, V9), Qwen2.5-0.5B/1.5B + TinyLlama (official `litert-community`, ungated); `ekv1280` filenames vs global `maxTokens: 2048` (V9 confirmed) |
| `public/sw.js` | v2 cache; cross-origin requests pass through untouched → MediaPipe WASM (jsdelivr) NOT cached (V7 confirmed); model weights correctly live in IndexedDB, not Cache Storage |
| `src/components/screens/AssessmentScreen.tsx` | Local-first flow with **silent fall-through to cloud on failure** (V8 confirmed; only console.warn + toast) |
| `scripts/eval/*` | Harness, mock, OCR accuracy, rubric extractor, baseline lock, perturbation engine |
| `data/corpus/` | Corpus module + `synthetic/` (Stage C output) |
| `src/__tests__/` | vitest suite; **93 tests / 5 files** at `6c0a6a4` (spec's static estimate ~73; actual recorded) |
| `.github/workflows/build.yml` | CI: lint, typecheck, build, test |

## 3. Verified environment variables

| Var | Effect (verified in code) |
|---|---|
| `GEMINI_API_KEY` | Server-side cloud credential |
| `AWE_EVAL_LOG=1` | Enables server-side JSONL eval logging |
| `AWE_EVAL_DIR` | Log directory (relative paths only — resolved under CWD; absolute paths had a path-resolution bug, fixed `6c0a6a4`) |
| `AWE_PINNED_DECODING=1` | Legacy D1 switch (temperature 0, seed 42) |
| `AWE_DECODING_CONDITION` | `as-deployed` (default) / `pinned` (D1) / `provider` (D2) — added this campaign |
| `AWE_GENAI_BASE_URL` | Endpoint override (gateway/mock; both SDKs) |
| `RESEARCH_TOKEN` | R2-only research bearer bypass |
| `MOCK_PORT` | Port of the mock Gemini server (default 9777) |

## 4. README-vs-code discrepancies (V10, recorded not fixed without approval)

1. **FP0230 Final word count.** README: "Mid-semester (120 words) / Final (200
   words)" for FP0230–0603. Code (`route.ts` head): FP0230 Final target is
   `min 110 / max 140 / ideal 120` — the README's "200 words" matches only
   FP0340/0450/0560 Final (140–220, ideal 200). FP0230 Final is misdescribed.
2. **"WebAssembly/WebGL" (README §On-Device).** Correct today: MediaPipe
   tasks-genai ships a WASM+WebGL delegate, not WebGPU. The spec's L2 bake-off
   candidates (LiteRT-LM.js, WebLLM) are WebGPU runtimes — the README sentence
   will need updating only if/when the runtime switches.
3. **Gemma mirror URLs are third-party** (README documents ungating rationale;
   config carries three mirrors). Spec §10.2-6 wants first-party sources +
   SHA-256; integrity verification is added this campaign (hash values for the
   current mirrors must be pinned by the supervisor or a SQU-hosted mirror —
   code verifies when `sha256` is present in the catalogue).

## 5. Stage C note (amendment M3)

Perturbations are code-generated (no LLM available: key revoked + regional
block). `data/corpus/synthetic/` carries the isolation statement; the CI test
asserts determinism, CER calibration and invariants. LLM-authored tiers are a
supervisor-gated follow-up.

## 5b. Audit response (2026-12-18) — state after external review

External review confirmed the work but found three defects and one untrue
claim; all are fixed on branch `arm-l-audit-fixes`:

1. Model hashes are no longer `null`: all five catalogue entries carry
   SHA-256 pins from the source repos' Git LFS OIDs (HF API, 2026-12-18); the
   Gemma entry was SPLIT (its former fallbacks were byte-different files).
2. The MediaPipe runtime is self-hosted: WASM fetched at install and
   hash-verified against `benchmark/runtime-manifest.json`; the worker imports
   a same-origin ESM bundle — no jsdelivr/unpkg at runtime.
3. The off-topic gate no longer forces zero scores (abstain/flag only); the
   combination default is constrained LLM-only with the rule bands demoted to
   an explicit ablation (`NEXT_PUBLIC_AWE_LOCAL_COMBINATION`); the linear
   "calibrated" path was removed (coefficients now raise).
4. en-GB spelling delivered (nspell + vendored Hunspell dictionary, MIT+BSD).
5. The synthetic corpus is disclosed as AI-authored (README wording fixed).
6. Eval-log privacy + local-run hardening landed; FB1 tooling exists
   (`scripts/analysis/feedback-quality.mjs`); external-data tests added.

## 6. Supervisor-gated items intentionally NOT executed

Stage R (human data), pre-registration filing, any API spend (Stages D-real, E1-real,
F, FB), device-matrix measurements (L2/L7 on physical iPhones), test-split access.
Artifacts and templates are prepared under `benchmark/`; the gate log lives in
`benchmark/gate-log.md`.
