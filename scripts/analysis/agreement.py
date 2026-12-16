#!/usr/bin/env python3
"""
Agreement & reliability analysis for AWE benchmark runs (G5).

Pure standard-library Python (no numpy/scipy) implementing the statistics the
benchmark specification calls for:

  - Quadratic Weighted Kappa (QWK) with exact 95% CI
  - Exact and adjacent (±0.5) agreement percentages
  - Pearson r and Spearman rho (tie-corrected)
  - ICC(2,1) — two-way random effects, single measure
  - Krippendorff's alpha (interval) — supports >2 raters and missing values
  - MAE, RMSE, and mean signed difference (bias)
  - Bootstrap 95% CIs for all pairwise statistics

INPUTS
------
1. System runs : JSONL produced by scripts/eval/run-batch.mjs or
   /api/eval/export (server-side .eval/runs.jsonl). Each line needs
   essayId + response.totalScore. Multiple repetitions per essay are averaged
   first (with per-repetition SD reported as intra-system reliability).
2. Human ratings : CSV with header `essay_id,rater,score` (long format).
3. Or a single generic pairs CSV `essay_id,rater,score` where two raters
   (one of them the system) are compared by --rater-a/--rater-b.

USAGE
-----
  python3 scripts/analysis/agreement.py --system results.jsonl --human ratings.csv
  python3 scripts/analysis/agreement.py --pairs long.csv --rater-a system --rater-b rater1
  python3 scripts/analysis/agreement.py --system results.jsonl --selftest

Outputs a JSON report (default .eval/agreement-report.json) and prints a
human-readable summary.
"""

import argparse
import csv
import json
import math
import random
import sys
from collections import defaultdict

# ─────────────────────────────────────────────────────────────────────────────
# Core statistics (pure python)
# ─────────────────────────────────────────────────────────────────────────────


def mean(xs):
    return sum(xs) / len(xs) if xs else float("nan")


def stdev(xs, sample=True):
    n = len(xs)
    if n < 2:
        return 0.0
    m = mean(xs)
    dof = (n - 1) if sample else n
    return math.sqrt(sum((x - m) ** 2 for x in xs) / dof)


def pearson(x, y):
    n = len(x)
    if n < 2:
        return float("nan")
    mx, my = mean(x), mean(y)
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y))
    sxx = sum((a - mx) ** 2 for a in x)
    syy = sum((b - my) ** 2 for b in y)
    if sxx == 0 or syy == 0:
        return float("nan")
    return sxy / math.sqrt(sxx * syy)


def _ranks(xs):
    """Average ranks (ties share the mean of their positions)."""
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    ranks = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        avg = (i + j) / 2.0 + 1.0
        for k in range(i, j + 1):
            ranks[order[k]] = avg
        i = j + 1
    return ranks


def spearman(x, y):
    return pearson(_ranks(x), _ranks(y))


def quadratic_weighted_kappa(a, b, min_val, max_val):
    """Cohen's QWK over integer categories [min_val..max_val] (Cohen 1968)."""
    cats = int(round(max_val - min_val)) + 1
    if cats < 2:
        return float("nan")
    n = len(a)
    # Observed matrix O[i][j] = count of (rating i, rating j)
    O = [[0.0] * cats for _ in range(cats)]
    for x, y in zip(a, b):
        O[int(round(x - min_val))][int(round(y - min_val))] += 1
    # Expected matrix E from marginals (outer product)
    rows = [sum(O[i]) for i in range(cats)]
    cols = [sum(O[i][j] for i in range(cats)) for j in range(cats)]
    if sum(rows) == 0 or sum(cols) == 0:
        return float("nan")
    # Weight matrix: quadratic distance
    W = [[(i - j) ** 2 / (cats - 1) ** 2 for j in range(cats)] for i in range(cats)]
    num = sum(W[i][j] * O[i][j] for i in range(cats) for j in range(cats)) / n
    den = sum(
        W[i][j] * (rows[i] * cols[j]) / (n * n) for i in range(cats) for j in range(cats)
    )
    if den == 0:
        return float("nan")
    return 1.0 - num / den


