# Changelog

## 0.1.0 (not released yet)

First public version.

- `transcribe()` reads WAV, M4A and MP3 besides raw PCM, reports progress and can be cancelled with an `AbortSignal`.
- `startListening()` recognizes the microphone, with partial and final words.
- `createSession()` recognizes audio that the app pushes.
- `loadModel()` and `getModelState()`; `release()` as before.
- Every rejection is a `TinyASRError` with a `reason`.
- The package contains the compiled engine for arm64: iPhone, simulators on Apple silicon, Android.
- `tinyasr-models` downloads and checks the model files.
- React Native 0.80 is now the oldest version, because the native events need it.

Known limits: the Android part has not been built with Gradle or run on a device. The microphone has not been tried on a real device.
