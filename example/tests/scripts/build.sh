#!/usr/bin/env bash
# Builds the Release example app the e2e suite runs against (no Metro: a
# Debug build would open on the dev launcher).
#
#   bash tests/scripts/build.sh ios       # → ios/build/e2e/Build/Products/Release-iphonesimulator/BetterPDF.app
#   bash tests/scripts/build.sh android   # → android/app/build/outputs/apk/release/app-release.apk
#
# Runs the Expo prebuild first when the native project is missing (example/ios
# and example/android are gitignored). Prints the build's path last.
#
# Environment:
#   E2E_ANDROID_ABI  ABIs to build (default: the host's; CI's x86_64 emulator
#                    needs x86_64, an Apple Silicon emulator arm64-v8a).
set -euo pipefail

platform="${1:-}"
cd "$(dirname "$0")/../.."  # example/
export EXPO_NO_TELEMETRY=1
# CocoaPods fails with "Unicode Normalization not appropriate for
# ASCII-8BIT" without a UTF-8 locale.
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

case "$platform" in
  ios)
    if [ ! -d ios ]; then
      bunx expo prebuild --platform ios --no-install
    fi
    (cd ios && pod install)
    # RCT_NO_LAUNCH_PACKAGER: the build must not start (or reuse) a Metro.
    # A generic destination has no active arch: build the host's only.
    RCT_NO_LAUNCH_PACKAGER=1 NSUnbufferedIO=YES xcodebuild build \
      -workspace ios/BetterPDF.xcworkspace \
      -scheme BetterPDF \
      -configuration Release \
      -sdk iphonesimulator \
      -destination 'generic/platform=iOS Simulator' \
      -derivedDataPath ios/build/e2e \
      ARCHS="$(uname -m)" \
      ONLY_ACTIVE_ARCH=NO \
      CODE_SIGNING_ALLOWED=NO \
      -quiet
    echo "$PWD/ios/build/e2e/Build/Products/Release-iphonesimulator/BetterPDF.app"
    ;;
  android)
    if [ ! -d android ]; then
      bunx expo prebuild --platform android --no-install
    fi
    if [ -z "${E2E_ANDROID_ABI:-}" ]; then
      case "$(uname -m)" in
        arm64 | aarch64) E2E_ANDROID_ABI=arm64-v8a ;;
        *) E2E_ANDROID_ABI=x86_64 ;;
      esac
    fi
    # The JS bundle task does not track the library's sources (a workspace
    # symlink), so a warm build would keep stale library JS: always rerun it.
    (cd android && ./gradlew \
      :app:createBundleReleaseJsAndAssets --rerun \
      :app:assembleRelease \
      -PreactNativeArchitectures="$E2E_ANDROID_ABI" \
      --console=plain --quiet)
    echo "$PWD/android/app/build/outputs/apk/release/app-release.apk"
    ;;
  *)
    echo "usage: $0 ios|android" >&2
    exit 2
    ;;
esac
