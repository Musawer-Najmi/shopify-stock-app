import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestDb } from './helpers/d1.js';
import { recordChanges, listHistory } from '../worker/src/history.js';

const base = { actionId: 'a', locationId: 'L', variantId: 'v', title: 'Item', delta: 1, reason: 'correction', source: 'quick' };

async function seeded() {
  const db = makeTestDb();
  await recordChanges(db, [
    { ...base, variantId: 'v1', title: 'Item Red M', sku: 'RED-M', delta: -1, note: 'M → L' },
    { ...base, variantId: 'v2', title: 'Item Red L', sku: 'RED-L', note: 'M → L' },
    { ...base, variantId: 'v3', title: 'Plain 100%', sku: 'P_1', source: 'pack', orderName: '#10050' },
  ]);
  return db;
}

test('listHistory newest first', async () => {
  const rows = await listHistory(await seeded());
  assert.deepEqual(rows.map((r) => r.title), ['Plain 100%', 'Item Red L', 'Item Red M']);
});

test('q finds note and order name, case-insensitive', async () => {
  const db = await seeded();
  assert.equal((await listHistory(db, { q: 'M → L' })).length, 2);
  assert.equal((await listHistory(db, { q: '#10050' })).length, 1);
  assert.equal((await listHistory(db, { q: 'red-m' })).length, 1);
});

test('% and _ in q are literal', async () => {
  const db = await seeded();
  assert.equal((await listHistory(db, { q: '%' })).length, 1);
  assert.equal((await listHistory(db, { q: 'p_1' })).length, 1);
  assert.equal((await listHistory(db, { q: 'p_' })).length, 1);
  assert.equal((await listHistory(db, { q: 'r_d' })).length, 0);
});

test('limit defaults and caps', async () => {
  const db = await seeded();
  assert.equal((await listHistory(db, { limit: 2 })).length, 2);
  assert.equal((await listHistory(db, { limit: 99999 })).length, 3);
});

test('Turkish case/diacritic-insensitive search', async () => {
  const db = makeTestDb();
  await recordChanges(db, [
    { ...base, variantId: 'v1', title: 'ŞAL SİYAH' },
    { ...base, variantId: 'v2', title: 'İÇLİK' },
  ]);
  for (const q of ['ŞAL', 'şal', 'sal', 'SAL', 'siyah']) assert.equal((await listHistory(db, { q })).length, 1, q);
  for (const q of ['içlik', 'iclik', 'İÇLİK']) assert.deepEqual((await listHistory(db, { q })).map((r) => r.title), ['İÇLİK'], q);
});

test('recordChanges twice with same rows -> one row each', async () => {
  const db = makeTestDb();
  const rows = [{ ...base, variantId: 'v1' }, { ...base, variantId: 'v2' }];
  await recordChanges(db, rows);
  await recordChanges(db, rows);
  assert.equal((await listHistory(db)).length, 2);
});
