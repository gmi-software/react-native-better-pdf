# shellcheck shell=bash
# Sourced by run.sh and app.sh.

now_ms() {
  perl -MTime::HiRes=time -e 'printf "%d", time * 1000'
}

# seconds_since <ms>: e.g. 12.3.
seconds_since() {
  perl -MTime::HiRes=time -e 'printf "%.1f", time - $ARGV[0] / 1000' "$1"
}

# new_simulator <iOS version>: boots a new iPhone simulator of that runtime
# and prints its UDID (the timings go to stderr); fails if the runtime is not
# installed.
new_simulator() {
  local found runtime_id device_type udid started
  found="$(xcrun simctl list runtimes -j | /usr/bin/python3 -c '
import json, sys
runtimes = [r for r in json.load(sys.stdin)["runtimes"]
            if r["platform"] == "iOS" and r["isAvailable"] and r["version"] in (sys.argv[1], sys.argv[1] + ".0")]
# A device-specific runtime (iOS-27-2-iPhone19-4, the foldable iPhone Duo) last.
for runtime in sorted(runtimes, key=lambda r: len(r["identifier"])):
    phones = [t["identifier"] for t in runtime["supportedDeviceTypes"] if t["name"].startswith("iPhone")]
    if phones:
        print(runtime["identifier"], phones[-1])
        break
' "$1")"
  if [ -z "$found" ]; then
    echo "iOS $1 is not installed. Download it with: xcodebuild -downloadPlatform iOS -buildVersion $1" >&2
    return 1
  fi
  read -r runtime_id device_type <<< "$found"
  started="$(now_ms)"
  udid="$(xcrun simctl create "ios-runtimes $1" "$device_type" "$runtime_id")" || return 1
  echo "simulator created in $(seconds_since "$started")s" >&2
  started="$(now_ms)"
  if ! { xcrun simctl boot "$udid" && xcrun simctl bootstatus "$udid" -b > /dev/null; }; then
    echo "The iOS $1 simulator did not boot ($(seconds_since "$started")s)." >&2
    remove_simulator "$udid" > /dev/null
    return 1
  fi
  echo "simulator booted in $(seconds_since "$started")s" >&2
  echo "$udid"
}

remove_simulator() {
  xcrun simctl shutdown "$1" > /dev/null 2>&1
  xcrun simctl delete "$1"
}

# print_crashes <process name> <marker file>: crash reports written since the marker.
print_crashes() {
  find "$HOME/Library/Logs/DiagnosticReports" -name "$1*" -newer "$2" 2> /dev/null |
    while read -r report; do
      echo "Crash report $report:"
      grep -m1 '"exception"' "$report"
      grep -o '"symbol":"[^"]*"' "$report" | head -8
    done
}
