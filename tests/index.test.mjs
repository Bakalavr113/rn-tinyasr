// Tests src/index.ts with a stand-in for the native module. Node 22.13 or newer:
//   node --experimental-strip-types --test tests/index.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';

const native = globalThis.tinyasrNative = {calls: []};
const stub = `data:text/javascript,${encodeURIComponent('export default globalThis.tinyasrNative')}`;
register(`data:text/javascript,${encodeURIComponent(`
  export const resolve = (name, context, next) => name === './NativeTinyASR'
    ? {url: ${JSON.stringify(stub)}, shortCircuit: true} : next(name, context);`)}`);
const {transcribe, release} = await import('../src/index.ts');

const good = {model: '/m.tzf', vad: '/v.onnx', language: 'uk', pcm: '/a.pcm'};
const word = text => ({text, start: 0, end: 1});
native.transcribe = async (...args) => { native.calls.push(args); return native.reply; };

test('joins the words of every piece, in order', async () => {
  native.calls.length = 0;
  native.reply = JSON.stringify([[{type: 'commit', words: [word('Привіт')]}], [{type: 'commit', words: []}],
    [{type: 'commit', words: [word('світе'), word('.')]}]]);
  assert.deepEqual(await transcribe(good), [word('Привіт'), word('світе'), word('.')]);
  assert.deepEqual(native.calls, [['/m.tzf', '/v.onnx', 'uk', '/a.pcm']]);
});
test('returns no words for silence', async () => {
  native.reply = '[]';
  assert.deepEqual(await transcribe(good), []);
});
test('rejects bad input before the native call', async () => {
  native.calls.length = 0;
  for (const key of ['model', 'vad', 'pcm'])
    for (const path of ['', 'a.pcm', 'file:///a', '/a\0b'])
      await assert.rejects(transcribe({...good, [key]: path}), /absolute local path/);
  for (const language of ['', 'en,uk', 'UK', 'u', 'uk\0', 'no-Bokmål,uk', 'no-', 'å', 'no-Bokma\u030al', 'no-a×b'])
    await assert.rejects(transcribe({...good, language}), /one language/);
  assert.deepEqual(native.calls, []);
});
test('passes the language codes of the engine on unchanged', async () => {
  native.reply = '[]';
  for (const language of ['uk', 'yue', 'no', 'no-Bokmål', 'no-Nynorsk', 'uz-Cyrl', 'uz-Latin-Russian', 'ku-Kurmanji']) {
    native.calls.length = 0;
    await transcribe({...good, language});
    assert.equal(native.calls[0][2], language);
  }
});
test('keeps the text of native errors', async () => {
  const transcribeNow = native.transcribe;
  const message = 'E_SESSION only: uk, no-Bokmål 🙂';
  native.transcribe = async () => { throw Object.assign(Error(message), {code: 'E_ASR'}); };
  await assert.rejects(transcribe(good), {code: 'E_ASR', message});
  native.transcribe = transcribeNow;
});
test('passes native failures and release through', async () => {
  native.transcribe = async () => { throw Object.assign(Error('Busy'), {code: 'E_BUSY'}); };
  await assert.rejects(transcribe(good), {code: 'E_BUSY'});
  native.unload = async () => true;
  assert.equal(await release(), true);
});
