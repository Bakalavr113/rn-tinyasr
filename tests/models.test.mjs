import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, writeFile, rm, copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';

test('downloads verified models, repairs from cache and refuses corrupt replacements', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'asr-cli-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await mkdir(join(dir, 'vendor'));
  await mkdir(join(dir, 'scripts'));
  const script = join(dir, 'scripts/models.mjs');
  await copyFile(new URL('../scripts/models.mjs', import.meta.url), script);
  const data = gzipSync('valid weights');
  const sha = createHash('sha256').update(data).digest('hex');
  await writeFile(join(dir, 'vendor/ENGINE_VERSION'),
    'commit ' + 'a'.repeat(40) + '\nsha256 ' + sha + ' models/test.tzf.gz\n');
  const fetch = join(dir, 'fetch.mjs');
  const run = () => execFileSync(process.execPath, ['--import', fetch, script, dir], {stdio: 'pipe'});
  const model = join(dir, 'test.tzf');
  await writeFile(fetch, 'globalThis.fetch = async () => new Response(Uint8Array.from([' + [...data] + ']));');
  run();
  assert.equal(await readFile(model, 'utf8'), 'valid weights');
  await writeFile(fetch, 'globalThis.fetch = async () => new Response("corrupt");');
  await writeFile(model, 'damaged');
  run();
  assert.equal(await readFile(model, 'utf8'), 'valid weights');
  await writeFile(join(dir, '.tinyasr-cache/test.tzf.gz'), 'damaged');
  assert.throws(run, /Invalid checksum/);
  assert.equal(await readFile(model, 'utf8'), 'valid weights');
  await writeFile(fetch, 'globalThis.fetch = async () => { throw TypeError("fetch failed", {cause: Error("offline")}); };');
  assert.throws(run, /fetch failed \(offline\)/);
  assert.deepEqual((await readdir(join(dir, '.tinyasr-cache'))).sort(), ['test.tzf.gz']);  // nothing half-done stays
});
test('downloads the models that are named, by file or by language', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'asr-cli-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await mkdir(join(dir, 'vendor'));
  await mkdir(join(dir, 'scripts'));
  const script = join(dir, 'scripts/models.mjs');
  await copyFile(new URL('../scripts/models.mjs', import.meta.url), script);
  const data = gzipSync('weights');
  const sha = createHash('sha256').update(data).digest('hex');
  await writeFile(join(dir, 'vendor/ENGINE_VERSION'), 'commit ' + 'a'.repeat(40) + '\nsha256 ' + sha +
    ' models/en-ru-uk.tzf.gz\nsha256 ' + sha + ' models/silero_vad.onnx.gz\nsha256 ' + sha +
    ' models/tinylid.bin.gz\nsha256 ' + sha + ' models/tinypar.tpar.gz\n');
  await writeFile(join(dir, 'scripts/models.json'),
    JSON.stringify({'en-ru-uk': sha, 'fr-de': sha, fa: sha, 'en-fa': sha, bad: '0'.repeat(64)}));
  const fetch = join(dir, 'fetch.mjs');
  await writeFile(fetch, 'globalThis.fetch = async () => new Response(Uint8Array.from([' + [...data] + ']));');
  const run = (folder, ...names) =>
    execFileSync(process.execPath, ['--import', fetch, script, join(dir, folder), ...names], {stdio: 'pipe'}).toString();
  const files = async folder => (await readdir(join(dir, folder))).filter(f => !f.startsWith('.')).sort();
  run('default');
  assert.deepEqual(await files('default'), ['en-ru-uk.tzf', 'silero_vad.onnx']);
  run('named', 'fr-de', 'uk');  // a language that one model has
  assert.deepEqual(await files('named'), ['en-ru-uk.tzf', 'fr-de.tzf', 'silero_vad.onnx']);
  run('exact', 'fa');  // the file of that name, though another has the language too
  assert.deepEqual(await files('exact'), ['fa.tzf', 'silero_vad.onnx']);
  run('extras', 'detector', 'fr-de');
  assert.deepEqual(await files('extras'), ['fr-de.tzf', 'silero_vad.onnx', 'tinylid.bin']);
  run('helpers', 'detector', 'paragraphs');  // the model itself may come from downloadModel()
  assert.deepEqual(await files('helpers'), ['silero_vad.onnx', 'tinylid.bin', 'tinypar.tpar']);
  assert.throws(() => run('unclear', 'en'), /en-ru-uk, en-fa/);
  assert.throws(() => run('unknown', '../x'), /No model for \.\.\/x/);
  assert.deepEqual((await readdir(dir)).filter(f => f.startsWith('un')), []);  // refused before anything is made
  assert.throws(() => run('corrupt', 'bad'), /Invalid checksum/);
  assert.match(execFileSync(process.execPath, [script, '--list']).toString(), /^en-ru-uk\nfr-de\n/);
});
test('explains itself', () => {
  const script = new URL('../scripts/models.mjs', import.meta.url).pathname;
  assert.match(execFileSync(process.execPath, [script, '--help']).toString(), /Usage: tinyasr-models/);
  assert.throws(() => execFileSync(process.execPath, [script, '--other'], {stdio: 'pipe'}), {status: 2});
});
test('the catalog of the app names the same files as the command and the engine', async () => {
  const {archives, languages, revision} = await import('../src/catalog.ts');
  const pin = await readFile(new URL('../vendor/ENGINE_VERSION', import.meta.url), 'utf8');
  assert.equal(revision, pin.match(/^commit\s+(\w+)$/m)[1]);
  const pinned = Object.fromEntries([...pin.matchAll(/^sha256\s+(\w+)\s+models\/(.+)\.gz$/gm)].map(m => [m[2], m[1]]));
  const models = JSON.parse(await readFile(new URL('../scripts/models.json', import.meta.url), 'utf8'));
  const {'silero_vad.onnx': vad, 'tinylid.bin': detector, 'tinypar.tpar': paragraphs, ...files} = archives;
  assert.equal(vad.sha256, pinned['silero_vad.onnx']);
  assert.equal(detector.sha256, pinned['tinylid.bin']);
  assert.equal(paragraphs.sha256, pinned['tinypar.tpar']);
  assert.equal(files['en-ru-uk.tzf'].sha256, pinned['en-ru-uk.tzf']);
  for (const [name, {sha256, size}] of Object.entries(files)) {
    assert.equal(sha256, models[name.replace('.tzf', '')], name);
    assert.ok(size > 25e6 && size < 50e6, name);
  }
  assert.deepEqual(new Set(Object.values(languages)), new Set(Object.keys(files)));
  // Several models know these: the file name alone would not tell.
  assert.deepEqual(['en', 'pt', 'fa', 'bn', 'km', 'uz-Cyrl'].map(code => languages[code]),
    ['en-ru-uk.tzf', 'en-es-it-pt.tzf', 'fa.tzf', 'bn.tzf', 'en-km.tzf', 'uz.tzf']);
});
