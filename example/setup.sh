#!/bin/sh
# Builds the pinned engine and prepares the models and a recording for the example app.
# Usage: sh setup.sh android|ios|all [recording]    Runs on macOS.
set -eu
start=$PWD
cd "$(dirname "$0")"
example=$PWD
vendor=$(cd ../vendor && pwd)
engine=$vendor/engine
platform=${1:-}
recording=${2:-}
case $platform in android|ios|all) ;; *) echo "Usage: sh setup.sh android|ios|all [recording]"; exit 2;; esac
case $recording in ''|/*) ;; *) recording=$start/$recording;; esac  # relative to where the script was called
[ -z "$recording" ] || [ -f "$recording" ] || { echo "No such recording: $recording"; exit 1; }

# Everything is made in these folders and moved into place when it is complete, so that a run that
# fails or is interrupted never leaves a broken file, or none, where a good one was.
new=$example/models/.new
new_vendor=$vendor/.new
framework=$vendor/TinyASR.xcframework
clean() {
  # The old framework waits in "old" between the two renames that replace it.
  if [ -d "$new_vendor/old" ] && [ ! -e "$framework" ]; then mv "$new_vendor/old" "$framework"; fi
  rm -rf "$new" "$new_vendor"
}
trap clean EXIT
trap 'exit 1' HUP INT TERM
clean  # what a killed run left
mkdir -p "$new" "$new_vendor"

repository=$(awk '$1 == "repository" {print $2}' "$vendor/ENGINE_VERSION")
commit=$(awk '$1 == "commit" {print $2}' "$vendor/ENGINE_VERSION")
models='en-ru-uk.tzf silero_vad.onnx tinylid.bin tinypar.tpar'
# All models together take over 1 GB, so only those used here are downloaded.
only_our_models() {
  git -C "$engine" sparse-checkout set --no-cone '/*' '!/models/*' $(printf '/models/%s.gz ' $models)
}
if [ "$(git -C "$engine" rev-parse HEAD 2>/dev/null || :)" != "$commit" ] || [ ! -d "$engine/.git" ]; then
  mkdir -p "$engine"
  git -C "$engine" init -q
  git -C "$engine" remote remove origin 2>/dev/null || :
  git -C "$engine" remote add origin "$repository"
  only_our_models
  git -C "$engine" fetch -q --depth 1 --filter=blob:none origin "$commit"
  git -C "$engine" checkout -q --force FETCH_HEAD
fi
checksums() { (cd "$engine" && awk '$1 == "sha256" {print $2 "  " $3}' "$vendor/ENGINE_VERSION" | shasum -a 256 -c -); }
if ! checksums; then
  echo "Restoring the pinned files"
  only_our_models
  git -C "$engine" checkout -q HEAD -- include/tinyasr.h include/tinylid.h $(printf 'models/%s.gz ' $models)
  checksums
fi

# The archives are published: they must not name the folders of this computer.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build"
build() { (cd "$engine" && cargo "$@" --release --features c-api); }
# Copies a library without debug information and LLVM bitcode, which are five sixths of it. No app contains
# either; the linked result is the same to the byte. The tool comes with Rust and handles both platforms.
slim() {
  mkdir -p "$(dirname "$2")"
  DYLD_FALLBACK_LIBRARY_PATH="$sysroot/lib" "$sysroot"/lib/rustlib/*/bin/rust-objcopy --strip-debug \
    --remove-section=.llvmbc --remove-section=.llvmcmd \
    --remove-section=__LLVM,__bitcode --remove-section=__LLVM,__cmdline "$1" "$2"
}
sysroot=$(rustc --print sysroot)
# What scripts/package.mjs compares: the commit and the hashes of the libraries built from it.
note() { (cd "$1" && hashes=$(shasum -a 256 $2) && printf 'commit %s\n%s\n' "$commit" "$hashes" > BUILT_FROM); }
if [ "$platform" != ios ]; then
  rustup target add aarch64-linux-android x86_64-linux-android
  build ndk -t arm64-v8a -t x86_64 -P 24 build
  slim "$engine/target/aarch64-linux-android/release/libtinyasr.a" "$new_vendor/arm64-v8a.a"
  slim "$engine/target/x86_64-linux-android/release/libtinyasr.a" "$new_vendor/x86_64.a"
  for abi in arm64-v8a x86_64; do
    mkdir -p "$vendor/android/$abi"
    mv "$new_vendor/$abi.a" "$vendor/android/$abi/libtinyasr.a"
  done
  note "$vendor/android" "arm64-v8a/libtinyasr.a x86_64/libtinyasr.a"
fi
if [ "$platform" != android ]; then
  rustup target add aarch64-apple-ios aarch64-apple-ios-sim
  export IPHONEOS_DEPLOYMENT_TARGET=15.6
  build build --target aarch64-apple-ios
  build build --target aarch64-apple-ios-sim
  slim "$engine/target/aarch64-apple-ios/release/libtinyasr.a" "$new_vendor/device/libtinyasr.a"
  slim "$engine/target/aarch64-apple-ios-sim/release/libtinyasr.a" "$new_vendor/simulator/libtinyasr.a"
  xcodebuild -create-xcframework \
    -library "$new_vendor/device/libtinyasr.a" \
    -library "$new_vendor/simulator/libtinyasr.a" \
    -output "$new_vendor/TinyASR.xcframework"
  note "$new_vendor/TinyASR.xcframework" "$(cd "$new_vendor/TinyASR.xcframework" && find * -type f | sort)"
  if [ -e "$framework" ]; then mv "$framework" "$new_vendor/old"; fi
  mv "$new_vendor/TinyASR.xcframework" "$framework"
fi

for name in $models; do
  gunzip -c "$engine/models/$name.gz" > "$new/$name"
  mv "$new/$name" "models/$name"
done
# Whole samples of two bytes, at least one.
valid_pcm() { [ -s "$1" ] && [ $(($(wc -c < "$1") % 2)) -eq 0 ]; }
if [ -n "$recording" ] || ! valid_pcm models/sample.pcm; then
  if [ -z "$recording" ]; then
    recording=$new/sample.aiff
    say -v Lesya -o "$recording" "Добрий день! Це перевірка розпізнавання української мови на телефоні."
  fi
  afconvert -f WAVE -d LEI16@16000 -c 1 "$recording" "$new/sample.wav"
  python3 - "$new/sample.wav" "$new/sample.pcm" <<'PY'
import sys, wave
with wave.open(sys.argv[1]) as wav, open(sys.argv[2], 'wb') as pcm:
    pcm.write(wav.readframes(wav.getnframes()))
PY
  valid_pcm "$new/sample.pcm" || { echo "The recording has no usable audio"; exit 1; }
  mv "$new/sample.pcm" models/sample.pcm
fi
echo "Ready: $example/models"
