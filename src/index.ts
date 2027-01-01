import Native from './NativeTinyASR';
import {TinyASRError, typed} from './errors';
import {mayRecord} from './microphone';
import {archives, languages, revision} from './catalog';

export {TinyASRError, type ErrorReason} from './errors';

/** Times are seconds from the start of the audio. `join`: no space before this word. */
export type Word = {text: string; start: number; end: number; join?: boolean};
export type Request = {model: string; vad: string; language: string; pcm: string};

/** Any AbortSignal, as React Native and browsers have it. */
export type Signal = {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void): void;
  removeEventListener(type: 'abort', listener: () => void): void;
};
/** Absolute paths or `file://` URIs of the files on the device. */
export type ModelFiles = {model: string; vad: string};
export type Terms = {
  /** Names and rare words to expect, about 30 at most. They become likelier, not certain, and take more time. */
  terms?: readonly string[];
};
export type TranscribeOptions = ModelFiles & Terms & {
  language: string;
  /** The recognized share, 0 to 1, in steps of a hundredth, and the length of the audio in seconds (0: unknown). */
  onProgress?: (progress: number, duration: number) => void;
  signal?: Signal;
} & (
  | {/** Headerless PCM16LE, mono, 16 kHz. */ pcm: string; audio?: undefined}
  | {/** WAV, M4A or MP3. On Android also a `content://` URI of a regular file. */ audio: string; pcm?: undefined}
);
export type LiveOptions = ModelFiles & Terms & {
  language: string;
  /** All words that are not final yet. Each call replaces the last one. */
  onPartial?: (words: Word[]) => void;
  /** Words that have just become final. Every word comes once. */
  onFinal?: (words: Word[]) => void;
  /** At a pause: how likely the speaker has finished, 0 to 1. */
  onPause?: (pause: {at: number; finished: number}) => void;
  signal?: Signal;
};
export type Session = {
  /** Mono, 16 kHz. Resolves when these samples are recognized: await it to keep pace. */
  push(samples: Int16Array | Float32Array): Promise<void>;
  /** Resolves with all final words. */
  finish(): Promise<Word[]>;
  cancel(): Promise<void>;
};
export type Recording = {
  words: Word[];
  /** `interrupted`: by a call or another app. `overrun`: the phone was 8 s behind; words up to there are kept. */
  reason: 'stopped' | 'interrupted' | 'background' | 'overrun';
};
export type Recorder = {
  /** Resolves when everything said until now is recognized. */
  stop(): Promise<Recording>;
  /** Drops the recording. */
  cancel(): Promise<void>;
  /** Settles when the recording has ended, by whatever cause. */
  readonly done: Promise<Recording>;
};
export type DownloadOptions = {
  signal?: Signal;
  /** A folder on your own server with the same archives, such as `en-ru-uk.tzf.gz`. Their hashes are checked too. */
  baseUrl?: string;
};
export type ModelState = 'unloaded' | 'loading' | 'ready';

type Event = {type: 'commit' | 'replace'; words: Word[]} | {type: 'partial'; open: Word[]; tail: Word[]} |
  {type: 'eou'; at: number; p: number};
type Batch = {offset: number; events: Event[]};

const SECOND = 16000;
const MOST_WAITING = 30 * SECOND;

// Names one piece of work. Not from 1: after a Fast Refresh the native module still knows the old names.
let lastId = Date.now() % 1_000_000_000;

/** The path that a path or a `file:` URI names. */
function toPath(path: string): string {
  let local = path;
  const [scheme] = /^file:(\/\/(localhost)?(?=\/)|(?=\/[^/]))/i.exec(path) ?? [];
  if (scheme) try { local = decodeURIComponent(path.slice(scheme.length)); } catch { local = ''; }
  if (typeof local !== 'string' || !local.startsWith('/') || local.includes('\0'))
    throw new TinyASRError('E_ARGUMENT', 'Expected absolute local path or file:// URI');
  return local;
}
const isContent = (path: unknown) => typeof path === 'string' && /^content:\/\/[^\0]+$/.test(path);
/** One text for the engine. It takes neighbouring words for one name; a full stop between terms prevents that. */
function join(terms: readonly string[] = []): string {
  const bad = () => new TinyASRError('E_ARGUMENT', 'Expected terms as strings, 10000 characters at most');
  if (!Array.isArray(terms) || terms.some(term => typeof term !== 'string' || term.includes('\0'))) throw bad();
  const text = terms.map(term => term.trim().replace(/\s+/g, ' ')).filter(Boolean).join(' . ');
  if (text.length > 10000) throw bad();
  return text;
}
function requireLanguage(language: string) {
  // Latin letters with marks too: the engine has "no-Bokmål".
  if (!/^[a-z]{2,3}(-[A-Za-zÀ-ÖØ-öø-ÿ]+)*$/.test(language)) throw new TinyASRError('E_ARGUMENT', 'Expected one language');
}
const cancelNative = async (id: number) => { await Native.cancel(id); };

