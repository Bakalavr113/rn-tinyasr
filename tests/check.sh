#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
headers=${1:-$root/vendor/include}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
flags="-std=c++17 -Wall -Wextra -Werror"
c++ $flags -g -fsanitize=address,undefined -fno-sanitize-recover=all \
  -I"$headers" -I"$root/cpp" "$root/tests/engine.cpp" -o "$tmp/test"
if [ -f "${JAVA_HOME:-}/include/jni.h" ]; then
  c++ $flags -I"$headers" -I"$root/cpp" -I"$JAVA_HOME/include" \
    -I"$JAVA_HOME/include/linux" -I"$JAVA_HOME/include/darwin" -fsyntax-only "$root/android/bridge.cpp"
else
  echo "SKIPPED jni syntax: no jni.h under JAVA_HOME"
fi
cd "$tmp"
./test > out
grep -qx "engine: all cases ran" out || { echo "test ended early"; exit 1; }
echo "Passed"
