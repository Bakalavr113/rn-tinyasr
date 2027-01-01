import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {ListenOptions, Recorder} from './index';
import {Speech, type SpeechState} from './speech';

export type SpeechOptions = Omit<ListenOptions, 'signal'> | null | undefined;
export type SpeechRecognition = SpeechState & {
  /** Opens the microphone: call it from a touch. Does nothing while a recording runs. Failures are in `error`. */
  start(): void;
  /** Ends the recording and keeps its words. */
  stop(): void;
  /** Ends the recording and drops its words. */
  cancel(): void;
};

/** useSpeechRecognition() of index.ts, which gives `listen`: an import of it here would be a cycle. */
export function useSpeech(listen: (options: ListenOptions) => Promise<Recorder>, options: SpeechOptions): SpeechRecognition {
  const latest = useRef(options);
  useEffect(() => { latest.current = options; });
  const [speech] = useState(() => new Speech(listen));
  const [controls] = useState(() => ({
    start() { speech.start(latest.current); },
    stop() { speech.stop(); },
    cancel() { speech.cancel(); },
  }));
  const state = useSyncExternalStore(speech.subscribe, speech.read, speech.read);
  useEffect(() => () => speech.cancel(), [speech]);
  return {...state, ...controls};
}
