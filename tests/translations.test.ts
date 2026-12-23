import { test } from 'node:test';
import assert from 'node:assert/strict';
import { am } from '../src/am.ts';
// @ts-expect-error plain JavaScript helper
import { strings } from './strings.mjs';

test('every sentence on screen has an Amharic translation', () => {
  const missing = strings().filter((text: string) => !am[text]);
  assert.deepEqual(missing, []);
});
test('translations keep the same {placeholders}', () => {
  const names = (text: string) => [...text.matchAll(/\{\w+\}/g)].map((match) => match[0]).sort();
  for (const [english, amharic] of Object.entries(am)) assert.deepEqual(names(amharic), names(english), english);
});
