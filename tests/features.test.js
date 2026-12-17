import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { resetTokenCache } from '../worker/src/shopify.js';
import { updateInventory } from '../worker/src/update.js';
import { createBin, putAway, moveFromBin, getBin, outOfSync, deleteBin } from '../worker/src/bins.js';
import { savePurchaseOrder, setPurchaseOrderStatus, receivePurchaseOrder, getPurchaseOrder } from '../worker/src/po.js';
import { createStocktake, setCount, applyStocktake, getStocktake, loadProducts, liveLevels, deleteStocktake } from '../worker/src/stocktake.js';
import { assignBarcodes, internalEan13 } from '../worker/src/barcodes.js';
import { completePack } from '../worker/src/pack.js';
import { listOrders } from '../worker/src/orders.js';
import { addUnit, applyScan } from '../web/src/scan.js';
import { initialState, packBody, outcome } from '../web/src/packLogic.js';
import worker from '../worker/src/index.js';
import { makeTestDb } from './helpers/d1.js';

const FACTORY = 'gid://shopify/Location/1000000001';
const ENV = { SHOPIFY_API_SECRET: 's', SHOPIFY_API_KEY: 'k', SHOP_DOMAIN: 'x.myshopify.com', DEFAULT_LOCATION_ID: FACTORY };
beforeEach(() => resetTokenCache());

const V = (n) => `gid://shopify/ProductVariant/${n}`;
const I = (n) => `gid://shopify/InventoryItem/${n}`;
const item = (n, qty) => ({ variantId: V(n), inventoryItemId: I(n), title: `Item ${n}`, sku: `S${n}`, qty });

/** A tiny stock ledger standing in for Shopify: levels[n] = {on, committed}. */
function shop(levels = {}, { refuse = false, data } = {}) {
  const reqs = [];
  const keys = new Set();
  const f = async (url, init) => {
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: 't', expires_in: 86400 });
    const body = JSON.parse(init.body);
    reqs.push(body);
    const q = body.query;
    if (q.includes('inventoryAdjustQuantities')) {
      if (f.refuse) return Response.json({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ message: 'changed' }] } } });
      if (!keys.has(body.variables.idempotencyKey)) {
        keys.add(body.variables.idempotencyKey);
        for (const c of body.variables.input.changes) f.levels[c.inventoryItemId.split('/').pop()].on += c.delta;
      }
      if (f.dropReply) { f.dropReply = false; return new Response('x', { status: 500 }); }
      return Response.json({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: 'g' }, userErrors: [] } } });
    }
    if (q.includes('on InventoryItem')) {
      return Response.json({ data: { nodes: body.variables.ids.map((id) => {
        const l = f.levels[id.split('/').pop()];
        return { id, inventoryLevel: l ? { quantities: [{ name: 'available', quantity: l.on - l.committed }, { name: 'on_hand', quantity: l.on }] } : null };
      }) } });
    }
    return Response.json({ data: data(body) });
  };
  Object.assign(f, { reqs, levels, refuse, dropReply: false });
  f.of = (s) => reqs.filter((r) => r.query.includes(s));
  return f;
}
const rows = async (db) => (await db.prepare('SELECT * FROM stock_changes ORDER BY id').all()).results.map((r) => ({ ...r }));
const update = (db, f, actionId, mode, lines) => updateInventory(ENV, db, { actionId, locationId: FACTORY, mode, lines }, { fetchImpl: f });

test('set: change is counted minus On hand, checked against available', async () => {
  const db = makeTestDb(); const f = shop({ 1: { on: 5, committed: 2 } });
  assert.deepEqual(await update(db, f, 'a', 'set', [item(1, 3)]), { changed: 1 });
  assert.equal(f.levels[1].on, 3);
  assert.deepEqual(f.of('inventoryAdjustQuantities')[0].variables.input.changes[0], { inventoryItemId: I(1), locationId: FACTORY, delta: -2, changeFromQuantity: 3 });
  assert.deepEqual((await rows(db)).map((r) => [r.delta, r.source]), [[-2, 'update']]);
});

test('set: a lost reply retried with the same id changes stock once and still logs it', async () => {
  const db = makeTestDb(); const f = shop({ 1: { on: 5, committed: 0 } });
  f.dropReply = true;
  await assert.rejects(update(db, f, 'a', 'set', [item(1, 8)]));
  assert.equal(f.levels[1].on, 8);
  await update(db, f, 'a', 'set', [item(1, 8)]);
  await update(db, f, 'a', 'set', [item(1, 8)]);
  assert.equal(f.levels[1].on, 8);
  assert.deepEqual((await rows(db)).map((r) => r.delta), [3]);
});

