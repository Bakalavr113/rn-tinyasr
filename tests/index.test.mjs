// Tests src/index.ts with a stand-in for the native module. Node 22.13 or newer:
//   node --experimental-strip-types --test tests/index.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';

const listeners = new Set();
const native = globalThis.tinyasrNative = {
  calls: [],
  allowed: true,
  onEvent(listener) { listeners.add(listener); return {remove: () => listeners.delete(listener)}; },
  cancel: async id => { native.calls.push(['cancel', id]); return true; },
};
const module = code => `data:text/javascript,${encodeURIComponent(code)}`;
const stubs = {
  './NativeTinyASR': module('export default globalThis.tinyasrNative'),
  './microphone': module('export const mayRecord = async () => globalThis.tinyasrNative.allowed'),
};
// Metro finds "./errors" without its extension; Node does not.
register(module(`
  const stubs = ${JSON.stringify(stubs)};
  export const resolve = (name, context, next) => stubs[name]
    ? {url: stubs[name], shortCircuit: true} : next(name === './errors' ? './errors.ts' : name, context);`));
const {transcribe, release, loadModel, getModelState, createSession, startListening, TinyASRError} =
  await import('../src/index.ts');
const emit = event => { for (const listener of [...listeners]) listener({progress: 0, batches: '[]', ...event}); };
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

const good = {model: '/m.tzf', vad: '/v.onnx', language: 'uk', pcm: '/a.pcm'};
const word = text => ({text, start: 0, end: 1});
native.transcribe = async (...args) => { native.calls.push(args); return native.reply; };

