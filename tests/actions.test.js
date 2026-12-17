import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeTestDb } from './helpers/d1.js';
import { runOnce } from '../worker/src/actions.js';
import { adjustStock } from '../worker/src/inventory.js';
import { resetTokenCache } from '../worker/src/shopify.js';

const ENV = { SHOPIFY_API_SECRET: 's', SHOPIFY_API_KEY: 'k', SHOP_DOMAIN: 'x.myshopify.com' };
const status = async (db, id) => (await db.prepare('SELECT status FROM actions WHERE id=?').bind(id).first()).status;

test('same id twice: fn once, second is replay with stored result', async () => {
  const db = makeTestDb();
  let calls = 0;
  const fn = async () => (calls++, { status: 'done', result: { a: 1 } });
  const first = await runOnce(db, { id: 'x', kind: 'pack' }, fn);
  const second = await runOnce(db, { id: 'x', kind: 'pack' }, fn);
  assert.equal(calls, 1);
  assert.deepEqual(first, { status: 'done', result: { a: 1 }, replay: false });
  assert.deepEqual(second, { status: 'done', result: { a: 1 }, replay: true });
});

test('throwing fn leaves status failed, rethrows, and can be retried', async () => {
  const db = makeTestDb();
  await assert.rejects(runOnce(db, { id: 'x', kind: 'pack' }, async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await status(db, 'x'), 'failed');
  const r = await runOnce(db, { id: 'x', kind: 'pack' }, async (prev) => ({ status: 'done', result: { prev } }));
  assert.deepEqual(r.result, { prev: null });
});

test('failed_tag re-runs fn with the stored result', async () => {
  const db = makeTestDb();
  await runOnce(db, { id: 'x', kind: 'pack' }, async () => ({ status: 'failed_tag', result: { stock: 'saved' } }));
  assert.equal(await status(db, 'x'), 'failed_tag');
  let seen;
  const r = await runOnce(db, { id: 'x', kind: 'pack' }, async (prev) => ((seen = prev), { status: 'done', result: { ok: 1 } }));
  assert.deepEqual(seen, { stock: 'saved' });
  assert.equal(r.replay, false);
  assert.equal(await status(db, 'x'), 'done');
});

test('pending row (crashed run) re-runs fn', async () => {
  const db = makeTestDb();
  await db.prepare("INSERT INTO actions VALUES ('x','pack','pending',NULL,'t')").run();
  const r = await runOnce(db, { id: 'x', kind: 'pack' }, async () => ({ status: 'done', result: 1 }));
  assert.equal(r.replay, false);
});

// ---------- adjustStock ----------
beforeEach(() => resetTokenCache());
function fakeFetch(gql) {
  const reqs = [];
  const f = async (url, init) => {
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: 't', expires_in: 86400 });
    reqs.push(JSON.parse(init.body));
    return Response.json({ data: gql });
  };
  f.reqs = reqs;
  return f;
}
const args = { actionId: 'act1', locationId: 'gid://shopify/Location/1', reason: 'received' };

test('adjustStock: one request, both changes, idempotency key, zero delta skipped', async () => {
  const f = fakeFetch({ inventoryAdjustQuantities: { userErrors: [] } });
  await adjustStock(ENV, { ...args, changes: [{ inventoryItemId: 'i1', delta: 1 }, { inventoryItemId: 'i2', delta: -2 }, { inventoryItemId: 'i3', delta: 0 }] }, f);
  assert.equal(f.reqs.length, 1);
  const v = f.reqs[0].variables;
  assert.equal(v.idempotencyKey, 'act1');
  assert.match(f.reqs[0].query, /@idempotent\(key: \$idempotencyKey\)/);
  assert.equal(v.input.name, 'available');
  assert.equal(v.input.referenceDocumentUri, 'gid://stock-app/Action/act1');
  assert.deepEqual(v.input.changes, [
    { inventoryItemId: 'i1', locationId: args.locationId, delta: 1, changeFromQuantity: null },
    { inventoryItemId: 'i2', locationId: args.locationId, delta: -2, changeFromQuantity: null },
  ]);
});

test('adjustStock: all-zero changes make no request', async () => {
  const f = fakeFetch({});
  await adjustStock(ENV, { ...args, changes: [{ inventoryItemId: 'i1', delta: 0 }] }, f);
  assert.equal(f.reqs.length, 0);
});

test('adjustStock: userErrors throw inventory_failed', async () => {
  const f = fakeFetch({ inventoryAdjustQuantities: { userErrors: [{ code: 'X', field: [], message: 'nope' }] } });
  await assert.rejects(adjustStock(ENV, { ...args, changes: [{ inventoryItemId: 'i1', delta: 1 }] }, f), /^Error: inventory_failed:nope/);
});

test('fresh pending row -> in_progress, fn not called', async () => {
  const db = makeTestDb();
  await db.prepare("INSERT INTO actions VALUES ('x','pack','pending',NULL,?)").bind(new Date().toISOString()).run();
  let calls = 0;
  await assert.rejects(runOnce(db, { id: 'x', kind: 'pack' }, async () => (calls++, { status: 'done' })), /in_progress/);
  assert.equal(calls, 0);
});

test('2-minute-old pending row re-runs fn', async () => {
  const db = makeTestDb();
  await db.prepare("INSERT INTO actions VALUES ('x','pack','pending',NULL,?)").bind(new Date(Date.now() - 120_000).toISOString()).run();
  const r = await runOnce(db, { id: 'x', kind: 'pack' }, async () => ({ status: 'done', result: 1 }));
  assert.equal(r.replay, false);
});

test('throwing fn on failed_tag row keeps stored result', async () => {
  const db = makeTestDb();
  await runOnce(db, { id: 'x', kind: 'pack' }, async () => ({ status: 'failed_tag', result: { stock: 'saved' } }));
  await assert.rejects(runOnce(db, { id: 'x', kind: 'pack' }, async () => { throw new Error('boom'); }), /boom/);
  const row = await db.prepare('SELECT status, result FROM actions WHERE id=?').bind('x').first();
  assert.equal(row.status, 'failed');
  assert.deepEqual(JSON.parse(row.result), { stock: 'saved' });
});

test('adjustStock: missing payload throws inventory_failed:no_payload', async () => {
  const f = fakeFetch({});
  await assert.rejects(adjustStock(ENV, { ...args, changes: [{ inventoryItemId: 'i1', delta: 1 }] }, f), /inventory_failed:no_payload/);
});