test('refused by Shopify: stock_changed, nothing logged, next try reads fresh numbers', async () => {
  const db = makeTestDb(); const f = shop({ 1: { on: 5, committed: 0 } }, { refuse: true });
  await assert.rejects(update(db, f, 'a', 'set', [item(1, 8)]), { code: 'stock_changed' });
  assert.deepEqual(await rows(db), []);
  f.refuse = false; f.levels[1].on = 7;
  await update(db, f, 'a', 'set', [item(1, 8)]);
  assert.equal(f.levels[1].on, 8);
});

test('add merges repeated rows; bad bodies are rejected without a Shopify call', async () => {
  const db = makeTestDb(); const f = shop({ 1: { on: 0, committed: 1 } });
  await update(db, f, 'a', 'add', [item(1, 2), item(1, 1)]);
  assert.equal(f.levels[1].on, 3);
  const n = f.reqs.length;
  for (const [mode, qty] of [['add', 0], ['subtract', -1], ['set', 1.5], ['nope', 1]]) {
    await assert.rejects(update(db, f, 'b', mode, [item(1, qty)]), { code: 'invalid_body' });
  }
  assert.equal(f.reqs.length, n);
});

test('bins: cannot exceed On hand; move keeps totals; subtracting lowers bins', async () => {
  const db = makeTestDb(); const f = shop({ 1: { on: 5, committed: 0 } });
  const a = await createBin(db, { locationId: FACTORY, code: 'a-01' });
  const b = await createBin(db, { locationId: FACTORY, code: 'B-01' });
  assert.equal(a.code, 'A-01');
  await assert.rejects(createBin(db, { locationId: FACTORY, code: 'A-01' }), { code: 'exists' });

  await putAway(ENV, db, a.id, { actionId: 'p1', lines: [item(1, 4)] }, f);
  await putAway(ENV, db, a.id, { actionId: 'p1', lines: [item(1, 4)] }, f); // retry adds nothing
  await assert.rejects(putAway(ENV, db, b.id, { actionId: 'p2', lines: [item(1, 2)] }, f), { code: 'over_on_hand' });

  await moveFromBin(db, a.id, { actionId: 'm1', variantId: V(1), qty: 1, toBinId: b.id });
  await assert.rejects(moveFromBin(db, a.id, { actionId: 'm2', variantId: V(1), qty: 4, toBinId: b.id }), { code: 'not_enough' });
  assert.deepEqual([(await getBin(db, a.id)).items[0].qty, (await getBin(db, b.id)).items[0].qty], [3, 1]);

  f.levels[1].on = 3; // sold outside the app
  assert.deepEqual((await outOfSync(ENV, db, FACTORY, f)).items.map((i) => [i.inBins, i.onHand]), [[4, 3]]);

  await update(db, f, 'u1', 'subtract', [item(1, 2)]); // on hand 1: fullest bin goes first
  assert.deepEqual((await getBin(db, a.id)).items, []);
  assert.equal((await getBin(db, b.id)).items[0].qty, 1);
});

test('purchase order: partial then full receive, replay safe, no over-receive, optional bin', async () => {
  const db = makeTestDb(); const f = shop({ 1: { on: 0, committed: 0 } });
  const po = await savePurchaseOrder(db, null, { supplier: 'SUPPLIER A', locationId: FACTORY, reference: 'STOK', lines: [item(1, 5)] });
  const receive = (actionId, qty, binId) => receivePurchaseOrder(ENV, db, po.id, { actionId, lines: [{ variantId: V(1), qty }], binId }, { fetchImpl: f });
  await assert.rejects(receive('r0', 1), { code: 'not_open' });
  await setPurchaseOrderStatus(db, po.id, 'ordered');
  await assert.rejects(savePurchaseOrder(db, po.id, { supplier: 'x', locationId: FACTORY, lines: [] }), { code: 'not_open' });

  const bin = await createBin(db, { locationId: FACTORY, code: 'A' });
  await receive('r1', 3, bin.id);
  await receive('r1', 3, bin.id); // same submit again
  assert.equal(f.levels[1].on, 3);
  assert.equal((await getBin(db, bin.id)).items[0].qty, 3);
  assert.equal((await getPurchaseOrder(db, po.id)).status, 'partial');
  await assert.rejects(receive('r2', 3), { code: 'over_receive' });

  await receive('r3', 2);
  await receive('r3', 2); // replay after the order is already complete
  const after = await getPurchaseOrder(db, po.id);
  assert.deepEqual([after.status, after.lines[0].received, f.levels[1].on], ['received', 5, 5]);
  assert.deepEqual((await rows(db)).map((r) => [r.delta, r.reason, r.source]), [[3, 'received', 'po'], [2, 'received', 'po']]);
});

