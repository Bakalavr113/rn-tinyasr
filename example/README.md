# TinyASR example

One screen that transcribes a bundled Ukrainian recording on the device and shows how long
it took. Expo development build, New Architecture. It does not run in Expo Go.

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

Android builds are arm64 only: phones, and emulators on Apple Silicon. iOS builds are arm64
only too: iPhones, and simulators on Apple Silicon, not Intel Macs.

## Measure

Use a release build on a real phone. The first run after a start or **Release model** loads
the model; later runs reuse it, so compare the two kinds separately. For memory while the
app is open:

```sh
adb shell dumpsys meminfo dev.tinyasr.example | grep -E 'TOTAL (PSS|RSS)'
```

On an iPhone, use the memory gauge in Xcode. Emulator and simulator times say nothing about
phones.