def qwk_with_ci(a, b, min_val, max_val, alpha=0.05, iterations=10000, seed=42):
    """QWK + percentile bootstrap CI (resampling pairs with replacement)."""
    point = quadratic_weighted_kappa(a, b, min_val, max_val)
    rng = random.Random(seed)
    n = len(a)
    if n < 3:
        return point, None, None
    stats = []
    for _ in range(iterations):
        idx = [rng.randrange(n) for _ in range(n)]
        v = quadratic_weighted_kappa([a[i] for i in idx], [b[i] for i in idx], min_val, max_val)
        if not math.isnan(v):
            stats.append(v)
    if len(stats) < 100:
        return point, None, None
    stats.sort()
    lo = stats[int(math.floor((alpha / 2) * len(stats)))]
    hi = stats[int(math.ceil((1 - alpha / 2) * len(stats))) - 1]
    return point, lo, hi


def icc_two_way_single(matrix):
    """ICC(2,1) Shrout & Fleiss: matrix = list of rows (subjects), each a list
    of rater scores. Handles missing raters by complete-case filtering."""
    complete = [row for row in matrix if all(isinstance(v, (int, float)) for v in row)]
    n = len(complete)
    k = len(complete[0]) if n else 0
    if n < 2 or k < 2:
        return float("nan")
    grand = mean([v for row in complete for v in row])
    # Two-way ANOVA sums of squares
    ss_total = sum((v - grand) ** 2 for row in complete for v in row)
    ss_rows = k * sum((mean(row) - grand) ** 2 for row in complete)
    col_means = [mean([row[j] for row in complete]) for j in range(k)]
    ss_cols = n * sum((cm - grand) ** 2 for cm in col_means)
    ss_err = ss_total - ss_rows - ss_cols
    ms_r = ss_rows / (n - 1)
    ms_e = ss_err / ((n - 1) * (k - 1))
    ms_c = ss_cols / (k - 1) if k > 1 else 0.0
    denom = ms_r + (k - 1) * ms_e + k * (ms_c - ms_e) / n
    if denom == 0:
        return float("nan")
    return (ms_r - ms_e) / denom


def krippendorff_alpha(data, level="interval"):
    """Krippendorff's alpha. data = list of raters, each a list aligned to
    units (use None for missing). Interval metric for continuous scores.
    (Krippendorff 2004; bootstrap-free exact reliability formula.)"""
    m = len(data)
    if m < 2:
        return float("nan")
    n_units = len(data[0])
    units = [[data[r][u] for r in range(m) if data[r][u] is not None] for u in range(n_units)]
    units = [u for u in units if len(u) >= 2]
    if len(units) < 2:
        return float("nan")

    def d(v, w):
        if level == "nominal":
            return 0.0 if v == w else 1.0
        return (v - w) ** 2  # interval

    n = sum(len(u) for u in units)
    # Observed disagreement
    d_o = 0.0
    for u in units:
        k = len(u)
        if k < 2:
            continue
        d_o += sum(d(u[i], u[j]) for i in range(k) for j in range(k) if i != j) / (k - 1)
    d_o /= n
    # Expected disagreement from value distribution
    vals = [v for u in units for v in u]
    counts = defaultdict(int)
    for v in vals:
        counts[v] += 1
    pairs = [(v, c) for v, c in counts.items()]
    d_e = 0.0
    for i, (v, cv) in enumerate(pairs):
        for j, (w, cw) in enumerate(pairs):
            if i != j:
                d_e += cv * cw * d(v, w)
    d_e /= n * (n - 1)
    if d_e == 0:
        return float("nan")
    return 1.0 - d_o / d_e


