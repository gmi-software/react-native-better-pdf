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

# From `simctl launch` to the app's first report. On CI, the launch and the
# documents together took over 3 minutes on a just booted iOS 27.2, with no
# document near its own limit.
launch_limit=300
# From the first report to the last. The app itself gives up on a document after
# 10 s (ReopenScreen.tsx) and on delivering a report after 28 s.
documents_limit=90

work="$(mktemp -d)"
# What the app reports (example/launchArguments.ts): the reports of each check
# in a file named after the request's path, a line each with its number, when
# the app sent it, when it came (ms) and the text, tab-separated.
mkdir "$work/reports"
/usr/bin/python3 -c '
import http.server, os, sys, threading, time, urllib.parse

lock = threading.Lock()
seen = set()

class Report(http.server.BaseHTTPRequestHandler):
    timeout = 5

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        check = os.path.basename(url.path)
        report = dict(urllib.parse.parse_qsl(url.query))
        with lock:
            # Sent again when the app missed the answer.
            if (check, report["n"]) not in seen:
                seen.add((check, report["n"]))
                with open(os.path.join(sys.argv[1], check), "a") as reports:
                    print(report["n"], report["at"], int(time.time() * 1000), report["line"], sep="\t", file=reports)
        self.send_response(204)
        self.end_headers()

    def log_message(self, *args):
        pass

# Threads: a connection the app opens and leaves idle would hold up the rest.
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Report)
print(server.server_address[1], flush=True)
server.serve_forever()
' "$work/reports" > "$work/port" &
server=$!
disown "$server"
udid=
trap 'kill "$server"; rm -rf "$work"; [ -z "$udid" ] || remove_simulator "$udid"' EXIT
for _ in {1..60}; do
  [ -s "$work/port" ] && break
  sleep 0.5
done
[ -s "$work/port" ] || { echo "The report server did not start." >&2; exit 1; }
report_url="http://127.0.0.1:$(cat "$work/port")"

# limited <seconds> <command> ...: a simctl that hangs fails.
limited() {
  perl -e 'alarm shift; exec @ARGV' "$@"
}

# older <a> <b>: whether iOS a is older than iOS b (major.minor).
older() {
  local IFS=.
  local -a a b
  read -r -a a <<< "$1"
  read -r -a b <<< "$2"
  (( a[0] < b[0] || (a[0] == b[0] && ${a[1]:-0} < ${b[1]:-0}) ))
}

# print_reports <file> <launched, ms>: each report with the time since the
# launch, since the report before it, and how long it took to arrive.
print_reports() {
  awk -F '\t' -v launched="$2" '
    $1 > next_number { printf "  (%d reports never arrived)\n", $1 - next_number }
    {
      printf "  %6.1fs  %+6.1fs  %s", ($2 - launched) / 1000, ($2 - (NR > 1 ? sent : launched)) / 1000, $4
      if ($3 - $2 >= 1000) printf "  (arrived %.1fs later)", ($3 - $2) / 1000
      print ""
      sent = $2
      next_number = $1 + 1
    }' "$1"
}

# where <report>: what the app was doing after its last report.
where() {
  case "$1" in
    '') echo 'before its first report' ;;
    'Reopening '*)
      # Reopening <opened> / <count>
      local opened=${1#Reopening }
      echo "opening document $(( ${opened%% *} + 1 )) of ${1##* }"
      ;;
    *) echo "after \"$1\"" ;;
  esac
}

app_pid=
# check <udid> <name> <link> <line>: starts the app on the link and waits for
# it to report the line. On a failure, sets `reason`:
#   launch     simctl or the simulator, or an app that hangs before its JS runs
#   crashed    the app's process ended
#   documents  the app says a document failed, or reports nothing more
check() {
  local udid=$1 name=$2 link=$3 line=$4
  local reports launched deadline output lines last='' alive time
  reason=
  if [ -n "$app_pid" ]; then
    limited 60 xcrun simctl terminate "$udid" "$bundle" > /dev/null 2>&1
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "$app_pid" 2> /dev/null || break
      sleep 1
    done
  fi
  # A name of its own: the server drops the numbers it has seen under a name.
  reports="$(mktemp "$work/reports/$name.XXXXXX")"
  launched="$(now_ms)"
  if output="$(limited "$launch_limit" xcrun simctl launch "$udid" "$bundle" \
    -BetterPdfLink "$link" -BetterPdfReport "$report_url/${reports##*/}")"; then
    # Prints "<bundle id>: <pid>"; a simulator's processes are the Mac's.
    app_pid="${output##* }"
    echo "$name: simctl launch took $(seconds_since "$launched")s"
  else
    reason="launch: simctl launch failed after $(seconds_since "$launched")s"
  fi
  deadline=$(( launched / 1000 + launch_limit ))
  while [ -z "$reason" ]; do
    sleep 1
    # Both before the reports are read, so what came until then counts.
    alive=1
    kill -0 "$app_pid" 2> /dev/null || alive=0
    time="$(date +%s)"
    lines="$(cut -f 4- "$reports")"
    if [ -z "$last" ] && [ -n "$lines" ]; then
      deadline=$(( time + documents_limit ))
    fi
    last="${lines##*$'\n'}"
    if grep -qxF "$line" <<< "$lines"; then
      break
    elif grep -qE '^(Stalled|Failed at)' <<< "$lines"; then
      reason="documents: the app reported \"$last\""
    elif [ $alive -eq 0 ]; then
      reason="crashed: the app's process ended $(where "$last")"
    elif [ "$time" -ge "$deadline" ]; then
      if [ -z "$last" ]; then
        reason="launch: the app runs but reported nothing in ${launch_limit}s"
      else
        reason="documents: stuck $(where "$last"), ${documents_limit}s after the first report"
      fi
    fi
  done
  limited 60 xcrun simctl io "$udid" screenshot "$screenshots/$name.png" > /dev/null 2>&1
  # Where the threads of an app that hangs are.
  if [ -n "$reason" ] && [ -n "$app_pid" ] && kill -0 "$app_pid" 2> /dev/null; then
    limited 60 sample "$app_pid" 2 -file "$screenshots/$name-threads.txt" > /dev/null 2>&1
  fi
  print_reports "$reports" "$launched"
  if [ -n "$reason" ]; then
    echo "FAILED: $name, $reason"
    return 1
  fi
  echo "ok: $name"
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
  app_pid=
  installing="$(now_ms)"
  if ! xcrun simctl install "$udid" "$app"; then
    failed+=("$version: the app did not install")
    remove_simulator "$udid"
    udid=
    continue
  fi
  echo "app installed in $(seconds_since "$installing")s"
  screenshots="${SCREENSHOTS:-$work/screenshots}/$version"
  mkdir -p "$screenshots"
  # One viewer after another, each closed on its load event.
  check "$udid" reopen 'betterpdfexample://reopen?count=5&source=bundled' 'Reopened 5 / 5' ||
    failed+=("$version: reopen, $reason")
  # Typed into the form through setFormFieldValues, read back from PDFKit.
  check "$udid" forms 'betterpdfexample://showcase?feature=forms' 'name: Anna Kowalska' ||
    failed+=("$version: forms, $reason")
  remove_simulator "$udid"
  udid=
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
