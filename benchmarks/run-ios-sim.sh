#!/usr/bin/env bash
# iOS simulator benchmark (memory = host-process physical footprint of the
# simulated app; NOT representative of device memory — use for comparison).
#   benchmarks/run-ios-sim.sh <simulator-udid> [fixtures...]
#   SOURCE=remote benchmarks/run-ios-sim.sh …   # open from the fixture server: load includes the download
# Requires a Release build of the example installed. Each run is the e2e.com
# test example/tests/bench/ios-sim.e2e.ts, which starts the fixture server
# (E2E_FIXTURE_PORT, default 8090) and writes example/.e2e/bench/*.json.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
sim="$1"; shift
fixtures=("$@")
[ $# -eq 0 ] && fixtures=(small medium large extreme)
mkdir -p results
out="$PWD/results/ios-sim-$(date +%Y%m%dT%H%M%S).txt"
echo "| Fixture | Library | Load (ms) | Peak footprint (MB) | Footprint after run (MB) | JS callbacks while scrolling |" | tee "$out"
echo "| --- | --- | ---: | ---: | ---: | ---: |" | tee -a "$out"
for fixture in "${fixtures[@]}"; do
  for library in better react-native-pdf; do
    result="../example/.e2e/bench/$fixture-$library.json"
    rm -f "$result"
    log="/tmp/ios-sim-bench-$fixture-$library.log"
    (cd ../example && E2E_IOS_DEVICE="$sim" BENCH_FIXTURE="$fixture" BENCH_LIBRARY="$library" BENCH_SOURCE="${SOURCE:-local}" \
      bunx e2e run --target ios --tag bench --output .e2e/bench-run) > "$log" 2>&1 ||
      echo "  (run failed: see $log)"
    # shellcheck disable=SC2016 # JavaScript, not shell.
    row=$(node -e '
      const r = require(process.argv[1]);
      const v = (x) => (x == null ? "–" : x);
      console.log(`| ${r.fixture} | ${r.library} | ${v(r.timeToLoadMs)} | ${r.peakFootprint} | ${r.footprintAfterRun} | ${v(r.jsCallbacksDuringScroll)} |`);
    ' "$PWD/$result" 2>/dev/null || echo "| $fixture | $library | – | – | – | – |")
    echo "$row" | tee -a "$out"
  done
done
echo "Saved $out"