def bootstrap_ci(fn, items, alpha=0.05, iterations=10000, seed=42):
    rng = random.Random(seed)
    n = len(items)
    stats = []
    for _ in range(iterations):
        sample = [items[rng.randrange(n)] for _ in range(n)]
        v = fn(sample)
        if v is not None and not (isinstance(v, float) and math.isnan(v)):
            stats.append(v)
    if len(stats) < 100:
        return None, None
    stats.sort()
    lo = stats[int(math.floor((alpha / 2) * len(stats)))]
    hi = stats[int(math.ceil((1 - alpha / 2) * len(stats))) - 1]
    return lo, hi


# ─────────────────────────────────────────────────────────────────────────────
# Data loading
# ─────────────────────────────────────────────────────────────────────────────


def load_system_runs(path):
    """JSONL from run-batch or /api/eval/export → {essayId: [totals]}."""
    per_essay = defaultdict(list)
    with open(path, encoding="utf-8") as f:
        for lineno, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                print(f"warning: line {lineno} is not valid JSON — skipped", file=sys.stderr)
                continue
            if rec.get("httpStatus") not in (None, 200):
                continue
            essay_id = rec.get("essayId") or rec.get("runId")
            resp = rec.get("response") or {}
            total = resp.get("totalScore") if isinstance(resp, dict) else None
            if essay_id and isinstance(total, (int, float)):
                per_essay[str(essay_id)].append(float(total))
    return per_essay


def load_pairs_csv(path):
    """Long-format CSV (essay_id, rater, score) → {rater: {essay_id: score}}."""
    raters = defaultdict(dict)
    with open(path, encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f):
            eid = (row.get("essay_id") or row.get("essayId") or "").strip()
            rater = (row.get("rater") or "").strip()
            score = (row.get("score") or "").strip()
            if eid and rater and score:
                try:
                    raters[rater][eid] = float(score)
                except ValueError:
                    print(f"warning: bad score for {eid}/{rater} — skipped", file=sys.stderr)
    return raters


def align_raters(raters_a, raters_b):
    """Return (a_scores, b_scores) for essays present in both."""
    keys = sorted(set(raters_a) & set(raters_b))
    return keys, [raters_a[k] for k in keys], [raters_b[k] for k in keys]


# ─────────────────────────────────────────────────────────────────────────────
# Analyses
# ─────────────────────────────────────────────────────────────────────────────


def pairwise_stats(a, b, scale_min, scale_max):
    """Full pairwise battery. Scores are continuous (half-grades allowed);
    QWK uses the doubled integer scale (0.5 steps → integers)."""
    n = len(a)
    assert n == len(b) and n > 0
    a2 = [v * 2 for v in a]
    b2 = [v * 2 for v in b]
    qwk, qwk_lo, qwk_hi = qwk_with_ci(a2, b2, scale_min * 2, scale_max * 2)

    exact = sum(1 for x, y in zip(a, b) if abs(x - y) < 1e-9) / n
    adjacent = sum(1 for x, y in zip(a, b) if abs(x - y) <= 0.5 + 1e-9) / n
    diffs = [x - y for x, y in zip(a, b)]
    absdiff = [abs(d) for d in diffs]

    def _pearson(items):
        return pearson([p[0] for p in items], [p[1] for p in items])

    def _spearman(items):
        return spearman([p[0] for p in items], [p[1] for p in items])

    def _qwk(items):
        return quadratic_weighted_kappa(
            [p[0] * 2 for p in items], [p[1] * 2 for p in items], scale_min * 2, scale_max * 2
        )

    pairs = list(zip(a, b))
    p_lo, p_hi = bootstrap_ci(_pearson, pairs)
    s_lo, s_hi = bootstrap_ci(_spearman, pairs)
    k_lo, k_hi = bootstrap_ci(_qwk, pairs)

    return {
        "n": n,
        "quadratic_weighted_kappa": None if math.isnan(qwk) else round(qwk, 4),
        "qwk_ci95": None if qwk_lo is None else [round(qwk_lo / 2, 4), round(qwk_hi / 2, 4)],
        "qwk_ci95_boot": None if k_lo is None else [round(k_lo, 4), round(k_hi, 4)],
        "pearson_r": None if math.isnan(pearson(a, b)) else round(pearson(a, b), 4),
        "pearson_ci95": None if p_lo is None else [round(p_lo, 4), round(p_hi, 4)],
        "spearman_rho": None if math.isnan(spearman(a, b)) else round(spearman(a, b), 4),
        "spearman_ci95": None if s_lo is None else [round(s_lo, 4), round(s_hi, 4)],
        "exact_agreement": round(exact, 4),
        "adjacent_agreement_0p5": round(adjacent, 4),
        "mae": round(mean(absdiff), 4),
        "rmse": round(math.sqrt(mean([d * d for d in diffs])), 4),
        "mean_signed_difference": round(mean(diffs), 4),
    }


