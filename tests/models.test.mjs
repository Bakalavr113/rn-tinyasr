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
test('explains itself', () => {
  const script = new URL('../scripts/models.mjs', import.meta.url).pathname;
  assert.match(execFileSync(process.execPath, [script, '--help']).toString(), /Usage: tinyasr-models/);
  assert.throws(() => execFileSync(process.execPath, [script, '--other'], {stdio: 'pipe'}), {status: 2});
});
