import {File, Paths} from 'expo-file-system';
import {Platform} from 'react-native';
import {
  createSession, deleteModel, downloadModel, getDownloadedModel, getModelState, loadModel, release, transcribe, TinyASRError,
  type ErrorReason, type ModelFiles, type Word,
} from 'rn-tinyasr';

type Options = ModelFiles & {pcm: string; samples: Int16Array; language: string};
const text = (words: Word[]) => words.map(w => w.text).join(' ');
const check = (ok: boolean, what: string) => { if (!ok) throw Error(what); };
async function fails(reason: ErrorReason, work: Promise<unknown>) {
  const got = await work.then(() => 'nothing', e => (e instanceof TinyASRError ? e.reason : String(e)));
  check(got === reason, `expected ${reason}, got ${got}`);
}
/** Speech in the right channel only, at 48 kHz. */
function stereoWav(samples: Int16Array) {
  const pcm = new Int16Array(22 + samples.length * 6);
  const head = new DataView(pcm.buffer);
  const word = (at: number, name: string) => { for (let i = 0; i < 4; i++) head.setUint8(at + i, name.charCodeAt(i)); };
  const size = samples.length * 12;
  word(0, 'RIFF'); head.setUint32(4, 36 + size, true); word(8, 'WAVE'); word(12, 'fmt ');
  head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 2, true);
  head.setUint32(24, 48000, true); head.setUint32(28, 192000, true); head.setUint16(32, 4, true);
  head.setUint16(34, 16, true); word(36, 'data'); head.setUint32(40, size, true);
  samples.forEach((x, i) => { for (let k = 0; k < 3; k++) pcm[22 + i * 6 + k * 2 + 1] = x; });
  return new Uint8Array(pcm.buffer);
}

function tests() {
  const passed: string[] = [];
  const test = async (name: string, work: () => Promise<void>) => {
    try { await work(); } catch (e) { throw Error(`${name}: ${(e as Error).message}`); }
    passed.push(name);
  };
  return {passed, test};
}

/** downloadModel() with the real server: about 70 MB. Deletes the downloaded Ukrainian model. */
export async function downloadtest({pcm, ...options}: Options) {
  const {language} = options;
  const {passed, test} = tests();
  const expected = text(await transcribe({...options, pcm}));
  await release();
  await deleteModel(language);
  await test('cancel', async () => {
    const controller = new AbortController();
    const work = downloadModel(language, share => { if (share > 0.1) controller.abort(); }, {signal: controller.signal});
    await fails('E_CANCELLED', work);
    check(await getDownloadedModel(language) === null, 'a cancelled file was kept');
  });
  await test('download while recognizing', async () => {
    const seen: number[] = [];
    let bytes = 0, ready = false, recognized = 0;
    const work = downloadModel(language, (share, total) => { seen.push(share); bytes = total; });
    const ended = work.then(() => { ready = true; }, () => { ready = true; });
    while (!ready) { check(text(await transcribe({...options, pcm})) === expected, 'other words meanwhile'); recognized++; }
    await ended;
    const files = await work;
    check(recognized > 1 && bytes > 30e6, `recognized ${recognized} times, ${bytes} bytes`);
    check(seen.at(-1) === 1 && seen.every((p, i) => p > (seen[i - 1] ?? -1)), 'progress ' + seen);
    check(text(await transcribe({...files, language, pcm})) === expected, 'other words with the downloaded model');
  });
  await test('kept file', async () => {
    const start = performance.now();
    const again = await downloadModel(language, undefined, {baseUrl: 'https://nobody.invalid'});
    const found = await getDownloadedModel(language);
    check(found?.model === again.model && found.vad === again.vad && performance.now() - start < 1000, 'not reused');
  });
  await test('failures', async () => {
    await fails('E_NETWORK', downloadModel('fr', undefined, {baseUrl: 'https://nobody.invalid'}));
    await fails('E_NETWORK', downloadModel('fr', undefined, {baseUrl: 'https://raw.githubusercontent.com/dkaraush/none'}));
    await fails('E_ARGUMENT', downloadModel('xx'));
  });
  await test('delete', async () => {
    const session = await createSession(options);
    await fails('E_BUSY', deleteModel(language));
    await session.cancel();
    await deleteModel(language);
    check(await getDownloadedModel(language) === null, 'still there');
  });
  return passed;
}

