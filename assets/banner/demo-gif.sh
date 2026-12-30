#!/usr/bin/env bash
# Cuts recordings of the example's Demo scenes into assets/demo.gif and an
# mp4 master (macOS: Google Chrome and ffmpeg are needed).
#
#   bash assets/banner/demo-gif.sh [dir with search.mp4 forms.mp4 overlays.mp4 dark.mp4]
#
# The recordings come from demo-record.sh: one 1206x2622 iOS simulator video
# per scene, in real time. The title card around the screen is
# demo-frame.html.
#
# The cut times below fit the recordings this GIF was made from. A new set
# needs its own: the scenes keep their pace, but open at slightly different
# times.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
src="${1:-$here/.cache/recordings}"
work="$here/.cache/demo"
chrome="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
mkdir -p "$work"

# scene, start (s), length (s). A recording ends with its last screen change;
# a cut that runs past it holds the last frame.
#   search    typing, then matches 2 to 7 at the scene's own pace (650 ms)
#   forms     the ten fields, then the filled form
#   overlays  ends zoomed in, before the scene zooms back out
#   dark      the scene's last switch, from light pages to dark
cuts=(
  "search 2.5 5.45"
  "forms 2.6 4.8"
  "overlays 2.4 2.0"
  "dark 5.0 2.2"
)

screen="crop=1206:2358:0:174,scale=320:626:flags=lanczos:in_color_matrix=bt709:in_range=tv:out_range=pc,format=gbrp,colorlevels=rimax=0.988:gimax=0.988:bimax=0.988"

: >"$work/list.txt"
for cut in "${cuts[@]}"; do
  read -r scene start length <<<"$cut"

  "$chrome" --headless=new --disable-gpu --hide-scrollbars \
    --force-device-scale-factor=1 --window-size=600,750 \
    --default-background-color=00000000 --virtual-time-budget=3000 \
    --screenshot="$work/frame-$scene.png" \
    "file://$here/demo-frame.html?scene=$scene" >/dev/null 2>&1

  # Composed in RGB: a YUV round trip here tints the white pages.
  # The crop drops the status bar and the home indicator; the recorder writes
  # white as 252, which colorlevels puts back at 255.
  # igndts: simctl repeats a frame time now and then, and ffmpeg then takes
  # the decode times for the rest of the file, which drops the pauses.
  # tpad comes before fps, which would drop a last frame that shares its
  # 1/30 s with the one before.
  ffmpeg -v error -y -fflags +igndts -i "$src/$scene.mp4" \
    -loop 1 -i "$work/frame-$scene.png" \
    -filter_complex "
      [0:v]tpad=stop_mode=clone:stop_duration=4,fps=30,
        trim=start=$start:duration=$length,setpts=PTS-STARTPTS,${screen}[screen];
      color=c=0xEEF0F2:s=600x750:r=30,format=gbrp[bg];
      [bg][screen]overlay=140:104:format=gbrp:shortest=1[under];
      [1:v]fps=30,format=gbrap[card];
      [under][card]overlay=0:0:format=gbrp:shortest=1,format=gbrp" \
    -c:v libx264rgb -crf 0 -preset medium "$work/clip-$scene.mkv"
  echo "file 'clip-$scene.mkv'" >>"$work/list.txt"
done

ffmpeg -v error -y -f concat -safe 0 -i "$work/list.txt" -c copy "$work/demo-rgb.mkv"

ffmpeg -v error -y -i "$work/demo-rgb.mkv" \
  -vf "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p" \
  -c:v libx264 -crf 16 -preset slow -movflags +faststart \
  -colorspace bt709 -color_primaries bt709 -color_trc iec61966-2-1 -color_range tv \
  "$work/demo-master.mp4"

ffmpeg -v error -y -i "$work/demo-rgb.mkv" \
  -vf "fps=15,split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" \
  -loop 0 "$here/../demo.gif"

echo "$here/../demo.gif"
echo "$work/demo-master.mp4"
