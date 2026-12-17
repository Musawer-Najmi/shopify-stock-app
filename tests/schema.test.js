import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestDb } from './helpers/d1.js';

test('each table stores and returns a row', async () => {
  const db = makeTestDb();
  await db.prepare('INSERT INTO actions (id,kind,status,result,created_at) VALUES (?,?,?,?,?)')
    .bind('a1', 'pack', 'done', '{}', '2026-12-17T10:00:00Z').run();
  assert.equal((await db.prepare('SELECT * FROM actions WHERE id=?').bind('a1').first()).status, 'done');

  await db.prepare('INSERT INTO pack_progress VALUES (?,?,?)').bind('o1', 'l1', 2).run();
  assert.equal((await db.prepare('SELECT packed_qty FROM pack_progress').first()).packed_qty, 2);

  await db.prepare(`INSERT INTO stock_changes
    (action_id,created_at,location_id,variant_id,title,sku,delta,reason,source,order_name,note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .bind('a1', '2026-12-17T10:00:00Z', 'loc', 'v1', 'Item', 'SKU1', 1, 'received', 'pack', '#1001', null).run();
  const { results } = await db.prepare('SELECT * FROM stock_changes').all();
  assert.equal(results.length, 1);
  assert.equal(results[0].delta, 1);
});

test('duplicate actions.id throws', async () => {
  const db = makeTestDb();
  const ins = () => db.prepare('INSERT INTO actions (id,kind,status,created_at) VALUES (?,?,?,?)')
    .bind('dup', 'pack', 'pending', 't').run();
  await ins();
  await assert.rejects(ins);
});