/** The public API with the real engine, inside a real app. Returns the names of what passed; throws at a failure. */
export async function selftest({pcm, samples, ...options}: Options) {
  const {language, ...files} = options;
  const {passed, test} = tests();
  const expected = text(await transcribe({...options, pcm}));
  check(expected.length > 0, 'no words');

  await test('model state', async () => {
    check(getModelState() === 'ready', 'not ready');
    await release();
    check(getModelState() === 'unloaded', 'not unloaded');
    const loading = loadModel(files);
    await fails('E_BUSY', release());
    await loading;
    check(getModelState() === 'ready', 'not ready again');
  });
  await test('stereo WAV with progress', async () => {
    const wav = new File(Paths.cache, 'selftest.wav');
    if (wav.exists) wav.delete();
    wav.create();
    await wav.write(stereoWav(samples));
    const seen: number[] = [];
    let seconds = 0;
    const words = await transcribe({...options, audio: wav.uri,
      onProgress: (share, duration) => { seen.push(share); seconds = duration; }});
    if (Platform.OS === 'android') {
      const shared = await transcribe({...options, audio: wav.contentUri});
      check(wav.contentUri.startsWith('content://') && text(shared) === text(words), 'other words from a content URI');
      await fails('E_PCM', transcribe({...options, audio: wav.contentUri + '.missing'}));
      await fails('E_PCM', transcribe({...options, audio: 'content://nobody.example/1'}));
    }
    wav.delete();
    check(text(words).toLowerCase() === expected.toLowerCase(), 'other words');
    check(seen[0] === 0 && seen.at(-1) === 1 && seen.every((p, i) => p >= (seen[i - 1] ?? 0)), 'progress ' + seen);
    check(Math.abs(seconds - samples.length / 16000) < 0.05, 'duration ' + seconds);
  });
  await test('terms', async () => {
    const words = await transcribe({...options, pcm, terms: ['Ковальчук', 'Крижопіль']});
    check(words.length > 0 && !/Ковальчук|Крижопіль/i.test(text(words)), 'other words');
    const session = await createSession({...options, terms: ['Ковальчук']});
    await session.push(samples);
    check((await session.finish()).length > 0, 'no words');
  });
  await test('abort at any moment', async () => {
    for (let i = 0; i < 30; i++) {
      const controller = new AbortController();
      if (i % 10 === 0) await release();
      const work = transcribe({...options, pcm, signal: controller.signal});
      setTimeout(() => controller.abort(), i * 5);
      const got = await work.then(text, e => (e as TinyASRError).reason);
      check(got === 'E_CANCELLED' || got === expected, 'got ' + got);
      check(text(await transcribe({...options, pcm})) === expected, 'other words afterwards');
    }
  });
  await test('failures', async () => {
    await fails('E_PCM', transcribe({...options, pcm: '/missing.pcm'}));
    await fails('E_PCM', transcribe({...options, audio: files.model}));
    await fails('E_MODEL', transcribe({...options, model: pcm, pcm}));
    await fails('E_SESSION', transcribe({...options, language: 'de', pcm}));
    await fails('E_ARGUMENT', transcribe({...options, pcm: 'relative.pcm'}));
  });
  await test('session', async () => {
    const final: Word[] = [];
    let partials = 0;
    const session = await createSession({...options, onFinal: w => final.push(...w), onPartial: () => { partials++; }});
    await fails('E_BUSY', transcribe({...options, pcm}));
    await fails('E_BUSY', release());
    for (let i = 0; i < samples.length; i += 1600) await session.push(samples.subarray(i, i + 1600));
    const words = await session.finish();
    check(text(words) === text(final) && words.length > 0, 'final words differ or repeat');
    check(partials > 2, 'no partial words');
    check(words.every((w, i) => w.end >= w.start && w.start >= (words[i - 1]?.start ?? 0)), 'times go back');
    await fails('E_SESSION', session.push(samples));
  });
  await test('cancelled session', async () => {
    const session = await createSession(options);
    const push = session.push(samples);
    const failed = fails('E_CANCELLED', push);
    await session.cancel();
    await failed;
    check(text(await transcribe({...options, pcm})) === expected, 'other words afterwards');
  });
  return passed;
}
