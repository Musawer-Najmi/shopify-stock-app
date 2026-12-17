import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { resetTokenCache } from '../worker/src/shopify.js';
import { lookupVariant, quickAdjust } from '../worker/src/stock.js';
import { listHistory } from '../worker/src/history.js';
import worker from '../worker/src/index.js';
import { makeTestDb } from './helpers/d1.js';

const FACTORY = 'gid://shopify/Location/1000000001';
const ENV = { SHOPIFY_API_SECRET: 's', SHOPIFY_API_KEY: 'k', SHOP_DOMAIN: 'x.myshopify.com', DEFAULT_LOCATION_ID: FACTORY };
beforeEach(() => resetTokenCache());

const variant = (n, sku, barcodes, qty = 5) => ({
  id: `gid://shopify/ProductVariant/${n}`, title: 'M', sku, barcodes: { nodes: barcodes.map((value) => ({ value })) },
  image: null, product: { title: 'Item', featuredImage: { url: 'https://img/p.jpg' } },
  inventoryItem: { id: `gid://shopify/InventoryItem/${n}`, inventoryLevel: qty === null ? null : { quantities: [{ name: 'available', quantity: qty }] } },
});
/** search: {barcode: variants[], sku: variants[]} by the search prefix in the query variable. */
function fake({ search = {}, level = 4, invFail, levelFail } = {}) {
  const reqs = [];
  const f = async (url, init) => {
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: 't', expires_in: 86400 });
    const body = JSON.parse(init.body);
    reqs.push(body);
    if (body.query.includes('inventoryAdjustQuantities')) {
      if (invFail) return new Response('x', { status: 500 });
      return Response.json({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: 'g' }, userErrors: [] } } });
    }
    if (body.query.includes('productVariants')) {
      const kind = body.variables.query.startsWith('barcode:') ? 'barcode' : 'sku';
      return Response.json({ data: { productVariants: { nodes: search[kind] ?? [] } } });
    }
    if (levelFail) return new Response('x', { status: 500 });
    return Response.json({ data: { inventoryItem: { inventoryLevel: { quantities: [{ name: 'available', quantity: level }] } } } });
  };
  f.reqs = reqs;
  f.of = (s) => reqs.filter((r) => r.query.includes(s));
  return f;
}
const CODE = '12345678901234';
const look = (f, code = CODE, loc = FACTORY) => lookupVariant(ENV, code, loc, f);

test('lookup: exact barcode wins, sku is not queried', async () => {
  const f = fake({ search: { barcode: [variant(1, 'AB100 BLACK', [CODE, '999']), variant(2, 'AB100 BLACK', ['111'])], sku: [variant(3, 'X', [])] } });
  const r = await look(f);
  assert.deepEqual(r, { variantId: 'gid://shopify/ProductVariant/1', inventoryItemId: 'gid://shopify/InventoryItem/1', title: 'Item — M', sku: 'AB100 BLACK', barcodes: [CODE, '999'], available: 5, onHand: null, imageUrl: 'https://img/p.jpg' });
  assert.equal(f.of('productVariants').length, 1);
  assert.equal(f.reqs.at(-1).variables.query, `barcode:"${CODE}"`);
});

test('lookup: falls back to exact sku (case-insensitive); unique -> found, shared -> ambiguous, none -> not_found', async () => {
  const one = fake({ search: { sku: [variant(1, 'ab100 black', []), variant(2, 'AB100 BLACK 2', [])] } });
  assert.equal((await look(one, 'AB100 Black')).variantId, 'gid://shopify/ProductVariant/1');
  assert.equal(one.reqs.at(-1).variables.query, 'sku:"AB100 Black"');
  const many = fake({ search: { sku: [variant(1, 'S1', []), variant(2, 's1', [])] } });
  await assert.rejects(look(many, 'S1'), { code: 'ambiguous' });
  await assert.rejects(look(fake(), 'nope'), { code: 'not_found' });
});

test('lookup: trims, escapes quotes, rejects empty/too long, available null when not stocked', async () => {
  const f = fake({ search: { barcode: [variant(1, 'S', ['a"b\\'], null)] } });
  const r = await look(f, '  a"b\\ ');
  assert.equal(f.reqs.at(-1).variables.query, 'barcode:"a\\"b\\\\"');
  assert.equal(r.available, null);
  await assert.rejects(look(f, '   '), { code: 'invalid_body' });
  await assert.rejects(look(f, 'x'.repeat(65)), { code: 'invalid_body' });
});

const V = (n) => `gid://shopify/ProductVariant/${n}`;
const I = (n) => `gid://shopify/InventoryItem/${n}`;
const adj = (actionId, n, delta, extra = {}) => ({ actionId, locationId: FACTORY, variantId: V(n), inventoryItemId: I(n), title: `Item ${n}`, sku: `S${n}`, delta, ...extra });
const rows = (db) => db.prepare('SELECT * FROM stock_changes ORDER BY id').all().then((r) => r.results.map((x) => ({ ...x })));

test('adjust: -1 then +1 on two variants records two rows with note and order name; newest first in history', async () => {
  const db = makeTestDb(); const f = fake({ level: 3 });
  assert.deepEqual(await quickAdjust(ENV, db, adj('a1', 1, -1, { note: 'relabel M to L', orderName: '#55' }), { fetchImpl: f }), { available: 3 });
  await quickAdjust(ENV, db, adj('a2', 2, 1, { note: 'relabel M to L', orderName: '#55' }), { fetchImpl: f });
  const inv = f.of('inventoryAdjustQuantities');
  assert.equal(inv.length, 2);
  assert.equal(inv[0].variables.input.reason, 'correction');
  assert.equal(inv[0].variables.idempotencyKey, 'a1');
  assert.deepEqual(inv[0].variables.input.changes, [{ inventoryItemId: I(1), locationId: FACTORY, delta: -1, changeFromQuantity: null }]);
  const r = await rows(db);
  assert.deepEqual(r.map((x) => [x.variant_id, x.delta, x.reason, x.source, x.order_name, x.note]), [
    [V(1), -1, 'correction', 'quick', '#55', 'relabel M to L'],
    [V(2), 1, 'correction', 'quick', '#55', 'relabel M to L'],
  ]);
  assert.deepEqual((await listHistory(db, { q: 'RELABEL' })).map((x) => x.variant_id), [V(2), V(1)]);
});

