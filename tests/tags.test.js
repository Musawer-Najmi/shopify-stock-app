import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packedTag, isPackedTag } from '../worker/src/tags.js';

test('packedTag formats Istanbul time like EasyScan', () => {
  assert.equal(packedTag(new Date('2026-12-16T13:54:00Z')), 'Packed at 16:54 on December 16 2026');
  assert.equal(packedTag(new Date('2026-01-05T06:07:00Z')), 'Packed at 09:07 on January 5 2026');
  assert.equal(packedTag(new Date('2026-12-31T22:30:00Z')), 'Packed at 01:30 on January 1 2027'); // Istanbul is past midnight
});

test('isPackedTag recognises only packed tags', () => {
  assert.ok(isPackedTag('Packed at 15:22 on December 15 2026'));
  assert.ok(!isPackedTag('other-tag'));
});
