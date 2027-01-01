import type {Word} from './index';

/** A place in the words: `count` of them from `index` on, and when they are said. */
export type Found = {index: number; count: number; start: number; end: number};

/** The words as one text, with their spaces and line breaks. */
export const toText = (words: readonly Word[]): string =>
  words.reduce((text, w) => text + (text && !w.join ? ' ' : '') + w.text, '');

// Punctuation. By ranges: not every engine of JavaScript on phones knows \p{P}.
const marks = /[!-/:-@[-`{-~\u00a1-\u00bf\u2010-\u2027\u2030-\u205e\u3001-\u303f\uff01-\uff0f\uff1a-\uff20،؛؟۔।॥։።]/g;
const plain = (text: string) => text.toLowerCase().replace(marks, '').trim();

/**
 * Where a word or a phrase is said. Letter case and punctuation do not matter, and the last word may go on:
 * "cat" finds "Cat," and "cats", not "bobcat".
 */
export function findWords(words: readonly Word[], query: string): Found[] {
  const wanted = query.split(/\s+/).map(plain).filter(Boolean).join(' ');
  if (!wanted) return [];
  let text = '';
  const starts: {at: number; index: number}[] = []; // of every word in `text`
  words.forEach((word, index) => {
    const letters = plain(word.text);
    const breaks = !word.text.trim();
    if (text && !text.endsWith(' ') && (!word.join || breaks)) text += ' ';
    if (!letters) return;
    starts.push({at: text.length, index});
    text += letters;
  });
  const found: Found[] = [];
  let first = 0;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    while (first < starts.length && starts[first]!.at < at) first++;
    if (starts[first]?.at !== at) continue;
    let last = first;
    while (last + 1 < starts.length && starts[last + 1]!.at < at + wanted.length) last++;
    const index = starts[first]!.index, end = starts[last]!.index;
    found.push({index, count: end - index + 1, start: words[index]!.start, end: words[end]!.end});
  }
  return found;
}

/** The index of the word that is said at this second, or else the last one before it; -1 before the first. For playback. */
export function wordAt(words: readonly Word[], seconds: number): number {
  let low = 0, high = words.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (words[middle]!.start <= seconds) low = middle + 1; else high = middle;
  }
  while (low > 0 && !words[low - 1]!.text.trim()) low--; // a line break
  return low - 1;
}