test('joins the words of every piece, in order', async () => {
  native.calls.length = 0;
  native.reply = JSON.stringify([[{type: 'commit', words: [word('Привіт')]}], [{type: 'commit', words: []}],
    [{type: 'commit', words: [word('світе'), word('.')]}]]);
  assert.deepEqual(await transcribe(good), [word('Привіт'), word('світе'), word('.')]);
  assert.deepEqual(native.calls.map(c => [...c.slice(0, 5), c[6]]), [['/m.tzf', '/v.onnx', 'uk', '', '/a.pcm', false]]);
});
test('takes file URIs, and content URIs for audio', async () => {
  native.calls.length = 0;
  native.reply = '[]';
  await transcribe({...good, model: 'file:///my%20m.tzf', vad: 'file://localhost/v.onnx', pcm: 'file:/%D0%B0.pcm'});
  await transcribe({...good, pcm: undefined, audio: 'content://media/audio/a%20b'});
  await transcribe({...good, pcm: '/100%.pcm'});
  assert.deepEqual(native.calls.map(c => [c[0], c[1], c[4]]), [['/my m.tzf', '/v.onnx', '/а.pcm'],
    ['/m.tzf', '/v.onnx', 'content://media/audio/a%20b'], ['/m.tzf', '/v.onnx', '/100%.pcm']]);
});
test('keeps terms apart and refuses what is not a list of them', async () => {
  native.calls.length = 0;
  native.reply = '[]';
  await transcribe({...good, terms: ['Ковальчук', ' ', 'Pavel\nDurov ']});
  await transcribe({...good, terms: []});
  assert.deepEqual(native.calls.map(c => c[3]), ['Ковальчук . Pavel Durov', '']);
  native.calls.length = 0;
  for (const terms of ['Ковальчук', [1], ['a\0b'], ['a'.repeat(10001)]]) {
    await rejects(transcribe({...good, terms}), 'E_ARGUMENT');
    await rejects(createSession({...live, terms}), 'E_ARGUMENT');
    await rejects(startListening({...live, terms}), 'E_ARGUMENT');
  }
  assert.deepEqual(native.calls, []);
});
test('returns no words for silence', async () => {
  native.reply = '[]';
  assert.deepEqual(await transcribe(good), []);
});
test('rejects bad input before the native call', async () => {
  native.calls.length = 0;
  for (const key of ['model', 'vad', 'pcm'])
    for (const path of ['', 'a.pcm', 'file://', 'file://a/b', 'file:///a%', 'file:///a%00b', 'https://a/b', 'content://a/b', '/a\0b'])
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

const live = {model: '/m.tzf', vad: '/v.onnx', language: 'uk'};
const batch = (offset, ...events) => ({offset, events});
const commit = (...texts) => ({type: 'commit', words: texts.map(word)});
const partial = (open, tail = []) => ({type: 'partial', open: open.map(word), tail: tail.map(word)});
const texts = words => words.map(w => w.text);
const rejects = (promise, reason) => assert.rejects(promise, e => {
  assert.ok(e instanceof TinyASRError, String(e));
  assert.equal(e.reason, reason);
  assert.equal(e.code, reason === 'E_BUSY' ? 'E_BUSY' : 'E_ASR');
  return true;
});

test('gives every failure a reason', async () => {
  const fail = (code, message) => { native.transcribe = async () => { throw Object.assign(Error(message), {code}); }; };
  for (const [code, message, reason] of [['E_BUSY', 'Busy', 'E_BUSY'], ['E_ASR', 'E_MODEL bad file', 'E_MODEL'],
    ['E_ASR', 'E_CANCELLED', 'E_CANCELLED'], ['E_ASR', 'no thread', 'E_UNKNOWN'], ['E_ASR', null, 'E_UNKNOWN']]) {
    fail(code, message);
    await rejects(transcribe(good), reason);
  }
  await rejects(transcribe({...good, pcm: 'a.pcm'}), 'E_ARGUMENT');
  await rejects(transcribe({...good, audio: '/a.wav'}), 'E_ARGUMENT');
  await rejects(transcribe({...good, pcm: undefined}), 'E_ARGUMENT');
  native.unload = async () => { throw Object.assign(Error('Busy'), {code: 'E_BUSY'}); };
  await rejects(release(), 'E_BUSY');
});
test('decodes other formats and reports the progress of its own work only', async () => {
  const seen = [];
  native.transcribe = async (...args) => {
    const [, , , , path, id, decode] = args;
    assert.deepEqual([path, decode], ['/a.m4a', true]);
    emit({id, type: 'progress', progress: 0});
    emit({id: id - 1, type: 'progress', progress: 0.3});
    emit({id, type: 'progress', progress: 1, duration: 9});
    return '[]';
  };
  await transcribe({...live, audio: '/a.m4a', onProgress: (p, duration) => seen.push(p, duration)});
  assert.deepEqual(seen, [0, undefined, 1, 9]);
  assert.equal(listeners.size, 0);
});
test('an abort cancels the named work and always rejects', async () => {
  const controller = new AbortController();
  let id;
  native.calls.length = 0;
  native.transcribe = async (...args) => { id = args[5]; controller.abort(); return '[]'; };  // native was faster
  await rejects(transcribe({...good, signal: controller.signal, onProgress: () => {}}), 'E_CANCELLED');
  assert.deepEqual(native.calls, [['cancel', id]]);
  assert.equal(listeners.size, 0);
  native.transcribe = async () => assert.fail('started after the abort');
  await rejects(transcribe({...good, signal: controller.signal}), 'E_CANCELLED');
  await rejects(startListening({...live, signal: controller.signal}), 'E_CANCELLED');
});
test('loads the model and tells its state', async () => {
  native.load = async (...args) => { native.calls.push(args); return true; };
  native.modelState = () => 'ready';
  native.calls.length = 0;
  assert.equal(await loadModel(live), undefined);
  assert.deepEqual(native.calls[0].slice(1), ['/m.tzf', '/v.onnx']);
  assert.equal(getModelState(), 'ready');
});

// A native session that answers every push with the next reply.
function session(replies, last = [batch(0, commit('.'))]) {
  native.calls.length = 0;
  native.begin = async (...args) => { native.calls.push(['begin', ...args]); return true; };
  native.push = async (id, pcm) => {
    native.calls.push(['push', Buffer.from(pcm, 'base64')]);
    const reply = replies.shift() ?? [];
    if (reply instanceof Error) throw reply;
    return JSON.stringify(reply);
  };
  native.finish = async () => JSON.stringify(last);
}
test('a session tells partial and final words, each final word once', async () => {
  const seen = [];
  session([[batch(0, partial(['a'], ['b']))],
    [batch(0, {type: 'eou', at: 2, p: 0.9}, commit('A', 'b'), partial([])), batch(30, partial(['c']))]]);
  const s = await createSession({...live, onPartial: w => seen.push(['partial', texts(w)]),
    onFinal: w => seen.push(['final', texts(w)]), onPause: p => seen.push(p)});
  await s.push(new Int16Array([1, -1]));
  await s.push(new Float32Array([0.5, -1, 2]));
  const words = await s.finish();
  assert.deepEqual(seen, [['partial', ['a', 'b']], ['final', ['A', 'b']], ['partial', ['c']],
    {at: 2, finished: 0.9}, ['final', ['.']]]);
  assert.deepEqual(texts(words), ['A', 'b', '.']);
  assert.equal(await s.finish(), words);
  const samples = native.calls.filter(c => c[0] === 'push').map(c => [...new Int16Array(new Uint8Array(c[1]).buffer)]);
  assert.deepEqual(samples, [[1, -1], [16384, -32768, 32767]]);
  await rejects(s.push(new Int16Array(1)), 'E_SESSION');
  await s.cancel();  // nothing is left to cancel
  assert.ok(!native.calls.some(c => c[0] === 'cancel'));
});
test('moves the times of a replaced session', async () => {
  session([[batch(28.5, commit('a'), {type: 'eou', at: 1, p: 0.2})]], []);
  const pauses = [];
  const s = await createSession({...live, onPause: p => pauses.push(p)});
  await s.push(new Int16Array(1));
  assert.deepEqual(await s.finish(), [{text: 'a', start: 28.5, end: 29.5}]);
  assert.deepEqual(pauses, [{at: 29.5, finished: 0.2}]);
});
test('a session cuts, orders, copies and limits what is pushed', async () => {
  session([]);
  const s = await createSession(live);
  const samples = new Int16Array(40000).fill(7);
  const first = s.push(samples);
  samples.fill(9);
  await rejects(s.push(new Int16Array(460000)), 'E_OVERFLOW');
  const second = s.push(new Int16Array([5]));
  await Promise.all([first, second]);
  const pushes = native.calls.filter(c => c[0] === 'push').map(c => c[1]);
  assert.deepEqual(pushes.map(b => b.length), [32000, 32000, 16000, 2]);
  assert.ok(pushes.slice(0, 3).every(b => b.every((x, i) => x === (i % 2 ? 0 : 7))));
  await s.push(new Int16Array(0));
  await rejects(s.push([1, 2]), 'E_ARGUMENT');
  await rejects(s.push(new Float32Array([NaN])), 'E_ARGUMENT');
  await s.finish();
});
test('a failed push ends the session with its reason', async () => {
  session([Error('E_CANCELLED')]);
  const s = await createSession(live);
  const pushes = [s.push(new Int16Array(1)), s.push(new Int16Array(1)), s.finish()];
  for (const p of pushes) await rejects(p, 'E_CANCELLED');
  await rejects(s.push(new Int16Array(1)), 'E_CANCELLED');
  assert.equal(native.calls.filter(c => c[0] === 'push').length, 1);
});
test('cancelling a session stops callbacks and waiting pushes', async () => {
  for (const how of ['cancel', 'signal']) {
    const controller = new AbortController();
    session([[batch(0, commit('late'))]]);
    const push = native.push;
    native.push = async (...args) => { await settle(); return push(...args); };
    const s = await createSession({...live, signal: controller.signal, onFinal: () => assert.fail('a late word')});
    const id = native.calls[0][1];
    const waiting = s.push(new Int16Array(1));
    const failed = rejects(waiting, 'E_CANCELLED');
    await Promise.resolve();
    if (how === 'cancel') await s.cancel(); else controller.abort();
    await failed;
    await rejects(s.finish(), 'E_CANCELLED');
    assert.deepEqual(native.calls.filter(c => c[0] === 'cancel'), [['cancel', id]]);
  }
});

function microphone() {
  native.calls.length = 0;
  native.listen = (...args) => {
    native.calls.push(['listen', ...args]);
    return new Promise((resolve, reject) => Object.assign(native, {end: resolve, fail: reject, id: args[0]}));
  };
  native.stopListening = async id => {
    native.end(JSON.stringify({reason: 'stopped', batches: [batch(0, commit('c'), partial([]))]}));
    return native.calls.push(['stop', id]) > 0;
  };
}
test('listens until stopped', async () => {
  microphone();
  const seen = [];
  const starting = startListening({...live, onPartial: w => seen.push(texts(w)), onFinal: w => seen.push(...texts(w))});
  await settle();
  emit({id: native.id, type: 'started'});
  const recorder = await starting;
  emit({id: native.id, type: 'words', batches: JSON.stringify([batch(0, commit('a'), partial(['b']))])});
  emit({id: native.id + 1, type: 'words', batches: JSON.stringify([batch(0, commit('other'))])});
  const {words, reason} = await recorder.stop();
  assert.deepEqual([texts(words), reason], [['a', 'c'], 'stopped']);
  assert.deepEqual(seen, ['a', ['b'], 'c', []]);
  assert.equal(await recorder.done, await recorder.stop());
  assert.equal(listeners.size, 0);
});
test('tells why a recording ended or could not start', async () => {
  microphone();
  let starting = startListening(live);
  await settle();
  emit({id: native.id, type: 'started'});
  native.end(JSON.stringify({reason: 'interrupted', batches: []}));
  assert.equal((await (await starting).done).reason, 'interrupted');
  starting = startListening(live);
  await settle();
  native.fail(Error('E_MICROPHONE'));
  await rejects(starting, 'E_MICROPHONE');
  native.allowed = false;
  await rejects(startListening(live), 'E_PERMISSION');
  native.allowed = true;
  assert.equal(listeners.size, 0);
});
test('a cancelled recording is silent and rejects', async () => {
  microphone();
  const starting = startListening({...live, onFinal: () => assert.fail('a late word')});
  await settle();
  emit({id: native.id, type: 'started'});
  const recorder = await starting;
  const cancelled = recorder.cancel();
  emit({id: native.id, type: 'words', batches: JSON.stringify([batch(0, commit('late'))])});
  native.fail(Error('E_CANCELLED'));
  await cancelled;
  await rejects(recorder.done, 'E_CANCELLED');
});
test('an error in a callback does not end the recognition', async t => {
  session([[batch(0, commit('a'))]]);
  const later = t.mock.method(globalThis, 'setTimeout', () => {});
  const s = await createSession({...live, onFinal: () => { throw Error('of the app'); }});
  await s.push(new Int16Array(1));
  assert.throws(later.mock.calls[0].arguments[0], /of the app/);  // thrown where the app sees it
  assert.deepEqual(texts(await s.finish()), ['a', '.']);
});
