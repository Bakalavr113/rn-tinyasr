#!/bin/sh
# Tests example/setup.sh in a temporary folder. The downloads, the builds and the macOS audio tools
# are stand-ins; needs python3, gzip and shasum. Nothing is downloaded or compiled.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin" "$tmp/fixture" "$tmp/fixture/include" "$tmp/fixture/models"
export FIXTURE="$tmp/fixture" LOG="$tmp/log" FAIL=''
echo header > "$FIXTURE/include/tinyasr.h"
echo detector > "$FIXTURE/include/tinylid.h"
for name in en-ru-uk.tzf silero_vad.onnx tinylid.bin tinypar.tpar; do
  echo "the model $name" > "$tmp/$name"
  gzip -c "$tmp/$name" > "$FIXTURE/models/$name.gz"
done

stub() { { echo '#!/bin/sh'; cat; } > "$tmp/bin/$1"; chmod +x "$tmp/bin/$1"; }
stub rustup < /dev/null
stub git <<'S'
[ "$1" = -C ] || exit 9
cd "$2" || exit 1
case $3 in
  rev-parse) cat .git/HEAD 2>/dev/null;;
  init) mkdir -p .git;;
  checkout) cp -R "$FIXTURE/include" "$FIXTURE/models" .; echo pinned > .git/HEAD;;
esac
S
stub cargo <<'S'
[ "$FAIL" != cargo ] || exit 1
for t in aarch64-linux-android x86_64-linux-android aarch64-apple-ios aarch64-apple-ios-sim; do
  mkdir -p "target/$t/release"; echo library > "target/$t/release/libtinyasr.a"
