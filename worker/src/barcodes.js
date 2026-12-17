import { adminGraphql } from './shopify.js';
import { bad } from './validate.js';

const LIST = `query($query: String!, $after: String) { productVariants(first: 250, after: $after, reverse: true, query: $query) {
  pageInfo { hasNextPage endCursor } nodes { id title sku barcodes(first: 1) { nodes { value } } product { title } } } }`;
const BY_ID = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id barcodes(first: 1) { nodes { value } } product { id } } } }`;
const PRICES = `query($ids: [ID!]!) { shop { currencyCode } nodes(ids: $ids) { ... on ProductVariant { id price compareAtPrice } } }`;
const ALL = `query($after: String) { productVariants(first: 250, after: $after) { pageInfo { hasNextPage endCursor }
  nodes { id title sku inventoryQuantity barcodes(first: 5) { nodes { value } } product { title status } } } }`;
const HELD = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id barcodes(first: 20) { nodes { value type } } product { id } } } }`;
const TAKEN = `query($query: String!) { productVariants(first: 100, query: $query) { nodes { id barcodes(first: 5) { nodes { value } } } } }`;
const UPDATE = `mutation SetBarcodes($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } } }`;

const isVariant = (s) => /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(s);
const name = (v) => (v.title && v.title !== 'Default Title' ? `${v.product.title} — ${v.title}` : v.product.title);

/** Active variants without a barcode. Reads pages until 50 are found; `next` continues. */
export async function missingBarcodes(env, { q, after } = {}, fetchImpl) {
  const term = String(q ?? '').replace(/[^\p{L}\p{N} -]/gu, ' ').trim();
  const query = `product_status:active -barcode:*${term ? ` ${term}` : ''}`;
  const items = [];
  let cursor = after || null;
  for (let page = 0; page < 8 && items.length < 50; page++) {
    const { productVariants } = await adminGraphql(env, LIST, { query, after: cursor }, fetchImpl);
    for (const v of productVariants.nodes) if (!v.barcodes.nodes.length) items.push({ variantId: v.id, title: name(v), sku: v.sku });
    cursor = productVariants.pageInfo.hasNextPage ? productVariants.pageInfo.endCursor : null;
    if (!cursor) break;
  }
  return { items, next: cursor };
}

/** EAN-13 in the 20-29 range, which is reserved for in-store codes. */
export function internalEan13(n) {
  const body = `20${String(n).padStart(10, '0')}`;
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

/** Each variant's permanent code number, created on first use. Set-based: D1 limits the statements per request. */
async function sequence(db, ids) {
  const json = JSON.stringify(ids);
  await db.prepare('INSERT OR IGNORE INTO barcode_seq (variant_id) SELECT value FROM json_each(?) WHERE true').bind(json).run();
  const { results } = await db.prepare('SELECT id, variant_id FROM barcode_seq WHERE variant_id IN (SELECT value FROM json_each(?))').bind(json).all();
  return new Map(results.map((r) => [r.variant_id, internalEan13(r.id)]));
}

/** variants: [{productId, id, barcodes}] */
async function write(env, variants, fetchImpl) {
  const byProduct = new Map();
  for (const { productId, ...v } of variants) byProduct.set(productId, [...(byProduct.get(productId) ?? []), v]);
  for (const [productId, list] of byProduct) {
    const data = await adminGraphql(env, UPDATE, { productId, variants: list }, fetchImpl);
    const errors = data.productVariantsBulkUpdate?.userErrors;
    if (errors?.length) throw new Error(`barcode_failed:${errors.map((e) => e.message).join('; ')}`);
  }
}

/** Writes a new barcode to each listed variant that still has none. */
export async function assignBarcodes(env, db, body, fetchImpl) {
  const ids = body?.variantIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 50 || !ids.every(isVariant)) throw bad('invalid_body');
  const { nodes } = await adminGraphql(env, BY_ID, { ids }, fetchImpl);
  const empty = nodes.filter((v) => v && !v.barcodes.nodes.length); // never overwrite a barcode
  const codes = await sequence(db, empty.map((v) => v.id));
  await write(env, empty.map((v) => ({ productId: v.product.id, id: v.id, barcodes: [{ value: codes.get(v.id) }] })), fetchImpl);
  return { assigned: empty.map((v) => ({ variantId: v.id, barcode: codes.get(v.id) })) };
}

