---
name: rust-ffi
description: Use when changing or debugging TinyASR Rust C ABI calls, native linking, handle ownership, JNI or Objective-C++ error paths in react-native-tinyasr.
---

# TinyASR Rust FFI

Trace the failing call from the platform bridge through cpp/Engine.hpp to vendor/include/tinyasr.h. Rust is upstream. Check vendor/ENGINE_VERSION for the pinned commit, ABI and hashes. Compare hashes with the matching artifact form (compressed vs unpacked). Keep the header generated upstream. For link failures check target architecture, device versus simulator, exported C symbols and the linked library revision separately. A syntax check cannot detect a missing symbol.

## Before entering Rust

- Validate input at the native boundary even when TypeScript already checks it. Check string encoding, embedded NULs, a single language, and buffer lengths before narrowing or allocating. JNI modified UTF-8 differs from standard UTF-8 for supplementary characters.
- Check tinyasr_version against the pin before loading models. For the current PCM path reject empty, odd or oversized files and short reads. Pass the number of initialized float samples to push, including the last short chunk. A Rust abort cannot be caught by C++.
- Serialize load, recognition and unload on the owning worker. Configure threads only while no session is active.

## Ownership and failure paths

- Pair tinyasr_load_file with tinyasr_free and tinyasr_session_new with tinyasr_session_free via unique_ptr. Destroy the session before releasing or replacing its model. Check both model and VAD cache keys.
- Check each push and finish for null. Copy borrowed JSON before another session call. Finish once on success and retain its events. Never free borrowed strings.
- Trace null handles, read errors, exceptions and worker dispatch failures through both bridges. Verify one promise settlement, busy reset and safe retry. Keep native diagnostics containing paths out of logs. Check pending JNI exceptions before further JNI work.

For fixes reproduce first in the narrowest applicable test. Use tests/engine.cpp for wrapper behavior. Verify actual linking and device behavior separately when possible. Follow AGENTS.md for checks and report gaps.
