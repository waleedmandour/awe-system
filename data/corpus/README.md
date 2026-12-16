# Gold-Standard Corpus (`data/corpus/`)

This directory holds the **versioned gold-standard corpus** used to benchmark
AWE assessment quality and OCR accuracy (G3). The corpus is deliberately kept
**out of the production app**: it is benchmark input only, consumed by
`scripts/eval/run-batch.mjs` and analysed by `scripts/analysis/agreement.py`.

## Layout

```
data/corpus/
├── README.md                 ← this file (corpus governance)
├── manifest.schema.json      ← JSON Schema for manifest files
├── manifest.example.json     ← structural example (synthetic, replace with real data)
├── manifest.json             ← the ACTIVE corpus manifest (versioned, not committed until populated)
├── essays/                   ← typed student essays as UTF-8 .txt (one per entry)
├── scans/                    ← page photos for OCR entries (JPEG/PNG/WebP)
├── ground-truth/             ← human-verified transcriptions of every scan
└── CHANGELOG.md              ← corpus version history (required for every manifest bump)
```

## Manifest contract

A manifest is a JSON document validated by `manifest.schema.json` **and** by
`validateManifest()` in `src/lib/eval-schema.ts` (enforced by the golden-set
tests in CI). Rules:

- `version` — semver string of the corpus itself (independent of app releases).
- Every entry has a stable unique `id` (e.g. `LANC2160-syn-001`), the
  `courseCode`, and either `text` (path to a `.txt` in `essays/`) or `images`
  (ordered page scans in `scans/`).
- Scan entries MUST include `ocrGroundTruth` (path in `ground-truth/`) —
  OCR entries without verified transcriptions are rejected by the schema.
- `referenceScore` `{score, maxScore, raterId}` records the expert human
  marking; `raterId` identifies the assessor for inter-rater analyses.
- `repetitions` (default 1) is how many times the harness runs the essay.
- Optional `notes` can carry exam session, prompt, or word-count context.

## Versioning & rubric coupling

- Corpus versions and rubric versions are logged **together** in every
  evaluation record (`corpusVersion` in batch output, `rubricVersion` from
  `src/lib/prompt-version.ts`), so any score is traceable to the exact essay
  set AND rubric wording that produced it.
- Bump the corpus patch version when adding entries; minor when changing
  reference scores; major when entries are removed or replaced.
- Every bump gets a row in `CHANGELOG.md` (version, date, what changed, who
  marked the reference scores).

## Ethics & data protection

- All essays are **anonymised before ingestion**: no student names, IDs,
  section numbers, or identifying details in text, filenames, or metadata.
- Scans must be cropped to exclude handwritten names/IDs and any SQU headers.
- Store the identity key (essay ID → student) **outside this repository**;
  the corpus contains only anonymised content.
- Use of student work for research must follow institutional policy (SQU
  research ethics / course consent procedures) before essays enter the corpus.

## Usage

```bash
# 1. Populate manifest.json + assets, then validate locally (CI does this too):
node -e "const m=require('./data/corpus/manifest.json'); console.log(m.version, m.entries.length)"

# 2. Run the batch harness against a running instance:
AWE_BASE_URL=http://localhost:3000 AWE_CORPUS=data/corpus/manifest.json \
  node scripts/eval/run-batch.mjs --reps 3 --tag baseline

# 3. Analyse agreement against expert ratings (ratings.csv: essay_id,rater,score):
python3 scripts/analysis/agreement.py \
  --system .eval/batch-assess-baseline/results.jsonl \
  --human data/corpus/ratings.csv
```
