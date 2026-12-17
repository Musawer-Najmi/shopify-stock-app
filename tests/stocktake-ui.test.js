import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCode, TABS, search, differences, totals, toCsv } from '../web/src/stocktakeLogic.js';

const line = (id, expected, counted, extra = {}) => ({ variant_id: id, title: `Item ${id}`, sku: 'AB1', barcode: `B${id}`, expected, counted, skipped: 0, ...extra });

test('matchCode: barcode first, else every size sharing the SKU', () => {
  const lines = [line('a', 1, null), line('b', 1, null)];
  assert.deepEqual(matchCode(lines, 'Bb').map((l) => l.variant_id), ['b']);
  assert.equal(matchCode(lines, 'ab1').length, 2);
});

test('tabs and search', () => {
  const lines = [line('a', 2, null), line('b', 0, null), line('c', 1, 1), line('d', 1, 3)];
  assert.deepEqual(['todo', 'counted', 'differ', 'all'].map((k) => lines.filter(TABS[k]).length), [1, 2, 1, 4]);
  assert.deepEqual(search(lines, 'item d').map((l) => l.variant_id), ['d']);
  assert.equal(search([line('e', 1, null, { sku: 'VIZON' })], 'vizon').length, 1);
});

test('differences: live On hand, uncounted only when zeroing, moved flag, totals skip removed rows', () => {
  const lines = [line('a', 2, null), line('b', 5, 5), line('c', 1, 4, { skipped: 1 })];
  const live = { a: 2, b: 4, c: 1 };
  assert.deepEqual(differences(lines, live, false).map((r) => [r.variant_id, r.delta, r.moved]), [['b', 1, true], ['c', 3, false]]);
  const zeroed = differences(lines, live, true);
  assert.deepEqual(zeroed.map((r) => r.variant_id), ['a', 'b', 'c']);
  assert.deepEqual(totals(zeroed), { products: 2, shortage: -2, surplus: 1 });
});

test('csv: quotes text and defuses formulas, keeps negative numbers', () => {
  const csv = toCsv([line('a', 2, 0, { title: '=1+"x"' })]);
  assert.equal(csv.split('\r\n')[1], '"\'=1+""x""","AB1","Ba",2,0,-2');
});
