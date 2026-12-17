import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCode, defaultArrived, applyScan, isComplete } from '../web/src/scan.js';

const line = (o) => ({ lineItemId: 'L1', barcodes: ['10000000000001'], sku: 'AB100 BLACK', needed: 2, packed: 0, scanned: 0, available: 5, arrivedUnits: [], ...o });
const st = (...lines) => ({ lines });

test('normalizeCode trims, strips CR/LF and leading #', () => {
  assert.equal(normalizeCode('#10050\r'), '10050');
  assert.equal(normalizeCode('  abc\n'), 'abc');
});

test('barcode match increments scanned, input not mutated', () => {
  const s = st(line());
  const copy = structuredClone(s);
  const r = applyScan(s, '10000000000001\r');
  assert.equal(r.result, 'ok');
  assert.equal(r.lineItemId, 'L1');
  assert.equal(r.state.lines[0].scanned, 1);
  assert.deepEqual(s, copy);
});

test('any of several barcodes matches', () => {
  const r = applyScan(st(line({ barcodes: ['111', '222'] })), '222');
  assert.equal(r.result, 'ok');
});

test('SKU fallback is case-insensitive when unique', () => {
  const r = applyScan(st(line()), 'ab100 black');
  assert.equal(r.result, 'ok');
  assert.equal(r.state.lines[0].scanned, 1);
});

test('shared SKU across lines is ambiguous, state unchanged', () => {
  const s = st(line(), line({ lineItemId: 'L2', barcodes: ['999'] }));
  const r = applyScan(s, 'AB100 BLACK');
  assert.equal(r.result, 'ambiguous');
  assert.deepEqual(r.state, s);
});

test('barcode wins over shared SKU', () => {
  const s = st(line(), line({ lineItemId: 'L2', barcodes: ['999'] }));
  const r = applyScan(s, '999');
  assert.equal(r.result, 'ok');
  assert.equal(r.lineItemId, 'L2');
});

test('unknown leaves state unchanged', () => {
  const s = st(line());
  const r = applyScan(s, 'nope');
  assert.equal(r.result, 'unknown');
  assert.deepEqual(r.state, s);
});

test('over-scan returns complete, no change', () => {
  const s = st(line({ needed: 1, scanned: 1 }));
  const r = applyScan(s, '10000000000001');
  assert.equal(r.result, 'complete');
  assert.equal(r.state.lines[0].scanned, 1);
});

test('packed units count toward needed', () => {
  const r = applyScan(st(line({ needed: 2, packed: 2 })), '10000000000001');
  assert.equal(r.result, 'complete');
});

test('arrivedUnits per unit follows stock shortfall', () => {
  assert.deepEqual(applyScan(st(line({ available: -1 })), '10000000000001').state.lines[0].arrivedUnits, [true]);
  assert.deepEqual(applyScan(st(line({ available: 3 })), '10000000000001').state.lines[0].arrivedUnits, [false]);
  assert.deepEqual(applyScan(st(line({ available: null })), '10000000000001').state.lines[0].arrivedUnits, [false]);
  const one = applyScan(st(line({ available: -1 })), '10000000000001');
  const two = applyScan(one.state, '10000000000001');
  assert.deepEqual(two.state.lines[0].arrivedUnits, [true, false]);
});

test('defaultArrived only when available is negative', () => {
  assert.equal(defaultArrived({ available: -1 }), true);
  assert.equal(defaultArrived({ available: 0 }), false);
  assert.equal(defaultArrived({ available: null }), false);
});

test('order number returns order; 14-digit barcode never does', () => {
  const s = st(line());
  const r = applyScan(s, '#10050\r');
  assert.equal(r.result, 'order');
  assert.deepEqual(r.state, s);
  assert.equal(applyScan(s, '10000000000002').result, 'unknown');
});

test('order-like code that is a barcode matches the barcode', () => {
  assert.equal(applyScan(st(line({ barcodes: ['10050'] })), '10050').result, 'ok');
});

test('isComplete', () => {
  assert.equal(isComplete(st(line({ needed: 2, packed: 1, scanned: 1 }))), true);
  assert.equal(isComplete(st(line({ needed: 2, scanned: 1 }))), false);
  assert.equal(isComplete(st(line({ needed: 0 }))), true);
});