const levelPage = (items, next) => ({ location: { inventoryLevels: { pageInfo: { hasNextPage: Boolean(next), endCursor: next }, nodes: items.map(([n, onHand, status = 'ACTIVE', tracked = true]) => ({
  quantities: [{ name: 'on_hand', quantity: onHand }],
  item: { id: I(n), tracked, variant: { id: V(n), title: 'M', sku: `S${n}`, barcodes: { nodes: [{ value: `B${n}` }] }, product: { title: `Item ${n}`, status } } },
})) } } });

test('stocktake: loads every page; skips untracked and empty archived; leaves uncounted alone by default', async () => {
  const db = makeTestDb();
  const f = shop({ 1: { on: 5, committed: 0 }, 2: { on: 2, committed: 0 } }, { data: (b) => (b.variables.after
    ? levelPage([[2, 2], [3, 0, 'ARCHIVED'], [4, 1, 'ACTIVE', false]], null) : levelPage([[1, 5]], 'c')) });
  const { id } = await createStocktake(db, { locationId: FACTORY, name: 'rail 1' });
  const first = await loadProducts(ENV, db, id, {}, f);
  assert.deepEqual(first, { next: 'c', products: 1 });
  assert.equal((await getStocktake(db, id)).loaded, 0);
  await assert.rejects(applyStocktake(ENV, db, id, { actionId: 'z', zeroUncounted: true }, { fetchImpl: f }), { code: 'invalid_body' });
  assert.deepEqual(await loadProducts(ENV, db, id, { after: 'c' }, f), { next: null, products: 2 });

  await setCount(db, id, { variantId: V(1), counted: 4 });
  await loadProducts(ENV, db, id, {}, f); // refreshing keeps the count
  const st = await getStocktake(db, id);
  assert.deepEqual(st.lines.map((l) => [l.expected, l.counted]), [[5, 4], [2, null]]);
  assert.deepEqual((await liveLevels(ENV, db, id, { variantIds: [V(1), V(2)] }, f)).onHand, { [V(1)]: 5, [V(2)]: 2 });

  assert.deepEqual(await applyStocktake(ENV, db, id, { actionId: 's1' }, { fetchImpl: f }), { changed: 1, remaining: 0 });
  assert.deepEqual([f.levels[1].on, f.levels[2].on], [4, 2]);
  assert.deepEqual(await applyStocktake(ENV, db, id, { actionId: 's1' }, { fetchImpl: f }), { changed: 1, remaining: 0 });
  await assert.rejects(applyStocktake(ENV, db, id, { actionId: 's2' }, { fetchImpl: f }), { code: 'not_open' });
  await assert.rejects(setCount(db, id, { variantId: V(1), counted: 1 }), { code: 'not_open' });
});

test('stocktake: set-to-0 runs in batches, respects removed rows and survives a lost reply', async () => {
  const many = Array.from({ length: 150 }, (_, i) => i + 1);
  const db = makeTestDb();
  const f = shop(Object.fromEntries(many.map((n) => [n, { on: 1, committed: 0 }])), { data: () => levelPage(many.map((n) => [n, 1]), null) });
  const { id } = await createStocktake(db, { locationId: FACTORY, name: 'full' });
  await loadProducts(ENV, db, id, {}, f);
  await setCount(db, id, { variantId: V(1), counted: 3 });
  await setCount(db, id, { variantId: V(2), skipped: true });
  const apply = (actionId) => applyStocktake(ENV, db, id, { actionId, zeroUncounted: true }, { fetchImpl: f });

  f.dropReply = true;
  await assert.rejects(apply('b1'));
  await assert.rejects(setCount(db, id, { variantId: V(3), counted: 1 }), { code: 'not_open' });
  await assert.rejects(deleteStocktake(db, id), { code: 'not_open' });
  const one = await apply('b1');
  assert.equal(one.remaining, 49);
  assert.equal((await apply('b2')).remaining, 0);
  assert.equal((await getStocktake(db, id)).status, 'applied');
  assert.deepEqual([f.levels[1].on, f.levels[2].on, f.levels[3].on, f.levels[150].on], [3, 1, 0, 0]);
  assert.equal((await rows(db)).length, 149);
});

