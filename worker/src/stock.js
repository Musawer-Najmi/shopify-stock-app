import { adminGraphql } from './shopify.js';
import { adjustStock } from './inventory.js';
import { recordChanges } from './history.js';
import { runOnce } from './actions.js';
import { trimBins } from './bins.js';
import { quantity } from './levels.js';

const IMG = 'image { url(transform: {maxWidth: 112, maxHeight: 112, preferredContentType: JPG}) }';
const LOOKUP = `query($query: String!, $loc: ID!) { productVariants(first: 10, query: $query) { nodes {
  id title sku barcodes(first: 5) { nodes { value } } ${IMG}
  product { title featuredImage { url(transform: {maxWidth: 112, maxHeight: 112, preferredContentType: JPG}) } }
  inventoryItem { id inventoryLevel(locationId: $loc) { quantities(names: ["available", "on_hand"]) { name quantity } } }
} } }`;
const LEVEL = `query($id: ID!, $loc: ID!) { inventoryItem(id: $id) { inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { name quantity } } } }`;

const bad = (code) => Object.assign(new Error(code), { code });
const GID = (kind) => new RegExp(`^gid://shopify/${kind}/\\d+$`);
const availableOf = (level) => quantity(level, 'available'); // null = not stocked there

const toProduct = (v) => ({
  variantId: v.id,
  inventoryItemId: v.inventoryItem.id,
  title: v.title && v.title !== 'Default Title' ? `${v.product.title} — ${v.title}` : v.product.title,
  sku: v.sku,
  barcodes: v.barcodes.nodes.map((b) => b.value),
  available: availableOf(v.inventoryItem.inventoryLevel),
  onHand: quantity(v.inventoryItem.inventoryLevel, 'on_hand'),
  imageUrl: v.image?.url ?? v.product.featuredImage?.url ?? null,
});

/** Free-text product search for the pickers, for when a code does not identify one variant. */
export async function searchVariants(env, rawQuery, locationId, fetchImpl) {
  const q = String(rawQuery ?? '').replace(/[\\":()]/g, ' ').trim();
  if (!q || q.length > 64 || !GID('Location').test(locationId)) throw bad('invalid_body');
  const data = await adminGraphql(env, LOOKUP, { query: q, loc: locationId }, fetchImpl);
  return { items: data.productVariants.nodes.map(toProduct) };
}

/**
 * Finds the variant a scanned code identifies: exact barcode first, then exact SKU.
 * SKUs are shared by all sizes of a product, so a SKU that matches several variants is ambiguous.
 * Throws Error with .code in: invalid_body, not_found, ambiguous.
 */
export async function lookupVariant(env, rawCode, locationId, fetchImpl) {
  const code = String(rawCode ?? '').trim();
  if (!code || code.length > 64 || !GID('Location').test(locationId)) throw bad('invalid_body');
  const q = (field) => `${field}:"${code.replace(/[\\"]/g, '\\$&')}"`;
  const search = async (field) =>
    (await adminGraphql(env, LOOKUP, { query: q(field), loc: locationId }, fetchImpl)).productVariants.nodes;
  const byBarcode = (await search('barcode')).filter((v) => v.barcodes.nodes.some((b) => b.value === code));
  const hits = byBarcode.length
    ? byBarcode
    : (await search('sku')).filter((v) => v.sku?.toLowerCase() === code.toLowerCase());
  if (!hits.length) throw bad('not_found');
  if (hits.length > 1) throw bad('ambiguous');
  return toProduct(hits[0]);
}

/**
 * Adds delta (± whole units) to one variant at one location, once per actionId; logs it in History.
 * Throws Error with .code = invalid_body, or 'in_progress' (from runOnce); anything else means Shopify failed.
 * @returns {Promise<{available:number|null}>} the new available quantity
 */
export async function quickAdjust(env, db, body, { fetchImpl = fetch } = {}) {
  const b = body ?? {};
  const str = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max;
  if (!str(b.actionId, 100) || !GID('Location').test(b.locationId) || !GID('ProductVariant').test(b.variantId)
    || !GID('InventoryItem').test(b.inventoryItemId) || !str(b.title, 300)
    || !Number.isInteger(b.delta) || b.delta === 0 || Math.abs(b.delta) > 500
    || (b.note != null && !(typeof b.note === 'string' && b.note.length <= 200))
    || (b.orderName != null && !(typeof b.orderName === 'string' && b.orderName.length <= 20))
    || (b.sku != null && typeof b.sku !== 'string')) throw bad('invalid_body');

  const out = await runOnce(db, { id: b.actionId, kind: 'quick' }, async () => {
    await adjustStock(env, { actionId: b.actionId, locationId: b.locationId, reason: 'correction', changes: [{ inventoryItemId: b.inventoryItemId, delta: b.delta }] }, fetchImpl);
    await recordChanges(db, [{
      actionId: b.actionId, locationId: b.locationId, variantId: b.variantId, delta: b.delta, reason: 'correction', source: 'quick',
      title: b.title, sku: b.sku, orderName: b.orderName, note: b.note,
    }]);
    // the change is committed: a failing cosmetic re-read must not report it as failed
    let available = null;
    try {
      const data = await adminGraphql(env, LEVEL, { id: b.inventoryItemId, loc: b.locationId }, fetchImpl);
      available = availableOf(data.inventoryItem?.inventoryLevel);
    } catch (e) {
      console.error('available re-read failed', e);
    }
    return { status: 'done', result: { available } };
  });
  if (!out.replay && b.delta < 0) await trimBins(env, db, b.locationId, [{ variantId: b.variantId }], fetchImpl);
  return out.result;
}
