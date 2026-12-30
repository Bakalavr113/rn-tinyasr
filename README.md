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

## Device budget and verification

A per-module serial worker owns one C++ engine. Reject concurrent calls with E_BUSY. Replace models by path, release before overwriting files. Recordings are read in one-second chunks, so length is limited only by the accumulated JSON, roughly 1 MiB or a few hours of speech. The C++ engine reports progress and can cancel after the piece being decoded; neither is exposed to JavaScript yet. Reloading the app stops running work and frees the model. JS receives one JSON payload and returns the words. Profile JSON parsing before adding longer recordings. No microphone capture, automatic model management or background lifecycle policy yet.

Run `sh tests/check.sh`. Set JAVA_HOME to a full JDK with include/jni.h to syntax-check JNI too; Android Studio's bundled runtime has no such header. The fake C API tests buffering and lifetime only.

- `sh tests/modules.sh` runs the real Android and iOS modules on your computer with stand-ins for React Native and a fake engine: the same answers and errors on both, one answer per promise, cleanup on reload. The iOS part needs macOS, so CI runs only the Android part.
- `node --experimental-strip-types --test tests/index.test.mjs` tests the JavaScript layer. It needs Node 22.13 or newer and does not run in CI.

The example app (Expo 58, React Native 0.88.2) recognizes a short Ukrainian recording in release builds on an Android emulator and an iPhone simulator. No physical phone has been tried yet, so speed and memory there are unknown.

Before enabling live capture, measure release builds on a 2–3 GB Android phone and the oldest supported iPhone. Use identical Ukrainian clips of 3, 10 and 30 seconds, including silence and noise. Log cold load, warm p50/p95 decode time divided by audio duration, peak RSS, dropped frames and word error rate across 30 runs. Establish a baseline first, then set thresholds from measured variation. Compare one vs two threads and beam 1 vs 4 before changing defaults. For live audio, use a bounded native ring buffer, report overruns and coalesce partial results.
