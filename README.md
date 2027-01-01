# rn-tinyasr

Speech recognition on the device for React Native. No server for your audio, no API key. The network is used only to download models, when you call `downloadModel()` or `downloadExtra()`.

- Files: WAV, M4A, MP3 or raw PCM, with progress and cancel
- The microphone, with partial and final words
- Your own audio stream, pushed from JavaScript
- Start and end time of every word, and subtitles from them: SRT and WebVTT
- The language, found by itself among those you expect, and paragraphs in long texts
- A React hook for a microphone button that can stop by itself
- Names and rare words you expect, as hints
- Models for [94 language codes](#models), downloaded in the app or shipped with it
- iOS and Android through one API; the engine comes compiled, so you do not need Rust

Not to be confused with `react-native-tinyasr` on npm, a separate project by another author on the same engine.

The recognizer is [TinyASR](https://github.com/dkaraush/tinyasr). One model knows English, Russian and Ukrainian and takes 39 MB; [36 others](#models) cover about 70 more languages.

> **Status: early.** This version is tested on an iOS simulator and an Android emulator; version 0.2.0 also on an iPhone 14 Pro, with live speech by hand. Not tried yet: a physical Android phone, and calls or headphones during a recording. See [Platforms](#platforms).

## Installation

You need React Native 0.80 or newer with the New Architecture.

```sh
npm install rn-tinyasr
npx pod-install                     # iOS without Expo
```

With Expo, add the [config plugin](#expo) and skip the rest of this section.

Rebuild the app afterwards. The library has native code, so it does not run in Expo Go.

The package has no libraries for 32-bit Android. Build only the 64-bit architectures, in `android/gradle.properties`:

```properties
reactNativeArchitectures=arm64-v8a,x86_64
```

Microphone only: add `NSMicrophoneUsageDescription` to `Info.plist` and `android.permission.RECORD_AUDIO` to `AndroidManifest.xml`. The library does not add them for you, because an app that only reads files needs neither.

`downloadModel()` needs `android.permission.INTERNET`. The templates of React Native and Expo have it already; the library does not add it.

## Quick start

```ts
import {downloadModel, toText, transcribe} from 'rn-tinyasr';

const files = await downloadModel('uk', progress => setProgress(progress)); // 35 MB, only the first time
const words = await transcribe({
  ...files,
  language: 'uk',
  audio: 'file:///path/to/recording.m4a',
  onProgress: share => setShare(share),
  onWords: words => setText(text => text + toText(words)), // optional: as they come, each word once
});
console.log(words); // [{text: 'Добрий', start: 0.1, end: 0.5}, ...]
```

To ship the model inside the app instead, without any network, see [Bundle a model](#bundle-a-model-with-the-app).

Recordings are on the device: `file://` URIs or absolute paths. On Android `audio` may also be a `content://` URI, as file pickers return. Some cloud providers stream the file instead of opening it, which fails with `E_PCM`, or download it first, which `signal` cannot interrupt: copy such files into the app before.

## The microphone

In a component:

```tsx
import {getDownloadedModel, useSpeechRecognition} from 'rn-tinyasr';

const {start, stop, cancel, status, text, draft, error} = useSpeechRecognition(
  files && {...files, language: 'uk', autoStop: true}, // null until the model is there
);
<Button title={status === 'listening' ? 'Stop' : 'Speak'} onPress={status === 'listening' ? stop : start} />
<Text>{text} {draft}</Text>
```

`status` is `idle`, `starting`, `listening` or `finishing`. There are also `words`, `language` and `reason`. The recording is cancelled when the component goes away.

The same without React:

```ts
import {startListening} from 'rn-tinyasr';

const recorder = await startListening({
  model, vad, language: 'uk',
  onPartial: words => setDraft(words),               // replaces the last draft
  onFinal: words => setText(text => [...text, ...words]), // each word comes once
});
// later
const {words, reason} = await recorder.stop();
```

Call it from a button. It asks for the permission, and nothing else in the library opens the microphone. Audio stays in a memory buffer of 8 seconds and is neither stored nor sent.

- `autoStop: true` ends the recording after the speaker: 1.5 seconds after a sentence that sounded complete, 4 after one that did not, 10 if nobody says a word. `reason` is then `silence`. On 80 read Ukrainian sentences it cut off none and stopped about 2 seconds after the last word. A speaker who thinks for longer is cut off, so leave it out for dictating long texts.
- `lowPower: true` changes the drafts less often. On a Mac it took 40 % less processor time for 15 minutes of Ukrainian speech, with the same error rate of the final words (7.4 %). The effect on a phone battery has not been measured.

The recording also ends by itself, with the words up to that point, in other cases: `reason` is `interrupted` (a call or another app), `background` (the app left the screen) or `overrun` (the phone was 8 seconds behind). Await `recorder.done` to learn of it.

## Your own stream

```ts
import {createSession} from 'rn-tinyasr';

const session = await createSession({model, vad, language: 'en', onPartial, onFinal});
for await (const samples of source) await session.push(samples); // mono, 16 kHz, Int16Array or Float32Array
const words = await session.finish();
```

Await each `push()`. Up to 30 seconds may wait; after that it rejects with `E_OVERFLOW`.

## Names and rare words

```ts
await transcribe({model, vad, language: 'uk', audio, terms: ['Ковальчук', 'Крижопіль', 'Pavel Durov']});
```

`terms` makes the words you list likelier, in all three functions. It guarantees nothing:

| Synthetic voices, one name in a sentence | Without `terms` | With all 20 names as `terms` |
|---|---|---|
| Ukrainian, 40 sentences | 19 names right | 34 |
| English, 100 sentences | 8 | 36 |

28 sentences without a name kept their words. Real speech has not been measured.

- The engine picks about 30 names from the list, and ignores words under three letters and words it already knows well.
- In live speech a term may appear only when the sentence is recognized again, not in the first draft.
- With `terms` the engine searches wider (beam 4 instead of 1). On a Mac, files took 1.2 times and live speech 1.4 times as long.

## Which language?

If the model knows all languages you expect, let it choose:

```ts
const {detector} = await downloadExtra('detector');
await transcribe({...files, language: 'auto', detector, languages: ['uk', 'en'], audio, onLanguage: show});
```

This works in all three functions and the hook. `languages` must be in the model; by default they are all of it, for example `en`, `ru` and `uk`. In live speech the first words come later, once the language is clear: after 3 seconds on average in our 80 Ukrainian recordings, 8.5 at most. One of the 80 was taken for Russian. A recording has one language; a later change is not noticed. If nobody speaks in the first minute of a file, the first of `languages` is used and `onLanguage` is not called.

To choose the model too, ask first:

```ts
import {detectLanguage, downloadExtra, downloadModel, transcribe} from 'rn-tinyasr';

const {detector, vad} = await downloadExtra('detector'); // 6 MB, one file for all languages
const found = await detectLanguage({detector, vad, audio, languages: ['uk', 'en', 'pl']});
if (found && found.probability > 0.75)
  await transcribe({...await downloadModel(found.language), language: found.language, audio});
```

- `languages` are the codes to choose from, by default all of `getSupportedLanguages()`. Name only those you expect: fewer make fewer mistakes.
- It always names the likeliest one, even if the speech is in none of them. Below a `probability` of 0.75 ask the user.
- It listens to the first minute and returns `null` if nobody speaks there. One recording, one answer: it does not find where a speaker changes the language.
- It cannot hear a spelling. Of `uz-Latn` and `uz-Cyrl` you get the one that is first in your list.

On 80 Ukrainian recordings of FLEURS, on a Mac:

| Heard | Choice of | Right | Sure (0.75 or more) | Right of those |
|---|---|---|---|---|
| 2 s | `en`, `ru`, `uk` | 76 | 43 | 43 |
| 5 s | `en`, `ru`, `uk` | 78 | 71 | 71 |
| All, about 11 s | `en`, `ru`, `uk` | 79 | 72 | 72 |
| All, about 11 s | all 94 codes | 79 | 71 | 71 |

Other languages were tried with one synthetic sentence each (English, Russian, French, German, Polish, Japanese, Greek): all right, English with a probability of only 0.43.

## Paragraphs

```ts
const {paragraphs} = await downloadExtra('paragraphs'); // under 1 MB
const words = await transcribe({...files, language: 'uk', audio, paragraphs});
const text = toText(words);
```

Line breaks come as words of their own, `{text: '\n\n', join: true}` or `'\n'`. The other words stay the same. Texts under about 300 characters stay in one piece.

In live speech the breaks need the whole text, so they come with the result of `stop()`, `done` or `finish()` and never through `onFinal`. After 30 seconds of silence the text before and after is divided separately. Without `paragraphs` nothing changes.

Two Ukrainian recordings of 3 and 5 minutes got 5 and 7 paragraphs, most at sensible places, by our own reading. There is no measured quality.

## Subtitles

```ts
import {toSrt, toVtt} from 'rn-tinyasr';

const srt = toSrt(await transcribe({...files, language: 'uk', audio}));
```

Both return the text of a file. A subtitle has at most two lines of 42 characters (21 in Chinese and Japanese) and lasts 1 to 7 seconds, less if the next one comes sooner. They begin at sentences, pauses of a second and paragraphs.

## Search and playback

```ts
import {findWords, wordAt} from 'rn-tinyasr';

for (const {start} of findWords(words, 'договір')) addMarker(start); // seconds
const index = wordAt(words, player.currentTime);                     // the word to highlight, -1 before the first
```

`findWords` ignores case and punctuation and finds phrases and longer forms: `договір` also finds `договірний`, but not `недоговір`.

## API

| Function | Result |
|---|---|
| `transcribe({model, vad, language, audio \| pcm, terms?, paragraphs?, detector?, languages?, onLanguage?, onWords?, onProgress?, signal?})` | `Promise<Word[]>` |
| `createSession({model, vad, language, terms?, paragraphs?, detector?, languages?, lowPower?, onLanguage?, onPartial?, onFinal?, onPause?, signal?})` | `Promise<{push, finish, cancel}>` |
| `startListening({...the same, autoStop?})` | `Promise<{stop, cancel, done}>` |
| `detectLanguage({detector, vad, audio \| pcm, languages?, signal?})` | `Promise<{language, probability} \| null>` |
| `useSpeechRecognition(options \| null)` | `{start, stop, cancel, status, words, text, draft, language?, reason?, error?}` |
| `toText(words)` | One text, with spaces and line breaks |
| `findWords(words, query)` | `{index, count, start, end}[]` |
| `wordAt(words, seconds)` | The index of a word |
| `toSrt(words)`, `toVtt(words)` | The text of a subtitle file |
| `loadModel({model, vad, signal?})` | Loads ahead of the first use; optional |
| `downloadModel(language, onProgress?, {signal, baseUrl}?)` | `Promise<{model, vad}>` |
| `getDownloadedModel(language)` | The same files, or `null`. No network |
| `deleteModel(language)` | Deletes the model file, keeps the VAD |
| `getSupportedLanguages()` | The codes for these three |
| `downloadExtra('detector', onProgress?, {signal, baseUrl}?)` | `Promise<{detector, vad}>` |
| `downloadExtra('paragraphs', onProgress?, {signal, baseUrl}?)` | `Promise<{paragraphs}>` |
| `getDownloadedExtra('detector' \| 'paragraphs')` | The same files, or `null`. No network |
| `getModelState()` | `'unloaded' \| 'loading' \| 'ready'` |
| `release()` | Frees the model |

- `Word` is `{text, start, end, join?}`. Times are in seconds. `join` means no space before this word. With `paragraphs` some words are only a line break.
- `audio` is a WAV, M4A or MP3 file. `pcm` is a headerless file of 16-bit little-endian samples, mono, 16 kHz.
- `language` is one code of the model, such as `uk`, or `auto`.
- `onProgress(progress, duration)` gets the recognized share from 0 to 1 and the length of the audio in seconds (0 if unknown).
- `onPause({at, finished})` comes at a pause, with the likelihood from 0 to 1 that the speaker has finished. Voice activity detection works inside the engine; there is no separate function for it.
- `signal` is an `AbortSignal`. The engine stops after the piece it is decoding.
- One engine does one thing at a time. A second call meanwhile rejects with `E_BUSY`, and so does `release()`.

### Errors

Every rejection is a `TinyASRError`. `code` is `E_BUSY` or `E_ASR`; `reason` says more:

| `reason` | Meaning |
|---|---|
| `E_ARGUMENT` | A path, language, URL, list of terms or sample array that cannot be right |
| `E_BUSY` | Another transcription, session or recording is running, or the model to delete is being downloaded |
| `E_CANCELLED` | By `cancel()`, an `AbortSignal` or a reload of the app |
| `E_MODEL` | The file of the model, VAD, detector or paragraphs is missing, damaged, of another version, or one of the last three is over 16 MiB |
| `E_PCM` | The recording is missing, empty or in a format that cannot be read |
| `E_READ` | Reading failed on the way |
| `E_SESSION` | The language is not in the model, or the session has ended |
| `E_OUTPUT_LIMIT` | Over 1 MiB of words, about two hours of continuous speech. Split the recording |
| `E_OVERFLOW` | Samples are pushed faster than they are recognized |
| `E_PERMISSION` | The user or the app's configuration does not allow the microphone |
| `E_MICROPHONE` | The microphone cannot start, for example during a call |
| `E_NETWORK` | No connection, one that broke or was silent for a minute, or an answer other than 200 |
| `E_CHECKSUM` | The server sent another file than the pinned one |
| `E_STORAGE` | A model cannot be written or deleted, for example for lack of space |
| `E_UNKNOWN` | Anything else |

## Expo

Use a [development build](https://docs.expo.dev/develop/development-builds/introduction/) and add the config plugin to `app.json`:

```json
{
  "expo": {
    "plugins": [["rn-tinyasr", {"microphone": "Your speech is recognized on this device."}]]
  }
}
```

It builds Android only for the architectures the engine has. `microphone` is the text iOS shows when it asks; with it the plugin also adds the Android permission. Leave it out if you do not use `startListening()`: `"plugins": ["rn-tinyasr"]`. Run `npx expo prebuild` after a change.

[example/](https://github.com/Bakalavr113/rn-tinyasr/tree/main/example) is a complete Expo app.

## Models

A model is about 35 MB to download and 40 MB on the device, and knows one to seven languages. The engine's authors publish [error rates for every language](https://dkaraush.github.io/tinyasr/benchmark.html). We have measured only Ukrainian.

### Download in the app

```ts
import {deleteModel, downloadModel, getDownloadedModel, getSupportedLanguages} from 'rn-tinyasr';

const controller = new AbortController();
const files = await getDownloadedModel('fr')
  ?? await downloadModel('fr', (progress, totalBytes) => show(progress, totalBytes), {signal: controller.signal});
await deleteModel('fr');
```

- Only this function and `downloadExtra()` use the network, and only when you call them. They ask nobody: on mobile data, ask the user first.
- The model and the VAD come from the pinned TinyASR commit on GitHub. Each archive is checked against the SHA-256 in this package before it is unpacked. `progress` covers both, from 0 to 1.
- Files that are already complete are returned without a network. They stay in the app's private folder, outside of backups, until you delete them or the user removes the app.
- Recognition with another model goes on meanwhile. Two calls for the same file share one download, from the server of the first.
- After an error, a cancel or a reload nothing unfinished is left. The next call starts from the beginning. Keep the app open: in the background the system may end the download with `E_NETWORK`.
- **Deleting `uk` also removes `en` and `ru`**, because one file knows all three. `deleteModel()` rejects with `E_BUSY` while the engine works, and frees the model if it is loaded.
- `language` is one of `getSupportedLanguages()`. Some languages have several codes, such as `uz-Latn` and `uz-Cyrl`; an unknown code rejects with `E_ARGUMENT` and names the closest ones. Use the same code in `transcribe()`.
- `baseUrl` is a folder on your own server with the same archives, for example `https://cdn.example/asr` with `en-ru-uk.tzf.gz` and `silero_vad.onnx.gz` in it, and `tinylid.bin.gz` and `tinypar.tpar.gz` for `downloadExtra()`. Serve them as they are, over HTTPS and without `Content-Encoding`. For many users this is better than GitHub, which may limit requests.

### Bundle a model with the app

`npx tinyasr-models [folder] [model or language ...]` downloads models and `silero_vad.onnx` from the same revision and checks them:

```sh
npx tinyasr-models assets/models             # en-ru-uk
npx tinyasr-models assets/models fr-de ja    # these two instead
npx tinyasr-models assets/models uk detector paragraphs  # with tinylid.bin and tinypar.tpar
npx tinyasr-models --list                    # all 38; a name is the languages the model knows
```

The command keeps complete files and restores damaged ones from its cache, `.tinyasr-cache` in the same folder. Add the folder to `.gitignore`, and run the command in CI before you build.

To put the files into the app, let Metro treat them as assets:

```js
// metro.config.js
const {getDefaultConfig} = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push('tzf', 'onnx', 'bin', 'tpar');
module.exports = config;
```

```ts
import {Asset} from 'expo-asset';

const uriOf = async (asset: number) => (await Asset.fromModule(asset).downloadAsync()).localUri!;
const model = await uriOf(require('./assets/models/en-ru-uk.tzf'));
const vad = await uriOf(require('./assets/models/silero_vad.onnx'));
```

Any other uncompressed `.tzf` for the same engine revision works too. Load only files you trust, and call `release()` before you overwrite one.

The model stays in memory after the first call. Call `release()` when you do not need it for a while.

## Platforms

| | Supported | Tested for this version |
|---|---|---|
| React Native | 0.80 or newer | 0.88.2 (Expo 58) |
| iOS | 15.6 or newer, arm64 | iOS 26.1 simulator on Apple silicon, release build: files (WAV and PCM), pushed audio, downloading, cancelling and deleting models. **Not on an iPhone**; 0.2.0 was, on an iPhone 14 Pro with live speech |
| Android | API 24 or newer, arm64-v8a and x86_64 | Android 15 arm64 emulator, release build with R8: the same. **No physical phone, and x86_64 not run** |

Not supported: Intel simulators, 32-bit Android, the old architecture, the web.

## Performance

Measured with version 0.2.0 and one 4.8 s Ukrainian recording, beam 1. iOS uses the fast cores of the phone, 2 on an iPhone 14 Pro; Android uses one thread.

| | Setup | Median time | Speed |
|---|---|---|---|
| Engine alone, one thread | iPhone 14 Pro, 2,415 runs in 300 s | 124 ms | 38 times faster than the speech |
| Call from JavaScript, `pcm` file | iPhone 14 Pro, 500 runs | 81 ms | 59 times |
| The same | Android 15 emulator on the same Mac, 500 runs | 129 ms | 37 times |
| The same | iOS simulator on an Apple silicon Mac, 500 runs | 45 ms | 106 times |

The first row was measured in another app without React Native and with one thread, so do not compare it with the second. No row includes the microphone or the decoding of compressed audio, and the emulator and simulator say nothing about phones. In the second row the longest pause of the JavaScript thread was 18 ms. In the first, the app took at most 109 MiB of memory (RSS); the phone was charging and in a second run became warm (thermal state "fair") after 258 s. Battery use has not been measured.

Word error rate on 80 Ukrainian recordings of [FLEURS](https://huggingface.co/datasets/google/fleurs), on a Mac: TinyASR 7.8 %, Whisper small (Q5) 19.4 %, base 38.1 %, tiny 55.0 %. A small sample: expect other numbers with your speakers and microphones.

### Measure it yourself

Build the [example app](https://github.com/Bakalavr113/rn-tinyasr/tree/main/example) in release mode and press **Benchmark**, or start it from a computer:

```sh
xcrun simctl launch booted dev.tinyasr.example -run benchmark/500
```

It reports the median and 95th percentile, compares the first and second half of the runs, counts differing results and measures the longest pause of the JavaScript thread. The numbers are also saved to `Documents/benchmark.json`.

## Troubleshooting

- **`TurboModuleRegistry … 'TinyASR' could not be found`**: rebuild the native app; Expo Go cannot work.
- **`E_MODEL`**: check that the path is right, and that the file is not still compressed (`.gz`).
- **`E_NETWORK` from `downloadModel()`**: the message may name the HTTP status. Android needs the `INTERNET` permission, and both systems refuse plain `http://`.
- **`E_SESSION` at once**: the model does not have this `language`.
- **`E_PCM` with an MP3 or M4A**: pass it as `audio`, not `pcm`. Files protected by DRM cannot be read.
- **`has no engine for …` from Gradle**: set `reactNativeArchitectures=arm64-v8a,x86_64`.
- **iOS linker does not find `tinyasr`**: you are building for an Intel simulator.
- **`reason: 'overrun'`**: the phone is too slow or too busy for live recognition. Record first, then use `transcribe()`.

## Architecture

```
src/            JavaScript API and the Codegen spec
ios/, android/  TurboModules, audio decoders, microphones, downloaded models
cpp/Engine.hpp  shared C++: everything about recognition
vendor/         TinyASR, compiled from the commit in ENGINE_VERSION
```

- One worker thread per module owns the engine. Nothing is recognized on the JavaScript or main thread.
- Downloads run beside it. They go to a `.part` file in pieces, and get their name only when they are checked and unpacked.
- Files are read and decoded in pieces, so their length does not matter for memory.
- The microphone writes to a ring buffer; the worker reads from it. When 30 seconds bring no new words, the engine's session is replaced, so silence does not fill the memory.
- A reload of the app cancels the work and the downloads, closes the microphone and frees the model.
- Nothing logs audio, words or paths.

To build the engine yourself, see [example/README.md](https://github.com/Bakalavr113/rn-tinyasr/blob/main/example/README.md).

## License

MIT for this library, see [LICENSE](LICENSE). TinyASR is under Apache 2.0, Silero VAD under MIT; see [THIRD_PARTY.md](THIRD_PARTY.md) before you ship the model files.
