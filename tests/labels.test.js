import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetTokenCache } from '../worker/src/shopify.js';
import { fixDuplicates, labelPrices, allBarcodes, internalEan13 } from '../worker/src/barcodes.js';
import { groupDuplicates, toFix, money } from '../web/src/labelLogic.js';
import { makeTestDb } from './helpers/d1.js';

const ENV = { SHOPIFY_API_SECRET: 's', SHOPIFY_API_KEY: 'k', SHOP_DOMAIN: 'x.myshopify.com' };
const V = (n) => `gid://shopify/ProductVariant/${n}`;
beforeEach(() => resetTokenCache());

/** A tiny catalog standing in for Shopify: held[n] = barcode list of variant n. */
function catalog(held) {
  const f = async (url, init) => {
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: 't', expires_in: 86400 });
    const { query, variables } = JSON.parse(init.body);
    const node = (n) => ({ id: V(n), barcodes: { nodes: held[n] }, product: { id: `p${n}` } });
    if (query.includes('nodes(ids')) return Response.json({ data: { nodes: variables.ids.map((id) => node(id.split('/').pop())) } });
    if (query.includes('productVariantsBulkUpdate')) {
      f.writes++;
      for (const v of variables.variants) held[v.id.split('/').pop()] = v.barcodes;
      return Response.json({ data: { productVariantsBulkUpdate: { userErrors: [] } } });
    }
    const wanted = variables.query.split(' OR ').map((t) => t.replace('barcode:', ''));
    return Response.json({ data: { productVariants: { nodes: Object.keys(held).filter((n) => held[n].some((b) => wanted.includes(b.value))).map(node) } } });
  };
  f.writes = 0;
  return f;
}

test('fix duplicates: swaps only the shared code, keeps other barcodes, skips taken codes, safe to repeat', async () => {
  const db = makeTestDb();
  // variant 9 already uses the first code the sequence would hand out
  const held = { 1: [{ value: 'dup' }], 2: [{ value: 'dup' }, { value: 'other', type: 'CUSTOM' }], 9: [{ value: internalEan13(1) }] };
  const f = catalog(held);
  const run = () => fixDuplicates(ENV, db, { items: [{ variantId: V(2), code: 'dup' }] }, f);
  const first = await run();
  const code = first.assigned[0].barcode;
  assert.notEqual(code, internalEan13(1));
  assert.deepEqual(held[2], [{ value: code }, { value: 'other', type: 'CUSTOM' }]);
  assert.deepEqual(held[1], [{ value: 'dup' }]);
  assert.deepEqual(await run(), first);
  assert.equal(f.writes, 1);
});

test('fix duplicates: the variant whose own code was copied gets a different one', async () => {
  const db = makeTestDb();
  const held = { 1: [], 2: [] };
  const f = catalog(held);
  held[1] = [{ value: internalEan13(1) }];
  await db.prepare('INSERT INTO barcode_seq (variant_id) VALUES (?)').bind(V(1)).run();
  held[2] = [{ value: internalEan13(1) }];
  const { assigned } = await fixDuplicates(ENV, db, { items: [{ variantId: V(1), code: internalEan13(1) }] }, f);
  assert.notEqual(assigned[0].barcode, internalEan13(1));
  await assert.rejects(fixDuplicates(ENV, db, { items: [] }, f), { code: 'invalid_body' });
});

test('prices and the all-barcodes page', async () => {
  const f = async (url, init) => {
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: 't', expires_in: 86400 });
    const { query } = JSON.parse(init.body);
    return Response.json({ data: query.includes('currencyCode')
      ? { shop: { currencyCode: 'TRY' }, nodes: [{ id: V(1), price: '1299.00', compareAtPrice: null }, null] }
      : { productVariants: { pageInfo: { hasNextPage: false }, nodes: [
        { id: V(1), title: 'M', sku: 'S', inventoryQuantity: 3, barcodes: { nodes: [{ value: 'a' }] }, product: { title: 'Item', status: 'ACTIVE' } },
        { id: V(2), title: 'L', sku: 'S', inventoryQuantity: 0, barcodes: { nodes: [] }, product: { title: 'Item', status: 'ACTIVE' } }] } } });
  };
  assert.deepEqual(await labelPrices(ENV, { variantIds: [V(1), V(2)] }, f), { currency: 'TRY', items: { [V(1)]: { price: '1299.00', compareAtPrice: null } } });
  const page = await allBarcodes(ENV, null, f);
  assert.deepEqual([page.next, page.scanned, page.items.map((i) => i.title)], [null, 2, ['Item — M']]);
  assert.equal(money('1299.00', 'TRY'), '₺1.299,00');
  assert.equal(money('10', 'USD'), '$10.00');
});

test('groups: active with most stock is suggested as keeper; fix lists everyone else', () => {
  const item = (n, stock, codes, status = 'ACTIVE') => ({ variantId: V(n), stock, status, codes });
  const groups = groupDuplicates([item(1, 9, ['a'], 'ARCHIVED'), item(2, 1, ['a']), item(3, 5, ['a', 'a']), item(4, 1, ['b'])]);
  assert.deepEqual(groups.map((g) => [g.code, g.items.map((i) => i.variantId)]), [['a', [V(3), V(2), V(1)]]]);
  assert.deepEqual(toFix(groups, {}).map((t) => t.variantId), [V(2), V(1)]);
  assert.deepEqual(toFix(groups, { a: V(1) }).map((t) => t.variantId), [V(3), V(2)]);
});