done
S
stub rustc <<'S'
[ "$*" = '--print sysroot' ] && echo "$SYSROOT"
S
stub rust-objcopy <<'S'
while [ $# -gt 2 ]; do shift; done
[ "$FAIL" != objcopy ] || exit 1
{ printf 'slim '; cat "$1"; } > "$2"
S
export SYSROOT="$tmp/sysroot"
mkdir -p "$SYSROOT/lib/rustlib/host/bin"
mv "$tmp/bin/rust-objcopy" "$SYSROOT/lib/rustlib/host/bin/"
stub xcodebuild <<'S'
while [ "$1" != -output ]; do
  [ "$1" != -library ] || [ "$(cat "$2")" = 'slim library' ] || { echo "not slim: $2"; exit 1; }
  shift
done
[ ! -e "$2" ] || { echo "the output exists"; exit 1; }
mkdir "$2"
[ "$FAIL" != xcodebuild ] || exit 1
echo framework > "$2/Info.plist"
S
stub say <<'S'
echo say >> "$LOG"
while [ "$1" != -o ]; do shift; done
echo speech > "$2"
S
# Writes a WAV file of three samples; "odd": three bytes, "empty": none.
stub afconvert <<'S'
while [ $# -gt 2 ]; do shift; done
[ -s "$1" ] || { echo "no input: $1"; exit 1; }
echo "$1" >> "$LOG"
exec "$PYTHON" - "$2" "$FAIL" <<'PY'
import sys, wave
with wave.open(sys.argv[1], 'wb') as w:
    w.setnchannels(1); w.setframerate(16000); w.setsampwidth(1 if sys.argv[2] == 'odd' else 2)
    w.writeframes({'odd': b'abc', 'empty': b''}.get(sys.argv[2], b'abcdef'))
PY
S
# The last argument is the PCM file; "kill" ends setup.sh halfway through it.
stub python3 <<'S'
[ "$FAIL" = kill ] || exec "$PYTHON" "$@"
while [ $# -gt 1 ]; do shift; done
printf abc > "$1"
kill -9 $PPID
S
stub gunzip <<'S'
[ "$FAIL" = gunzip ] || exec "$GUNZIP" "$@"
printf half
exit 1
S
PYTHON=$(command -v python3) GUNZIP=$(command -v gunzip)
export PYTHON GUNZIP PATH="$tmp/bin:$PATH"

# A new checkout, in a folder with an unpleasant name.
checkout() {
  : > "$LOG"
  FAIL=''
  repo="$tmp/$1/a b \$HOME 'q' \`x\` мова;&*"
  mkdir -p "$repo/vendor" "$repo/example"
  cp "$root/example/setup.sh" "$repo/example/"
  {
    echo 'repository https://example.invalid/engine'
    echo 'commit     pinned'
    (cd "$FIXTURE" && shasum -a 256 include/*.h models/*.gz) | awk '{print "sha256     " $1 "  " $2}'
  } > "$repo/vendor/ENGINE_VERSION"
  models=$repo/example/models
  framework=$repo/vendor/TinyASR.xcframework
}
setup() { sh "$repo/example/setup.sh" "$@" > "$tmp/out" 2>&1; }
works() { setup "$@" || { cat "$tmp/out"; echo "setup.sh failed"; return 1; }; }
breaks() { FAIL=$1; shift; if setup "$@"; then echo "setup.sh did not fail"; return 1; fi; FAIL=''; }
holds() { [ "$(cat "$1")" = "$2" ] || { echo "$1 holds: $(cat "$1")"; return 1; }; }
complete() {
  holds "$models/en-ru-uk.tzf" 'the model en-ru-uk.tzf'
  holds "$models/silero_vad.onnx" 'the model silero_vad.onnx'
  holds "$models/tinylid.bin" 'the model tinylid.bin'
  holds "$models/tinypar.tpar" 'the model tinypar.tpar'
  holds "$models/sample.pcm" "${1:-abcdef}"
  holds "$framework/Info.plist" framework
  for abi in arm64-v8a x86_64; do holds "$repo/vendor/android/$abi/libtinyasr.a" 'slim library'; done
  [ "$(grep -c libtinyasr.a "$repo/vendor/android/BUILT_FROM")" -eq 2 ]
  [ "$(ls -A "$models" | wc -l)" -eq 5 ] || { ls -A "$models"; echo "files left behind"; return 1; }
  [ "$(ls -A "$repo/vendor" | wc -l)" -eq 4 ] || { ls -A "$repo/vendor"; echo "files left behind"; return 1; }
}

repeated_runs() {
  works all; complete
  printf 'mine' > "$models/sample.pcm"
  works all; complete mine
  [ "$(grep -c say "$LOG")" -eq 1 ]
}
interrupted_conversion() {
  breaks kill all
  [ ! -e "$models/sample.pcm" ] || { echo "a partial recording was left as sample.pcm"; return 1; }
  works all; complete
}
damaged_recording_is_made_again() {
  works all
  for damaged in '' abc; do
    printf %s "$damaged" > "$models/sample.pcm"
    works all; complete
  done
}
failed_conversion_keeps_the_recording() {
  works all
  printf 'mine' > "$models/sample.pcm"
  echo voice > "$tmp/voice.m4a"
  for reason in empty odd kill; do
    breaks "$reason" all "$tmp/voice.m4a"
    holds "$models/sample.pcm" mine
  done
  works all; complete mine
}
failed_decompression_keeps_the_models() {
  works all
  breaks gunzip all
  complete
}
failed_framework_keeps_the_old_one() {
  works all
  breaks xcodebuild ios
  complete
  breaks cargo all
  complete
  breaks objcopy all
  complete
}
framework_lost_halfway_comes_back() {
  works all
  mkdir "$repo/vendor/.new"
  mv "$framework" "$repo/vendor/.new/old"  # setup.sh was killed between its two renames
  breaks xcodebuild ios
  complete
}
partial_download_is_repaired() {
  works all
  printf half > "$repo/vendor/engine/models/silero_vad.onnx.gz"
  works all; complete
}
recording_paths() {
  mkdir "$tmp/elsewhere"
  cd "$tmp/elsewhere"
  for name in "мій \$HOME 'q' \`x\`;&*.m4a" -o.m4a; do
    echo voice > "./$name"
    works all "$name"; complete
    grep -qxF -- "$tmp/elsewhere/$name" "$LOG" || { echo "another file was converted"; return 1; }
  done
  breaks '' all missing.m4a
  complete
}

failed=0
for case in repeated_runs interrupted_conversion damaged_recording_is_made_again \
  failed_conversion_keeps_the_recording failed_decompression_keeps_the_models \
  failed_framework_keeps_the_old_one framework_lost_halfway_comes_back partial_download_is_repaired recording_paths; do
  # Not in a condition: there "set -e" would do nothing inside the case.
  set +e
  (set -e; checkout "$case"; "$case") > "$tmp/case" 2>&1
  status=$?
  set -e
  [ $status -eq 0 ] || { echo "FAILED $case"; sed 's/^/  /' "$tmp/case"; failed=1; }
done
[ $failed -eq 0 ] || exit 1
echo "Passed setup"
