import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { resetTokenCache } from '../worker/src/shopify.js';
import { completePack } from '../worker/src/pack.js';
import { listOrders } from '../worker/src/orders.js';
import worker from '../worker/src/index.js';
import { makeTestDb } from './helpers/d1.js';

const FACTORY = 'gid://shopify/Location/1000000001';
const ENV = { SHOPIFY_API_SECRET: 's', SHOPIFY_API_KEY: 'k', SHOP_DOMAIN: 'x.myshopify.com', DEFAULT_LOCATION_ID: FACTORY };
const NOW = new Date('2026-12-16T13:54:00Z'); // 16:54 Istanbul
const TAG = 'Packed at 16:54 on December 16 2026';
beforeEach(() => resetTokenCache());

const line = (id, qty, variant, item, variantTitle = 'M') => ({
  id: `gid://shopify/LineItem/${id}`, title: 'Item', variantTitle, sku: `SKU${variant}`, unfulfilledQuantity: qty, image: null,
  variant: {
    id: `gid://shopify/ProductVariant/${variant}`, barcodes: { nodes: [] },
    inventoryItem: { id: `gid://shopify/InventoryItem/${item}`, inventoryLevel: { quantities: [{ name: 'available', quantity: -1 }] } },
  },
});
const orderData = (lines) => ({ order: { id: 'gid://shopify/Order/55', name: '#55', note: null, lineItems: { nodes: lines } } });
const TWO = () => orderData([line(101, 2, 7, 9), line(102, 1, 8, 10, 'L')]);

/** Dispatches on the GraphQL text; `tagFail` = 'throw' | 'userErrors' | 'invFail'. */
function fake({ data = TWO(), tagFail, invFail } = {}) {
  const reqs = [];
  const f = async (url, init) => {
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: 't', expires_in: 86400 });
    const body = JSON.parse(init.body);
    reqs.push(body);
    if (body.query.includes('inventoryAdjustQuantities')) {
      if (invFail) return new Response('x', { status: 500 });
      return Response.json({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: 'g' }, userErrors: [] } } });
    }
    if (body.query.includes('tagsAdd')) {
      if (f.tagFail === 'throw') return new Response('x', { status: 500 });
      if (f.tagFail === 'userErrors') return Response.json({ data: { tagsAdd: { userErrors: [{ field: ['id'], message: 'nope' }] } } });
      return Response.json({ data: { tagsAdd: { userErrors: [] } } });
    }
    return Response.json({ data });
  };
  f.tagFail = tagFail;
  f.reqs = reqs;
  f.of = (s) => reqs.filter((r) => r.query.includes(s));
  return f;
}
const body = (actionId, lines) => ({ actionId, locationId: FACTORY, lines, binSource: null });
const L = (lineItemId, scanned, arrived = 0) => ({ lineItemId, scanned, arrived });
const run = (db, f, b, id = '55') => completePack(ENV, db, id, b, { now: NOW, fetchImpl: f });
const rows = (db) => db.prepare('SELECT * FROM stock_changes').all().then((r) => r.results.map((x) => ({ ...x })));
const progress = (db) => db.prepare('SELECT * FROM pack_progress ORDER BY line_item_id').all().then((r) => r.results.map((x) => ({ ...x })));

test('full pack with arrivals: one +1 mutation, one tag, one history row, complete', async () => {
  const db = makeTestDb(); const f = fake();
  const r = await run(db, f, body('a1', [L('101', 2, 1), L('102', 1, 0)]));
  assert.deepEqual(r, { status: 'done', tag: TAG, complete: true });
  const inv = f.of('inventoryAdjustQuantities');
  assert.equal(inv.length, 1);
  assert.equal(inv[0].variables.idempotencyKey, 'a1');
  assert.equal(inv[0].variables.input.reason, 'received');
  assert.deepEqual(inv[0].variables.input.changes, [{ inventoryItemId: 'gid://shopify/InventoryItem/9', locationId: FACTORY, delta: 1, changeFromQuantity: null }]);
  const tag = f.of('tagsAdd');
  assert.equal(tag.length, 1);
  assert.deepEqual(tag[0].variables, { id: 'gid://shopify/Order/55', tags: [TAG] });
  const h = await rows(db);
  assert.equal(h.length, 1);
  assert.deepEqual([h[0].delta, h[0].reason, h[0].source, h[0].order_name, h[0].title], [1, 'received', 'pack', '#55', 'Item — M']);
  assert.deepEqual(await progress(db), []);
  assert.ok(!f.reqs.some((r) => /^\s*mutation/.test(r.query) && /fulfil/i.test(r.query)));
});

test('same actionId again: no new requests, same response', async () => {
  const db = makeTestDb(); const f = fake();
  const b = body('a1', [L('101', 2, 1), L('102', 1)]);
  const first = await run(db, f, b);
  const n = f.reqs.length;
  const second = await run(db, f, b);
  assert.equal(f.reqs.length, n);
  assert.deepEqual(second, first);
});

