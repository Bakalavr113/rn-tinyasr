export type ErrorReason =
  | 'E_ARGUMENT' // a path, language, URL, list of terms or sample array that cannot be right
  | 'E_BUSY' // another transcription, session or recording is running, or the model to delete is being downloaded
  | 'E_CANCELLED' // by cancel(), an AbortSignal or a reload of the app
  | 'E_MODEL' // the model or VAD file is missing, damaged or of another version
  | 'E_PCM' // the recording is missing, empty or in a format that cannot be read
  | 'E_READ' // reading failed on the way
  | 'E_SESSION' // the language is not in the model, or the session has ended
  | 'E_OUTPUT_LIMIT' // over 1 MiB of words
  | 'E_OVERFLOW' // samples are pushed faster than they are recognized
  | 'E_PERMISSION' // the user or the app's configuration does not allow the microphone
  | 'E_MICROPHONE' // the microphone cannot start, for example during a call
  | 'E_NETWORK' // no connection, a connection that broke, or an answer other than 200
  | 'E_CHECKSUM' // the server sent another file than the pinned one
  | 'E_STORAGE' // a model cannot be written or deleted, for example for lack of space
  | 'E_UNKNOWN';

const reasons: readonly string[] = ['E_ARGUMENT', 'E_BUSY', 'E_CANCELLED', 'E_MODEL', 'E_PCM', 'E_READ',
  'E_SESSION', 'E_OUTPUT_LIMIT', 'E_OVERFLOW', 'E_PERMISSION', 'E_MICROPHONE',
  'E_NETWORK', 'E_CHECKSUM', 'E_STORAGE'];

export class TinyASRError extends Error {
  /** `E_BUSY`, or `E_ASR` for every other failure. */
  readonly code: 'E_ASR' | 'E_BUSY';
  readonly reason: ErrorReason;
  constructor(reason: ErrorReason, message: string = reason) {
    super(message);
    this.name = 'TinyASRError';
    this.code = reason === 'E_BUSY' ? 'E_BUSY' : 'E_ASR';
    this.reason = reason;
  }
}

/** Native messages start with the reason. */
export function typed(e: unknown): TinyASRError {
  if (e instanceof TinyASRError) return e;
  const {code, message} = Object(e) as {code?: unknown; message?: unknown};
  const text = String(message ?? e);
  const word = code === 'E_BUSY' ? 'E_BUSY' : text.split(' ', 1)[0] ?? '';
  return new TinyASRError(reasons.includes(word) ? (word as ErrorReason) : 'E_UNKNOWN', text);
}
