#!/usr/bin/env bash
# Waits until a new simulator opens the app quickly: it stays busy for
# minutes after `bootstatus` says it has booted.
#
#   bash tests/scripts/wait-for-simulator.sh <udid> <path to .app>
#
# Quick is three launches in a row under 5 s. Gives up after 5 minutes and
# lets the suite run anyway.
set -euo pipefail

udid="$1"
app="$2"
bundle_id=software.gmi.betterpdf.example
limit=300

xcrun simctl bootstatus "$udid" -b
xcrun simctl install "$udid" "$app"

SECONDS=0
quick=0
while ((quick < 3 && SECONDS < limit)); do
  started=$SECONDS
  # simctl has no timeout of its own, and macOS no `timeout`.
  if perl -e 'alarm 60; exec @ARGV' \
    xcrun simctl launch --terminate-running-process "$udid" "$bundle_id" > /dev/null; then
    took=$((SECONDS - started))
  else
    took=60
  fi
  if ((took < 5)); then quick=$((quick + 1)); else quick=0; fi
  echo "${SECONDS}s: launched in ${took}s"
  sleep 5
done

# The suite starts from a fresh install.
xcrun simctl uninstall "$udid" "$bundle_id" || true
if ((quick < 3)); then
  echo "::warning::The simulator is still slow after ${SECONDS}s; running the suite anyway."
fi