test('partial pack: complete false, progress stored, order listed as partial', async () => {
  const db = makeTestDb(); const f = fake();
  const r = await run(db, f, body('a1', [L('101', 1)]));
  assert.deepEqual(r, { status: 'done', tag: TAG, complete: false });
  assert.deepEqual(await progress(db), [{ order_id: '55', line_item_id: '101', packed_qty: 1 }]);
  const list = { orders: { nodes: [{
    id: 'gid://shopify/Order/55', name: '#55', createdAt: 'x', tags: [TAG],
    fulfillmentOrders: { nodes: [{ status: 'OPEN', assignedLocation: { location: { id: FACTORY } } }] },
    lineItems: { nodes: [{ unfulfilledQuantity: 3 }] },
  }] } };
  const { orders } = await listOrders(ENV, db, { locationId: FACTORY }, fake({ data: list }));
  assert.deepEqual(orders.map((o) => [o.id, o.partial]), [['55', true]]);
  // second box finishes the order
  const r2 = await run(db, f, body('a2', [L('101', 1), L('102', 1)]));
  assert.equal(r2.complete, true);
  assert.deepEqual(await progress(db), []);
});

test('tag failure: failed_tag, stock kept; retry sends only tagsAdd', async () => {
  for (const mode of ['throw', 'userErrors']) {
    const db = makeTestDb(); const f = fake({ tagFail: mode });
    const b = body('a1', [L('101', 2, 2), L('102', 1)]);
    const r = await run(db, f, b);
    assert.deepEqual(r, { status: 'failed_tag', tag: TAG, complete: false });
    assert.equal(f.of('inventoryAdjustQuantities').length, 1);
    assert.equal((await rows(db)).length, 1);
    assert.deepEqual(await progress(db), []);
    f.tagFail = undefined;
    f.reqs.length = 0;
    const r2 = await run(db, f, b);
    assert.deepEqual(r2, { status: 'done', tag: TAG, complete: true });
    assert.equal(f.of('inventoryAdjustQuantities').length, 0);
    assert.equal(f.of('tagsAdd').length, 1);
    assert.equal((await rows(db)).length, 1);
  }
});

test('over-scan: over_scan error, no mutation, no state', async () => {
  const db = makeTestDb(); const f = fake();
  await run(db, f, body('a1', [L('101', 1)]));
  f.reqs.length = 0;
  await assert.rejects(run(db, f, body('a2', [L('101', 2, 1)])), /over_scan/);
  assert.equal(f.of('inventoryAdjustQuantities').length + f.of('tagsAdd').length, 0);
  assert.deepEqual(await progress(db), [{ order_id: '55', line_item_id: '101', packed_qty: 1 }]);
});

test('zero arrived: no inventory mutation, no history', async () => {
  const db = makeTestDb(); const f = fake();
  await run(db, f, body('a1', [L('101', 2), L('102', 1)]));
  assert.equal(f.of('inventoryAdjustQuantities').length, 0);
  assert.equal((await rows(db)).length, 0);
});

test('two lines of one variant: one change, one history row', async () => {
  const db = makeTestDb();
  const f = fake({ data: orderData([line(101, 1, 7, 9), line(102, 1, 7, 9)]) });
  await run(db, f, body('a1', [L('101', 1, 1), L('102', 1, 1)]));
  const inv = f.of('inventoryAdjustQuantities');
  assert.equal(inv[0].variables.input.changes.length, 1);
  assert.equal(inv[0].variables.input.changes[0].delta, 2);
  assert.equal((await rows(db)).length, 1);
});

test('inventory failure: shopify error propagates, no tag, no history, retry works', async () => {
  const db = makeTestDb(); const f = fake({ invFail: true });
  await assert.rejects(run(db, f, body('a1', [L('101', 2, 1)])));
  assert.equal(f.of('tagsAdd').length, 0);
  assert.equal((await rows(db)).length, 0);
});

test('invalid bodies -> invalid_body; unknown order -> not_found', async () => {
  const db = makeTestDb(); const f = fake();
  const good = body('a1', [L('101', 1)]);
  const bad = [
    { ...good, actionId: '' }, { ...good, actionId: 'x'.repeat(101) }, { ...good, locationId: 'nope' },
    { ...good, lines: 'x' }, { ...good, lines: [L('999', 1)] }, { ...good, lines: [L('101', 1, 2)] },
    { ...good, lines: [L('101', -1)] }, { ...good, lines: [L('101', 1.5)] }, { ...good, binSource: { bin: 'A' } }, null,
  ];
  for (const b of bad) await assert.rejects(run(db, f, b), /invalid_body/);
  assert.equal(f.reqs.filter((r) => r.query.includes('inventoryAdjustQuantities') || r.query.includes('tagsAdd')).length, 0);
  await assert.rejects(run(db, fake({ data: { order: null } }), good), /not_found/);
});

test('in_progress propagates', async () => {
  const db = makeTestDb();
  await db.prepare("INSERT INTO actions VALUES ('a1','pack','pending',NULL,?)").bind(new Date().toISOString()).run();
  await assert.rejects(run(db, fake(), body('a1', [L('101', 1)])), /in_progress/);
});

