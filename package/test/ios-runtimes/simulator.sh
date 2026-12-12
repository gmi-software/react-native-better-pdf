# shellcheck shell=bash
# Sourced by run.sh and app.sh.

# new_simulator <iOS version>: boots a new iPhone simulator of that runtime
# and prints its UDID; fails if the runtime is not installed.
new_simulator() {
  local found runtime_id device_type udid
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
  udid="$(xcrun simctl create "ios-runtimes $1" "$device_type" "$runtime_id")" || return 1
  if ! { xcrun simctl boot "$udid" && xcrun simctl bootstatus "$udid" -b > /dev/null; }; then
    remove_simulator "$udid" > /dev/null
    return 1
  fi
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
