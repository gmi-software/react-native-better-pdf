#!/usr/bin/env bash
# Cuts recordings of the example's Demo scenes into assets/demo.gif and an
# mp4 master (macOS: Google Chrome and ffmpeg are needed).
#
#   bash assets/banner/demo-gif.sh [dir with search.mp4 forms.mp4 overlays.mp4 dark.mp4]
#
# Each recording is a 1206x2622 iOS simulator video of one scene, started
# before the app opens betterpdfexample://showcase?feature=<scene>. The title
# card around the screen is demo-frame.html.
#
# The cut times and frame numbers below fit the recordings this GIF was made
# from. Those came from the e2e runner (--video on), which writes a frame
# only when the screen changes and stamps some of them late or early: the
# steps that end on a still screen are therefore taken by frame number and
# held, not cut by time.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
src="${1:-$here/.cache/recordings}"
work="$here/.cache/demo"
chrome="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
mkdir -p "$work"

# scene, start (s), length (s), how long the first frame is held, then the
# frames that follow, each as number@seconds.
#   search    typing, then matches 1 to 6 at the scene's own pace (650 ms)
#   forms     ends on the last frame: 10 of 10 fields
#   overlays  ends zoomed in, before the scene zooms back out
#   dark      ends on the dark pages the recording ends on
cuts=(
  "search 2.9 0.9 0 165@0.65 168@0.65 171@0.65 175@0.65 178@0.65 182@0.65"
  "forms 2.2 4.0 0 189@0.8"
  "overlays 1.6 2.22 0.4 98@0.6"
  "dark 2.75 2.4 0 170@1.2"
)

screen="crop=1206:2358:0:174,scale=320:626:flags=lanczos:in_color_matrix=bt709:in_range=tv:out_range=pc,format=gbrp,colorlevels=rimax=0.988:gimax=0.988:bimax=0.988"

: >"$work/list.txt"
for cut in "${cuts[@]}"; do
  read -r scene start length lead holds <<<"$cut"
  read -r -a holds <<<"$holds"
  count=${#holds[@]}

  "$chrome" --headless=new --disable-gpu --hide-scrollbars \
    --force-device-scale-factor=1 --window-size=600,750 \
    --default-background-color=00000000 --virtual-time-budget=3000 \
    --screenshot="$work/frame-$scene.png" \
    "file://$here/demo-frame.html?scene=$scene" >/dev/null 2>&1

  branches="[0:v]split=$((count + 1))[all]"
  parts="[cut]"
  graph=""
  for index in "${!holds[@]}"; do
    frame="${holds[$index]%@*}"
    seconds="${holds[$index]#*@}"
    branches+="[raw$index]"
    parts+="[held$index]"
    graph+="[raw$index]select='eq(n,$frame)',setpts=PTS-STARTPTS,fps=30,"
    graph+="tpad=stop_mode=clone:stop_duration=$seconds,trim=duration=$seconds,setpts=PTS-STARTPTS[held$index];"
  done

  # Composed in RGB: a YUV round trip here tints the white pages.
  # The crop drops the status bar and the home indicator; the recorder writes
  # white as 252, which colorlevels puts back at 255.
  ffmpeg -v error -y -i "$src/$scene.mp4" -loop 1 -i "$work/frame-$scene.png" \
    -filter_complex "
      $branches;
      [all]fps=30,tpad=stop_mode=clone:stop_duration=8,
        trim=start=$start:duration=$length,setpts=PTS-STARTPTS,
        tpad=start_mode=clone:start_duration=${lead}[cut];
      $graph
      ${parts}concat=n=$((count + 1)):v=1:a=0,${screen}[screen];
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
