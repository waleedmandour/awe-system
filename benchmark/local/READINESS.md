# Arm L Readiness Gate (spec L6)

**Status: all gates PENDING — no device measurements exist yet.** The gate
below is checked by `benchmark/local/readiness-check.mjs`, which aggregates
the bake-off JSONL files, device-matrix results and accuracy comparison into
`READINESS-VERDICT.json`. Arm L results stay PROVISIONAL until every gate
passes and the supervisor clears them (G2).

| # | Gate | Proposed default (confirm at Stage P) | Evidence source | Status |
|---|---|---|---|---|
| 1 | Execution reliability on iPhone 13 | ≥99 % of 200 consecutive runs complete, no tab kill/OOM | spike JSONL | PENDING |
| 2 | Schema compliance | ≥99 % with constrained decoding/retries counted | pipeline `attempts` + bake-off | PENDING |
| 3 | Accuracy on frozen dev split | QWK within 0.10 of human–human QWK **or** pre-registered floor; \|bias\| ≤ 0.25; score-SD ratio 0.8–1.2 | `agreement.py` on dev-split runs | PENDING |
| 4 | Consistency | ICC(A,1) ≥ 0.90 over 5 runs under D1 | `consistency/` analysis | PENDING |
| 5 | Cross-device invariance | ≥95 % exact agreement, same model file, greedy | `DEVICE_MATRIX.md` results | PENDING |
| 6 | Latency | median/p95 per essay — set by supervisor | bake-off JSONL | PENDING |
| 7 | Privacy | network capture shows no essay text egress in Tier A/B (typed input); OCR-image egress documented | `PRIVACY_CAPTURE.md` | PENDING |
| 8 | Offline | cold start in airplane mode (Safari + Home Screen) | bake-off protocol step 1 | PENDING |
| 9 | No silent fallback | failures produce typed errors; escalation only by consent | `AssessmentScreen` consent gate (implemented) | **PASS (by construction; re-verify in production build)** |

**Model-integrity precondition for gates 3–5:** every catalogue entry used in
the comparison must have a pinned, verified `sha256` (downloader enforces on
download). Current catalogue hashes are `null` — the supervisor or a
SQU-hosted mirror must supply them before Arm L accuracy numbers count.

**On failure:** run smoke tests only, document the failure mode here, and do
not make cross-arm claims (G2).
