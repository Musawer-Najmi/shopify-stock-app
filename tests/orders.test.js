import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { resetTokenCache } from '../worker/src/shopify.js';
import { listOrders, getOrder } from '../worker/src/orders.js';
import worker from '../worker/src/index.js';
import { makeTestDb } from './helpers/d1.js';

const FACTORY = 'gid://shopify/Location/1000000001';
const EA = 'gid://shopify/Location/1000000002';
const ENV = { SHOPIFY_API_SECRET: 's', SHOPIFY_API_KEY: 'k', SHOP_DOMAIN: 'x.myshopify.com', DEFAULT_LOCATION_ID: FACTORY };
beforeEach(() => resetTokenCache());

function fakeFetch(data) {
  const bodies = [];
  const f = async (url, init) => {
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: 't', expires_in: 86400 });
    bodies.push(JSON.parse(init.body));
    return Response.json({ data });
  };
  f.bodies = bodies;
  return f;
}

const fo = (loc, status = 'OPEN') => ({ status, assignedLocation: { location: { id: loc } } });
const order = (n, tags, fos) => ({
  id: `gid://shopify/Order/${n}`, name: `#${n}`, createdAt: '2026-12-16T10:00:00Z', tags,
  fulfillmentOrders: { nodes: fos },
  lineItems: { nodes: [{ unfulfilledQuantity: 2 }, { unfulfilledQuantity: 1 }, { unfulfilledQuantity: 0 }] },
});
const LIST = {
  orders: { nodes: [
    order(1, [], [fo(FACTORY)]),
    order(2, ['Packed at 16:54 on December 16 2026'], [fo(FACTORY)]),
    order(3, ['Packed at 16:54 on December 16 2026'], [fo(FACTORY, 'IN_PROGRESS')]),
    order(4, [], [fo(EA)]),
    order(5, [], [fo(FACTORY, 'CLOSED')]),
  ] },
};

test('list: marks EasyScan-packed, keeps partial, filters by location and status', async () => {
  const db = makeTestDb();
  await db.prepare("INSERT INTO pack_progress VALUES ('3','11',1)").run();
  const { orders } = await listOrders(ENV, db, { locationId: FACTORY }, fakeFetch(LIST));
  assert.deepEqual(orders.map((o) => [o.id, o.partial, o.packed, o.itemCount]), [['1', false, false, 3], ['2', false, true, 3], ['3', true, false, 3]]);
  const ea = await listOrders(ENV, db, { locationId: EA }, fakeFetch(LIST));
  assert.deepEqual(ea.orders.map((o) => o.id), ['4']);
});

test('list: q "#10050" sends name:10050', async () => {
  const f = fakeFetch(LIST);
  await listOrders(ENV, makeTestDb(), { locationId: FACTORY, q: '#10050' }, f);
  assert.equal(f.bodies[0].variables.query, 'status:open fulfillment_status:unfulfilled name:10050');
});

const line = (id, qty, extra = {}) => ({
  id: `gid://shopify/LineItem/${id}`, title: 'Item', variantTitle: 'M', sku: 'AB100', unfulfilledQuantity: qty,
  image: { url: 'https://img/x.jpg' },
  variant: {
    id: 'gid://shopify/ProductVariant/7', barcodes: { nodes: [{ value: '8690001' }] },
    inventoryItem: { id: 'gid://shopify/InventoryItem/9', inventoryLevel: { quantities: [{ name: 'available', quantity: -2 }] } },
  },
  ...extra,
});

test('detail: maps lines, packed, available, nulls; omits fully fulfilled', async () => {
  const db = makeTestDb();
  await db.prepare("INSERT INTO pack_progress VALUES ('55','101',1)").run();
  const data = { order: { id: 'gid://shopify/Order/55', name: '#55', note: 'chest 100', lineItems: { nodes: [
    line(101, 2),
    line(102, 1, { image: null, variant: { id: 'gid://shopify/ProductVariant/8', barcodes: { nodes: [] }, inventoryItem: { id: 'gid://shopify/InventoryItem/10', inventoryLevel: null } } }),
    line(103, 1, { variant: null }),
    line(104, 0),
  ] } } };
  const o = await getOrder(ENV, db, '55', FACTORY, fakeFetch(data));
  assert.equal(o.id, '55'); assert.equal(o.gid, 'gid://shopify/Order/55'); assert.equal(o.note, 'chest 100');
  assert.deepEqual(o.lines.map((l) => l.lineItemId), ['101', '102', '103']);
  assert.deepEqual(o.lines[0], {
    lineItemId: '101', variantId: 'gid://shopify/ProductVariant/7', inventoryItemId: 'gid://shopify/InventoryItem/9',
    title: 'Item', variantTitle: 'M', sku: 'AB100', barcodes: ['8690001'], imageUrl: 'https://img/x.jpg',
    needed: 2, packed: 1, available: -2, bins: [],
  });
  assert.equal(o.lines[1].available, null); assert.equal(o.lines[1].imageUrl, null);
  assert.deepEqual(o.lines[2].barcodes, []); assert.equal(o.lines[2].variantId, null);
});

test('detail: unknown order -> null', async () => {
  assert.equal(await getOrder(ENV, makeTestDb(), '9', FACTORY, fakeFetch({ order: null })), null);
});

test('route: non-numeric id -> 400', async () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ aud: 'k', dest: 'https://x.myshopify.com', exp: Math.floor(Date.now() / 1000) + 60, nbf: 0 });
  const tok = `${h}.${p}.${createHmac('sha256', 's').update(`${h}.${p}`).digest('base64url')}`;
  const res = await worker.fetch(new Request('https://x/api/orders/abc', { headers: { Authorization: `Bearer ${tok}` } }), ENV);
  assert.equal(res.status, 400);
});
