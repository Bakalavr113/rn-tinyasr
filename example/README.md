# TinyASR example

Two screens to try the library. **Speech**: listen to the microphone with partial and final words, recognize a file
or the bundled Ukrainian recording with progress and cancel, find the language of a file, let the model choose the language, stop by itself after the last word, load and release the model,
copy the text or subtitles and measure the speed. **Models**: download, cancel, delete and use models of other languages. Expo development build with the library's config plugin, New Architecture. It does not run in Expo Go.

## Requirements

macOS, Node 22, Rust with `rustup`. For Android: the SDK, an NDK and
[cargo-ndk](https://github.com/bbqsrc/cargo-ndk) 4. For iOS: Xcode and CocoaPods.

## Run

```sh
cd example
npm install
sh setup.sh all             # or android / ios
npx expo run:android --variant release --device
npx expo run:ios --configuration Release --device
```

`setup.sh` builds the engine from the commit pinned in `../vendor/ENGINE_VERSION`, checks the
model checksums and creates `models/`. None of these files are committed. The default
recording is spoken by the macOS voice Lesya. To use your own (wav, m4a, mp3):

```sh
sh setup.sh all path/to/recording.m4a
```

The path may be relative to the folder you call the script from. The script can be run again
at any time: it keeps a valid `models/sample.pcm`, makes a damaged one again, and replaces
models, libraries and the framework only when the new ones are complete. Do not run it twice
at once.

Rebuild the app afterwards. An iPhone also needs a signing team: open `ios/*.xcworkspace`
once and choose it under Signing & Capabilities.

Android builds are for 64-bit phones and emulators, arm64 and x86_64. iOS builds are arm64
only: iPhones, and simulators on Apple Silicon, not Intel Macs.

## Test and measure

Use a release build. **Benchmark** repeats the bundled recording and shows the times. Both can be started
from a computer; a launch never opens the microphone, only the button does:

```sh
xcrun simctl launch booted dev.tinyasr.example -run selftest        # the API with the real engine
xcrun simctl launch booted dev.tinyasr.example -run downloadtest    # the downloads, about 75 MB of traffic
xcrun simctl launch booted dev.tinyasr.example -run benchmark/500
adb shell am start -d tinyasr://benchmark/500                       # Android, app not running yet
```

The results are saved in the app's `Documents` as `selftest.json` and `downloadtest.json` (names of the
passed tests, or the error) and `benchmark.json`. They contain no recognized words. On a simulator:

```sh
cat "$(xcrun simctl get_app_container booted dev.tinyasr.example data)/Documents/benchmark.json"
```

On an iPhone the arguments go after the name of the app in
`xcrun devicectl device process launch --device <id> dev.tinyasr.example -run benchmark/500`.
For memory, use the gauge in Xcode or `adb shell dumpsys meminfo dev.tinyasr.example`.
Emulator and simulator times say nothing about phones.
