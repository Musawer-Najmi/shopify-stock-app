import { applyStockChange, doneResult } from './change.js';
import { addToBin } from './bins.js';
import { bad, isLocation, isText, isQty, productLine } from './validate.js';

const all = async (stmt) => (await stmt.all()).results;

export async function listPurchaseOrders(db) {
  return { orders: await all(db.prepare(`SELECT p.*, COALESCE(SUM(l.qty), 0) AS ordered, COALESCE(SUM(l.received), 0) AS received
    FROM purchase_orders p LEFT JOIN po_lines l ON l.po_id = p.id GROUP BY p.id ORDER BY p.id DESC LIMIT 200`)) };
}

export async function getPurchaseOrder(db, id) {
  const po = await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first();
  if (!po) throw bad('not_found');
  return { ...po, lines: await all(db.prepare('SELECT * FROM po_lines WHERE po_id = ? ORDER BY title').bind(id)) };
}

/** Creates a draft (id null) or replaces the content of one. */
export async function savePurchaseOrder(db, id, body) {
  const reference = body?.reference ?? '';
  if (!isText(body?.supplier, 100) || !isLocation(body.locationId) || typeof reference !== 'string' || reference.length > 100
    || !Array.isArray(body.lines) || body.lines.length > 300) throw bad('invalid_body');
  const lines = body.lines.map((l) => {
    const cost = l?.cost == null || l.cost === '' ? null : Number(l.cost);
    if (cost != null && !(cost >= 0)) throw bad('invalid_body');
    return { ...productLine(l), cost, barcode: typeof l.barcode === 'string' ? l.barcode : null };
  });
  if (new Set(lines.map((l) => l.variantId)).size !== lines.length) throw bad('invalid_body');

  const head = [body.supplier.trim(), body.locationId, reference.trim()];
  if (id == null) {
    const row = await db.prepare("INSERT INTO purchase_orders (supplier, location_id, reference, status, created_at) VALUES (?,?,?,'draft',?) RETURNING id")
      .bind(...head, new Date().toISOString()).first();
    id = row.id;
  } else if ((await getPurchaseOrder(db, id)).status !== 'draft') {
    throw bad('not_open');
  }
  await db.batch([
    db.prepare('UPDATE purchase_orders SET supplier = ?, location_id = ?, reference = ? WHERE id = ?').bind(...head, id),
    db.prepare('DELETE FROM po_lines WHERE po_id = ?').bind(id),
    ...lines.map((l) => db.prepare('INSERT INTO po_lines (po_id, variant_id, inventory_item_id, title, sku, barcode, qty, cost) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id, l.variantId, l.inventoryItemId, l.title, l.sku, l.barcode, l.qty, l.cost)),
  ]);
  return getPurchaseOrder(db, id);
}

export async function setPurchaseOrderStatus(db, id, status) {
  const po = await getPurchaseOrder(db, id);
  const ok = (status === 'ordered' && po.status === 'draft' && po.lines.length)
    || (status === 'closed' && po.status !== 'closed');
  if (!ok) throw bad('not_open');
  await db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?').bind(status, id).run();
  return getPurchaseOrder(db, id);
}

/** Books received units into stock (and optionally one bin). */
export async function receivePurchaseOrder(env, db, id, body, opts = {}) {
  if (!isText(body?.actionId, 100) || !Array.isArray(body.lines) || !body.lines.length) throw bad('invalid_body');
  const done = await doneResult(db, body.actionId); // a replay must not fail the over-receive check
  if (done !== undefined) return done;

  const po = await getPurchaseOrder(db, id);
  if (po.status !== 'ordered' && po.status !== 'partial') throw bad('not_open');
  const byVariant = new Map(po.lines.map((l) => [l.variant_id, l]));
  const seen = new Set();
  // shortcut: two receipts of one PO saved at the same instant could over-receive; lock per PO if that ever happens.
  const lines = body.lines.map((l) => {
    const p = byVariant.get(l?.variantId);
    if (!p || seen.has(l.variantId) || !isQty(l.qty)) throw bad('invalid_body');
    seen.add(l.variantId);
    if (p.received + l.qty > p.qty) throw Object.assign(bad('over_receive'), { detail: p.title });
    return { variantId: p.variant_id, inventoryItemId: p.inventory_item_id, title: p.title, sku: p.sku, qty: l.qty };
  });
  let binId = null;
  if (body.binId != null) {
    const bin = await db.prepare('SELECT id FROM bins WHERE id = ? AND location_id = ?').bind(body.binId, po.location_id).first();
    if (!bin) throw bad('invalid_body');
    binId = bin.id;
  }
  return applyStockChange(env, db, {
    actionId: body.actionId, kind: 'po', locationId: po.location_id, reason: 'received', source: 'po', mode: 'add',
    note: `PO ${po.id} ${po.supplier} ${po.reference}`.trim(), lines,
  }, {
    ...opts,
    writes: () => [
      ...lines.map((l) => db.prepare('UPDATE po_lines SET received = received + ? WHERE po_id = ? AND variant_id = ?').bind(l.qty, po.id, l.variantId)),
      ...(binId ? lines.map((l) => addToBin(db, binId, l, l.qty)) : []),
      db.prepare(`UPDATE purchase_orders SET status = CASE WHEN EXISTS (SELECT 1 FROM po_lines WHERE po_id = ? AND received < qty)
        THEN 'partial' ELSE 'received' END WHERE id = ?`).bind(po.id, po.id),
    ],
  });
}
