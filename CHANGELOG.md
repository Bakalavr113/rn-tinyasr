# Changelog

## 0.4.0 (unreleased)

- `detectLanguage()` finds the language of a recording among the codes you expect, with a probability.
- `paragraphs`: line breaks in long texts, for files, pushed audio and the microphone. Off by default.
- `toSrt()` and `toVtt()` make subtitles from the words.
- `downloadExtra()` and `getDownloadedExtra()` get the small files for the first two. `tinyasr-models` knows them as `detector` and `paragraphs`.

## 0.3.0 (2027-01-01)

- `downloadModel()` downloads the model of a language and the VAD in the app, with progress and cancel, and checks their hashes. `getDownloadedModel()`, `deleteModel()` and `getSupportedLanguages()` go with it. New reasons: `E_NETWORK`, `E_CHECKSUM`, `E_STORAGE`.
- Expo config plugin: microphone texts and permissions, and the right Android architectures.
- Engine: TinyASR caecfc0. Live drafts of its Zapformer models, such as Greek, Georgian or Vietnamese, no longer contain words guessed from an unfinished piece of audio. Final words and the model files stay the same.

## 0.2.0 (2026-12-31)

- `terms`: names and rare words to expect, for files, pushed audio and the microphone.
- Paths may be `file://` URIs, as Expo returns them. On Android `audio` may be a `content://` URI.
- Android x86_64, for emulators on Intel computers and in CI. Built and linked, but not run yet.

## 0.1.0 (2026-12-31)

First public version.

- `transcribe()` reads WAV, M4A and MP3 besides raw PCM, reports progress and can be cancelled with an `AbortSignal`.
- `startListening()` recognizes the microphone, with partial and final words.
- `createSession()` recognizes audio that the app pushes.
- `loadModel()` and `getModelState()`; `release()` as before.
- Every rejection is a `TinyASRError` with a `reason`.
- The package contains the compiled engine for arm64: iPhone, simulators on Apple silicon, Android.
- `tinyasr-models` downloads and checks the model files.
- React Native 0.80 is now the oldest version, because the native events need it.
- `tinyasr-models` downloads any of the engine's 38 models, by name or by language.
- iOS recognizes on all fast cores: on an iPhone 14 Pro a file takes 0.7 of the time of one thread.

Known limits: not tried on a physical Android phone. Calls and headphones during a recording have not been tried on a real device.
