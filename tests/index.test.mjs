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
  react: module(`const none = () => {};
    export const useState = none, useRef = none, useEffect = none, useSyncExternalStore = none;`),
  './microphone': module('export const mayRecord = async () => globalThis.tinyasrNative.allowed'),
};
// Metro finds these files without an extension; Node does not.
register(module(`
  const stubs = ${JSON.stringify(stubs)};
  export const resolve = (name, context, next) => stubs[name]
    ? {url: stubs[name], shortCircuit: true} : next(['./errors', './catalog', './subtitles', './words', './speech', './useSpeechRecognition'].includes(name) ? name + '.ts' : name, context);`));
const {transcribe, release, loadModel, getModelState, createSession, startListening, TinyASRError,
  downloadModel, getDownloadedModel, deleteModel, getSupportedLanguages, detectLanguage, downloadExtra, getDownloadedExtra} = await import('../src/index.ts');
const {Speech} = await import('../src/speech.ts');
const {archives, languages, revision} = await import('../src/catalog.ts');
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
  assert.deepEqual(native.calls.map(c => [...c.slice(0, 7), ...c.slice(8)]),
    [['/m.tzf', '/v.onnx', 'uk', '', '', '', '/a.pcm', false, false]]);
});
test('takes file URIs, and content URIs for audio', async () => {
  native.calls.length = 0;
  native.reply = '[]';
  await transcribe({...good, model: 'file:///my%20m.tzf', vad: 'file://localhost/v.onnx', pcm: 'file:/%D0%B0.pcm'});
  await transcribe({...good, pcm: undefined, audio: 'content://media/audio/a%20b'});
  await transcribe({...good, pcm: '/100%.pcm'});
  assert.deepEqual(native.calls.map(c => [c[0], c[1], c[6]]), [['/my m.tzf', '/v.onnx', '/а.pcm'],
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
    const [, , , , , , path, id, decode] = args;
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
  native.transcribe = async (...args) => { id = args[7]; controller.abort(); return '[]'; };  // native was faster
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

// A native store that finishes, fails or tells progress when the test says so.
function store() {
  native.calls.length = 0;
  const jobs = {};
  native.download = (id, url, file, sha256, size) => {
    native.calls.push(['download', url, file, sha256, size]);
    return new Promise((resolve, reject) => {
      jobs[file.split('-')[0].split('.')[0]] = {id, resolve: () => resolve('/store/' + file), reject};
    });
  };
  return jobs;
}
const asked = name => native.calls.filter(c => c[0] === name);
test('downloads a model and the VAD and tells the progress of both as one', async () => {
  const jobs = store();
  const {size} = archives['en-ru-uk.tzf'], vad = archives['silero_vad.onnx'].size;
  const seen = [];
  const work = downloadModel('uk', (share, total) => seen.push([share, total]));
  await settle();
  const from = `https://raw.githubusercontent.com/dkaraush/tinyasr/${revision}/models`;
  const sha = archives['en-ru-uk.tzf'].sha256;
  assert.deepEqual(asked('download')[0], ['download', from + '/en-ru-uk.tzf.gz', `en-ru-uk-${sha.slice(0, 12)}.tzf`, sha, size]);
  assert.equal(asked('download')[1][1], from + '/silero_vad.onnx.gz');
  emit({id: jobs.en.id, type: 'progress', progress: 0.5});
  emit({id: jobs.silero_vad.id, type: 'progress', progress: 1});
  emit({id: 1, type: 'progress', progress: 0.9});
  emit({id: jobs.en.id, type: 'progress', progress: 1});
  jobs.silero_vad.resolve();
  await settle();
  assert.ok(seen.every(([share, total], i) => total === size + vad && share < 1 && share > (seen[i - 1]?.[0] ?? -1)));
  assert.ok(Math.abs(seen[0][0] - size / 2 / (size + vad)) < 1e-9);
  assert.ok(seen.at(-1)[0] > 0.98);
  jobs.en.resolve();
  assert.deepEqual(await work, {model: `/store/en-ru-uk-${sha.slice(0, 12)}.tzf`,
    vad: `/store/silero_vad-${archives['silero_vad.onnx'].sha256.slice(0, 12)}.onnx`});
  assert.deepEqual(seen.at(-1), [1, size + vad]);  // only once both files are ready
  assert.equal(listeners.size, 0);
});
test('downloads from another server with the same hashes', async () => {
  const jobs = store();
  const work = downloadModel('fr', undefined, {baseUrl: 'https://cdn.example/asr/'});
  await settle();
  assert.deepEqual(asked('download').map(c => c[1]), ['https://cdn.example/asr/fr-de.tzf.gz', 'https://cdn.example/asr/silero_vad.onnx.gz']);
  assert.equal(asked('download')[0][3], archives['fr-de.tzf'].sha256);
  for (const job of Object.values(jobs)) job.resolve();
  await work;
  for (const baseUrl of ['', '/models', 'file:///models', 'https://', 'https://a b', 'https://a:80a/x', 'https://a/моделі', 5])
    await rejects(downloadModel('fr', undefined, {baseUrl}), 'E_ARGUMENT');
  assert.equal(asked('download').length, 2);
});
test('a failed file ends the download of the other one, and the first reason counts', async () => {
  const jobs = store();
  native.cancel = async id => { native.calls.push(['cancel', id]); if (id === jobs.en.id) jobs.en.reject(Error('E_CANCELLED')); return true; };
  const work = downloadModel('uk', () => {});
  await settle();
  jobs.silero_vad.reject(Error('E_NETWORK HTTP 404'));
  await rejects(work, 'E_NETWORK');
  assert.deepEqual(asked('cancel'), [['cancel', jobs.en.id]]);
  assert.equal(listeners.size, 0);
  for (const reason of ['E_CHECKSUM', 'E_STORAGE']) {
    const next = downloadModel('uk');
    await settle();
    jobs.silero_vad.reject(Error(reason + ' why'));
    await rejects(next, reason);
  }
});
test('an abort cancels both files and ends the callbacks', async () => {
  const jobs = store();
  native.cancel = async id => {
    native.calls.push(['cancel', id]);
    for (const job of Object.values(jobs)) if (job.id === id) job.reject(Error('E_CANCELLED'));
    return true;
  };
  const controller = new AbortController();
  const work = downloadModel('uk', () => assert.fail('late progress'), {signal: controller.signal});
  const failed = rejects(work, 'E_CANCELLED');
  await settle();
  controller.abort();
  emit({id: jobs.en.id, type: 'progress', progress: 0.5});
  await failed;
  assert.deepEqual(new Set(asked('cancel').map(c => c[1])), new Set([jobs.en.id, jobs.silero_vad.id]));
  await rejects(downloadModel('uk', undefined, {signal: controller.signal}), 'E_CANCELLED');
  assert.equal(asked('download').length, 2);
});
test('finds and deletes a downloaded model, and keeps the VAD', async () => {
  const there = new Set();
  native.calls.length = 0;
  native.downloaded = async file => there.has(file.split('-')[0]) ? '/store/' + file : '';
  native.deleteDownloaded = async file => { native.calls.push(['delete', file]); return true; };
  assert.equal(await getDownloadedModel('uk'), null);
  there.add('en');
  assert.equal(await getDownloadedModel('uk'), null);
  there.add('silero_vad');
  const files = await getDownloadedModel('uk');
  assert.match(files.model, /^\/store\/en-ru-uk-[0-9a-f]{12}\.tzf$/);
  assert.match(files.vad, /^\/store\/silero_vad-[0-9a-f]{12}\.onnx$/);
  assert.equal(await deleteModel('uk'), undefined);
  assert.deepEqual(asked('delete').map(c => c[1]), [files.model.slice(7)]);
  native.deleteDownloaded = async () => { throw Object.assign(Error('Busy'), {code: 'E_BUSY'}); };
  await rejects(deleteModel('uk'), 'E_BUSY');
  native.deleteDownloaded = async () => { throw Error('E_BUSY The model is being downloaded'); };
  await rejects(deleteModel('uk'), 'E_BUSY');
});
test('names the closest languages for one it does not know', async () => {
  native.calls.length = 0;
  for (const [code, close] of [['uk-UA', 'uk'], ['UK', 'uk'], ['no', 'no-Bokmål, no-Nynorsk'],
    ['uz', 'uz-Latn, uz-Latin-Russian, uz-Cyrl'], ['ua', 'uk, ur, uz-Latn, uz-Latin-Russian, uz-Cyrl']])
    for (const call of [downloadModel, getDownloadedModel, deleteModel])
      await assert.rejects(call(code), e => {
        assert.equal(e.reason, 'E_ARGUMENT');
        assert.deepEqual(e.message.split('Closest: ')[1].split(', ').sort(), close.split(', ').sort());
        return true;
      });
  for (const code of ['', undefined, 5, 'toString', '__proto__', 'silero-vad', 'tinylid'])
    await rejects(downloadModel(code), 'E_ARGUMENT');
  assert.deepEqual(native.calls, []);
});
test('lists the languages, each with a model', () => {
  const all = getSupportedLanguages();
  assert.ok(all.length > 70 && ['uk', 'en', 'uz-Cyrl', 'no-Bokmål'].every(code => all.includes(code)));
  assert.deepEqual(all, [...all].sort());
  for (const code of all) assert.ok(archives[languages[code]], code);
  all.length = 0;
  assert.ok(getSupportedLanguages().length > 70);
});

const spoken = (text, start, end, join) => ({text, start, end, ...(join ? {join} : {})});
const newLine = (text, at) => spoken(text, at, at, true);
test('passes the paragraph file on and keeps the line breaks as words', async () => {
  native.calls.length = 0;
  const transcribeBefore = native.transcribe;
  native.transcribe = async (...args) => { native.calls.push(args); return native.reply; };
  const words = [spoken('Так.', 0, 1), newLine('\n\n', 1), spoken('Ні.', 2, 3, true)];
  native.reply = JSON.stringify([[{type: 'commit', words}]]);
  assert.deepEqual(await transcribe({...good, paragraphs: 'file:///my%20p.tpar'}), words);
  assert.equal(native.calls[0][4], '/my p.tpar');
  for (const paragraphs of ['p.tpar', '', 'content://a/b'])
    for (const work of [transcribe({...good, paragraphs}), createSession({...live, paragraphs}), startListening({...live, paragraphs})])
      await rejects(work, 'E_ARGUMENT');
  assert.equal(native.calls.length, 1);
  native.transcribe = transcribeBefore;
});
test('a session puts the line breaks into its result only', async () => {
  const final = [];
  const replace = (...words) => ({type: 'replace', words});
  const said = (text, at) => ({type: 'commit', words: [spoken(text, at, at + 1)]});
  native.begin = async (...args) => { native.calls.push(args); return true; };
  native.calls.length = 0;
  const session = await createSession({...live, paragraphs: '/p.tpar', onFinal: words => final.push(...words)});
  assert.deepEqual(native.calls[0].slice(1), ['/m.tzf', '/v.onnx', 'uk', '', '/p.tpar', '', false]);
  // After half a minute of silence the engine begins again: each replace is about its own words.
  const replies = [
    [batch(0, said('a', 0))],
    [batch(0, said('b', 2), replace(spoken('a', 0, 1), newLine('\n', 1), spoken('b', 2, 3, true))), batch(40, said('c', 0))],
  ];
  native.push = async () => JSON.stringify(replies.shift());
  native.finish = async () => JSON.stringify([batch(40, said('d', 2), replace(spoken('c', 0, 1), newLine('\n\n', 1), spoken('d', 2, 3, true)))]);
  await session.push(new Int16Array(1));
  await session.push(new Int16Array(1));
  const words = await session.finish();
  assert.deepEqual(texts(words), ['a', '\n', 'b', 'c', '\n\n', 'd']);
  assert.deepEqual(words.map(w => w.start), [0, 1, 2, 40, 41, 42]);
  assert.deepEqual(texts(final), ['a', 'b', 'c', 'd']);
});

test('detects one of the languages', async () => {
  const calls = [];
  native.detect = async (...args) => { calls.push(args); return '{"language":"uk","probability":0.93}'; };
  const files = {detector: 'file:///d%20d.bin', vad: '/v.onnx'};
  assert.deepEqual(await detectLanguage({...files, audio: 'content://a/b', languages: ['uk', 'no-Bokmål']}),
    {language: 'uk', probability: 0.93});
  await detectLanguage({...files, pcm: '/a.pcm'});
  assert.deepEqual(calls.map(c => c.slice(1)), [['/d d.bin', '/v.onnx', 'uk,no-Bokmål', 'content://a/b', true],
    ['/d d.bin', '/v.onnx', Object.keys(languages).join(','), '/a.pcm', false]]);
  native.detect = async () => 'null';
  assert.equal(await detectLanguage({...files, pcm: '/a.pcm'}), null);
  native.detect = async () => { throw Error('not called'); };
  for (const wrong of [{languages: []}, {languages: 'uk'}, {languages: ['uk,en']}, {languages: [1]}, {languages: ['uk', 'xyz']}, {detector: 'd'}, {vad: undefined},
    {pcm: undefined}, {audio: '/a.wav'}])
    await rejects(detectLanguage({...files, pcm: '/a.pcm', ...wrong}), 'E_ARGUMENT');
  await rejects(detectLanguage({...files, pcm: '/a.pcm', signal: AbortSignal.abort()}), 'E_CANCELLED');
});
test('downloads and finds what detection and paragraphs need', async () => {
  const wanted = [];
  native.download = async (id, url, file, sha256) => { wanted.push([url.split('/').pop(), sha256]); return '/kept/' + file; };
  native.downloaded = async file => (file.startsWith('tinypar') ? '' : '/kept/' + file);
  const name = archive => '/kept/' + archive.replace('.', `-${archives[archive].sha256.slice(0, 12)}.`);
  const seen = [];
  assert.deepEqual(await downloadExtra('detector', (share, total) => seen.push(share, total)),
    {detector: name('tinylid.bin'), vad: name('silero_vad.onnx')});
  assert.deepEqual(seen, [1, archives['tinylid.bin'].size + archives['silero_vad.onnx'].size]);
  assert.deepEqual(await downloadExtra('paragraphs'), {paragraphs: name('tinypar.tpar')});
  assert.deepEqual(wanted, ['tinylid.bin', 'silero_vad.onnx', 'tinypar.tpar'].map(a => [a + '.gz', archives[a].sha256]));
  assert.deepEqual(await getDownloadedExtra('detector'), {detector: name('tinylid.bin'), vad: name('silero_vad.onnx')});
  assert.equal(await getDownloadedExtra('paragraphs'), null);
  for (const bad of ['uk', 'toString', undefined]) {
    await rejects(downloadExtra(bad), 'E_ARGUMENT');
    await rejects(getDownloadedExtra(bad), 'E_ARGUMENT');
  }
});

const heard = language => ({type: 'language', language, probability: 0.9});
test('tells the words of a file as they come, each once', async () => {
  const pieces = [[commit('a')], [commit('b', 'c')], [commit('d')]];
  const before = native.transcribe;
  for (const late of [false, true]) {
    const seen = [];
    let stream;
    native.transcribe = async (...args) => {
      stream = args[9];
      const id = args[7];
      emit({id, type: 'words', batches: JSON.stringify(pieces.slice(0, 1))});
      emit({id: id + 1, type: 'words', batches: JSON.stringify([[commit('other')]])});
      if (!late) emit({id, type: 'words', batches: JSON.stringify(pieces.slice(1))});
      return JSON.stringify(pieces);
    };
    const words = await transcribe({...good, onWords: w => seen.push(texts(w))});
    assert.deepEqual(seen, [['a'], ['b', 'c', 'd']]);  // the end tells what no event did
    assert.deepEqual(texts(words), ['a', 'b', 'c', 'd']);
    assert.equal(stream, true);
  }
  const controller = new AbortController();
  native.transcribe = async (...args) => {
    controller.abort();
    emit({id: args[7], type: 'words', batches: JSON.stringify(pieces)});
    return JSON.stringify(pieces);
  };
  await rejects(transcribe({...good, signal: controller.signal, onWords: () => assert.fail('a late word')}), 'E_CANCELLED');
  native.transcribe = before;
  assert.equal(listeners.size, 0);
});
test('finds the language itself when asked to', async () => {
  const before = native.transcribe, seen = [], calls = [];
  const auto = {language: 'auto', detector: 'file:///d%20d.bin', onLanguage: l => seen.push(l)};
  native.transcribe = async (...args) => {
    calls.push([args[2], args[5]]);
    emit({id: args[7], type: 'words', batches: JSON.stringify([[heard('uk')]])});
    return JSON.stringify([[heard('uk')], [commit('a')]]);
  };
  assert.deepEqual(texts(await transcribe({...good, ...auto})), ['a']);
  await transcribe({...good, ...auto, languages: ['uk', 'en'], onLanguage: undefined});
  await transcribe({...good, detector: '/d.bin'});  // a known language needs no detector
  assert.deepEqual(calls, [['', '/d d.bin'], ['uk,en', '/d d.bin'], ['uk', '']]);
  assert.deepEqual(seen, [{language: 'uk', probability: 0.9}]);
  session([[batch(0, heard('en'), partial(['b']))]]);
  native.begin = async (...args) => { native.calls.push(args); return true; };
  const s = await createSession({...live, ...auto, lowPower: true});
  assert.deepEqual(native.calls[0].slice(3), ['', '', '', '/d d.bin', true]);
  await s.push(new Int16Array(1));
  await s.finish();
  assert.deepEqual(seen[1], {language: 'en', probability: 0.9});
  native.transcribe = async () => assert.fail('not called');
  for (const wrong of [{detector: undefined}, {detector: 'd'}, {languages: []}, {languages: ['xyz']}])
    for (const work of [transcribe({...good, ...auto, ...wrong}), createSession({...live, ...auto, ...wrong}), startListening({...live, ...auto, ...wrong})])
      await rejects(work, 'E_ARGUMENT');
  native.transcribe = before;
});
test('passes auto stop and low power on', async () => {
  for (const [options, expected] of [[{}, [false, false]], [{autoStop: true}, [false, true]], [{lowPower: true}, [true, false]]]) {
    microphone();
    const starting = startListening({...live, ...options});
    await settle();
    assert.deepEqual(native.calls[0].slice(2), ['/m.tzf', '/v.onnx', 'uk', '', '', '', ...expected]);
    emit({id: native.id, type: 'started'});
    native.end(JSON.stringify({reason: 'silence', batches: [batch(0, commit('a'))]}));
    assert.equal((await (await starting).done).reason, 'silence');
  }
});

/** The states of a Speech from now on. */
function watch(speech) {
  const seen = [];
  speech.subscribe(() => { const {status, text, draft} = speech.read(); seen.push([status, text, draft]); });
  return seen;
}
test('the state of a recording for a screen', async () => {
  microphone();
  const speech = new Speech(startListening), seen = watch(speech), final = [];
  assert.deepEqual(speech.read(), {status: 'idle', words: [], text: '', draft: ''});
  const options = {...live, onFinal: w => final.push(...texts(w))};
  const ended = speech.start(options);
  speech.start(options);  // a second press
  await settle();
  emit({id: native.id, type: 'started'});
  await settle();
  emit({id: native.id, type: 'words', batches: JSON.stringify([batch(0, heard('uk'), commit('a'), partial(['b']))])});
  const before = speech.read();
  assert.equal(speech.read(), before);  // React asks often: the same object until something changes
  speech.stop();
  assert.equal(speech.read().status, 'finishing');
  await ended;
  assert.deepEqual(seen, [['starting', '', ''], ['listening', '', ''], ['listening', '', ''], ['listening', 'a', ''], ['listening', 'a', 'b'],
    ['finishing', 'a', 'b'], ['finishing', 'a c', 'b'], ['finishing', 'a c', ''], ['idle', 'a c', '']]);
  const {words, reason, language} = speech.read();
  assert.deepEqual([texts(words), reason, language], [['a', 'c'], 'stopped', {language: 'uk', probability: 0.9}]);
  assert.deepEqual(final, ['a', 'c']);
  assert.equal(native.calls.filter(c => c[0] === 'listen').length, 1);
  await speech.stop();  // nothing runs
});
test('a screen learns of failures, and a cancel is none', async () => {
  const speech = new Speech(startListening);
  await speech.start(null);
  assert.equal(speech.read().error.reason, 'E_ARGUMENT');
  native.allowed = false;
  await speech.start(live);
  assert.deepEqual([speech.read().status, speech.read().error.reason], ['idle', 'E_PERMISSION']);
  native.allowed = true;
  // Before the microphone is on, stop() is a cancel.
  for (const how of ['stop', 'cancel']) for (const started of [false, true]) {
    if (how === 'stop' && started) continue;
    microphone();
    const ended = speech.start(live);
    assert.equal(speech.read().error, undefined);
    await settle();
    if (started) {
      emit({id: native.id, type: 'started'});
      await settle();
      emit({id: native.id, type: 'words', batches: JSON.stringify([batch(0, commit('a'))])});
    }
    speech[how]();
    native.fail(Error('E_CANCELLED'));
    await ended;
    assert.deepEqual(speech.read(), {status: 'idle', words: [], text: '', draft: ''});
    assert.ok(native.calls.some(c => c[0] === 'cancel'));
  }
  microphone();
  const ended = speech.start(live);
  await settle();
  emit({id: native.id, type: 'started'});
  await settle();
  emit({id: native.id, type: 'words', batches: JSON.stringify([batch(0, commit('a'))])});
  native.fail(Error('E_SESSION'));
  await ended;
  assert.deepEqual([speech.read().error.reason, speech.read().text], ['E_SESSION', 'a']);  // the words stay
});
