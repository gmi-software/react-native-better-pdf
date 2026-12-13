#!/usr/bin/env bash
# Opens documents in the example app's PdfView on a new simulator of each
# iOS version given, and fails unless the app reports them shown.
#   package/test/ios-runtimes/app.sh <BetterPDF.app> 16.4 17.0 26.5
# A Release build, so the JS is bundled. Screenshots go to $SCREENSHOTS.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[ $# -gt 1 ] || { echo "usage: app.sh <BetterPDF.app> <iOS version> ..." >&2; exit 2; }
app="$1"
shift
bundle="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")" || exit 1
process="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Info.plist")" || exit 1
minimum="$(/usr/libexec/PlistBuddy -c 'Print :MinimumOSVersion' "$app/Info.plist")" || exit 1
# shellcheck source=simulator.sh
. "$here/simulator.sh"

work="$(mktemp -d)"
# What the app reports (example/launchArguments.ts), a line per request.
touch "$work/reports.txt"
/usr/bin/python3 -c '
import http.server, sys, urllib.parse

class Report(http.server.BaseHTTPRequestHandler):
    timeout = 5

    def do_GET(self):
        with open(sys.argv[1], "a") as reports:
            reports.write(urllib.parse.unquote(urllib.parse.urlsplit(self.path).query) + "\n")
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass

# Threads: a connection the app opens and leaves idle would hold up the rest.
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Report)
print(server.server_address[1], flush=True)
server.serve_forever()
' "$work/reports.txt" > "$work/port" &
server=$!
disown "$server"
trap 'kill "$server"; rm -rf "$work"' EXIT
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -s "$work/port" ] && break
  sleep 0.5
done
report_url="http://127.0.0.1:$(cat "$work/port")/"

# older <a> <b>: whether iOS a is older than iOS b (major.minor).
older() {
  local IFS=.
  local -a a b
  read -r -a a <<< "$1"
  read -r -a b <<< "$2"
  (( a[0] < b[0] || (a[0] == b[0] && ${a[1]:-0} < ${b[1]:-0}) ))
}

# Not piped into grep -q: under pipefail its early exit fails the pipe.
running() {
  local services
  services="$(xcrun simctl spawn "$1" launchctl list)"
  grep -q "UIKitApplication:$bundle" <<< "$services"
}

# check <udid> <name> <link> <seconds> <line>: starts the app on the link
# and waits for it to report the line.
check() {
  local udid=$1 name=$2 link=$3 line=$5 result=1
  local deadline=$(( $(date +%s) + $4 ))
  xcrun simctl terminate "$udid" "$bundle" > /dev/null 2>&1
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    running "$udid" || break
    sleep 1
  done
  : > "$work/reports.txt"
  xcrun simctl launch "$udid" "$bundle" -BetterPdfLink "$link" -BetterPdfReport "$report_url" > /dev/null || return 1
  while [ "$(date +%s)" -lt "$deadline" ]; do
    sleep 2
    if grep -qxF "$line" "$work/reports.txt"; then
      result=0
      break
    fi
    grep -qE '^(Stalled|Failed at)' "$work/reports.txt" && break
    running "$udid" || { echo "The app is not running."; break; }
  done
  xcrun simctl io "$udid" screenshot "$screenshots/$name.png" > /dev/null 2>&1
  if [ $result -eq 0 ]; then
    echo "ok: $name"
  else
    echo "FAILED: $name. The app reported:"
    sed 's/^/  /' "$work/reports.txt"
  fi
  return $result
}

failed=()
for version in "$@"; do
  echo "== iOS $version"
  if older "$version" "$minimum"; then
    echo "Not run: the app needs iOS $minimum."
    continue
  fi
  if ! udid="$(new_simulator "$version")"; then
    failed+=("$version: no simulator")
    continue
  fi
  touch "$work/started"
  xcrun simctl install "$udid" "$app"
  screenshots="${SCREENSHOTS:-$work/screenshots}/$version"
  mkdir -p "$screenshots"
  # One viewer after another, each closed on its load event.
  check "$udid" reopen 'betterpdfexample://reopen?count=5&source=bundled' 180 'Reopened 5 / 5' ||
    failed+=("$version: reopen")
  # Typed into the form through setFormFieldValues, read back from PDFKit.
  check "$udid" forms 'betterpdfexample://showcase?feature=forms' 90 'name: Anna Kowalska' ||
    failed+=("$version: forms")
  remove_simulator "$udid"
  sleep 5
  if [ -n "$(print_crashes "$process" "$work/started")" ]; then
    print_crashes "$process" "$work/started"
    failed+=("$version: crashed")
  fi
done

if [ ${#failed[@]} -gt 0 ]; then
  printf 'FAILED %s\n' "${failed[@]}"
  exit 1
fi
echo "The app showed every document on every runtime."
