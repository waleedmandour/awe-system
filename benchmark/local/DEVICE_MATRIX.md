# Cross-Device Invariance Matrix (spec L7)

**Status: device inventory + protocol ready; measurements PENDING.**

Same essays, same model bundle, same greedy decoding, ≥4 devices. GPU float
differences CAN change greedy outputs — measured, never assumed.

## Minimum matrix (spec §10.4)

| Role | Device class | Status |
|---|---|---|
| **Floor (mandatory)** | iPhone 13 (4 GB), Safari + Home-Screen PWA | PENDING |
| Mid | one 6 GB iPhone (13 Pro / 14 / 15) | PENDING |
| High | one 8 GB iPhone (15 Pro / 16) | PENDING |
| Android floor | 6 GB mid-range, Chrome | PENDING |
| Android high | current flagship, Chrome | PENDING |

## Protocol

1. Install the same model bundle version (verify SHA-256 in the result record
   — the downloader stores it in IndexedDB metadata).
2. Run the 30-essay synthetic corpus + the frozen dev subset offline, 2 reps,
   temperature 0 / topK 1 (greedy).
3. Compare per-essay scores across devices: exact-agreement rate (gate: ≥95 %),
   half-step disagreement histogram, and any formatting/parse anomalies.
4. Record: device model, OS version, browser version, WebGPU presence
   (`checkDeviceReadiness` reports it), storage mode (tab vs Home Screen).

## Results

Pasted as `device-matrix.json` (schema: one row per device × essay × rep with
scores and environment). Not present yet — do not generate placeholder data.
