import { adminGraphql } from './shopify.js';
import { adjustStock } from './inventory.js';
import { recordChanges } from './history.js';
import { getOrder } from './orders.js';
import { runOnce, checkpoint } from './actions.js';
import { packedTag } from './tags.js';
import { takeFromBin } from './bins.js';

const TAGS_ADD = `mutation TagsAdd($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }`;

const bad = (code) => Object.assign(new Error(code), { code });
const isInt = (n) => Number.isInteger(n);

/**
 * Packs scanned units of one order: books "arrived" stock (+ only), then adds the packed tag.
 * Throws Error with .code in: invalid_body, not_found, over_scan; 'in_progress' (from runOnce) has no code;
 * any other throw means Shopify failed before stock changed.
 * Never fulfils, never subtracts stock.
 * @returns {Promise<{status:'done'|'failed_tag', tag:string, complete:boolean}>}
 */
export async function completePack(env, db, orderId, body, { now = new Date(), fetchImpl = fetch } = {}) {
  const actionId = body?.actionId;
  if (typeof actionId !== 'string' || !actionId || actionId.length > 100) throw bad('invalid_body');

  // A finished action is replayed from storage: the order may be packed (gone from Shopify's unfulfilled data) by now.
  const done = await db.prepare("SELECT result FROM actions WHERE id = ? AND status = 'done'").bind(actionId).first();
  if (done?.result) {
    const r = JSON.parse(done.result);
    return { status: 'done', tag: r.tag, complete: r.complete };
  }

  const { locationId, lines } = body;
  if (typeof locationId !== 'string' || !/^gid:\/\/shopify\/Location\/\d+$/.test(locationId)) throw bad('invalid_body');
  if (!Array.isArray(lines) || (body.binSource ?? null) !== null) throw bad('invalid_body'); // binSource: Part 2

  const order = await getOrder(env, db, orderId, locationId, fetchImpl);
  if (!order) throw bad('not_found');
  // a new submit on a packed order is refused; a retry of our own action (tag already added) goes through
  if (order.packedBy && !(await db.prepare('SELECT 1 AS x FROM actions WHERE id = ?').bind(actionId).first())) throw bad('already_packed');
  const byId = new Map(order.lines.map((l) => [l.lineItemId, l]));
  const seen = new Set();
  for (const l of lines) {
    if (!byId.has(l?.lineItemId) || seen.has(l.lineItemId) || !isInt(l.scanned) || !isInt(l.arrived) || l.arrived < 0 || l.arrived > l.scanned
      || (l.binId != null && !isInt(l.binId))) {
      throw bad('invalid_body');
    }
    seen.add(l.lineItemId);
  }
  if (!lines.some((l) => l.scanned > 0)) throw bad('invalid_body'); // nothing scanned: must not tag the order
  for (const l of lines) {
    const o = byId.get(l.lineItemId);
    if (o.packed + l.scanned > o.needed) throw bad('over_scan');
  }

  const out = await runOnce(db, { id: actionId, kind: 'pack' }, async (prev) => {
    const tag = prev?.tag ?? packedTag(now);
    if (!prev) await checkpoint(db, actionId, { stockDone: false, tag }); // a retry reuses this tag
    if (!prev?.stockDone) {
      // one change and one history row per variant, even if it sits on two order lines
      const perItem = new Map();
      for (const l of lines) {
        const o = byId.get(l.lineItemId);
        if (l.arrived > 0 && o.inventoryItemId) {
          const e = perItem.get(o.inventoryItemId) ?? { line: o, delta: 0 };
          e.delta += l.arrived;
          perItem.set(o.inventoryItemId, e);
        }
      }
      if (perItem.size) {
        await adjustStock(env, {
          actionId, locationId, reason: 'received',
          changes: [...perItem].map(([inventoryItemId, e]) => ({ inventoryItemId, delta: e.delta })),
        }, fetchImpl);
        await recordChanges(db, [...perItem.values()].map(({ line: o, delta }) => ({
          actionId, locationId, variantId: o.variantId, delta, reason: 'received', source: 'pack',
          title: o.variantTitle ? `${o.title} — ${o.variantTitle}` : o.title, sku: o.sku, orderName: order.name,
        })));
      }
    }
    await checkpoint(db, actionId, { stockDone: true, tag }); // a retry skips stock
    // stock is saved from here on: tag errors never throw
    try {
      const data = await adminGraphql(env, TAGS_ADD, { id: order.gid, tags: [tag] }, fetchImpl);
      if (data?.tagsAdd?.userErrors?.length) throw new Error('tag_failed');
      const scanned = lines.filter((l) => l.scanned > 0);
      const complete = order.lines.every((o) => o.packed + (scanned.find((l) => l.lineItemId === o.lineItemId)?.scanned ?? 0) >= o.needed);
      const writes = scanned.map((l) =>
        db.prepare('INSERT INTO pack_progress (order_id, line_item_id, packed_qty) VALUES (?,?,?) ON CONFLICT(order_id, line_item_id) DO UPDATE SET packed_qty = packed_qty + excluded.packed_qty')
          .bind(order.id, l.lineItemId, l.scanned));
      // ready stock leaves its bin; units that just arrived from production were never in one
      for (const l of scanned) {
        const o = byId.get(l.lineItemId);
        const bin = o.bins.find((b) => b.binId === l.binId);
        if (bin && l.scanned > l.arrived) writes.push(...takeFromBin(db, bin.binId, o.variantId, l.scanned - l.arrived));
      }
      if (complete) writes.push(db.prepare('DELETE FROM pack_progress WHERE order_id = ?').bind(order.id));
      return { status: 'done', result: { stockDone: true, tag, complete }, writes }; // committed with the done mark
    } catch {
      return { status: 'failed_tag', result: { stockDone: true, tag } };
    }
  });
  return { status: out.status, tag: out.result.tag, complete: out.result.complete ?? false };
}
