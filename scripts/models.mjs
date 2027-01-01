#!/usr/bin/env node
// Downloads the pinned model files at build time, for apps that ship them. Apps that do not use downloadModel().
import {readFile, writeFile, mkdir, rename, mkdtemp, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';

const [folder, ...names] = process.argv.slice(2);
const text = name => readFile(new URL(name, import.meta.url), 'utf8');
if (folder === '--list') {
  // One model a line: its name is the languages it knows.
  console.log(Object.keys(JSON.parse(await text('models.json'))).join('\n'));
  process.exit(0);
}
if ([folder, ...names].some(arg => arg?.startsWith('-'))) {
  console.log(`Usage: tinyasr-models [folder] [model or language ...]
       tinyasr-models --list

Downloads silero_vad.onnx (2 MB) and the models named, about 40 MB each, into the folder ("models" by default)
and checks them. Without a name: en-ru-uk (English, Russian, Ukrainian). Two more names: "detector" for
detectLanguage() (4 MB) and "paragraphs" (1 MB). For example:

  tinyasr-models models fr-de ja paragraphs

Run it again at any time: complete files are kept, damaged ones are restored from the compressed copies in the
folder's .tinyasr-cache.`);
  process.exit(folder === '--help' || folder === '-h' ? 0 : 2);
}
const pin = await text('../vendor/ENGINE_VERSION');
const revision = pin.match(/^commit\s+([a-f0-9]{40})$/m)[1];
const extras = {detector: 'tinylid.bin', paragraphs: 'tinypar.tpar'};
const pinned = [...pin.matchAll(/^sha256\s+(\w{64})\s+models\/([\w.-]+)\.gz$/gm)].map(([, sha, name]) => [name, sha]);
let files = pinned.filter(([name]) => !Object.values(extras).includes(name));
if (names.length) {
  const models = JSON.parse(await text('models.json'));
  const isExtra = name => Object.hasOwn(extras, name);
  const chosen = names.filter(name => !isExtra(name)).map(name => {
    if (Object.hasOwn(models, name)) return name;
    const having = Object.keys(models).filter(model => model.split('-').includes(name));
    if (having.length === 1) return having[0];
    console.error(having.length ? `Several models know ${name}: ${having.join(', ')}. Name one of them.`
      : `No model for ${name}. See tinyasr-models --list`);
    process.exit(2);
  });
  files = files.filter(([name]) => name.endsWith('.onnx'))
    .concat([...new Set(chosen)].map(name => [name + '.tzf', models[name]]),
      pinned.filter(([file]) => names.some(name => isExtra(name) && extras[name] === file)));
}
const dir = resolve(folder ?? 'models');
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
  for (const [name, expected] of files) {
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
