#!/usr/bin/env bash
# Renders the README's images from their HTML sources (macOS: Google Chrome
# and Swift are needed).
#
#   bash assets/banner/render.sh            # strip.html → assets/react-native-better-pdf.png
#   bash assets/banner/render.sh features   # features.html → assets/features.png
#   bash assets/banner/render.sh draft      # draft.html → assets/banner/.cache/draft.png
#
# The pages in the banner are example/assets/agreement.pdf, drawn by PDFKit.
# The screens in features.html are shots/*.png: the example's Demo scenes on
# an iOS simulator (betterpdfexample://showcase?feature=search, forms,
# overlays, dark).
# The Geist fonts (OFL-1.1) come from the `geist` npm package.
set -euo pipefail

variant="${1:-strip}"
here="$(cd "$(dirname "$0")" && pwd)"
cache="$here/.cache"
chrome="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
mkdir -p "$cache"

if [ ! -f "$cache/Geist-Variable.woff2" ]; then
  (cd "$cache" && npm pack geist@1.10.0 --silent >/dev/null && tar -xzf geist-1.10.0.tgz)
  cp "$cache/package/dist/fonts/geist-sans/Geist-Variable.woff2" \
    "$cache/package/dist/fonts/geist-mono/GeistMono-Variable.woff2" "$cache/"
  rm -rf "$cache/package" "$cache/geist-1.10.0.tgz"
fi

if [ ! -f "$cache/agreement-1.png" ]; then
  swift "$here/render-pages.swift" "$here/../../example/assets/agreement.pdf" "$cache" 840
fi

# CSS pixels, rendered at 2×.
size=1600,560
background=FFFFFFFF
case "$variant" in
  strip) out="$here/../react-native-better-pdf.png" ;;
  features)
    out="$here/../features.png"
    size=830,455
    # Transparent around the panel's rounded corners.
    background=00000000
    ;;
  *) out="$cache/$variant.png" ;;
esac

"$chrome" --headless=new --disable-gpu --hide-scrollbars \
  --force-device-scale-factor=2 --window-size="$size" \
  --default-background-color="$background" \
  --virtual-time-budget=3000 \
  --screenshot="$out" "file://$here/$variant.html" >/dev/null 2>&1

echo "$out"
