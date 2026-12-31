#!/usr/bin/env bash
# Records the example's Demo scenes for demo-gif.sh, in real time.
#
#   bash assets/banner/demo-record.sh <simulator udid>
#
# The simulator has to be booted, with a Release build of the example
# installed. Each scene is opened by its link and recorded with
# `simctl io recordVideo` into assets/banner/.cache/recordings/<scene>.mp4.
#
# iOS asks "Open in Better PDF?" for the link until the scheme is approved.
# Once per simulator, then restart it:
#
#   xcrun simctl spawn <udid> defaults write com.apple.launchservices.schemeapproval \
#     'com.apple.CoreSimulator.CoreSimulatorBridge-->betterpdfexample' -string software.gmi.betterpdf.example
set -euo pipefail

udid="${1:?usage: demo-record.sh <simulator udid>}"
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/.cache/recordings"
app=software.gmi.betterpdf.example
mkdir -p "$out"

# scene, seconds to record after its link opens
scenes=("search 8" "forms 10" "overlays 6" "dark 7")

recorder=
stop_recorder() {
  [ -n "$recorder" ] || return 0
  kill -INT "$recorder" 2>/dev/null || true
  wait "$recorder" 2>/dev/null || true
  recorder=
}
# A step that fails must not leave simctl recording.
trap stop_recorder EXIT

for entry in "${scenes[@]}"; do
  read -r scene seconds <<<"$entry"
  xcrun simctl terminate "$udid" "$app" 2>/dev/null || true
  xcrun simctl launch "$udid" "$app" >/dev/null
  sleep 4
  xcrun simctl io "$udid" recordVideo --codec h264 --force "$out/$scene.mp4" &
  recorder=$!
  sleep 2
  xcrun simctl openurl "$udid" "betterpdfexample://showcase?feature=$scene"
  sleep "$seconds"
  stop_recorder
done
