import { adminGraphql } from './shopify.js';
import { isPackedTag } from './tags.js';
import { binRows } from './bins.js';

const numericId = (gid) => String(gid).split('/').pop();
const IMG = 'image { url(transform: {maxWidth: 112, maxHeight: 112, preferredContentType: JPG}) }';

const LIST_QUERY = `query($query: String!, $after: String) { orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) { pageInfo { hasNextPage endCursor } nodes {
  id name createdAt tags displayFulfillmentStatus
  fulfillmentOrders(first: 5) { nodes { status assignedLocation { location { id } } } }
  lineItems(first: 50) { nodes { id unfulfilledQuantity variant { id } } }
} } }`;

const DETAIL_QUERY = `query($id: ID!, $loc: ID!) { order(id: $id) {
  id name note tags
  lineItems(first: 50) { nodes {
    id title variantTitle sku unfulfilledQuantity ${IMG}
    variant { id barcodes(first: 5) { nodes { value } }
      inventoryItem { id inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { name quantity } } } }
  } }
} }`;

/**
 * The same orders as Shopify's "Unfulfilled" filter; already-tagged ones are marked packed.
 * variantId keeps only orders still waiting for that product, oldest first.
 * @returns {Promise<{orders: {id:string,name:string,createdAt:string,itemCount:number,partial:boolean,packed:boolean}[]}>}
 */
export async function listOrders(env, db, { locationId = env.DEFAULT_LOCATION_ID, q, variantId } = {}, fetchImpl) {
  // keep only characters that cannot change the Shopify search syntax
  const name = (q || '').replace(/[^\w-]/g, '');
  const query = 'status:open fulfillment_status:unfulfilled' + (name ? ` name:${name}` : '');
  const nodes = [];
  let after = null;
  for (let page = 0; page < 10; page++) {
    const { orders } = await adminGraphql(env, LIST_QUERY, { query, after }, fetchImpl);
    nodes.push(...orders.nodes);
    if (!orders.pageInfo?.hasNextPage) break;
    after = orders.pageInfo.endCursor;
  }
  const progress = (await db.prepare('SELECT order_id, line_item_id, packed_qty FROM pack_progress').all()).results;
  const started = new Set(progress.map((r) => r.order_id));
  const packedQty = new Map(progress.map((r) => [`${r.order_id}:${r.line_item_id}`, r.packed_qty]));
  const orders = [];
  for (const o of nodes) {
    // the search also returns partly fulfilled and "nothing to fulfill" orders
    if (o.displayFulfillmentStatus && o.displayFulfillmentStatus !== 'UNFULFILLED') continue;
    const atLocation = o.fulfillmentOrders.nodes.some(
      (f) => (f.status === 'OPEN' || f.status === 'IN_PROGRESS') && f.assignedLocation?.location?.id === locationId,
    );
    if (!atLocation) continue;
    const id = numericId(o.id);
    const partial = started.has(id);
    const packed = !partial && o.tags.some(isPackedTag); // packed here or in EasyScan, not shipped yet
    if (variantId && packed) continue;
    if (variantId && !o.lineItems.nodes.some((l) => l.variant?.id === variantId
      && l.unfulfilledQuantity > (packedQty.get(`${id}:${numericId(l.id)}`) ?? 0))) continue;
    const itemCount = o.lineItems.nodes.reduce((n, l) => n + l.unfulfilledQuantity, 0);
    orders.push({ id, name: o.name, createdAt: o.createdAt, itemCount, partial, packed });
  }
  if (variantId) orders.reverse();
  return { orders };
}

/** @returns {Promise<object|null>} null when the order does not exist */
export async function getOrder(env, db, id, locationId = env.DEFAULT_LOCATION_ID, fetchImpl) {
  const gid = `gid://shopify/Order/${id}`;
  const { order } = await adminGraphql(env, DETAIL_QUERY, { id: gid, loc: locationId }, fetchImpl);
  if (!order) return null;
  const packed = new Map(
    (await db.prepare('SELECT line_item_id, packed_qty FROM pack_progress WHERE order_id = ?').bind(id).all()).results
      .map((r) => [r.line_item_id, r.packed_qty]),
  );
  const variantIds = order.lineItems.nodes.map((l) => l.variant?.id).filter(Boolean);
  const bins = await binRows(db, locationId, [...new Set(variantIds)]);
  const lines = order.lineItems.nodes
    .filter((l) => l.unfulfilledQuantity > 0)
    .map((l) => {
      const item = l.variant?.inventoryItem;
      const lineItemId = numericId(l.id);
      return {
        lineItemId,
        variantId: l.variant?.id ?? null,
        inventoryItemId: item?.id ?? null,
        title: l.title,
        variantTitle: l.variantTitle,
        sku: l.sku,
        barcodes: (l.variant?.barcodes.nodes ?? []).map((b) => b.value),
        imageUrl: l.image?.url ?? null,
        bins: bins.filter((b) => b.variant_id === l.variant?.id).map((b) => ({ binId: b.bin_id, code: b.code, qty: b.qty })),
        needed: l.unfulfilledQuantity,
        packed: packed.get(lineItemId) ?? 0,
        // null = not stocked at this location
        available: item?.inventoryLevel?.quantities.find((x) => x.name === 'available')?.quantity ?? null,
      };
    });
  // our own partial packs carry the tag too, and those stay open for the rest
  const packedBy = packed.size ? null : (order.tags ?? []).find(isPackedTag) ?? null;
  return { id: numericId(order.id), gid: order.id, name: order.name, note: order.note, packedBy, lines };
}
