import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, amountInWords, billedQuantity, can, ethiopianDate, lineTotal, opportunityTitle, phoneDigits, shownStatus, todayInAddis, totals } from '../shared/domain.ts';

test('banner price is width × height × copies × rate', () => {
  const banner = { description: 'Banner', width: 3, height: 1.5, qty: 4, unit: 'm²', unit_price: 42000 };
  assert.equal(billedQuantity(banner), 18);
  assert.equal(lineTotal(banner), 756000);
  assert.equal(lineTotal({ ...banner, unit: 'pcs' }), 168000, 'size is ignored for work priced per piece');
});
test('VAT is charged after the discount', () => {
  const items = [{ description: 'Cards', qty: 1000, unit: 'pcs', unit_price: 600 }];
  assert.deepEqual(totals(items, 100000, 15), { subtotal: 600000, discount: 100000, vat: 75000, total: 575000 });
  assert.equal(totals(items, 9e9, 15).total, 0, 'a discount never makes the total negative');
});
test('fractions of a santim round once per line', () => {
  assert.equal(lineTotal({ description: 'x', width: 0.333, height: 0.333, qty: 1, unit: 'm²', unit_price: 55555 }), 6161);
});
test('Ethiopian dates, including new year around Gregorian leap years', () => {
  assert.equal(ethiopianDate('2026-12-23'), '14 Tahsas 2019 E.C.');
  assert.equal(ethiopianDate('2026-09-11'), '1 Meskerem 2019 E.C.');
  assert.equal(ethiopianDate('2027-09-12'), '1 Meskerem 2020 E.C.');
  assert.match(ethiopianDate('2026-12-23', 'am'), /^14 ታኅሣሥ 2019 ዓ\.ም\.$/);
});
test('the day changes at midnight in Addis Ababa, not in London', () => {
  assert.equal(todayInAddis(new Date('2026-12-23T21:30:00Z')), '2026-12-24');
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
});
test('amounts in words', () => {
  assert.equal(amountInWords(2536050), 'Twenty-five thousand three hundred sixty birr and fifty santim only');
  assert.equal(amountInWords(100000000), 'One million birr only');
});
test('phone numbers match however they are typed', () => {
  for (const phone of ['0900 00 00 11', '+251 900 000 011', '251900000011', '900000011', '00251900000011']) assert.equal(phoneDigits(phone), '251900000011');
});
test('a sent proforma expires the day after its last valid day', () => {
  assert.equal(shownStatus({ status: 'sent', valid_until: '2026-12-23' }, '2026-12-23'), 'sent');
  assert.equal(shownStatus({ status: 'sent', valid_until: '2026-12-22' }, '2026-12-23'), 'expired');
  assert.equal(shownStatus({ status: 'accepted', valid_until: '2026-12-01' }, '2026-12-23'), 'accepted');
});
test('workshop staff have no access to money', () => {
  for (const permission of ['money.view', 'payments.record', 'expenses', 'costs', 'reports', 'admin', 'customers.view'] as const) assert.equal(can('production', permission), false);
  assert.equal(can('sales', 'stock.manage'), false);
});
test('opportunity titles auto-format from items and customer', () => {
  assert.equal(opportunityTitle([{ description: 'Magazine', qty: 100, unit: 'pcs' }], 'Awra Events'), 'Magazine 100pcs - Awra Events');
  assert.equal(opportunityTitle([{ description: 'Banner', width: 3, height: 1.5, qty: 2, unit: 'm²' }], 'Awra Events'), 'Banner 3×1.5m ×2 - Awra Events');
  assert.equal(opportunityTitle([{ description: 'Banner', width: 3, height: 1.5, qty: 1, unit: 'm²' }], 'Awra Events'), 'Banner 3×1.5m - Awra Events');
  assert.equal(opportunityTitle([{ description: 'Flyer', qty: 5, unit: 'pack' }], 'Selam'), 'Flyer 5 pack - Selam');
  assert.equal(opportunityTitle([{ description: 'Magazine', qty: 100, unit: 'pcs' }, { description: 'Flyer', qty: 500, unit: 'pcs' }], 'Awra Events'), 'Magazine 100pcs, Flyer 500pcs - Awra Events');
  assert.equal(opportunityTitle([
    { description: 'Magazine', qty: 100, unit: 'pcs' },
    { description: 'Flyer', qty: 500, unit: 'pcs' },
    { description: 'Mugs', qty: 20, unit: 'pcs' },
  ], 'Awra Events'), 'Magazine 100pcs + 2 more - Awra Events');
  assert.equal(opportunityTitle([{ description: 'Magazine', qty: 100, unit: 'pcs' }], ''), 'Magazine 100pcs');
  assert.equal(opportunityTitle([{ description: '   ', qty: 1, unit: 'pcs' }], 'Awra Events'), '');
  assert.equal(opportunityTitle([{ description: 'A'.repeat(250), qty: 1, unit: 'pcs' }], 'Awra Events').length, 200);
});
