import { test } from 'node:test';
import assert from 'node:assert/strict';
import { search, weightFirst } from '../shared/search.ts';
import { byWeight, nearest } from '../src/find.ts';

const stock = ['Art card 200 gsm, A4', 'Art card 250 gsm, A4', 'Art card 300 g, 50×70 cm', 'Art card 300 gsm, A4', 'Art paper 150 gsm, A3', 'Bond paper 80 gsm, A4', 'Sticker vinyl, gloss white', 'White sublimation mug'];
const find = (text: string) => search(stock, text, (name) => name);

test('a paper is found by its weight, in Amharic, and when it is not spelled right', () => {
  for (const text of ['250', '250gsm', '250 g', '250 ግራም', '25', 'art 250', 'አርት 250', 'ካርድ250']) assert.deepEqual(find(text), ['Art card 250 gsm, A4'], text);
  assert.deepEqual(find('300'), ['Art card 300 g, 50×70 cm', 'Art card 300 gsm, A4']);
  assert.deepEqual(find('papr 150'), ['Art paper 150 gsm, A3']);
  assert.deepEqual(find('vinly'), ['Sticker vinyl, gloss white']);
  assert.deepEqual(find('ወረቀት'), ['Art paper 150 gsm, A3', 'Bond paper 80 gsm, A4']);
  assert.equal(find('art card 260')[0], 'Art card 250 gsm, A4', 'the nearest weight there is');
  assert.deepEqual([find('zzzz'), find('').length], [[], stock.length]);
});
test('products are found by the weight of their paper and by a word with a mistake', () => {
  const services = [{ name: 'Bi-fold brochure', options: [{ name: 'Paper', choices: ['Thin paper (art paper), 150 gsm', 'Thin paper (art paper), 170 gsm'] }] }, { name: 'Standard business card', options: [{ name: 'Paper', choices: ['Thick card (art card), 250 gsm'] }] }];
  assert.deepEqual(byWeight(services, '250').map((row) => [row.service.name, row.choice]), [['Standard business card', 'Thick card (art card), 250 gsm']]);
  assert.deepEqual(byWeight(services, 'ብሮሸር 170').map((row) => row.choice), ['Thin paper (art paper), 170 gsm']);
  assert.deepEqual([byWeight(services, '500 books'), byWeight(services, 'card')], [[], []]);
  assert.equal(nearest(services, 'broshure').filter((row) => row.far < 4)[0].service.name, 'Bi-fold brochure');
  assert.deepEqual(weightFirst('Thick card (art card), 250 gsm'), { weight: '250 g', name: 'Art card' });
  assert.deepEqual(weightFirst('ክሬም ወረቀት፣ 80 ግራም'), { weight: '80 ግራም', name: 'ክሬም ወረቀት' });
  assert.equal(weightFirst('Two sides'), null);
});