test('barcodes: valid EAN-13, same variant keeps its code, existing barcodes untouched', async () => {
  assert.equal(internalEan13(1), '2000000000015');
  const db = makeTestDb();
  const f = shop({}, { data: (b) => (b.query.includes('nodes(ids')
    ? { nodes: [{ id: V(1), barcodes: { nodes: [] }, product: { id: 'p' } }, { id: V(2), barcodes: { nodes: [{ value: 'x' }] }, product: { id: 'p' } }] }
    : { productVariantsBulkUpdate: { userErrors: [] } }) });
  const run = () => assignBarcodes(ENV, db, { variantIds: [V(1), V(2)] }, f);
  const first = await run();
  assert.deepEqual(first, { assigned: [{ variantId: V(1), barcode: '2000000000015' }] });
  assert.deepEqual(await run(), first);
  assert.deepEqual(f.of('productVariantsBulkUpdate')[0].variables.variants, [{ id: V(1), barcodes: [{ value: '2000000000015' }] }]);
});

const orderLine = (lineId, qty, n, available) => ({
  id: `gid://shopify/LineItem/${lineId}`, title: 'Item', variantTitle: 'M', sku: 'S', unfulfilledQuantity: qty, image: null,
  variant: { id: V(n), barcodes: { nodes: [] }, inventoryItem: { id: I(n), inventoryLevel: { quantities: [{ name: 'available', quantity: available }] } } },
});

test('pack: shelf units leave the chosen bin once, arrived units do not', async () => {
  const db = makeTestDb();
  const bin = await createBin(db, { locationId: FACTORY, code: 'A' });
  await putAway(ENV, db, bin.id, { actionId: 'p', lines: [item(7, 1)] }, shop({ 7: { on: 3, committed: 0 } }));
  const f = shop({ 7: { on: 1, committed: 3 } }, { data: (b) => (b.query.includes('tagsAdd')
    ? { tagsAdd: { userErrors: [] } }
    : { order: { id: 'gid://shopify/Order/55', name: '#55', note: null, lineItems: { nodes: [orderLine(101, 3, 7, -2)] } } }) });
  const body = { actionId: 'k', locationId: FACTORY, binSource: null, lines: [{ lineItemId: '101', scanned: 3, arrived: 2, binId: bin.id }] };
  await completePack(ENV, db, '55', body, { fetchImpl: f });
  await completePack(ENV, db, '55', body, { fetchImpl: f });
  assert.deepEqual((await getBin(db, bin.id)).items, []);
  assert.equal(f.levels[7].on, 3);
});

test('orders waiting for a product: only unpacked units count, oldest first, later pages included', async () => {
  const db = makeTestDb();
  await db.prepare("INSERT INTO pack_progress VALUES ('2','21',1)").run();
  const order = (id, lines) => ({ id: `gid://shopify/Order/${id}`, name: `#${id}`, createdAt: 't', tags: [],
    fulfillmentOrders: { nodes: [{ status: 'OPEN', assignedLocation: { location: { id: FACTORY } } }] },
    lineItems: { nodes: lines.map(([l, v]) => ({ id: `gid://shopify/LineItem/${l}`, unfulfilledQuantity: 1, variant: { id: V(v) } })) } });
  const f = shop({}, { data: (b) => ({ orders: b.variables.after
    ? { pageInfo: { hasNextPage: false }, nodes: [order(1, [[11, 7]])] }
    : { pageInfo: { hasNextPage: true, endCursor: 'c' }, nodes: [order(3, [[31, 7]]), order(2, [[21, 7]]), order(4, [[41, 8]])] } }) });
  const { orders } = await listOrders(ENV, db, { variantId: V(7) }, f);
  assert.deepEqual(orders.map((o) => o.id), ['1', '3']);
});

test('scan state: bin stock is used before "arrived"; confirm item counts without a barcode', () => {
  const line = { lineItemId: '1', barcodes: ['111'], sku: 'S', needed: 2, packed: 0, available: -2, bins: [{ binId: 9, code: 'A', qty: 1 }] };
  let s = initialState({ lines: [line] });
  s = applyScan(s, '111').state;
  s = addUnit(s, '1').state;
  assert.deepEqual(s.lines[0].arrivedUnits, [false, true]);
  assert.deepEqual(packBody(s, 'a', FACTORY).lines, [{ lineItemId: '1', scanned: 2, arrived: 1, binId: 9 }]);
  assert.equal(addUnit(s, '1').result, 'complete');
  assert.equal(outcome(undefined, { status: 409, code: 'over_on_hand' }).keep, false);
});

