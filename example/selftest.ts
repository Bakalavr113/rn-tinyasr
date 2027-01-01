import {File, Paths} from 'expo-file-system';
import {Platform} from 'react-native';
import {
  createSession, deleteModel, detectLanguage, downloadExtra, downloadModel, getDownloadedExtra, getDownloadedModel,
  findWords, getModelState, loadModel, release, toSrt, toText, toVtt, transcribe, wordAt, TinyASRError,
  type ErrorReason, type ModelFiles, type Word,
} from 'rn-tinyasr';

type Options = ModelFiles & {detector: string; paragraphs: string; pcm: string; samples: Int16Array; language: string};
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

/** downloadModel() and downloadExtra() with the real server: about 75 MB. Deletes the downloaded Ukrainian model. */
export async function downloadtest({pcm, detector: _, paragraphs: __, ...options}: Options) {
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
  await test('extras', async () => {
    const detector = await downloadExtra('detector'), paragraphs = await downloadExtra('paragraphs');
    check((await detectLanguage({...detector, pcm}))?.language === language, 'another language');
    check(text(await transcribe({...options, ...paragraphs, pcm})) === expected, 'other words');
    check((await getDownloadedExtra('detector'))?.detector === detector.detector, 'not kept');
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
export async function selftest({pcm, samples, detector, paragraphs, ...options}: Options) {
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
  await test('language', async () => {
    const found = await detectLanguage({detector, vad: files.vad, pcm});
    check(found?.language === language && found.probability > 0.75, `found ${found?.language} ${found?.probability}`);
    const wav = new File(Paths.cache, 'selftest.wav');
    wav.create({overwrite: true});
    await wav.write(stereoWav(samples));
    const other = await detectLanguage({detector, vad: files.vad, audio: wav.uri, languages: ['en', language]});
    wav.delete();
    check(other?.language === language, 'another language from a WAV file');
    await fails('E_MODEL', detectLanguage({detector: pcm, vad: files.vad, pcm}));
    await fails('E_PCM', detectLanguage({detector, vad: files.vad, audio: files.model}));
  });
  await test('automatic language', async () => {
    const auto = {...files, language: 'auto', detector};
    const told: Word[] = [];
    let found = '';
    const onLanguage = (l: {language: string}) => { found += l.language; };
    const words = await transcribe({...auto, pcm, onLanguage, onWords: w => told.push(...w)});
    check(found === language && toText(words) === toText(told), `language ${found}, ${told.length} of ${words.length} words told`);
    check(text(words) === expected, 'other words');
    found = '';
    const session = await createSession({...auto, onLanguage, lowPower: true});
    for (let i = 0; i < samples.length; i += 1600) await session.push(samples.subarray(i, i + 1600));
    const spoken = await session.finish();
    check(found === language && spoken.length > 0, `language ${found} in a session, ${spoken.length} words`);
    const word = spoken[1]!;
    check(wordAt(spoken, word.start) === 1 && findWords(spoken, word.text)[0]?.start === word.start, 'a word is not found');
    await fails('E_MODEL', transcribe({...auto, detector: pcm, pcm}));
    await fails('E_SESSION', transcribe({...auto, languages: ['de'], pcm}));
  });
  await test('paragraphs and subtitles', async () => {
    // Long enough for a paragraph: the recording eight times.
    const long = new Int16Array(samples.length * 8);
    for (let i = 0; i < 8; i++) long.set(samples, i * samples.length);
    const file = new File(Paths.cache, 'selftest.pcm');
    file.create({overwrite: true});
    await file.write(new Uint8Array(long.buffer));
    const isWord = (w: Word) => w.text.trim() !== '';
    const plain = await transcribe({...options, pcm: file.uri});
    const broken = await transcribe({...options, paragraphs, pcm: file.uri});
    file.delete();
    check(plain.every(isWord) && !broken.every(isWord), 'no line break, or one without asking');
    check(text(broken.filter(isWord)) === text(plain), 'other words with paragraphs');
    const final: Word[] = [];
    const session = await createSession({...options, paragraphs, onFinal: w => final.push(...w)});
    for (let i = 0; i < long.length; i += 16000) await session.push(long.subarray(i, i + 16000));
    const words = await session.finish();
    check(final.every(isWord) && text(words.filter(isWord)) === text(final), 'other words in a session');
    check(!words.every(isWord), 'no line break in a session');
    check(/^1\n00:00:0\d,\d{3} --> 00:00:\d\d,\d{3}\n\S/.test(toSrt(broken)) && toVtt(broken).startsWith('WEBVTT\n\n00:'),
      'no subtitles');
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
