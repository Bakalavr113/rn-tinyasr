import {TinyASRError, typed} from './errors';
import {toText} from './words';
import type {Detection, ListenOptions, Recorder, Recording, Word} from './index';

export type SpeechState = {
  /** `finishing`: the microphone is off and the last words are being recognized. */
  status: 'idle' | 'starting' | 'listening' | 'finishing';
  /** Final words, and the same as text. */
  words: Word[];
  text: string;
  /** What is not final yet. */
  draft: string;
  language?: Detection;
  /** Why the last recording ended. */
  reason?: Recording['reason'];
  error?: TinyASRError;
};
const nothing: SpeechState = {status: 'idle', words: [], text: '', draft: ''};

/** One microphone button: what useSpeechRecognition() shows, without React. */
export class Speech {
  private state = nothing;
  private readonly listeners = new Set<() => void>();
  private controller?: AbortController;
  private recorder?: Recorder;
  private readonly listen: (options: ListenOptions) => Promise<Recorder>;
  constructor(listen: (options: ListenOptions) => Promise<Recorder>) { this.listen = listen; }

  readonly read = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(change: Partial<SpeechState>) {
    this.state = {...this.state, ...change};
    for (const listener of [...this.listeners]) listener();
  }
  /** Resolves when the recording has ended; never rejects. */
  async start(options: ListenOptions | null | undefined): Promise<void> {
    if (this.state.status !== 'idle') return;
    const {signal} = this.controller = new AbortController();
    this.state = nothing;
    this.set({status: 'starting'});
    try {
      if (!options) throw new TinyASRError('E_ARGUMENT', 'The options are not there yet');
      this.recorder = await this.listen({
        ...options, signal,
        onPartial: words => { this.set({draft: toText(words)}); options.onPartial?.(words); },
        onFinal: words => {
          const all = [...this.state.words, ...words];
          this.set({words: all, text: toText(all)});
          options.onFinal?.(words);
        },
        onLanguage: language => { this.set({language}); options.onLanguage?.(language); },
      });
      this.set({status: 'listening'});
      const {words, reason} = await this.recorder.done;
      this.set({status: 'idle', words, text: toText(words), draft: '', reason});
    } catch (e) {
      const error = typed(e);
      if (signal.aborted) { this.state = nothing; this.set({}); } else this.set({status: 'idle', draft: '', error});
    } finally {
      this.recorder = undefined;
    }
  }
  /** Ends the recording and keeps its words. */
  stop() {
    if (this.state.status === 'starting') this.cancel();
    if (this.state.status !== 'listening') return;
    this.set({status: 'finishing'});
    this.recorder?.stop().catch(() => {}); // start() tells
  }
  /** Ends the recording and drops its words. */
  cancel() { if (this.state.status !== 'idle') this.controller?.abort(); }
}
