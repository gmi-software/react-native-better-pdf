#!/usr/bin/env bash
# A finger held still past the long-press timeout and then dragged scrolls
# the document, with text selection on (press on text) and off, and a
# sideways one still turns a pager. Maestro cannot hold before a swipe, so
# adb sends the touches and Maestro checks the result.
#   example/e2e/held-drag/run-android.sh <device-id>
set -euo pipefail
cd "$(dirname "$0")"
device="$1"
out="${MAESTRO_OUT:-/tmp/better-pdf-e2e}"
size=$(adb -s "$device" shell wm size | awk '/Physical/ {print $3}')
width=${size%x*}
height=${size#*x}
# DOWN at ($1%, $2%), 1.2 s still, then ten moves to ($3%, $4%) and UP.
held_drag() {
  local x0=$((width * $1 / 100)) y0=$((height * $2 / 100))
  local x1=$((width * $3 / 100)) y1=$((height * $4 / 100))
  local moves="" i
  for i in $(seq 1 10); do
    moves+="input motionevent MOVE $((x0 + (x1 - x0) * i / 10)) $((y0 + (y1 - y0) * i / 10)); "
  done
  adb -s "$device" shell "input motionevent DOWN $x0 $y0; sleep 1.2; $moves input motionevent UP $x1 $y1"
}
step() {
  if ! maestro --device "$device" test "$1" --test-output-dir "$out"; then
    echo "FAILED at $1"
    exit 1
  fi
}
step open.yaml
held_drag 50 85 50 15 # selection on, on text: selects a word, then scrolls
step assert-scrolled-selected.yaml
step open-selection-off.yaml
held_drag 50 85 50 15
step assert-scrolled.yaml
step open-pager.yaml
# Sideways on text; the pager snaps back unless it gets over half a page.
held_drag 85 46 5 46
step assert-pager-turned.yaml
echo "PASS  held-drag (android)"
