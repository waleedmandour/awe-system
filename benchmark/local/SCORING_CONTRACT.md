# Arm L Scoring Contract (spec L1)

**Version:** 1.0.0 (`LOCAL_CONTRACT_VERSION` in `src/lib/local/contract.ts`)
**Status:** Active — validated on every local result; CI tests pin it.

One output contract for every local tier and runtime. The executable form is
`src/lib/local/contract.ts` (types + `validateLocalScoringResult`); this
document is the authoritative prose. Reviewed before any model benchmarking,
per the spec.

## Required fields

| Field | Meaning | Notes |
|---|---|---|
| `schemaVersion` | Contract version | `"1.0.0"` |
| `taskId`, `rubricId` | Deterministic task identity | `local-<course>-<type>`; resolved from UI selection, never by a model |
| `rubricHash`, `promptHash` | SHA-256 of the criteria JSON / prompt material | Drift detection across campaigns |
| `tier` | `A` (hybrid w/ LLM) / `B` (analyzers only) / `C` (consented cloud) | Tier C results are NOT produced by this pipeline — the cloud route has its own provenance |
| `modelId`, `modelSha256` | Model identity + integrity | sha256 recorded when the catalogue pins it; **Arm L benchmark claims require pinned hashes (L6 gate)** — unpinned (null) is allowed in production results and is reported to the readiness checker |
| `runtimeId`, `runtimeVersion` | e.g. `mediapipe-tasks-genai:worker`, `0.10.29` | Stub runtimes throw rather than fake results |
| `decoding` | temperature, topK, seed, maxTokens | maxTokens must not exceed the bundle's KV cache (ekv1280 → 1280) |
| `attempts`, `latencyMs` | Constrained-decode retry count, wall clock | Retries are counted, never hidden |
| `deviceClass` | `S`/`M`/`L` estimate where measurable | iOS Safari often cannot report RAM — null is honest |
| `feedbackMode` | `llm` / `template` | Which assembly path produced the feedback |
| `criterionScores[]` | name, score (0.5 grid, in bounds), maxScore, justification | Validator rejects anything else |
| `totalScore`, `maxScore` | Recomputed deterministically | Must equal the sums |
| `evidenceSpans[]` | quote, verified, similarity | Unverifiable quotes are dropped from feedback but recorded here |
| `groundingRate` | verified / total quotes | Stage FB1 automatic metric |
| `abstain`, `abstainReason` | Escalation flag | ≥2.0-point analyzer/LLM disagreement, relevance-gate abstain (suspected off-topic — no score is forced), or weak verification context |
| `scoresProvisional` | True when scores do NOT come from the measured arm | Tier B (analyzers-only), rules ablation, or all-fallback runs; the UI must show feedback WITHOUT a validated score (audit risk 2) |
| `combinationMode` | `llm-only` (measured arm) / `blend` / `rules` | blend+rules exist for pre-registered ablations only |
| `relevanceGate` | offTopic, injectionSuspected, reasons | L4 gate decisions are final (deterministic zeros for off-topic) |
| `analyzers` | Full feature snapshot | Reproducibility + the B1 baseline |
| `calibrationUsed` | Whether G5-gated coefficients were applied | Rules mode is always labelled uncalibrated |

## Production mapping

`Assessment.localProvenance` (in `src/lib/store.ts`) carries the full record;
the visible UI keeps its existing shape. Local-run telemetry
(`POST /api/eval/local-run`) stays score-numbers-only — the contract record
never leaves the device unless the supervisor extends the whitelist with
non-identifying technical fields.

## Audit amendments (2026-12-18)

- Tier A no longer requires `modelSha256` at runtime (catalogue pins were
  unpinned then) — but it now EXISTS for every model (HF LFS OIDs) and Arm L
  benchmark claims still require verified downloads (gate precondition in
  `benchmark/local/READINESS.md`).
- Gate decisions never replace scores (audit risk 1): the relevance gate can
  flag or abstain, nothing else.
- Calibration: `combineScores` raises if coefficients are supplied — there is
  no fitter and no data (audit latent-bug fix; the previous linear
  implementation was mislabelled).

## Change discipline

Any field change bumps `LOCAL_CONTRACT_VERSION`, updates this file, and must
break the CI validator deliberately (`src/__tests__/local-pipeline.test.ts`).
