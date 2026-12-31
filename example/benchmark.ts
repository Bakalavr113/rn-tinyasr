import {createSession, loadModel, release, transcribe, type ModelFiles} from 'react-native-tinyasr';

type Options = ModelFiles & {
  pcm: string; seconds: number; samples: Int16Array; language: string; runs: number; signal: AbortSignal;
  onRun: (n: number) => void;
};
export type Report = Record<string, string | number>;

const ms = (value: number) => Math.round(value * 10) / 10;
const at = (sorted: number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

/** The longest time the JavaScript thread was away while `work` ran, measured by frames. */
async function longestPause<T>(work: () => Promise<T>) {
  let last = performance.now(), longest = 0, running = true;
  const frame = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (running) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  try { await work(); } finally { running = false; }
  return longest;
}

/** From the call in JavaScript to the words in JavaScript, with the same recording again and again. */
export async function benchmark({model, vad, pcm, seconds, samples, language, runs, signal, onRun}: Options): Promise<Report> {
  const files = {model, vad};
  await release();
  let start = performance.now();
  await loadModel({...files, signal});
  const load = performance.now() - start;

  const times: number[] = [];
  let different = 0, first: string | undefined;
  const pause = await longestPause(async () => {
    for (let n = 1; n <= runs; n++) {
      start = performance.now();
      const words = await transcribe({...files, language, pcm, signal});
      times.push(performance.now() - start);
      const text = words.map(w => w.text).join(' ');
      first ??= text;
      if (text !== first) different++;
      onRun(n);
    }
  });
  const inOrder = [...times];
  times.sort((a, b) => a - b);
  const middle = at(times, 0.5);
  const half = (from: number) => at(inOrder.slice(from, from + (runs >> 1)).sort((a, b) => a - b), 0.5);

  // Tenths of a second as fast as they are recognized; a microphone needs less than 100 ms for each.
  const pushes: number[] = [];
  const session = await createSession({...files, language, signal});
  for (let i = 0; i < samples.length; i += 1600) {
    start = performance.now();
    await session.push(samples.subarray(i, i + 1600));
    pushes.push(performance.now() - start);
  }
  await session.finish();
  const live = pushes.reduce((sum, t) => sum + t, 0) / 1000;
  pushes.sort((a, b) => a - b);
  return {
    'Runs': runs,
    'Audio, s': ms(seconds),
    'Model load, ms': ms(load),
    'File median, ms': ms(middle),
    'File p95, ms': ms(at(times, 0.95)),
    'File RTF': Number((middle / 1000 / seconds).toFixed(4)),
    'First half, ms': ms(half(0)),
    'Second half, ms': ms(half(runs - (runs >> 1))),
    'Different texts': different,
    'Live RTF': Number((live / seconds).toFixed(4)),
    'Live p95 of 100 ms, ms': ms(at(pushes, 0.95)),
    'Live longest, ms': ms(at(pushes, 1)),
    'Longest JS pause, ms': ms(pause),
  };
}
