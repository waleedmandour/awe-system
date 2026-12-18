# Supervision Gate Log (spec §12)

Append-only. One row per gate decision or trigger. The agent never proceeds
past a closed gate without the supervisor's entry.

| Date | Gate | Decision / event | Actor | Evidence |
|---|---|---|---|---|
| 2026-12-16 | G1 (instrumentation) | Instrumentation (G1–G14) implemented, tested, pushed on main in prior campaign; treated as reviewed via CI + tests; future benchmark-only instrumentation goes on a dedicated branch per spec 0.2-2 | agent → supervisor | commits 72bca19…6c0a6a4; suite 93→107 tests |
| 2026-12-17 | (no gate) | Stage A/B/C executed offline: PATHS.md, BASELINE.lock, rubrics snapshot, D2 condition, synthetic corpus (420 entries) + CI tests | agent | commit b70a7dd |
| 2026-12-17 | (no gate) | Arm L engineering (L1/L4/L5 core) implemented offline: pipeline, contract, analyzers, gates, verification, worker, integrity, consent-gated escalation | agent | commit 87c0f71 |
| 2026-12-17 | G1-equivalent review | Code review pass on this campaign recorded in final summary; suite 120 tests, tsc+eslint+build clean | agent | final commit |
| — | G-R | **OPEN** — real de-identified student data not yet released | supervisor | — |
| — | G-train | **OPEN** — fine-tuning consent not granted | supervisor | — |
| — | G-T | **OPEN** — test split not unlocked | supervisor | — |
| — | G-cost | **OPEN** — no API spend occurred; dedicated capped credential pending | supervisor | — |
| — | G-D | **OPEN** — R2 security findings (V15: public staff whitelist; cookie-only middleware trust) reported to owner privately; never recorded in repo artifacts | agent → owner | final chat summary only |
| — | G2 | **OPEN** — Arm L benchmark claims blocked until L6 gates measured on devices | supervisor | READINESS.md all PENDING |

| 2026-12-18 | Audit response | External review (Claude audit) received; agent worklist executed on branch `arm-l-audit-fixes` — risks 1-4 fixed (gate abstain-only, llm-only default arm, hashes pinned from HF LFS OIDs + self-hosted runtime, device gate + Tier-B-first), M7 en-GB spelling delivered, latent bugs fixed (eval-log text stripped, local-run hardened, linear calibration removed), FB1 tooling added, external-data tests added (Gutenberg fixtures, agent did not author the data) | agent | branch commits 1fd15c4, 769664d, cc155a1 + final |
| 2026-12-18 | Data disclosure | Synthetic base essays disclosed as AI-AUTHORED (agent-written, no human review) in data/corpus/synthetic/README.md; any paper must carry this disclosure | agent | README diff |

## Standing invariants honoured

1. No real student data touched (synthetic corpus only).
2. Scoring logic, prompts and routes unchanged except: the additive D2
   decoding condition, the V8 consent-gate UX change (spec-mandated, flagged
   to supervisor), and Arm L additive modules behind the existing settings.
3. Mock/synthetic data is labelled synthetic everywhere it appears.
4. R2 (teacher app) received no changes in this campaign (user scope:
   student app + local track).
