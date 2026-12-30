#!/bin/sh
# Runs the real Android and iOS modules on this computer, with stand-ins for React Native
# and a fake engine. It does not replace a Gradle or Xcode build or a device.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
here=$root/tests/modules
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
head -c 32000 /dev/zero > short.pcm
head -c 16000000 /dev/zero > long.pcm  # 500 pushes if nothing stops it
cp short.pcm "запис 🙂.pcm"
mkfifo pipe
ln -s pipe "pipe link"
flags="-Wall -Wextra -Werror -g -O1 -I$root/vendor/include -I$root/cpp"

java=${JAVA_HOME:+$JAVA_HOME/bin/}
jni=${JAVA_HOME:-}/include
if [ ! -f "$jni/jni.h" ]; then
  # Android Studio's Java has no jni.h, but every NDK carries one.
  jni=$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/ndk/*/toolchains/llvm/prebuilt/*/sysroot/usr/include 2>/dev/null | tail -1)
  mkdir jni; [ -z "$jni" ] || cp "$jni/jni.h" jni/; jni=$tmp/jni
fi
if [ -f "$jni/jni.h" ]; then
  c++ -std=c++17 $flags -I"$jni" -I"$jni/linux" -I"$jni/darwin" \
    "$root/android/bridge.cpp" "$here/jni.cpp" -o jni_test
  ./jni_test > jni.out
  grep -qx "jni: all cases ran" jni.out || { echo "jni test ended early"; exit 1; }
  echo "Passed jni bridge"
else
  echo "SKIPPED jni bridge: needs jni.h"
fi
if [ -f "$jni/jni.h" ] && "${java}javac" -version >/dev/null 2>&1; then
  case $(uname) in Darwin) lib=librntinyasr.dylib;; *) lib=librntinyasr.so;; esac
  c++ -std=c++17 $flags -shared -fPIC -pthread -I"$jni" -I"$jni/linux" -I"$jni/darwin" \
    "$root/android/bridge.cpp" "$here/fake.cpp" -o "$lib"
  "${java}javac" -encoding UTF-8 -d classes $(find "$here/java" -name '*.java') \
    "$root/android/src/main/java/dev/tinyasr/TinyASRModule.java"
  "${java}java" -Xcheck:jni -Djava.library.path=. -cp classes dev.tinyasr.ModuleTest > java.out 2> java.err ||
    { cat java.out java.err; exit 1; }
  grep -qx "android module: all cases ran" java.out || { cat java.out; echo "android test ended early"; exit 1; }
  if grep -E 'WARNING in native|FATAL ERROR in native' java.out java.err; then exit 1; fi
  echo "Passed android module"
else
  echo "SKIPPED android module: needs javac and jni.h"
fi

if [ "$(uname)" = Darwin ]; then
  c++ -std=c++20 -fobjc-arc $flags -fsanitize=thread -I"$here/ios" -I"$root/ios" \
    "$root/ios/RNTinyASR.mm" "$here/ios/main.mm" "$here/fake.cpp" -framework Foundation -o ios
  ./ios > ios.out
  grep -qx "ios module: all cases ran" ios.out || { echo "ios test ended early"; exit 1; }
  echo "Passed ios module"
else
  echo "SKIPPED ios module: needs macOS"
fi
