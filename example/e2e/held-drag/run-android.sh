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
# Touches are in the active display size: an override wins over the panel's.
size=$(adb -s "$device" shell wm size | awk '/Physical/ {p = $3} /Override/ {o = $3} END {print (o != "" ? o : p)}')
width=${size%x*}
height=${size#*x}
finger_down=0
# DOWN at ($1%, $2%), 1.2 s still, then ten moves to ($3%, $4%). The finger
# stays down, so a check before release() sees the drag alone, never a fling.
hold_and_drag() {
  local x0=$((width * $1 / 100)) y0=$((height * $2 / 100))
  last_x=$((width * $3 / 100)) last_y=$((height * $4 / 100))
  local moves="" i
  for i in $(seq 1 10); do
    moves+="input motionevent MOVE $((x0 + (last_x - x0) * i / 10)) $((y0 + (last_y - y0) * i / 10)); "
  done
  finger_down=1
  adb -s "$device" shell "input motionevent DOWN $x0 $y0; sleep 1.2; $moves"
}
release() {
  adb -s "$device" shell input motionevent UP "$last_x" "$last_y"
  finger_down=0
}
# A finger left down would hold the device's touch state past this script.
cleanup() {
  local status=$?
  [ "$finger_down" = 0 ] || release || true
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
step() {
  if ! maestro --device "$device" test "$1" --test-output-dir "$out"; then
    echo "FAILED at $1"
    exit 1
  fi
}
step open.yaml
hold_and_drag 50 85 50 15 # selection on, on text: selects a word, then scrolls
step assert-scrolled.yaml
release
step assert-selected.yaml
step open-selection-off.yaml
hold_and_drag 50 85 50 15
step assert-scrolled.yaml
release
step open-pager.yaml
# Sideways on text; the parent counts the page once it is past half way.
hold_and_drag 85 46 5 46
step assert-pager-turned.yaml
release
echo "PASS  held-drag (android)"
