#!/usr/bin/env node
// Downloads the pinned model files at build time. React Native never imports it: the app makes no requests.
import {readFile, writeFile, mkdir, rename, mkdtemp, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';

const args = process.argv.slice(2);
if (args.length > 1 || args[0]?.startsWith('-')) {
  console.log(`Usage: tinyasr-models [folder]

Downloads en-ru-uk.tzf (English, Russian, Ukrainian) and silero_vad.onnx, 41 MB together, into the
folder ("models" by default) and checks them. Run it again at any time: complete files are kept, damaged
ones are restored from the compressed copies in the folder's .tinyasr-cache.`);
  process.exit(args[0] === '--help' || args[0] === '-h' ? 0 : 2);
}
const pin = await readFile(new URL('../vendor/ENGINE_VERSION', import.meta.url), 'utf8');
const revision = pin.match(/^commit\s+([a-f0-9]{40})$/m)[1];
const dir = resolve(args[0] ?? 'models');
const cacheDir = join(dir, '.tinyasr-cache');
await mkdir(cacheDir, {recursive: true});
const tmp = await mkdtemp(join(cacheDir, 'new-'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// Complete or not at all, also when two runs meet.
async function place(bytes, file) {
  const part = join(tmp, 'part');
  await writeFile(part, bytes);
  await rename(part, file);
}
try {
  for (const [, expected, name] of pin.matchAll(/^sha256\s+(\w{64})\s+models\/([\w.-]+)\.gz$/gm)) {
    const file = join(dir, name);
    const cache = join(cacheDir, name + '.gz');
    let data = await readFile(cache).catch(() => null);
    if (!data || hash(data) !== expected) {
      console.log('Downloading ' + name);
      const url = `https://raw.githubusercontent.com/dkaraush/tinyasr/${revision}/models/${name}.gz`;
      const response = await fetch(url, {signal: AbortSignal.timeout(15 * 60 * 1000)});
      if (!response.ok) throw Error('Download failed: ' + response.status);
      data = Buffer.from(await response.arrayBuffer());
      if (hash(data) !== expected) throw Error('Invalid checksum for ' + name);
      await place(data, cache);
    }
    const model = gunzipSync(data, {maxOutputLength: 128 * 1024 * 1024});
    if (hash(model) !== await readFile(file).then(hash, () => null)) await place(model, file);
    console.log('Ready: ' + file);
  }
} catch (e) {
  console.error(e.message + (e.cause ? ` (${e.cause.message ?? e.cause})` : ''));
  process.exitCode = 1;
} finally {
  await rm(tmp, {recursive: true, force: true});
}
