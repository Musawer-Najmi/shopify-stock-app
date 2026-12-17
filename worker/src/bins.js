import { runOnce } from './actions.js';
import { readLevels } from './levels.js';
import { bad, isLocation, isText, isQty, productLine, mergeLines } from './validate.js';

const all = async (stmt) => (await stmt.all()).results;
const marks = (n) => Array(n).fill('?').join(',');

/** Upsert used by put-away, move and PO receiving. */
export const addToBin = (db, binId, l, qty) => db
  .prepare(`INSERT INTO bin_items (bin_id, variant_id, inventory_item_id, title, sku, qty) VALUES (?,?,?,?,?,?)
    ON CONFLICT(bin_id, variant_id) DO UPDATE SET qty = qty + excluded.qty`)
  .bind(binId, l.variantId, l.inventoryItemId, l.title, l.sku ?? null, qty);

export const takeFromBin = (db, binId, variantId, qty) => [
  db.prepare('UPDATE bin_items SET qty = MAX(qty - ?, 0) WHERE bin_id = ? AND variant_id = ?').bind(qty, binId, variantId),
  db.prepare('DELETE FROM bin_items WHERE bin_id = ? AND variant_id = ? AND qty <= 0').bind(binId, variantId),
];

/** Bin rows of some variants at one location, fullest first. */
export async function binRows(db, locationId, variantIds) {
  const rows = [];
  for (let i = 0; i < variantIds.length; i += 90) { // D1 caps bound parameters per statement
    const part = variantIds.slice(i, i + 90);
    rows.push(...await all(db.prepare(`SELECT i.*, b.code FROM bin_items i JOIN bins b ON b.id = i.bin_id
      WHERE b.location_id = ? AND i.variant_id IN (${marks(part.length)}) ORDER BY i.qty DESC, b.code`).bind(locationId, ...part)));
  }
  return rows;
}

export async function listBins(db, locationId) {
  return { bins: await all(db.prepare(`SELECT b.id, b.code, COALESCE(SUM(i.qty), 0) AS units FROM bins b
    LEFT JOIN bin_items i ON i.bin_id = b.id WHERE b.location_id = ? GROUP BY b.id ORDER BY b.code`).bind(locationId)) };
}

export async function createBin(db, body) {
  const code = String(body?.code ?? '').trim().toUpperCase();
  if (!isLocation(body?.locationId) || !/^[A-Z0-9][A-Z0-9 ._-]{0,19}$/.test(code)) throw bad('invalid_body');
  const ins = await db.prepare('INSERT OR IGNORE INTO bins (location_id, code) VALUES (?, ?)').bind(body.locationId, code).run();
  if (!ins.meta.changes) throw bad('exists');
  return db.prepare('SELECT id, code FROM bins WHERE location_id = ? AND code = ?').bind(body.locationId, code).first();
}

async function binById(db, id) {
  const bin = await db.prepare('SELECT * FROM bins WHERE id = ?').bind(id).first();
  if (!bin) throw bad('not_found');
  return bin;
}

export async function getBin(db, id) {
  const bin = await binById(db, id);
  const items = await all(db.prepare('SELECT * FROM bin_items WHERE bin_id = ? ORDER BY title').bind(id));
  return { id: bin.id, code: bin.code, locationId: bin.location_id, items };
}

/** Removes a bin. Its contents become "not in a bin"; Shopify stock does not change. */
export async function deleteBin(db, id) {
  const bin = await binById(db, id);
  await db.batch([
    db.prepare('DELETE FROM bin_items WHERE bin_id = ?').bind(bin.id),
    db.prepare('DELETE FROM bins WHERE id = ?').bind(bin.id),
  ]);
  return { ok: true };
}

/** Where one product sits, and how many of it are in no bin. */
export async function productBins(env, db, { variantId, inventoryItemId, locationId }, fetchImpl) {
  if (!variantId || !inventoryItemId || !isLocation(locationId)) throw bad('invalid_body');
  const bins = (await binRows(db, locationId, [variantId])).map((r) => ({ binId: r.bin_id, code: r.code, qty: r.qty }));
  const level = (await readLevels(env, [inventoryItemId], locationId, fetchImpl)).get(inventoryItemId);
  const inBins = bins.reduce((n, b) => n + b.qty, 0);
  return { onHand: level?.onHand ?? null, bins, loose: level ? level.onHand - inBins : null };
}

