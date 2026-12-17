# Calibration (Stage G2 — supervisor gate G5)

Standalone scripts ONLY: nothing here is wired into production. Enabling any
calibration in the app is gate G5 (spec §12).

## fit_ordinal.mjs (planned)

Fits an ordinal (proportional-odds) combination model over analyzer features
and per-criterion LLM scores on the **train split only** (never synthetic
tiers, never dev/test; nested cross-validation for the hyperparameter).
Output: a JSON coefficients file in the `OrdinalCalibration` shape consumed by
`src/lib/local/combination.ts` (`weights`, `featureKeys`, `fittedAt`,
`trainedOn`).

**Not yet implemented — deliberately.** Fitting requires Stage R training
data (gate G-R) plus real Arm A runs (gate G-cost). Writing the fitter before
data exists would only produce an artefact that looks like science. The
combination module already degrades honestly: absent coefficients →
transparent rules, labelled `calibrated: false` in every contract record.

## When data exists

1. `node benchmark/calibration/fit_ordinal.mjs --train data/corpus/train.jsonl --out benchmark/calibration/foundation-ordinal-v1.json`
2. Supervisor reviews fit diagnostics (calibration slope, bootstrapped ECE,
   subgroup residuals) and enables via gate G5.
3. The app loads coefficients ONLY from a supervisor-signed configuration
   (not from user storage).
