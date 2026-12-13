#!/usr/bin/env bash
# Installs the iOS simulator runtime of the version given, unless it is
# installed. Xcode downloads 16.0 and later itself. 15.x are packages in
# Apple's simulator index, without an install location: their payload is
# the runtime bundle, which CoreSimulator also loads from the user's Library.
#   package/test/ios-runtimes/install-runtime.sh 15.5
set -euo pipefail
version="${1:?usage: install-runtime.sh <iOS version>}"

runtimes="$(xcrun simctl list runtimes)"
if grep -q "^iOS $version " <<< "$runtimes"; then
  echo "iOS $version is installed."
  exit 0
fi

if [ "${version%%.*}" -ge 16 ]; then
  # Apple's server drops the connection now and then (7.5 GB for 17.0).
  for attempt in 1 2 3; do
    xcodebuild -downloadPlatform iOS -buildVersion "$version" | { grep -v '^Downloading' || true; } && exit 0
    echo "Download attempt $attempt failed."
  done
  exit 1
fi

work="$(mktemp -d)"
trap '{ hdiutil detach -quiet "$work/mount" 2> /dev/null || true; }; rm -rf "$work"' EXIT
curl -fsSL https://devimages-cdn.apple.com/downloads/xcode/simulators/index2.dvtdownloadableindex -o "$work/index.plist"
plutil -convert json -o "$work/index.json" "$work/index.plist"
url="$(/usr/bin/python3 -c '
import json, sys
for item in json.load(open(sys.argv[1]))["downloadables"]:
    if item.get("platform") == "com.apple.platform.iphoneos" and item.get("contentType") == "package" \
            and item["simulatorVersion"]["version"] == sys.argv[2]:
        print(item["source"])
        break
' "$work/index.json" "$version")"
if [ -z "$url" ]; then
  echo "Apple's simulator index has no iOS $version package." >&2
  exit 1
fi
echo "Downloading $url"
curl -fsSL --retry 3 --retry-all-errors "$url" -o "$work/runtime.dmg"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/mount" "$work/runtime.dmg"
pkgutil --expand-full "$(find "$work/mount" -maxdepth 1 -name '*.pkg' | head -1)" "$work/expanded"
runtimes_dir="$HOME/Library/Developer/CoreSimulator/Profiles/Runtimes"
mkdir -p "$runtimes_dir"
mv "$work/expanded/Payload" "$runtimes_dir/iOS $version.simruntime"
xcrun simctl list runtimes