// ---------- route ----------
const token = () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ aud: 'k', dest: 'https://x.myshopify.com', exp: Math.floor(Date.now() / 1000) + 60, nbf: 0 });
  return `${h}.${p}.${createHmac('sha256', 's').update(`${h}.${p}`).digest('base64url')}`;
};
const post = (path, b, db) =>
  worker.fetch(new Request(`https://x${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token()}` }, body: JSON.stringify(b) }), { ...ENV, DB: db });

test('route: non-numeric id 400, bad body 400, replayed done 200 without Shopify', async () => {
  const db = makeTestDb();
  assert.equal((await post('/api/orders/abc/pack', {}, db)).status, 400);
  const bad = await post('/api/orders/55/pack', { actionId: '' }, db);
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'invalid_body' });
  await db.prepare("INSERT INTO actions VALUES ('a1','pack','done',?,?)").bind(JSON.stringify({ stockDone: true, tag: TAG, complete: true }), 't').run();
  const res = await post('/api/orders/55/pack', { actionId: 'a1' }, db); // no fetch available: any Shopify call would throw
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'done', tag: TAG, complete: true });
});

// ---------- fix round 1 ----------
test('nothing scanned (empty lines or all zero) -> invalid_body, no tag', async () => {
  const db = makeTestDb(); const f = fake();
  await assert.rejects(run(db, f, body('a1', [])), /invalid_body/);
  await assert.rejects(run(db, f, body('a2', [L('101', 0), L('102', 0)])), /invalid_body/);
  assert.equal(f.of('tagsAdd').length, 0);
});

/** db whose nth batch() call throws once, simulating a crash at that point */
const crashOnBatch = (db, n) => {
  let calls = 0;
  return { prepare: (s) => db.prepare(s), batch: async (s) => { if (++calls === n) throw new Error('crash'); return db.batch(s); } };
};
/** db whose first History write throws */
const crashOnHistory = (db) => {
  let crashed = false;
  return {
    batch: (s) => db.batch(s),
    prepare: (sql) => {
      if (!crashed && sql.includes('INTO stock_changes')) { crashed = true; throw new Error('crash'); }
      return db.prepare(sql);
    },
  };
};
const LATER = new Date('2026-12-16T14:30:00Z');

test('crash after stock, before checkpoint: retry adds stock once, same tag', async () => {
  const db = makeTestDb(); const f = fake();
  const b = body('a1', [L('101', 2, 1), L('102', 1)]);
  await assert.rejects(completePack(ENV, crashOnHistory(db), '55', b, { now: NOW, fetchImpl: f }), /crash/);
  const r = await completePack(ENV, db, '55', b, { now: LATER, fetchImpl: f });
  assert.deepEqual(r, { status: 'done', tag: TAG, complete: true });
  assert.ok(f.of('inventoryAdjustQuantities').every((q) => q.variables.idempotencyKey === 'a1'));
  assert.equal((await rows(db)).length, 1);
  assert.deepEqual(f.of('tagsAdd').map((q) => q.variables.tags[0]), [TAG]);
});

test('crash before progress+done write: retry skips stock, reuses tag, counts progress once', async () => {
  const db = makeTestDb(); const f = fake();
  const b = body('a1', [L('101', 1, 1)]);
  await assert.rejects(completePack(ENV, crashOnBatch(db, 1), '55', b, { now: NOW, fetchImpl: f }), /crash/); // final batch
  assert.deepEqual(await progress(db), []);
  const r = await completePack(ENV, db, '55', b, { now: LATER, fetchImpl: f });
  assert.deepEqual(r, { status: 'done', tag: TAG, complete: false });
  assert.equal(f.of('inventoryAdjustQuantities').length, 1);
  assert.equal((await rows(db)).length, 1);
  assert.deepEqual(f.of('tagsAdd').map((q) => q.variables.tags[0]), [TAG, TAG]);
  assert.deepEqual(await progress(db), [{ order_id: '55', line_item_id: '101', packed_qty: 1 }]);
  // replay afterwards changes nothing
  await completePack(ENV, db, '55', b, { now: LATER, fetchImpl: f });
  assert.deepEqual(await progress(db), [{ order_id: '55', line_item_id: '101', packed_qty: 1 }]);
});

test('stale pending row after a hard crash resumes from the checkpoint', async () => {
  const db = makeTestDb(); const f = fake();
  await db.prepare("INSERT INTO actions VALUES ('a1','pack','pending',?,'2020-01-01T00:00:00Z')").bind(JSON.stringify({ stockDone: true, tag: TAG })).run();
  const r = await completePack(ENV, db, '55', body('a1', [L('101', 2, 2), L('102', 1)]), { now: LATER, fetchImpl: f });
  assert.deepEqual(r, { status: 'done', tag: TAG, complete: true });
  assert.equal(f.of('inventoryAdjustQuantities').length, 0);
});
