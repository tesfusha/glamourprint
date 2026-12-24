import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as domain from '../shared/domain.ts';

test('the exercises point at labels that are on a screen', () => {
  const screens = ['src/ui.tsx', 'src/App.tsx', ...readdirSync('src/pages').map((file) => `src/pages/${file}`)].map((file) => readFileSync(file, 'utf8')).join('\n');
  const lists = Object.values(domain).flatMap((value) => (value && typeof value === 'object' ? Object.values(value) : []));
  const missing = [...readFileSync('src/lessons.tsx', 'utf8').matchAll(/\b(?:press|field|choose|panel): '((?:[^'\\]|\\.)*)'/g)].map((match) => match[1])
    .filter((label) => !screens.includes(`'${label}'`) && !lists.includes(label));
  assert.deepEqual(missing, []);
});
