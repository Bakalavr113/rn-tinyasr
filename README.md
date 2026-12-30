# react-native-tinyasr

Private architecture prototype for React Native New Architecture. No published package, bundled weights or compiled Rust libraries. Install it as a local path dependency.

## Native setup

Build [TinyASR](https://github.com/dkaraush/tinyasr) API 10 with the c-api feature and std. The pinned revision is in vendor/ENGINE_VERSION; build binaries from exactly that commit. Check distribution terms for engine and models before publishing.

- vendor/include/tinyasr.h is committed and comes from the pinned revision. Do not edit it.
- Android needs vendor/android/<ABI>/libtinyasr.a for each enabled ABI. Start with arm64-v8a and set `reactNativeArchitectures=arm64-v8a` in the app's gradle.properties, otherwise the build looks for the engine of every ABI. Example from the engine checkout with cargo-ndk and the Android NDK installed, run `cargo ndk -t arm64-v8a -P 24 build --release --features c-api`. Copy target/aarch64-linux-android/release/libtinyasr.a.
- iOS needs vendor/TinyASR.xcframework. Build with `cargo build --release --features c-api --target aarch64-apple-ios` and repeat for aarch64-apple-ios-sim. Use `xcodebuild -create-xcframework -library target/aarch64-apple-ios/release/libtinyasr.a -library target/aarch64-apple-ios-sim/release/libtinyasr.a -output TinyASR.xcframework`.
- Install locally in a New Architecture app, run pod install and rebuild. Expo requires a custom native build. Verify autolinking and ABI support before release.

A runnable app with a script for all of these steps is in [example/](example/README.md).

## Usage

Supply trusted absolute file paths for an uncompressed .tzf supporting uk, Silero VAD ONNX and headerless signed PCM16LE, mono 16 kHz. Convert with `ffmpeg -i voice.m4a -ac 1 -ar 16000 -f s16le voice.pcm`. Format cannot be inferred from raw bytes.

```ts
import {transcribe, release} from 'react-native-tinyasr';
const words = await transcribe({model, vad, language: 'uk', pcm});
// Reuse the same paths for subsequent calls. Release when idle.
await release();
```

The files must be complete before the call and must not change until it settles. The recording is read while it is transcribed, at the length it had at the start: a file that gets shorter fails with `E_READ`, audio added later is ignored, and bytes changed in between are not noticed. All three paths must lead to regular files (symbolic links are followed). A pipe, device or folder is refused with `E_PCM` or `E_MODEL` instead of being waited for. A model file replaced by a pipe during the call is not caught.

The VAD file is read into memory whole before its format is checked, so it may take at most 16 MiB; the Silero file takes about 2 MiB. A larger file, or one of another format, fails with `E_MODEL`.

`language` is one code of the model, such as `uk`, `uz-Cyrl` or `no-Bokmål` (with å as one character, U+00E5). A plain `no` picks the first Norwegian variant of the model.

Failures of the engine reject with the code `E_ASR`; the message starts with the reason, such as `E_PCM`, and is the same on both platforms.

## Device budget and verification

A per-module serial worker owns one C++ engine. Reject concurrent calls with E_BUSY. Replace models by path, release before overwriting files. Recordings are read in one-second chunks, so length is limited only by the JSON of the words, 1 MiB (1,048,576 bytes of UTF-8). A word takes about 50 to 60 bytes, so that is an estimated two hours of continuous speech, less in scripts with longer encodings. Over the limit the call rejects with `E_ASR` and the message `E_OUTPUT_LIMIT`, and the words recognized so far are lost: split longer recordings. The C++ engine reports progress and can cancel after the piece being decoded; neither is exposed to JavaScript yet. Reloading the app stops running work and frees the model, but not at once: the engine call in progress, loading a model included, ends first. Until then the promise is open and the old model stays in memory, next to the one a new module may load. With the example model, one engine peaked at about 80 MiB and two at about 137 MiB on a Mac; phones have not been measured. JS receives one JSON payload and returns the words. Profile JSON parsing before adding longer recordings. No microphone capture, automatic model management or background lifecycle policy yet.

Run `sh tests/check.sh`. Set JAVA_HOME to a full JDK with include/jni.h to syntax-check JNI too; Android Studio's bundled runtime has no such header. The fake C API tests buffering, file checks, output limits and lifetime only.

- `sh tests/modules.sh` runs the real Android and iOS modules on your computer with stand-ins for React Native and a fake engine: the same answers and errors on both, one answer per promise, no overlapping calls of one engine, no use of freed objects, and cleanup when a reload meets each kind of engine call. It also fails every C++ allocation of the JNI bridge in turn. It says nothing about recognition, speed, real memory use, ART, Codegen or React Native itself. The iOS part needs macOS, so CI runs only the JNI and Android parts.
- `sh tests/setup.sh` tests `example/setup.sh` with stand-ins for the downloads and builds.
- `node --experimental-strip-types --test tests/index.test.mjs` tests the JavaScript layer. It needs Node 22.13 or newer and does not run in CI.

The example app (Expo 58, React Native 0.88.2) recognizes a short Ukrainian recording in release builds on an Android emulator and an iPhone simulator. No physical phone has been tried yet, so speed and memory there are unknown.

| | Declared | Tried |
|---|---|---|
| React Native | 0.79 or newer (`peerDependencies`) | 0.88.2 only |
| Android | API 24 or newer, every ABI you build the engine for | arm64-v8a emulator |
| iOS | 15.6 or newer | arm64 simulator |

The setup script builds the engine for arm64-v8a, arm64 iPhones and the arm64 simulator. Intel simulators (x86_64) and other Android ABIs need their own engine build and are untested.

Before enabling live capture, measure release builds on a 2–3 GB Android phone and the oldest supported iPhone. Use identical Ukrainian clips of 3, 10 and 30 seconds, including silence and noise. Log cold load, warm p50/p95 decode time divided by audio duration, peak RSS, dropped frames and word error rate across 30 runs. Establish a baseline first, then set thresholds from measured variation. Compare one vs two threads and beam 1 vs 4 before changing defaults. For live audio, use a bounded native ring buffer, report overruns and coalesce partial results.
