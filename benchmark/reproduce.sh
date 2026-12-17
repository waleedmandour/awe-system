#!/usr/bin/env bash
# ─── AWE Benchmark — Offline Reproduction (Stage H2) ─────────────────────────
# Reproduces the offline benchmark stages in a clean environment with NO real
# data and NO network to Google: harness validation against the deterministic
# mock server + artifact staleness checks. Per spec DoD-8.
#
# Usage: bash benchmark/reproduce.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "── 1. Install dependencies (offline-friendly; uses lockfile)"
npm ci --no-audit --no-fund >/dev/null 2>&1 || npm install --no-audit --no-fund

echo "── 2. Static artifact staleness checks (CI-equivalent)"
node scripts/eval/make-perturbations.mjs --check
node scripts/eval/extract-rubrics.mjs --check

echo "── 3. Test suite (vitest, offline)"
npm test

echo "── 4. Mock-harness smoke: 3 course tasks x 3 repetitions, zero failures"
rm -rf /tmp/awe-reproduce-out /tmp/awe-reproduce-evallog /tmp/awe-reproduce-manifest.json
MOCK_PORT=9777 node scripts/eval/mock-gemini-server.mjs >/tmp/awe-reproduce-mock.log 2>&1 &
MOCK_PID=$!
trap 'kill $MOCK_PID 2>/dev/null || true' EXIT
sleep 2

DATABASE_URL="file:./db/reproduce.db" AUTH_SECRET="reproduce-only" \
RESEARCH_TOKEN="reproduce-token" AWE_EVAL_LOG=1 AWE_EVAL_DIR=/tmp/awe-reproduce-evallog \
AWE_GENAI_BASE_URL=http://localhost:9777 GEMINI_API_KEY=mock-key VERTEX_API_KEY=mock-key \
npx next dev -p 3199 >/tmp/awe-reproduce-dev.log 2>&1 &
DEV_PID=$!
trap 'kill $DEV_PID $MOCK_PID 2>/dev/null || true' EXIT
for i in $(seq 1 40); do
  curl -sf -o /dev/null http://localhost:3199/ && break
  sleep 1
done

python3 - <<'PY'
import json, subprocess, sys, os
base = json.load(open('data/corpus/synthetic/base-essays.json'))
manifest = {
    "version": "0.0.1",
    "notes": "reproduce.sh harness-smoke selection (3 tasks x 1 essay x 3 reps)",
    "entries": [
        {"id": e["id"], "courseCode": e["courseCode"],
         **({"writingType": e["writingType"]} if e.get("writingType") else {}),
         # The route requires catalog-resolvable source IDs; the harness
         # smoke maps synthetic tasks onto real catalog assignments (only
         # mechanics are exercised — mock scores, no API).
         **({"sourceTextId": {"SYN-SRC-001": "emma-smart",
                              "SYN-SRC-002A+SYN-SRC-002B": "nitrates-poisoning"}.get("+".join(e["sourceIds"]), e["sourceIds"][0])}
            if e.get("sourceIds") else {}),
         "text": e["text"], "repetitions": 3}
        for e in base["essays"]
        if e["id"] in ("SYN-0230-M1", "SYN-L2160-S-M1", "SYN-L2160-Y-M1")
    ],
}
open('/tmp/awe-reproduce-manifest.json', 'w').write(json.dumps(manifest))
PY

AWE_BASE_URL=http://localhost:3199 AWE_AUTH_TOKEN=reproduce-token \
AWE_CORPUS=/tmp/awe-reproduce-manifest.json AWE_OUT_DIR=/tmp/awe-reproduce-out \
node scripts/eval/run-batch.mjs --tag reproduce

FAILS=$(python3 -c "import json; print(json.load(open('/tmp/awe-reproduce-out/report.json'))['failures'])")
RUNS=$(python3 -c "import json; print(json.load(open('/tmp/awe-reproduce-out/report.json'))['runs'])")
if [ "$FAILS" != "0" ] || [ "$RUNS" != "9" ]; then
  echo "FAIL: expected 9 runs / 0 failures, got $RUNS runs / $FAILS failures"
  exit 1
fi

echo "── 5. Agreement self-test (statistics machinery)"
python3 scripts/analysis/agreement.py --selftest

echo ""
echo "REPRODUCE OK — offline stages verified (9/9 runs, artifact hashes current, suite green)."
