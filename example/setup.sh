#!/bin/sh
# Builds the pinned engine and prepares the models and a recording for the example app.
# Usage: sh setup.sh android|ios|all [recording]    Runs on macOS.
set -eu
cd "$(dirname "$0")"
example=$PWD
vendor=$(cd ../vendor && pwd)
engine=$vendor/engine
platform=${1:-}
recording=${2:-}
case $platform in android|ios|all) ;; *) echo "Usage: sh setup.sh android|ios|all [recording]"; exit 2;; esac
[ -z "$recording" ] || [ -f "$recording" ] || { echo "No such recording: $recording"; exit 1; }

repository=$(awk '$1 == "repository" {print $2}' "$vendor/ENGINE_VERSION")
commit=$(awk '$1 == "commit" {print $2}' "$vendor/ENGINE_VERSION")
if [ "$(git -C "$engine" rev-parse HEAD 2>/dev/null || :)" != "$commit" ] || [ ! -d "$engine/.git" ]; then
  mkdir -p "$engine"
  git -C "$engine" init -q
  # All models together take over 1 GB, so only the two used here are downloaded.
  git -C "$engine" remote remove origin 2>/dev/null || :
  git -C "$engine" remote add origin "$repository"
  git -C "$engine" sparse-checkout set --no-cone '/*' '!/models/*' \
    /models/en-ru-uk.tzf.gz /models/silero_vad.onnx.gz
  git -C "$engine" fetch -q --depth 1 --filter=blob:none origin "$commit"
  git -C "$engine" checkout -q --force FETCH_HEAD
fi
(cd "$engine" && awk '$1 == "sha256" {print $2 "  " $3}' "$vendor/ENGINE_VERSION" | shasum -a 256 -c -)

build() { (cd "$engine" && cargo "$@" --release --features c-api); }
if [ "$platform" != ios ]; then
  rustup target add aarch64-linux-android
  build ndk -t arm64-v8a -P 24 build
  mkdir -p "$vendor/android/arm64-v8a"
  cp "$engine/target/aarch64-linux-android/release/libtinyasr.a" "$vendor/android/arm64-v8a/"
fi
if [ "$platform" != android ]; then
  rustup target add aarch64-apple-ios aarch64-apple-ios-sim
  export IPHONEOS_DEPLOYMENT_TARGET=15.6
  build build --target aarch64-apple-ios
  build build --target aarch64-apple-ios-sim
  rm -rf "$vendor/TinyASR.xcframework"
  xcodebuild -create-xcframework \
    -library "$engine/target/aarch64-apple-ios/release/libtinyasr.a" \
    -library "$engine/target/aarch64-apple-ios-sim/release/libtinyasr.a" \
    -output "$vendor/TinyASR.xcframework"
fi

mkdir -p models
gunzip -c "$engine/models/en-ru-uk.tzf.gz" > models/en-ru-uk.tzf
gunzip -c "$engine/models/silero_vad.onnx.gz" > models/silero_vad.onnx
if [ -n "$recording" ] || [ ! -f models/sample.pcm ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  if [ -z "$recording" ]; then
    recording=$tmp/sample.aiff
    say -v Lesya -o "$recording" "Добрий день! Це перевірка розпізнавання української мови на телефоні."
  fi
  afconvert -f WAVE -d LEI16@16000 -c 1 "$recording" "$tmp/sample.wav"
  python3 - "$tmp/sample.wav" models/sample.pcm <<'PY'
import sys, wave
with wave.open(sys.argv[1]) as wav, open(sys.argv[2], 'wb') as pcm:
    pcm.write(wav.readframes(wav.getnframes()))
PY
fi
echo "Ready: $example/models"