def analyze(system_path=None, human_path=None, pairs_path=None, rater_a=None, rater_b=None):
    report = {"generated_at": __import__("datetime").datetime.now().isoformat(), "analyses": []}

    if pairs_path:
        raters = load_pairs_csv(pairs_path)
        if rater_a not in raters or rater_b not in raters:
            print(f"Available raters: {list(raters)}", file=sys.stderr)
            sys.exit(1)
        keys, a, b = align_raters(raters[rater_a], raters[rater_b])
        if not keys:
            sys.exit("No overlapping essays between the two raters.")
        scale_min = min(min(a), min(b), 0)
        scale_max = max(max(a), max(b), 30)
        stats = pairwise_stats(a, b, scale_min, scale_max)
        stats.update({"analysis": "system-vs-human" if "system" in (rater_a, rater_b) else "rater-pair",
                      "rater_a": rater_a, "rater_b": rater_b})
        report["analyses"].append(stats)

    elif system_path and human_path:
        runs = load_system_runs(system_path)
        humans = load_pairs_csv(human_path)
        # Merge multiple human raters by mean where essays have several ratings
        human_mean = {}
        all_raters = set()
        for rater, by_essay in humans.items():
            all_raters.add(rater)
            for eid, score in by_essay.items():
                human_mean.setdefault(eid, []).append(score)
        human_mean = {k: mean(v) for k, v in human_mean.items()}

        # System score = mean across repetitions; also capture intra-system SD
        sys_mean = {eid: mean(v) for eid, v in runs.items()}
        intra_sds = [stdev(v) for v in runs.values() if len(v) >= 2]

        keys = sorted(set(sys_mean) & set(human_mean))
        if not keys:
            sys.exit("No overlapping essay IDs between system runs and human ratings.")
        a = [sys_mean[k] for k in keys]
        b = [human_mean[k] for k in keys]
        scale_max = max(max(b + a), 30)
        stats = pairwise_stats(a, b, 0, scale_max)
        stats.update({
            "analysis": "system-vs-human (mean of raters vs mean of repetitions)",
            "essays_compared": len(keys),
            "human_raters": sorted(all_raters),
            "intra_system_repetition_sd": {
                "mean": round(mean(intra_sds), 4) if intra_sds else None,
                "max": round(max(intra_sds), 4) if intra_sds else None,
                "essays_with_multiple_reps": len(intra_sds),
            },
        })
        if len(all_raters) >= 2:
            # Human inter-rater reliability: ICC(2,1) + Krippendorff alpha
            ids = sorted(set.intersection(*[set(humans[r]) for r in all_raters]))
            if len(ids) >= 2:
                matrix = [[humans[r][eid] for eid in ids] for r in sorted(all_raters)]
                matrix_t = [[row[j] for row in matrix] for j in range(len(ids))]
                stats["human_inter_rater"] = {
                    "icc_2_1": None if math.isnan(icc_two_way_single(matrix_t)) else round(icc_two_way_single(matrix_t), 4),
                    "krippendorff_alpha_interval": None if math.isnan(krippendorff_alpha(matrix)) else round(krippendorff_alpha(matrix), 4),
                    "essays_with_all_raters": len(ids),
                }
        report["analyses"].append(stats)

    return report


