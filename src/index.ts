import Native from './NativeTinyASR';

export type Word = {text: string; start: number; end: number; join?: boolean};
export type Request = {model: string; vad: string; language: string; pcm: string};

export async function transcribe({model, vad, language, pcm}: Request): Promise<Word[]> {
  for (const path of [model, vad, pcm]) {
    if (!path.startsWith('/') || path.includes('\0')) throw Error('Expected absolute local path');
  }
  // Latin letters with marks too: the engine has "no-Bokmål".
  if (!/^[a-z]{2,3}(-[A-Za-zÀ-ÖØ-öø-ÿ]+)*$/.test(language)) throw Error('Expected one language');
  const batches = JSON.parse(await Native.transcribe(model, vad, language, pcm));
  const words: Word[] = [];
  for (const batch of batches) for (const event of batch) {
    if (event.type === 'replace') words.length = 0;
    if (event.type === 'commit' || event.type === 'replace') words.push(...event.words);
  }
  return words;
}

export const release = () => Native.unload();
