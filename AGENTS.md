# react-native-tinyasr

React Native New Architecture library for on-device speech recognition.
Early prototype: file transcription only. No streaming API, cancellation or
microphone capture exists. Do not describe planned features as implemented.

## Layout
- `src/` public TypeScript API and the Codegen spec (`NativeTinyASR.ts`)
- `cpp/Engine.hpp` shared engine wrapper; all recognition logic belongs here
- `android/` Java TurboModule and JNI bridge; `ios/` Objective-C++ TurboModule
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
- C API objects are owned by `unique_ptr`. Strings returned by a session are
  valid only until its next call; copy them.
- Android and iOS expose the same methods, error codes and results.
- Runtime code makes no network calls and never logs audio, transcripts or paths.

## Changes
- Bug fix: add a test that fails first.
- Spec change: update TypeScript, Android and iOS in the same change.
- Never weaken a test, a check or `harness.config.json` to get a green result.
- Ask before changing the public API, the TinyASR revision or dependencies.
- Partial results may differ between identical runs; assert on final text.
