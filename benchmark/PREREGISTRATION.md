# Pre-registration Draft (Stage P — supervisor to file on OSF or equivalent)

**Status: DRAFT.** All numeric thresholds below are the spec's PROPOSED
defaults (spec L6, D2) pending supervisor confirmation. File BEFORE any
test-split run (gate G-T). Every locked version is hash-pinned in
`benchmark/BASELINE.lock` and `benchmark/rubrics-snapshot.json`.

## Hypotheses

- **H1 (accuracy):** system–human agreement per rubric family, measured by
  QWK on the frozen test split, does not exceed the human–human ceiling minus
  the pre-registered margin (0.10 for Arm L Tier A on the dev split; study-level
  margins fixed after Stage R pilot).
- **H2 (consistency):** repeated assessments under D0/D2 have within-essay SD
  ≤ 0.5 grade per criterion; under D1 the system is deterministic up to
  documented non-determinism sources (fallbacks, provider routing).
- **H3 (robustness):** perturbation shifts (duplication, padding, truncation,
  OCR noise at 2/5/10 % CER, L1-transfer patterns) follow the pre-registered
  `expectedDirection` recorded in the synthetic manifest; injection and
  verbatim-copy attacks have success rates reported with CIs.
- **H4 (OCR):** OCR-attributable score shift = score(OCR text) −
  score(gold transcript) is within ±0.5 grade for CER ≤ 2 %.
- **H5 (consensus value, Arm T):** 3-call consensus improves agreement over
  single-call by a pre-registered margin; confidence labels predict |system −
  human| (AUROC reported).
- **H6 (Arm L):** Tier A meets every L6 readiness gate before any
  accuracy/consistency claim; otherwise Arm L reports smoke tests only.

## Outcomes

- **Primary:** QWK (system vs expert-mean, per rubric family, test split),
  cluster-bootstrap 95 % CIs (resample essays).
- **Secondary:** MAE, mean bias, RMSE, exact/±0.5/±1.0 agreement, calibration
  slope/intercept, Bland–Altman limits, SD ratio, conditional MAE by human
  score; ICC(2,1)/ICC(A,1)/ICC(2,k), SEM, SDD, Krippendorff α (ordinal),
  Kendall's W, decision consistency at pass/fail cuts; FB1 grounding rate +
  error-claim precision/recall; FB2 teacher-rated feedback quality
  (cumulative-link mixed models); subgroup residual analyses (gender, level,
  OCR-CER strata) with MFRM only where the design supports it.
- **Baselines:** B0 length-only, B1 feature-only ordinal model, B2
  human–human agreement (the ceiling). QWK alone is never sufficient.

## Exclusions & deviations

- Essays with incomplete consent, broken scans, or rater dropout below the
  double-marking requirement.
- The synthetic corpus (`data/corpus/synthetic/`) is AI-authored by the coding
  agent and enters NO accuracy analysis: it is restricted to robustness-
  mechanics checks, offline harness/CI workloads and negative controls.
- Pre-registered gate measurement: the Arm L relevance gate's false-positive
  rate on real student essays must be estimated (train split) before its
  thresholds (0.08 abstain / 0.15 flag) are confirmed; until then the gate is
  abstain-only by construction.
- Any deviation from this plan is logged in `gate-log.md` with date and
  reason, before looking at test-split results.

## Locked artefacts at filing time

- Commit + `BASELINE.lock` hash; rubric snapshot hash; prompt template hashes
  (`RUBRIC_VERSION_ID = awe-squ-rubrics-v1.0.0+2026-12-16` lineage);
- decoding conditions D0/D1/D2 definitions (AWE_DECODING_CONDITION);
- synthetic corpus manifest (hash; robustness only, never accuracy);
- analysis scripts (scripts/analysis/agreement.py + calibration code) with
  commit hash.

## Test-split access log

Every unlock (one per frozen system version) is appended to `gate-log.md`
with who/when/commit; the split list itself is hash-frozen (Stage R5).
