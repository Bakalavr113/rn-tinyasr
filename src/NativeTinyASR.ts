import {TurboModuleRegistry, type CodegenTypes, type TurboModule} from 'react-native';

// The private contract of index.ts and the native modules. `id` is chosen by JavaScript and names one
// piece of work, so that a late cancel() never hits the next one.
type NativeEvent = {
  id: number;
  type: string; // 'progress', 'started' or 'words'
  progress: number; // 0 to 1
  duration: number; // of the file, in seconds; 0: unknown
  batches: string; // JSON, as in the promises of push() and listen()
};

export interface Spec extends TurboModule {
  readonly onEvent: CodegenTypes.EventEmitter<NativeEvent>;
  modelState(): string;
  // `terms` is one text and `paragraphs` a path; "" for none
  load(id: number, model: string, vad: string): Promise<boolean>;
  unload(): Promise<boolean>;
  // decode: the file is WAV, M4A or MP3, not headerless PCM
  transcribe(model: string, vad: string, language: string, terms: string, paragraphs: string, path: string,
    id: number, decode: boolean): Promise<string>;
  // `languages` are codes separated by commas. Resolves with {"language", "probability"} or null.
  detect(id: number, detector: string, vad: string, languages: string, path: string, decode: boolean): Promise<string>;
  begin(id: number, model: string, vad: string, language: string, terms: string, paragraphs: string): Promise<boolean>;
  push(id: number, pcm: string): Promise<string>; // base64 of PCM16LE
  finish(id: number): Promise<string>;
  // Settles when the recording has ended, for whatever reason, with its last batches.
  listen(id: number, model: string, vad: string, language: string, terms: string, paragraphs: string): Promise<string>;
  stopListening(id: number): Promise<boolean>;
  cancel(id: number): Promise<boolean>;

  // Downloaded models, beside the recognition: none of these waits for the engine, except deleteDownloaded.
  // `file` is the name to keep the unpacked file under; `sha256` and `size` are of the .gz archive at `url`.
  // Resolves with the path, at once if the file is there. Tells the share of the archive as 'progress'.
  download(id: number, url: string, file: string, sha256: string, size: number): Promise<string>;
  downloaded(file: string): Promise<string>; // its path; "": not there
  // Needs a free engine and frees the model if it is the loaded one.
  deleteDownloaded(file: string): Promise<boolean>;
}
export default TurboModuleRegistry.getEnforcing<Spec>('TinyASR');