/** One page of every variant that has a barcode, for the duplicate check. */
export async function allBarcodes(env, after, fetchImpl) {
  const { productVariants: page } = await adminGraphql(env, ALL, { after: after || null }, fetchImpl);
  return {
    next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
    scanned: page.nodes.length,
    items: page.nodes.filter((v) => v.barcodes.nodes.length).map((v) => ({
      variantId: v.id, title: name(v), sku: v.sku, status: v.product.status, stock: v.inventoryQuantity ?? 0,
      codes: v.barcodes.nodes.map((b) => b.value),
    })),
  };
}

/** Shop-currency prices, for labels. */
export async function labelPrices(env, body, fetchImpl) {
  const ids = body?.variantIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 250 || !ids.every(isVariant)) throw bad('invalid_body');
  const data = await adminGraphql(env, PRICES, { ids }, fetchImpl);
  return {
    currency: data.shop.currencyCode,
    items: Object.fromEntries(data.nodes.filter(Boolean).map((v) => [v.id, { price: v.price, compareAtPrice: v.compareAtPrice }])),
  };
}

/** A code per variant that is not one being replaced and that no other variant holds. */
async function freeCodes(env, db, ids, avoid, fetchImpl) {
  const out = new Map();
  let todo = ids;
  for (let round = 0; round < 5 && todo.length; round++) {
    const codes = await sequence(db, todo);
    const { productVariants } = await adminGraphql(env, TAKEN, { query: todo.map((id) => `barcode:${codes.get(id)}`).join(' OR ') }, fetchImpl);
    const taken = todo.filter((id) => avoid.has(codes.get(id))
      || productVariants.nodes.some((v) => v.id !== id && v.barcodes.nodes.some((b) => b.value === codes.get(id))));
    for (const id of todo) if (!taken.includes(id)) out.set(id, codes.get(id));
    // AUTOINCREMENT never reuses a number, so re-inserting gives the next code
    if (taken.length) await db.prepare('DELETE FROM barcode_seq WHERE variant_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(taken)).run();
    todo = taken;
  }
  if (todo.length) throw new Error('barcode_failed:no free code');
  return out;
}

/**
 * items [{variantId, code}]: replaces that duplicated code on that variant with a new one; its other barcodes stay.
 * Safe to repeat: a variant already moved to its new code is reported again, not changed.
 */
export async function fixDuplicates(env, db, body, fetchImpl) {
  const items = body?.items;
  if (!Array.isArray(items) || !items.length || items.length > 25
    || !items.every((i) => isVariant(i?.variantId) && typeof i.code === 'string' && i.code.length > 0 && i.code.length <= 100)) throw bad('invalid_body');
  const drop = new Map();
  for (const i of items) drop.set(i.variantId, (drop.get(i.variantId) ?? new Set()).add(i.code));
  const { nodes } = await adminGraphql(env, HELD, { ids: [...drop.keys()] }, fetchImpl);
  const found = nodes.filter(Boolean);
  const hit = found.filter((v) => v.barcodes.nodes.some((b) => drop.get(v.id).has(b.value)));
  const codes = await freeCodes(env, db, hit.map((v) => v.id), new Set(items.map((i) => i.code)), fetchImpl);
  await write(env, hit.map((v) => {
    const list = v.barcodes.nodes.map((b) => (drop.get(v.id).has(b.value) ? { value: codes.get(v.id) } : { value: b.value, ...(b.type && { type: b.type }) }));
    return { productId: v.product.id, id: v.id, barcodes: list.filter((b, n) => list.findIndex((x) => x.value === b.value) === n) };
  }), fetchImpl);

  const rest = found.filter((v) => !hit.includes(v));
  const earlier = rest.length ? await sequence(db, rest.map((v) => v.id)) : new Map();
  return {
    assigned: [
      ...hit.map((v) => ({ variantId: v.id, barcode: codes.get(v.id) })),
      ...rest.filter((v) => v.barcodes.nodes.some((b) => b.value === earlier.get(v.id))).map((v) => ({ variantId: v.id, barcode: earlier.get(v.id) })),
    ],
  };
}
