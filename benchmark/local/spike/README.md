# L2 Feasibility Spike & Runtime Bake-off Protocol

**Status: protocol ready, measurements PENDING DEVICES** — the sandbox has no
iPhone. This document defines exactly what to measure and how, so any device
holder can execute the bake-off without redesign. Nothing in Arm L may be
declared benchmark-ready until this protocol has run on the floor device.

## Objective

Choose the Arm L runtime/model pair on evidence: can a realistic scoring call
run reliably on the **iPhone 13 floor** (4 GB RAM, Safari), and which runtime
survives the constraints that matter (memory, constrained output, logprobs,
determinism, offline cold start)?

## Candidates (spec §10.2 / L2)

| Runtime | Bundle type | WebGPU | Constrained decoding | Logprobs | Status in repo |
|---|---|---|---|---|---|
| MediaPipe tasks-genai (pinned 0.10.29) | `.task` | no (WASM/WebGL) | prompt-level only | no | **wired** (worker + adapter) |
| LiteRT-LM.js (`@litert-lm/core`) | `.litertlm` | yes (early preview) | unknown — measure | unknown | stub (`src/lib/local/runtime.ts`) |
| WebLLM (MLC) | GGUF/model libs | yes | grammar via xgrammar? — measure | partial — measure | stub |
| wllama / llama.cpp-WebGPU | GGUF | yes/no builds | GBNF grammars — measure | yes — measure | stub |

## Protocol per device (iPhone 13 floor first, then §DEVICE_MATRIX devices)

1. **Load**: cold start from Cache/IndexedDB (airplane mode, Safari tab AND
   Home-Screen PWA), warm restart. Record load seconds and peak JS heap
   (`performance.memory` where available — iOS Safari often hides it; use
   `performance.measureUserAgentSpecificMemory` when available, else count
   tab kills as the survival signal).
2. **Prefill/decode**: 10 generations of a realistic per-criterion prompt
   (essay first, criterion last — `buildPerCriterionPrompt`), essay lengths
   80/120/180 words. Record tokens/s and prefill seconds.
3. **Tab survival**: 20 consecutive essays without reload. Any tab kill /
   OOM / gibberish output (quantisation artefact) is a hard failure for that
   runtime+model pair.
4. **Thermal drift**: essay 1 vs essay 10 latency (screen-on, battery).
5. **Battery**: percentage consumed per 10 essays.
6. **Determinism**: same prompt ×5 greedy runs — byte-identical output?
7. **Constrained output & logprobs**: can the runtime return digit
   distributions or grammar-constrained decode? If not, the pipeline's
   single-digit parse + one counted retry applies (already implemented).
8. **Storage**: bundle size + Cache/IndexedDB footprint + eviction behaviour
   (Safari's script-writable storage eviction for non-Home-Screen sites —
   verify by leaving the tab unused 48 h).

## Token-budget check (pre-flight, no device needed)

Rubric + essay + synthesis source texts must fit the bundle's compiled
context. The `ekv1280` conversions compile a 1,280-token KV cache; the
pipeline caps `maxTokens` accordingly. Measure real prompt lengths with the
tokenizer before bake-off: prompts over budget move source text OUT of the
prompt (analyzers already cover overlap/relevance deterministically).

## Decision rules (pre-registered defaults, confirm at Stage P)

- A runtime+model pair that kills the tab on the iPhone 13 is excluded from
  Tier A on that class; the class falls to Tier B (analyzers-only).
- Only pairs with ≥99 % completion over 200 consecutive runs (L6-1) proceed
  to L3 accuracy comparison.
- Do NOT lower the accuracy bar to fit the device (spec stop-condition).

## Harness

`spike/bakeoff-harness.html` — open it in Safari on the device, pick a model
source URL, and it runs the measurement loop above, recording JSONL rows you
can paste into `benchmark/local/spike/results/<device>-<runtime>.jsonl`. It
uses the same worker file the production app uses
(`public/workers/local-inference.worker.js`), so measurements transfer.
