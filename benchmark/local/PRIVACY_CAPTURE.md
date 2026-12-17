# Privacy Capture Protocol (spec L8)

**Status: capture procedure ready; captures PENDING on-device.**

## What the architecture promises (and what it does NOT)

- **Arm L-typed (typed/pasted essay), Tier A/B:** no essay text leaves the
  device. Inference runs in `public/workers/local-inference.worker.js`;
  analyzers, verification, combination and feedback run in-page. The only
  optional network calls are (a) model/runtime downloads (weights, hashes,
  WASM — never essays) and (b) `POST /api/eval/local-run` telemetry, which is
  score-numbers-only by construction (`postBenchmarkTelemetry` whitelist) and
  the endpoint re-enforces the whitelist server-side. The gate evidence is a
  capture that shows NO essay substring in ANY frame.
- **Arm L (photo → OCR):** the handwritten page image is sent to the cloud
  for OCR (Google Gemini vision). Only assessment is local. The paper states
  this plainly; on-device OCR is exploratory-only (R6 subset, CER-measured)
  and comes after text scoring is settled.

## Capture procedure

1. Device with the built app (production build — dev overlays add traffic).
2. Safari Web Inspector (iOS) or `chrome://inspect` (Android) → Network tab,
   or a personal hotspot + mitmproxy for full-payload capture.
3. Capture three flows: (a) Tier A assessment of a typed essay, (b) Tier B
   assessment, (c) one deliberate cloud-consent escalation after a local
   failure (positive control — you SHOULD see essay text here).
4. Grep all captured payloads for 5+ word substrings of the essay text. Tier
   A/B must yield zero hits; the positive control must yield a hit.
5. Record the capture file hash + date in the gate log; keep captures only as
   long as ethics approval allows (they contain the synthetic essay — use a
   synthetic text, never a real student essay, for captures).

## Telemetry whitelist (server-enforced)

`modelId, device (UA string), latencyMs, totalScore, maxScore, percentage,
wordCount, courseCode, writingType, scores[]` — nothing else is accepted;
see `src/app/api/eval/local-run/route.ts`. Essay text, prompts and feedback
strings are never included client-side.
