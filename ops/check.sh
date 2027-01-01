#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
name=tinyasr-$(basename "$work")
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || :
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
# Copy only the native test inputs, never credentials or recordings.
for f in tests/check.sh tests/engine.cpp tests/session-fake.hpp tests/detector-fake.hpp cpp/Engine.hpp cpp/CaptureBuffer.hpp cpp/Resampler.hpp \
  android/bridge.cpp vendor/include/tinyasr.h vendor/include/tinylid.h; do
  test -f "$f" && test ! -L "$f" || exit 1
  mkdir -p "$work/$(dirname "$f")"
  cp "$f" "$work/$f"
done
chmod -R a+rX "$work"
docker run --rm --name "$name" --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65534:65534 --pids-limit 96 \
  --memory 2g --cpus 2 --tmpfs /tmp:rw,exec,nosuid,nodev,size=256m \
  --mount "type=bind,src=$work,dst=/src,readonly" tinyasr-check:local \
  timeout -k 5s 90s sh -ec 'test -f "$JAVA_HOME/include/jni.h" && sh /src/tests/check.sh'
