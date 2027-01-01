#!/bin/sh
# Runs the real Android and iOS modules on this computer, with stand-ins for React Native
# and a fake engine. It does not replace a Gradle or Xcode build or a device.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
here=$root/tests/modules
tmp=$(mktemp -d)
server=
trap '[ -z "$server" ] || kill "$server"; wait "$server" 2>/dev/null || :; rm -rf "$tmp"' EXIT
cd "$tmp"
python3 "$here/server.py" & server=$!
i=0; until [ -f port ]; do i=$((i + 1)); [ $i -lt 100 ] || { echo "no server"; exit 1; }; sleep 0.1; done
head -c 32000 /dev/zero > short.pcm
head -c 16000000 /dev/zero > long.pcm  # 500 pushes if nothing stops it
cp short.pcm "запис 🙂.pcm"
# The same as WAV, and at another rate with two channels.
python3 - <<'PY'
import wave
for name, rate, channels, seconds in ('long', 16000, 1, 500), ('stereo', 44100, 2, 1):
    with wave.open(name + '.wav', 'wb') as f:
        f.setparams((channels, 2, rate, 0, 'NONE', ''))
        f.writeframes(bytes(2 * channels * rate * seconds))
PY
mkfifo pipe
# The fakes tell good from bad by the first letters.
echo detector > detector; echo voice > voice; echo bad > bad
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
    "$root/android/src/main/java/dev/tinyasr/TinyASRModule.java" "$root/android/src/main/java/dev/tinyasr/ModelStore.java"
  "${java}java" -Xcheck:jni -Djava.library.path=. -cp classes dev.tinyasr.ModuleTest > java.out 2> java.err ||
    { cat java.out java.err; exit 1; }
  # The parts that need Android are only compiled; the module runs with stand-ins for them.
  android=$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1)
  if [ -n "$android" ]; then
    "${java}javac" -encoding UTF-8 -Xlint:-options -d real --release 11 -cp "$android" \
      "$root"/android/src/main/java/dev/tinyasr/AudioDecoder.java "$root"/android/src/main/java/dev/tinyasr/Microphone.java \
      "$root"/android/src/main/java/dev/tinyasr/ModelStore.java
  else
    echo "SKIPPED android decoder and microphone: needs the Android SDK"
  fi
  grep -qx "android module: all cases ran" java.out || { cat java.out; echo "android test ended early"; exit 1; }
  if grep -E 'WARNING in native|FATAL ERROR in native' java.out java.err; then exit 1; fi
  echo "Passed android module"
else
  echo "SKIPPED android module: needs javac and jni.h"
fi

if [ "$(uname)" = Darwin ]; then
  c++ -std=c++20 -fobjc-arc $flags -fsanitize=thread -I"$here/ios" -I"$root/ios" \
    "$root/ios/RNTinyASR.mm" "$root/ios/ModelStore.mm" "$here/ios/main.mm" "$here/fake.cpp" -framework Foundation \
    -framework AudioToolbox -lz -o ios
  mkdir home
  CFFIXED_USER_HOME=$tmp/home ./ios > ios.out
  grep -qx "ios module: all cases ran" ios.out || { echo "ios test ended early"; exit 1; }
  echo "Passed ios module"
  # The left channel is silent: the system's own mix keeps only that one.
  python3 - <<'PY'
import array, math, wave
for name, rate, channels in ('mono', 16000, 1), ('right', 44100, 2):
    pcm = array.array('h')
    for i in range(3 * rate):
        pcm.extend([0] * (channels - 1) + [int(16000 * math.sin(2 * math.pi * 440 * i / rate))])
    with wave.open(name + '.wav', 'wb') as f:
        f.setparams((channels, 2, rate, 0, 'NONE', ''))
        f.writeframes(pcm.tobytes())
PY
  afconvert -f m4af -d aac right.wav right.m4a
  c++ -std=c++17 $flags -fsanitize=address,undefined -I"$root/ios" "$here/ios/decoder.cpp" \
    -framework AudioToolbox -framework CoreFoundation -o decoder
  ./decoder mono.wav right.wav right.m4a
  echo "Passed ios decoder"
else
  echo "SKIPPED ios module: needs macOS"
fi
