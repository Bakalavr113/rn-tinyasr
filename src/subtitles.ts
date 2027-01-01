import type {Word} from './index';

// Two lines of 42 characters, 7 seconds at most and 1 at least: what broadcasters ask for.
const LINE = 42, LONGEST = 7, SHORTEST = 1, PAUSE = 1;
// Chinese and Japanese letters, which are twice as wide as Latin ones.
const WIDE = '\\u3040-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff';
const wide = new RegExp(`[${WIDE}\\u3000-\\u303f\\uac00-\\ud7af\\uff01-\\uff60]`, 'g');
// Languages without spaces, which may be cut before any word: those, Thai, Lao, Burmese and Khmer.
const unspaced = new RegExp(`^[${WIDE}\\u0e00-\\u0eff\\u1000-\\u109f\\u1780-\\u17ff]`);
const sentenceEnd = /[.!?…。！？｡؟۔।።။។]["'»”’)\]」』]*$/;
const clause = /[,;:—–،、，；：]["'»”’)\]」』]*$/;

const textOf = (words: Word[]) => words.reduce((text, w) => text + (text && !w.join ? ' ' : '') + w.text, '').trim();
const widthOf = (text: string) => text.length + (text.match(wide)?.length ?? 0);
const mayCut = (next: Word) => !next.join || unspaced.test(next.text);

/** One line, or two that are about equal. `fits`: they are not too long. */
function wrap(words: Word[]): {lines: string[]; fits: boolean} {
  const text = textOf(words);
  let best = {lines: [text], longest: widthOf(text)};
  if (best.longest > LINE) for (let i = 1; i < words.length; i++) {
    if (!mayCut(words[i]!)) continue;
    const lines = [textOf(words.slice(0, i)), textOf(words.slice(i))];
    const longest = Math.max(...lines.map(widthOf));
    if (longest < best.longest) best = {lines, longest};
  }
  return {lines: best.lines, fits: best.longest <= LINE};
}
/** Where to cut words that are too many for one cue: after a comma in the second half, or as late as possible. */
function cutOf(words: Word[], next: Word): number {
  let last = 0;
  for (let i = words.length; i > 0; i--) {
    if (!mayCut(words[i] ?? next)) continue;
    last ||= i;
    if (i * 2 >= words.length && clause.test(words[i - 1]!.text)) return i;
  }
  return last;
}
function cuesOf(words: readonly Word[]) {
  const groups: Word[][] = [];
  let now: Word[] = [];
  const flush = () => { if (now.length) groups.push(now); now = []; };
  for (const word of words) {
    if (!word.text.trim()) { flush(); continue; } // a line break of the paragraph model
    const before = now.at(-1);
    if (before && mayCut(word) && (word.start - before.end >= PAUSE ||
        (sentenceEnd.test(before.text) && before.end - now[0]!.start >= SHORTEST))) flush();
    while (now.length && (word.end - now[0]!.start > LONGEST || !wrap([...now, word]).fits)) {
      const cut = cutOf(now, word);
      if (!cut) break; // one long word in pieces
      groups.push(now.slice(0, cut));
      now = now.slice(cut);
    }
    now.push(word);
  }
  flush();
  return groups.map((group, i) => {
    const start = group[0]!.start, next = groups[i + 1]?.[0]!.start ?? Infinity;
    return {start, end: Math.min(Math.max(group.at(-1)!.end, start + SHORTEST), Math.max(next, start)), lines: wrap(group).lines};
  });
}
function time(seconds: number, point: string) {
  const ms = Math.round(seconds * 1000);
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  return `${two(ms / 3600000)}:${two(ms / 60000 % 60)}:${two(ms / 1000 % 60)}${point}${String(ms % 1000).padStart(3, '0')}`;
}

/** The text of an `.srt` file: words with their times as subtitles of two lines at most. */
export const toSrt = (words: readonly Word[]): string => cuesOf(words).map(({start, end, lines}, i) =>
  `${i + 1}\n${time(start, ',')} --> ${time(end, ',')}\n${lines.join('\n')}\n`).join('\n');

/** The text of a `.vtt` file, as web players take it. */
export const toVtt = (words: readonly Word[]): string => ['WEBVTT\n', ...cuesOf(words).map(({start, end, lines}) =>
  `${time(start, '.')} --> ${time(end, '.')}\n` +
  `${lines.join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}\n`)].join('\n');
