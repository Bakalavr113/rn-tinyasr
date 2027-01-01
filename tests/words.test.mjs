// Tests src/words.ts:
//   node --experimental-strip-types --test tests/words.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {findWords, toText, wordAt} from '../src/words.ts';

/** Each word takes half a second, and a second passes to the next. "+x": joined to the word before. */
const say = text => text.split(' ').map((w, i) =>
  ({text: w === '¶' ? '\n\n' : w.replace(/^\+/, ''), start: i, end: w === '¶' ? i : i + 0.5, ...(w[0] === '+' || w === '¶' ? {join: true} : {})}));

test('joins the words to a text', () => {
  assert.equal(toText(say('Добрий день +! ¶ +Ціна 100 +%')), 'Добрий день!\n\nЦіна 100%');
  assert.equal(toText([]), '');
});
test('finds words by their beginning, whatever the case and the marks', () => {
  const words = say('Кіт спить. «Котик» п’є молоко, а кіт: ні');
  const found = query => findWords(words, query).map(({index, count, start, end}) => [index, count, start, end]);
  assert.deepEqual(found('КІТ'), [[0, 1, 0, 0.5], [6, 1, 6, 6.5]]);
  assert.deepEqual(found('кот'), [[2, 1, 2, 2.5]]);
  assert.deepEqual(found("п'є  молоко"), [[3, 2, 3, 4.5]]);
  assert.deepEqual(found('молоко а кіт'), [[4, 3, 4, 6.5]]);
  assert.deepEqual(found('тик'), []);
  for (const nothing of ['', ' ', '...']) assert.deepEqual(found(nothing), []);
});
test('finds across joined pieces and line breaks', () => {
  assert.deepEqual(findWords(say('ціна 100 +% ¶ +Далі буде'), '100% далі').map(f => [f.index, f.count]), [[1, 4]]);
  const chinese = [...'我们去市场'].map((text, i) => ({text, start: i, end: i + 1, ...(i ? {join: true} : {})}));
  assert.deepEqual(findWords(chinese, '市场').map(f => [f.index, f.start, f.end]), [[3, 3, 5]]);
});
test('tells the word of a moment', () => {
  const words = say('один два ¶ три');
  assert.deepEqual([-1, 0, 0.4, 0.9, 1, 2, 2.9, 3, 99].map(at => wordAt(words, at)), [-1, 0, 0, 0, 1, 1, 1, 3, 3]);
  assert.equal(wordAt([], 1), -1);
});
test('is quick in an hour of words', () => {
  const words = Array.from({length: 10000}, (_, i) => ({text: 'слово' + i % 100, start: i, end: i + 1}));
  const start = performance.now();
  assert.equal(findWords(words, 'слово42').length, 100);
  for (let i = 0; i < 10000; i++) wordAt(words, i);
  assert.ok(performance.now() - start < 500);
});
