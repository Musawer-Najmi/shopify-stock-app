import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyInput, pickOrder } from '../web/src/orderSearch.js';

test('classifyInput: order numbers with and without #', () => {
  assert.deepEqual(classifyInput('#10050'), { kind: 'order', q: '10050' });
  assert.deepEqual(classifyInput(' 10050\n'), { kind: 'order', q: '10050' });
});
test('classifyInput: 14-digit barcode is not a search', () => {
  assert.equal(classifyInput('12345678901234').kind, 'barcode');
});
test('classifyInput: empty and text', () => {
  assert.equal(classifyInput('  ').kind, 'empty');
  assert.equal(classifyInput('#').kind, 'empty');
  assert.equal(classifyInput('abc-1').kind, 'text');
});
test('pickOrder: single result, exact name, or none', () => {
  const a = { id: '1', name: '#10050' }, b = { id: '2', name: '#100501' };
  assert.equal(pickOrder([b], '10050'), b);
  assert.equal(pickOrder([b, a], '10050'), a);
  assert.equal(pickOrder([a, b], '1280'), null);
  assert.equal(pickOrder([], '10050'), null);
});