test('adjust: invalid bodies throw invalid_body, no Shopify call', async () => {
  const db = makeTestDb(); const f = fake();
  const bads = [adj('', 1, 1), adj('x'.repeat(101), 1, 1), adj('a', 1, 0), adj('a', 1, 501), adj('a', 1, -501), adj('a', 1, 1.5),
    adj('a', 1, '2'), adj('a', 1, 1, { locationId: 'nope' }), adj('a', 1, 1, { variantId: 'v' }), adj('a', 1, 1, { inventoryItemId: 'i' }),
    adj('a', 1, 1, { note: 'x'.repeat(201) }), adj('a', 1, 1, { orderName: 'x'.repeat(21) }), adj('a', 1, 1, { title: '' }), null];
  for (const b of bads) await assert.rejects(quickAdjust(ENV, db, b, { fetchImpl: f }), { code: 'invalid_body' });
  assert.equal(f.reqs.length, 0);
  assert.equal((await rows(db)).length, 0);
});

test('adjust: same actionId twice -> one mutation, one row, same result', async () => {
  const db = makeTestDb(); const f = fake({ level: 7 });
  const a = await quickAdjust(ENV, db, adj('a1', 1, 2), { fetchImpl: f });
  const b = await quickAdjust(ENV, db, adj('a1', 1, 2), { fetchImpl: () => { throw new Error('no shopify'); } });
  assert.deepEqual(a, { available: 7 });
  assert.deepEqual(b, a);
  assert.equal(f.of('inventoryAdjustQuantities').length, 1);
  assert.equal((await rows(db)).length, 1);
});

test('adjust: Shopify failure throws and records nothing', async () => {
  const db = makeTestDb();
  await assert.rejects(quickAdjust(ENV, db, adj('a1', 1, 1), { fetchImpl: fake({ invFail: true }) }));
  assert.equal((await rows(db)).length, 0);
});

test('adjust: re-read fails after a committed change -> available null, one mutation, one row, replay offline', async () => {
  const db = makeTestDb(); const f = fake({ levelFail: true });
  const orig = console.error; console.error = () => {};
  try {
    assert.deepEqual(await quickAdjust(ENV, db, adj('a1', 1, 1), { fetchImpl: f }), { available: null });
  } finally { console.error = orig; }
  assert.equal(f.of('inventoryAdjustQuantities').length, 1);
  assert.equal((await rows(db)).length, 1);
  assert.deepEqual(await quickAdjust(ENV, db, adj('a1', 1, 1), { fetchImpl: () => { throw new Error('no shopify'); } }), { available: null });
});

// ---------- routes ----------
const token = () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ aud: 'k', dest: 'https://x.myshopify.com', exp: Math.floor(Date.now() / 1000) + 60, nbf: 0 });
  return `${h}.${p}.${createHmac('sha256', 's').update(`${h}.${p}`).digest('base64url')}`;
};
const call = (path, db, method = 'GET', b) =>
  worker.fetch(new Request(`https://x${path}`, { method, headers: { Authorization: `Bearer ${token()}` }, body: b && JSON.stringify(b) }), { ...ENV, DB: db });

test('routes: history q/limit clamp, lookup 400, adjust 400/replay/in_progress, auth required', async () => {
  const db = makeTestDb(); const f = fake();
  await quickAdjust(ENV, db, adj('a1', 1, 1, { note: 'Şal' }), { fetchImpl: f });
  await quickAdjust(ENV, db, adj('a2', 2, 1), { fetchImpl: f });
  let r = await call('/api/history?q=sal&limit=0', db);
  assert.deepEqual((await r.json()).rows.map((x) => x.action_id), ['a1']);
  r = await call('/api/history?limit=1', db);
  assert.deepEqual((await r.json()).rows.map((x) => x.action_id), ['a2']);
  assert.equal((await call('/api/history', db)).status, 200);
  assert.equal((await worker.fetch(new Request('https://x/api/history'), { ...ENV, DB: db })).status, 401);

  assert.equal((await call('/api/variants/lookup?code=', db)).status, 400);
  assert.equal((await call('/api/variants/lookup?code=1&location=bad', db)).status, 400);
  r = await call('/api/stock/adjust', db, 'POST', adj('a3', 1, 0));
  assert.deepEqual([r.status, await r.json()], [400, { error: 'invalid_body' }]);

  await db.prepare("INSERT INTO actions VALUES ('d1','quick','done',?,?)").bind(JSON.stringify({ available: 9 }), 't').run();
  r = await call('/api/stock/adjust', db, 'POST', adj('d1', 1, 1)); // no fetch stub: a Shopify call would fail
  assert.deepEqual([r.status, await r.json()], [200, { available: 9 }]);

  await db.prepare("INSERT INTO actions VALUES ('p1','quick','pending',NULL,?)").bind(new Date().toISOString()).run();
  r = await call('/api/stock/adjust', db, 'POST', adj('p1', 1, 1));
  assert.deepEqual([r.status, await r.json()], [409, { error: 'in_progress' }]);
});
