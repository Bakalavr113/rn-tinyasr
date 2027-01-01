// Tests src/subtitles.ts:
//   node --experimental-strip-types --test tests/subtitles.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {toSrt, toVtt} from '../src/subtitles.ts';

/** Words of `each` seconds, one after another. "+x": joined to the word before. */
const say = (text, from = 0, each = 0.4) => text.split(' ').map((w, i) =>
  ({text: w.replace(/^\+/, ''), start: from + i * each, end: from + (i + 1) * each, ...(w[0] === '+' ? {join: true} : {})}));
/** [start, end, ...lines] of every cue. */
const cues = words => toSrt(words).split('\n\n').filter(Boolean).map(cue => {
  const [, times, ...lines] = cue.trim().split('\n');
  const seconds = times.split(' --> ').map(t => {
    const [h, m, s] = t.replace(',', '.').split(':').map(Number);
    return Math.round((h * 3600 + m * 60 + s) * 1000) / 1000;
  });
  return [...seconds, ...lines];
});

test('writes both formats', () => {
  const words = [...say('Добрий день!', 0.0004, 0.6), ...say('Це <b> &', 3661.5, 0.5)];
  assert.equal(toSrt(words), '1\n00:00:00,000 --> 00:00:01,200\nДобрий день!\n\n2\n01:01:01,500 --> 01:01:03,000\nЦе <b> &\n');
  assert.equal(toVtt(words),
    'WEBVTT\n\n00:00:00.000 --> 00:00:01.200\nДобрий день!\n\n01:01:01.500 --> 01:01:03.000\nЦе &lt;b&gt; &amp;\n');
  assert.equal(toSrt([]), '');
  assert.equal(toVtt([]), 'WEBVTT\n');
  assert.equal(toSrt([{text: '\n\n', start: 1, end: 1, join: true}]), '');
});
test('begins a cue at a sentence, a pause and a paragraph', () => {
  assert.deepEqual(cues(say('Перше речення тут. Друге речення')).map(c => c[2]), ['Перше речення тут.', 'Друге речення']);
  assert.deepEqual(cues(say('Він сказав «ні!» Потім пішов')).map(c => c[2]), ['Він сказав «ні!»', 'Потім пішов']);
  assert.deepEqual(cues([...say('перша частина далі'), ...say('друга частина', 2.3)]).map(c => c[2]), ['перша частина далі', 'друга частина']);
  const two = [...say('один два три'), {text: '\n\n', start: 1.2, end: 1.2, join: true}, {...say('чотири', 1.2)[0], join: true}];
  assert.deepEqual(cues(two).map(c => c[2]), ['один два три', 'чотири']);
  // Under a second nobody can read it: it stays with the next sentence.
  assert.deepEqual(cues(say('Так. Добре, йдемо далі.')).map(c => c[2]), ['Так. Добре, йдемо далі.']);
});
test('fits two lines of 42 characters and 7 seconds, and keeps every word', () => {
  const text = 'Вони вважають, що, оскільки слов\'яни традиційно були людом осілим, то малоймовірно, що у київську добу ' +
    'вони раптом змінили спосіб життя і почали мандрувати широкими степами разом зі своїми великими стадами худоби';
  for (const each of [0.1, 0.3, 0.9]) {
    const all = cues(say(text, 0, each));
    for (const [start, end, ...lines] of all) {
      assert.ok(lines.length <= 2 && lines.every(line => line.length <= 42), lines.join('|'));
      assert.ok(end - start <= 7.001 && end > start);
    }
    assert.equal(all.flatMap(c => c.slice(2)).join(' '), text);
    assert.ok(all.every((c, i) => !i || c[0] >= all[i - 1][1]), 'cues overlap');
  }
  // Two lines are about equal, not one full and one short.
  const [[, , first, second]] = cues(say('перше друге третє четверте п\'яте шосте сьоме восьме', 0, 0.3));
  assert.ok(Math.abs(first.length - second.length) < 12, first + '|' + second);
  // A long sentence is cut at a comma when one is near.
  const cut = cues(say('перше друге третє четверте п\'яте шосте сьоме восьме, дев\'яте десяте одинадцяте дванадцяте тринадцяте', 0, 0.2));
  assert.match(cut[0].at(-1), /восьме,$/);
});
test('never cuts inside a word, and cuts scripts without spaces', () => {
  const joined = cues(say('ціна ' + 'дуже '.repeat(15) + '100 +% +. кінець'));
  assert.ok(joined.some(c => c.slice(2).some(line => line.includes('100%.'))));
  const chinese = [...'我们今天去市场买菜然后回家做饭吃完饭以后再去公园散步看看那里的花开了没有如果开了就拍几张照片'];
  const all = cues(chinese.map((text, i) => ({text, start: i * 0.2, end: (i + 1) * 0.2, ...(i ? {join: true} : {})})));
  assert.ok(all.every(c => c.length <= 4 && c.slice(2).every(line => line.length <= 21)), JSON.stringify(all));
  assert.equal(all.flatMap(c => c.slice(2)).join(''), chinese.join(''));
  const long = 'а'.repeat(100);
  assert.deepEqual(cues(say(`слово ${long} кінець`)).flatMap(c => c.slice(2)), ['слово', long, 'кінець']);
});
test('shows a short cue for a second, but not over the next one', () => {
  assert.deepEqual(cues([...say('Так', 0, 0.2), ...say('Ні', 5, 0.2)]).map(c => c.slice(0, 2)), [[0, 1], [5, 6]]);
  const near = [...say('Так', 0, 0.2), {text: '\n', start: 0.2, end: 0.2, join: true}, ...say('ні', 0.5, 0.2)];
  assert.deepEqual(cues(near).map(c => c.slice(0, 2)), [[0, 0.5], [0.5, 1.5]]);
});
test('takes an hour of words at once', () => {
  const words = Array.from({length: 9000}, (_, i) => ({text: i % 12 === 11 ? 'слово.' : 'слово', start: i * 0.4, end: i * 0.4 + 0.3}));
  const start = performance.now();
  assert.ok(cues(words).length > 700);
  assert.ok(performance.now() - start < 2000);
});