test('routes: new endpoints need a session; a bin can be made and listed; bad input is 400', async () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = `${b64({ alg: 'HS256' })}.${b64({ aud: 'k', dest: 'https://x.myshopify.com', exp: Math.floor(Date.now() / 1000) + 60 })}`;
  const token = `${head}.${createHmac('sha256', 's').update(head).digest('base64url')}`;
  const env = { ...ENV, DB: makeTestDb() };
  const call = (path, body, auth = true) => worker.fetch(new Request(`https://x${path}`, {
    method: body ? 'POST' : 'GET', headers: auth ? { Authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body),
  }), env);
  for (const p of ['/api/bins', '/api/pos', '/api/stocktakes', '/api/orders/waiting?code=1', '/api/barcodes/missing']) {
    assert.equal((await call(p, null, false)).status, 401, p);
  }
  assert.equal((await call('/api/bins', { locationId: FACTORY, code: 'A-01' })).status, 200);
  assert.equal((await call('/api/bins', { locationId: FACTORY, code: 'A-01' })).status, 409);
  assert.equal((await (await call('/api/bins')).json()).bins[0].code, 'A-01');
  assert.equal((await call('/api/inventory/update', { nope: 1 })).status, 400);
  assert.equal((await call('/api/pos/99')).status, 404);
});

test('delete bin: its contents go, other bins stay, a second delete is not_found', async () => {
  const db = makeTestDb(); const f = shop({ 1: { on: 5, committed: 0 } });
  const a = await createBin(db, { locationId: FACTORY, code: 'A' });
  const b = await createBin(db, { locationId: FACTORY, code: 'B' });
  await putAway(ENV, db, a.id, { actionId: 'p1', lines: [item(1, 2)] }, f);
  await putAway(ENV, db, b.id, { actionId: 'p2', lines: [item(1, 1)] }, f);
  const writes = f.of('inventoryAdjustQuantities').length;
  await deleteBin(db, a.id);
  await assert.rejects(getBin(db, a.id), { code: 'not_found' });
  await assert.rejects(deleteBin(db, a.id), { code: 'not_found' });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM bin_items').first()).n, 1);
  assert.equal((await getBin(db, b.id)).items[0].qty, 1);
  assert.equal(f.of('inventoryAdjustQuantities').length, writes);
});

test('list shows only what Shopify calls Unfulfilled; a packed order cannot be packed again', async () => {
  const db = makeTestDb();
  const order = (id, status, tags) => ({ id: `gid://shopify/Order/${id}`, name: `#${id}`, createdAt: 't', tags, displayFulfillmentStatus: status,
    fulfillmentOrders: { nodes: [{ status: 'OPEN', assignedLocation: { location: { id: FACTORY } } }] },
    lineItems: { nodes: [{ id: `gid://shopify/LineItem/${id}`, unfulfilledQuantity: 1, variant: { id: V(7) } }] } });
  const tag = 'Packed at 10:00 on December 17 2026';
  const list = shop({}, { data: () => ({ orders: { nodes: [
    order(1, 'UNFULFILLED', []), order(2, 'PARTIALLY_FULFILLED', []), order(3, 'FULFILLMENT_NOT_REQUIRED', []), order(4, 'UNFULFILLED', [tag]),
  ] } }) });
  assert.deepEqual((await listOrders(ENV, db, {}, list)).orders.map((o) => [o.id, o.packed]), [['1', false], ['4', true]]);
  assert.deepEqual((await listOrders(ENV, db, { variantId: V(7) }, list)).orders.map((o) => o.id), ['1']);

  const packed = shop({}, { data: () => ({ order: { id: 'gid://shopify/Order/4', name: '#4', note: null, tags: [tag],
    lineItems: { nodes: [orderLine(41, 1, 7, -1)] } } }) });
  const body = { actionId: 'again', locationId: FACTORY, binSource: null, lines: [{ lineItemId: '41', scanned: 1, arrived: 1 }] };
  await assert.rejects(completePack(ENV, db, '4', body, { fetchImpl: packed }), { code: 'already_packed' });
  assert.equal(packed.of('inventoryAdjustQuantities').length + packed.of('tagsAdd').length, 0);
});
