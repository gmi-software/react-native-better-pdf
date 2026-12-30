#!/usr/bin/env bash
# Runs main.swift and formExports.swift on a new simulator of each iOS version
# given, and fails unless every run prints expected.txt.
#   package/test/ios-runtimes/run.sh 16.4 17.0 26.5
#   SOURCES=<dir> run.sh …   # ColorSchemeDocument.swift and the rest from <dir>
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
sources="${SOURCES:-$root/package/ios}"
[ $# -gt 0 ] || { echo "usage: run.sh <iOS version> ..." >&2; exit 2; }
# shellcheck source=simulator.sh
. "$here/simulator.sh"

# simctl-spawned processes hang opening files under ~/Desktop.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/fixtures"
cp "$here/annotations.pdf" "$here/forms-empty-streams.pdf" \
  "$root"/package/android/src/test/resources/outline/forms{,-encrypted}.pdf \
  "$root/example/assets/sample.pdf" "$work/fixtures/"

files=(
  ColorSchemeDocument.swift ColorSchemePage.swift ColorSchemeAnnotation.swift
  FormWidgetAnnotation.swift FormWidgetAnnotation+formField.swift DocumentForm.swift
  DocumentForm+setValues.swift FormSnapshot.swift PDFPage+topLeftPoint.swift
  PDFDocument+protectedWriteOptions.swift PDFDocument+filledInData.swift
  PdfFileAmendment.swift PdfFileReader.swift WrittenForm.swift CGRect+isClose.swift
  PdfMethodFailure.swift Error+isStorageFull.swift
)
if ! xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios15.1-simulator \
  "${files[@]/#/$sources/}" "$here/main.swift" "$here/formExports.swift" -o "$work/ios-runtimes-harness" > "$work/build.log" 2>&1; then
  cat "$work/build.log" >&2
  exit 1
fi

failed=()
for version in "$@"; do
  echo "== iOS $version"
  if ! udid="$(new_simulator "$version")"; then
    failed+=("$version: no simulator")
    continue
  fi
  touch "$work/started"
  started="$(date +%s)"
  # The first run after a boot took up to 9 minutes on CI (iOS 18.0).
  perl -e 'alarm shift; exec @ARGV' 900 \
    xcrun simctl spawn "$udid" "$work/ios-runtimes-harness" "$work/fixtures" > "$work/out.txt" 2> "$work/errors.txt"
  status=$?
  echo "exit $status after $(( $(date +%s) - started ))s"
  remove_simulator "$udid"
  if [ $status -eq 142 ]; then
    failed+=("$version: timed out")
  elif [ $status -ne 0 ]; then
    failed+=("$version: exit $status")
  fi
  if ! diff -u "$here/expected.txt" "$work/out.txt"; then
    [ $status -eq 0 ] && failed+=("$version: output differs from expected.txt")
    # What the system logs there differs between iOS versions.
    cat "$work/errors.txt"
  fi
  sleep 2
  print_crashes ios-runtimes-harness "$work/started"
done

if [ ${#failed[@]} -gt 0 ]; then
  printf 'FAILED %s\n' "${failed[@]}"
  exit 1
fi
echo "All runtimes print expected.txt."
