// Makes the npm archive and refuses one that would not work or was not built from the pinned engine.
//   node scripts/package.mjs
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read = file => readFileSync(new URL('../' + file, import.meta.url));
const sha256 = file => createHash('sha256').update(read(file)).digest('hex');
const text = file => read(file).toString();

const pin = text('vendor/ENGINE_VERSION');
const commit = pin.match(/^commit\s+([a-f0-9]{40})$/m)[1];
for (const header of ['tinyasr.h', 'tinylid.h'])
  if (!pin.includes(sha256('vendor/include/' + header))) throw Error(header + ' differs from the pinned TinyASR');

const libraries = {
  'vendor/android/': ['arm64-v8a/libtinyasr.a', 'x86_64/libtinyasr.a'],
  'vendor/TinyASR.xcframework/': ['Info.plist', 'ios-arm64/libtinyasr.a', 'ios-arm64-simulator/libtinyasr.a'],
};
const required = ['vendor/ENGINE_VERSION', 'vendor/include/tinyasr.h', 'vendor/include/tinylid.h', 'package.json', 'README.md', 'LICENSE',
  'CHANGELOG.md', 'THIRD_PARTY.md', 'TinyASR-LICENSE', 'RNTinyASR.podspec', 'app.plugin.js', 'scripts/models.mjs', 'scripts/models.json',
  'src/index.ts',
  'src/errors.ts', 'src/catalog.ts', 'src/microphone.ts', 'src/subtitles.ts', 'src/words.ts', 'src/speech.ts', 'src/useSpeechRecognition.ts', 'src/NativeTinyASR.ts', 'cpp/Engine.hpp', 'cpp/CaptureBuffer.hpp',
  'cpp/Resampler.hpp', 'ios/RNTinyASR.mm', 'ios/Microphone.mm', 'ios/ModelStore.h', 'ios/ModelStore.mm', 'ios/AudioDecoder.hpp', 'android/bridge.cpp',
  'android/build.gradle', 'android/CMakeLists.txt', 'android/consumer-rules.pro',
  ...['AndroidManifest.xml', ...['AudioDecoder', 'Microphone', 'ModelStore', 'TinyASRModule', 'TinyASRPackage']
    .map(name => `java/dev/tinyasr/${name}.java`)].map(name => 'android/src/main/' + name)];
for (const [folder, files] of Object.entries(libraries)) {
  const note = folder + 'BUILT_FROM';
  const lines = text(note).trim().split('\n');
  if (lines.shift() !== 'commit ' + commit) throw Error(note + ': built from another engine');
  const hashes = new Map(lines.map(line => line.split('  ').reverse()));
  for (const file of files) if (!hashes.has(file)) throw Error(note + ' does not list ' + file);
  for (const [file, hash] of hashes) {
    if (sha256(folder + file) !== hash) throw Error(file + ' differs from ' + note);
    if (!file.endsWith('.a')) continue;
    const bytes = read(folder + file);
    if (bytes.subarray(0, 8).toString() !== '!<arch>\n') throw Error('Not a library: ' + file);
    for (const name of ['tinyasr_file_push', 'tinyasr_session_push', 'tinylid_detect', 'tinylid_speech', 'tinyasr_lang_count', 'tinyasr_set_para_file'])
      if (!bytes.includes(name)) throw Error(file + ' lacks ' + name);
    for (const section of ['.llvmbc', '__bitcode'])
      if (bytes.includes(section)) throw Error(file + ' carries bitcode, which only makes it larger');
    for (const home of ['/Users/', '/home/'])
      if (bytes.includes(home)) throw Error(file + ' names a home folder');
  }
  required.push(note, ...files.map(file => folder + file));
}

const cwd = new URL('..', import.meta.url);
const pack = (...args) => JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', ...args], {cwd}))[0];
const files = pack('--dry-run').files.map(f => f.path);
for (const file of required) if (!files.includes(file)) throw Error('Missing in the archive: ' + file);
const extra = files.filter(file => /^(example|tests|docs|vendor\/engine)\/|\.(tzf|onnx|pcm|wav|gz)$/.test(file));
if (extra.length) throw Error('Unexpected in the archive: ' + extra);
const {filename, size, unpackedSize} = pack();
console.log(`${filename}: ${files.length} files, ${(size / 1e6).toFixed(1)} MB, ${(unpackedSize / 1e6).toFixed(1)} MB unpacked`);
