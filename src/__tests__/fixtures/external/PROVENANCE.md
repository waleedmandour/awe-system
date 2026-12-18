# External test fixtures — provenance (audit process note: "write tests from
# data the agent didn't author")

All three texts are PUBLIC DOMAIN works downloaded from Project Gutenberg on
2026-12-18. The authoring agent did NOT write any part of them; it only
extracted fixed excerpts mechanically (split at chapter headings, collapsed
Gutenberg hard line-wraps, truncated at a word boundary) and measured the
expected values the tests assert with independent tooling (`len(text.split())`
for word counts, `nspell` for spelling rates — values recorded below and in
the test file with tolerance).

| File | Work (author, year) | Source | Licence |
|---|---|---|---|
| `austen-pnp-ch1.txt` | Pride and Prejudice (Jane Austen, 1813), chapter I excerpt, first 3,494 chars | gutenberg.org/cache/epub/1342/pg1342.txt | Public domain |
| `darwin-origin-ch1.txt` | On the Origin of Species (Charles Darwin, 1859), chapter I body excerpt, first 3,495 chars | gutenberg.org/cache/epub/1228/pg1228.txt | Public domain |
| `bennett-24hours.txt` | How to Live on 24 Hours a Day (Arnold Bennett, 1908), chapter IV body excerpt, first 3,199 chars | gutenberg.org/cache/epub/2274/pg2274.txt | Public domain |

## Externally measured values asserted by external-data.test.ts

Measured 2026-12-18 with the shipped code (`wordCount`/`tokenize`) and
independent tooling; re-measure and re-assert if these files ever change.

| Fixture | wordCount | tokenise length | topic relevance vs "Describe your daily routine." | topic relevance vs "How to live on 24 hours a day." | spelling error rate (en-GB dictionary) |
|---|---|---|---|---|---|
| austen-pnp-ch1 | 667 | 667 | 0.0 | 0.0 | 0.0636 |
| darwin-origin-ch1 | 569 | 571 | 0.0 | 0.0 | — |
| bennett-24hours | 605 | 608 | 0.0 | 0.3128 | 0.0226 |

The Bennett row is the audit's point made with real data: a genuine
book about managing a daily routine scores **0.0** against the classroom
topic "Describe your daily routine." — confirming that the 0.08 off-topic
floor would misfire on real, on-topic writing that paraphrases. The gate is
therefore abstain-only (never score-forcing) and its thresholds stay
UNVALIDATED until the false-positive rate is measured on real student essays.