/** Puts products into a bin; bins may never add up to more than On hand. */
export async function putAway(env, db, binId, body, fetchImpl) {
  if (!isText(body?.actionId, 100) || !Array.isArray(body.lines) || !body.lines.length || body.lines.length > 100) throw bad('invalid_body');
  const lines = mergeLines(body.lines.map((l) => productLine(l)));
  const bin = await binById(db, binId);
  const out = await runOnce(db, { id: body.actionId, kind: 'put_away' }, async () => {
    const levels = await readLevels(env, lines.map((l) => l.inventoryItemId), bin.location_id, fetchImpl);
    const rows = await binRows(db, bin.location_id, lines.map((l) => l.variantId));
    for (const l of lines) {
      const inBins = rows.filter((r) => r.variant_id === l.variantId).reduce((n, r) => n + r.qty, 0);
      if (inBins + l.qty > (levels.get(l.inventoryItemId)?.onHand ?? 0)) throw Object.assign(bad('over_on_hand'), { detail: l.title });
    }
    return { status: 'done', result: { ok: true }, writes: lines.map((l) => addToBin(db, bin.id, l, l.qty)) };
  });
  return out.result;
}

/** Moves units to another bin (toBinId), or takes them out of bins when toBinId is null. No Shopify change. */
export async function moveFromBin(db, binId, body) {
  if (!isText(body?.actionId, 100) || !isText(body.variantId, 100) || !isQty(body.qty)) throw bad('invalid_body');
  const from = await binById(db, binId);
  const to = body.toBinId == null ? null : await binById(db, body.toBinId);
  if (to && (to.id === from.id || to.location_id !== from.location_id)) throw bad('invalid_body');
  const out = await runOnce(db, { id: body.actionId, kind: 'move' }, async () => {
    const item = await db.prepare('SELECT * FROM bin_items WHERE bin_id = ? AND variant_id = ?').bind(from.id, body.variantId).first();
    if (!item || item.qty < body.qty) throw bad('not_enough');
    const writes = takeFromBin(db, from.id, body.variantId, body.qty);
    if (to) writes.push(addToBin(db, to.id, { variantId: item.variant_id, inventoryItemId: item.inventory_item_id, title: item.title, sku: item.sku }, body.qty));
    return { status: 'done', result: { ok: true }, writes };
  });
  return out.result;
}

/** Variants whose bins add up to more than On hand (sold or edited outside this app). */
export async function outOfSync(env, db, locationId, fetchImpl) {
  if (!isLocation(locationId)) throw bad('invalid_body');
  const rows = await all(db.prepare(`SELECT i.*, b.code FROM bin_items i JOIN bins b ON b.id = i.bin_id
    WHERE b.location_id = ? ORDER BY i.qty DESC, b.code`).bind(locationId));
  if (!rows.length) return { items: [] };
  const levels = await readLevels(env, rows.map((r) => r.inventory_item_id), locationId, fetchImpl);
  const byVariant = new Map();
  for (const r of rows) {
    const e = byVariant.get(r.variant_id)
      ?? { variantId: r.variant_id, title: r.title, sku: r.sku, onHand: levels.get(r.inventory_item_id)?.onHand ?? 0, inBins: 0, bins: [] };
    e.inBins += r.qty;
    e.bins.push({ binId: r.bin_id, code: r.code, qty: r.qty });
    byVariant.set(r.variant_id, e);
  }
  return { items: [...byVariant.values()].filter((e) => e.inBins > Math.max(e.onHand, 0)) };
}

/**
 * After stock went down, lowers bins (fullest first) so they fit On hand again.
 * Best effort: the stock change is already saved, and the out-of-sync list catches what this misses.
 */
export async function trimBins(env, db, locationId, lines, fetchImpl) {
  try {
    const rows = await binRows(db, locationId, lines.map((l) => l.variantId));
    if (!rows.length) return;
    const levels = await readLevels(env, rows.map((r) => r.inventory_item_id), locationId, fetchImpl);
    const writes = [];
    for (const variantId of new Set(rows.map((r) => r.variant_id))) {
      const mine = rows.filter((r) => r.variant_id === variantId);
      let extra = mine.reduce((n, r) => n + r.qty, 0) - Math.max(levels.get(mine[0].inventory_item_id)?.onHand ?? 0, 0);
      for (const r of mine) {
        if (extra <= 0) break;
        const take = Math.min(extra, r.qty);
        writes.push(...takeFromBin(db, r.bin_id, variantId, take));
        extra -= take;
      }
    }
    if (writes.length) await db.batch(writes);
  } catch (e) {
    console.error('bin trim failed', e);
  }
}