/** Runs native work that `signal` cancels. Once aborted, it never resolves. */
async function run<T>(id: number, signal: Signal | undefined, work: () => Promise<T>): Promise<T> {
  const abort = () => { cancelNative(id).catch(() => {}); };
  try {
    if (signal?.aborted) throw new TinyASRError('E_CANCELLED');
    signal?.addEventListener('abort', abort);
    const result = await work();
    if (signal?.aborted) throw new TinyASRError('E_CANCELLED');
    return result;
  } catch (e) {
    throw typed(e);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
/** An error in the app's callback is the app's: it must not end the recognition. */
function call<T>(callback: ((value: T) => void) | undefined, value: T) {
  try { callback?.(value); } catch (e) { setTimeout(() => { throw e; }, 0); }
}

class Transcript {
  readonly words: Word[] = [];
  silent = false;
  private readonly options: LiveOptions;
  constructor(options: LiveOptions) { this.options = options; }
  add(batches: Batch[]) {
    const final: Word[] = [];
    const pauses: {at: number; finished: number}[] = [];
    let partial: Word[] | undefined;
    for (const {offset, events} of batches) {
      const move = (words: Word[]) => words.map(w => ({...w, start: w.start + offset, end: w.end + offset}));
      for (const event of events) {
        if (event.type === 'commit') final.push(...move(event.words));
        else if (event.type === 'partial') partial = move([...event.open, ...event.tail]);
        else if (event.type === 'eou') pauses.push({at: event.at + offset, finished: event.p});
      }
    }
    this.words.push(...final);
    if (this.silent) return;
    if (final.length) call(this.options.onFinal, final);
    if (partial) call(this.options.onPartial, partial);
    for (const pause of pauses) call(this.options.onPause, pause);
  }
}

/** Recognizes a recorded file. */
export async function transcribe(options: TranscribeOptions): Promise<Word[]> {
  const {language, pcm, audio, onProgress, signal} = options;
  const model = toPath(options.model), vad = toPath(options.vad), terms = join(options.terms);
  const path = isContent(audio) ? audio as string : toPath((audio ?? pcm) as string);
  if (audio !== undefined && pcm !== undefined) throw new TinyASRError('E_ARGUMENT', 'Expected audio or pcm, not both');
  requireLanguage(language);
  const id = ++lastId;
  const events = onProgress && Native.onEvent(e => {
    if (e.id === id && e.type === 'progress' && !signal?.aborted)
      call(() => onProgress(e.progress, e.duration), undefined);
  });
  try {
    const json = await run(id, signal, () =>
      Native.transcribe(model, vad, language, terms, path, id, audio !== undefined));
    const words: Word[] = [];
    for (const events of JSON.parse(json) as Event[][]) for (const event of events) {
      if (event.type === 'replace') words.length = 0;
      if (event.type === 'commit' || event.type === 'replace') words.push(...event.words);
    }
    return words;
  } finally {
    events?.remove();
  }
}

/** Loads the model ahead of the first use. Otherwise the first call does it. */
export async function loadModel({signal, ...files}: ModelFiles & {signal?: Signal}): Promise<void> {
  const model = toPath(files.model), vad = toPath(files.vad);
  const id = ++lastId;
  await run(id, signal, () => Native.load(id, model, vad));
}
export const getModelState = () => Native.modelState() as ModelState;
/** Frees the model. */
export async function release(): Promise<boolean> {
  try { return await Native.unload(); } catch (e) { throw typed(e); }
}

/** The model file of a language. */
function modelOf(language: string): string {
  if (typeof language === 'string' && Object.hasOwn(languages, language)) return languages[language]!;
  const all = Object.keys(languages), name = String(language).toLowerCase(), main = name.split('-', 1)[0]!;
  let close = all.filter(code => code.toLowerCase() === name);
  if (!close.length) close = all.filter(code => code.split('-', 1)[0] === main);
  if (!close.length && main) close = all.filter(code => code.startsWith(main[0]!));
  throw new TinyASRError('E_ARGUMENT', `No model for "${language}". ` +
    (close.length ? `Closest: ${close.join(', ')}` : 'See getSupportedLanguages()'));
}
const VAD = 'silero_vad.onnx';
/** The name on the device. With a part of the hash, so that another version is another file. */
const nameOf = (archive: string) => archive.replace('.', `-${archives[archive]!.sha256.slice(0, 12)}.`);

/** The codes that downloadModel() knows. */
export const getSupportedLanguages = (): string[] => Object.keys(languages).sort();

/**
 * Downloads the model of a language and the VAD, checks their hashes and keeps them in the app's private folder.
 * Files that are there already need no network. The only function of this library that uses it.
 * `onProgress` gets the share of both files together, 0 to 1, and their size in bytes.
 */
export async function downloadModel(language: string, onProgress?: (progress: number, totalBytes: number) => void,
  {signal, baseUrl = `https://raw.githubusercontent.com/dkaraush/tinyasr/${revision}/models`}: DownloadOptions = {},
): Promise<ModelFiles> {
  const jobs = [modelOf(language), VAD].map(archive =>
    ({...archives[archive]!, archive, id: ++lastId, share: 0, ready: false}));
  if (typeof baseUrl !== 'string' || !/^https?:\/\/[\w.-]+(:\d+)?(\/[!-~]*)?$/.test(baseUrl))
    throw new TinyASRError('E_ARGUMENT', 'Expected baseUrl as an http(s) URL, percent-encoded');
  const base = baseUrl.replace(/\/+$/, '');
  const total = jobs.reduce((sum, job) => sum + job.size, 0);
  let told = -1;
  let failure: unknown;
  const tell = () => {
    // All bytes may be there before the files are checked and unpacked: 1 means ready.
    const share = jobs.reduce((sum, job) => sum + job.size * (job.ready ? 1 : Math.min(job.share, 0.99)), 0) / total;
    if (!onProgress || failure || signal?.aborted || share <= told) return;
    told = share;
    call(() => onProgress(share, total), undefined);
  };
  const events = Native.onEvent(e => {
    const job = jobs.find(({id}) => id === e.id);
    if (!job || e.type !== 'progress') return;
    job.share = e.progress;
    tell();
  });
  try {
    const paths = await Promise.all(jobs.map(async job => {
      try {
        const path = await run(job.id, signal, () =>
          Native.download(job.id, `${base}/${job.archive}.gz`, nameOf(job.archive), job.sha256, job.size));
        job.ready = true;
        if (jobs.every(({ready}) => ready)) tell();
        return path;
      } catch (e) {
        // One file is of no use alone. The caller learns of the failure when nothing runs any more.
        if (!failure) {
          failure = e;
          for (const other of jobs) if (other !== job && !other.ready) cancelNative(other.id).catch(() => {});
        }
        return '';
      }
    }));
    if (failure) throw failure;
    return {model: paths[0]!, vad: paths[1]!};
  } finally {
    events.remove();
  }
}

/** The files that downloadModel() left for a language, or null. Needs no network. */
export async function getDownloadedModel(language: string): Promise<ModelFiles | null> {
  const names = [modelOf(language), VAD].map(nameOf);
  try {
    const [model, vad] = await Promise.all(names.map(name => Native.downloaded(name)));
    return model && vad ? {model, vad} : null;
  } catch (e) { throw typed(e); }
}

/**
 * Deletes the downloaded model of a language, and with it the other languages of the same file: `uk` also removes
 * `en` and `ru`. The VAD stays, because every model needs it. Rejects with `E_BUSY` while the engine works.
 */
export async function deleteModel(language: string): Promise<void> {
  const name = nameOf(modelOf(language));
  try { await Native.deleteDownloaded(name); } catch (e) { throw typed(e); }
}

function base64(samples: Int16Array | Float32Array, from: number, to: number) {
  const pcm = new Int16Array(to - from);
  for (let i = from; i < to; i++) {
    const x = samples[i] as number;
    if (samples instanceof Int16Array) pcm[i - from] = x;
    else if (Number.isNaN(x)) throw new TinyASRError('E_ARGUMENT', 'Expected numbers from -1 to 1');
    else pcm[i - from] = Math.max(-32768, Math.min(32767, Math.round(x * 32768)));
  }
  const bytes = new Uint8Array(pcm.buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(text);
}

/** Recognizes audio that the app has in memory, as it comes. Occupies the engine until it ends. */
export async function createSession(options: LiveOptions): Promise<Session> {
  const {language, signal} = options;
  const model = toPath(options.model), vad = toPath(options.vad), terms = join(options.terms);
  requireLanguage(language);
  const id = ++lastId;
  await run(id, signal, () => Native.begin(id, model, vad, language, terms));

  const transcript = new Transcript(options);
  let queue: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  let ended: TinyASRError | undefined; // why there is no more work
  let result: Promise<Word[]> | undefined;
  const end = (e: TinyASRError) => {
    ended ??= e;
    transcript.silent = true;
    signal?.removeEventListener('abort', abort);
  };
  const cancel = async () => {
    if (ended) return;
    end(new TinyASRError('E_CANCELLED'));
    await cancelNative(id);
  };
  const abort = () => { cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort);

  // Calls go to the engine one after another; a failure ends the session.
  const next = (work: () => Promise<string>) => {
    const step = queue.then(async () => {
      if (ended) throw ended;
      try {
        const batches = JSON.parse(await work()) as Batch[];
        if (ended) throw ended;
        transcript.add(batches);
      } catch (e) {
        end(typed(e));
        throw ended;
      }
    });
    queue = step.catch(() => {});
    return step;
  };
  return {
    async push(samples) {
      if (ended) throw ended;
      if (result) throw new TinyASRError('E_SESSION', 'The session has ended');
      if (!(samples instanceof Int16Array || samples instanceof Float32Array))
        throw new TinyASRError('E_ARGUMENT', 'Expected Int16Array or Float32Array');
      if (waiting + samples.length > MOST_WAITING && waiting > 0)
        throw new TinyASRError('E_OVERFLOW', 'Await push() before the next one');
      // Copied now: the caller may use the array again.
      const pieces: string[] = [];
      for (let i = 0; i < samples.length; i += SECOND)
        pieces.push(base64(samples, i, Math.min(i + SECOND, samples.length)));
      waiting += samples.length;
      try {
        await Promise.all(pieces.map(pcm => next(() => Native.push(id, pcm))));
      } finally {
        waiting -= samples.length;
      }
    },
    finish() {
      result ??= next(() => Native.finish(id)).then(() => {
        end(new TinyASRError('E_SESSION', 'The session has ended'));
        return transcript.words;
      });
      return result;
    },
    cancel,
  };
}

/** Recognizes the microphone until stop(). Asks for the permission. Audio is neither stored nor sent anywhere. */
export async function startListening(options: LiveOptions): Promise<Recorder> {
  const {language, signal} = options;
  const model = toPath(options.model), vad = toPath(options.vad), terms = join(options.terms);
  requireLanguage(language);
  if (signal?.aborted) throw new TinyASRError('E_CANCELLED');
  if (!(await mayRecord())) throw new TinyASRError('E_PERMISSION');

  const id = ++lastId;
  const transcript = new Transcript(options);
  let started = () => {};
  const ready = new Promise<void>(resolve => { started = resolve; });
  const events = Native.onEvent(e => {
    if (e.id !== id) return;
    if (signal?.aborted) transcript.silent = true;
    if (e.type === 'started') started();
    if (e.type === 'words') transcript.add(JSON.parse(e.batches) as Batch[]);
  });
  const listen = async (): Promise<Recording> => {
    try {
      const json = await run(id, signal, () => Native.listen(id, model, vad, language, terms));
      const {reason, batches} = JSON.parse(json) as {reason: Recording['reason']; batches: Batch[]};
      transcript.add(batches);
      return {words: transcript.words, reason};
    } finally {
      events.remove();
    }
  };
  const done = listen();
  done.catch(() => {}); // the app may only look at stop()
  await Promise.race([ready, done]);
  return {
    done,
    async stop() {
      await Native.stopListening(id);
      return done;
    },
    async cancel() {
      transcript.silent = true;
      await cancelNative(id);
    },
  };
}