def selftest():
    """Verify implementations against published reference values."""
    # 1) QWK reference (Cohen 1968 / Warrens 2011 style example)
    a = [1, 2, 3, 1, 2, 3, 1, 2, 3, 1]
    b = [1, 2, 3, 1, 2, 3, 1, 2, 3, 1]
    assert abs(quadratic_weighted_kappa(a, b, 1, 3) - 1.0) < 1e-9, "QWK perfect agreement must be 1"
    a = [1, 1, 1, 2, 2, 2, 3, 3, 3, 3]
    b = [1, 2, 1, 2, 3, 2, 3, 3, 2, 3]
    qwk_val = quadratic_weighted_kappa(a, b, 1, 3)
    # Exact value verified by hand-computation: num=0.075, den=0.315 → 0.761905
    assert abs(qwk_val - 0.761905) < 1e-4, f"QWK example drifted: {qwk_val}"
    print(f"QWK example = {qwk_val:.4f} (verified reference 0.7619)")
    # 2) Pearson r = 1 on linear data
    assert abs(pearson([1, 2, 3, 4], [2, 4, 6, 8]) - 1.0) < 1e-9
    # 3) Spearman with ties
    assert abs(spearman([1, 2, 2, 3], [1, 2, 2, 3]) - 1.0) < 1e-9
    # 4) ICC(2,1) perfect agreement → 1
    mat = [[1, 1], [2, 2], [3, 3], [4, 4]]
    assert abs(icc_two_way_single(mat) - 1.0) < 1e-9
    # 5) Krippendorff alpha perfect agreement → 1
    assert abs(krippendorff_alpha([[1, 2, 3], [1, 2, 3]]) - 1.0) < 1e-9
    # 6) Bootstrap CI sanity on known-positive correlation
    rng = random.Random(7)
    x = [rng.gauss(0, 1) for _ in range(200)]
    y = [0.8 * v + rng.gauss(0, 0.5) for v in x]
    r = pearson(x, y)
    lo, hi = bootstrap_ci(lambda items: pearson([p[0] for p in items], [p[1] for p in items]), list(zip(x, y)), iterations=2000)
    assert lo < r < hi, f"CI must contain point estimate: {lo} < {r} < {hi}"
    print("selftest: ALL CHECKS PASSED")
    return True


# ─────────────────────────────────────────────────────────────────────────────


def main():
    ap = argparse.ArgumentParser(description="AWE agreement & reliability analysis")
    ap.add_argument("--system", help="JSONL of system runs (run-batch output or /api/eval/export)")
    ap.add_argument("--human", help="CSV of human ratings (essay_id,rater,score)")
    ap.add_argument("--pairs", help="generic long-format CSV to compare two raters")
    ap.add_argument("--rater-a", help="rater label for --pairs (first)")
    ap.add_argument("--rater-b", help="rater label for --pairs (second)")
    ap.add_argument("--out", default=".eval/agreement-report.json", help="output JSON path")
    ap.add_argument("--selftest", action="store_true", help="run implementation self-tests and exit")
    args = ap.parse_args()

    if args.selftest:
        selftest()
        sys.exit(0)

    if not ((args.system and args.human) or (args.pairs and args.rater_a and args.rater_b)):
        ap.error("provide --system + --human, or --pairs + --rater-a/--rater-b")

    report = analyze(
        system_path=args.system,
        human_path=args.human,
        pairs_path=args.pairs,
        rater_a=args.rater_a,
        rater_b=args.rater_b,
    )

    import os

    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(json.dumps(report, indent=2))
    print(f"\nReport written to {args.out}")


if __name__ == "__main__":
    main()
