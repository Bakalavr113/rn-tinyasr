# rn-tinyasr

React Native New Architecture library for on-device speech recognition.
Files, pushed audio and the microphone, with progress and cancellation.
Do not describe planned or untested features as done; the README's Platforms
table says what was tested.

## Layout
- `src/` public TypeScript API and the Codegen spec (`NativeTinyASR.ts`)
- `cpp/Engine.hpp` shared engine wrapper; all recognition logic belongs here.
  `CaptureBuffer.hpp` holds microphone audio, `Resampler.hpp` converts files
- `android/` Java TurboModule and JNI bridge; `ios/` Objective-C++ TurboModule;
  each with its audio decoder, microphone and
  store of downloaded models
- `scripts/` model download for users, the generator of `src/catalog.ts` and the checked npm archive
- `example/` Expo app with a self test and a benchmark
- `vendor/` pinned TinyASR C API; never edit the header by hand

## Verify
1. `sh tests/check.sh`
2. `node ../agent-harness/plugin/bin/harness.mjs verify --base main`
   Claude Code runs this through its plugin; in Codex run it yourself. If its
   sandbox cannot start, say so.

Report every check you could not run (device, Gradle, Xcode). Never report an
unexecuted check as passed.

## Invariants
- One serial worker owns the engine. No engine call on the JS or main thread.
- Every promise settles exactly once, and the busy flag is cleared on every path.
- No C++ exception crosses JNI or Objective-C. Rust panics abort the process, so
  validate input before calling TinyASR.
- C API objects are owned by `unique_ptr`. Strings returned by a file are
  valid only until its next call; copy them.
- The microphone opens only after an explicit user action, never from a script or
  a link, and closes on stop, cancel, interruption, background and reload.
- Android and iOS expose the same methods, error codes and results.
- Runtime code makes no network calls except `downloadModel()` and `downloadExtra()`, which the app calls explicitly. It never logs audio,
  transcripts or paths.
- Downloads never use the engine worker or set busy. A file under its own name is complete and was verified.

## Changes
- Bug fix: add a test that fails first.
- Spec change: update TypeScript, Android and iOS in the same change.
- Never weaken a test, a check or `harness.config.json` to get a green result.
- Ask before changing the public API, the TinyASR revision or dependencies.
- Partial results may differ between identical runs; assert on final text.
