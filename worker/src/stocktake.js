import { adminGraphql } from './shopify.js';
import { applyStockChange, doneResult } from './change.js';
import { quantity, readLevels } from './levels.js';
import { bad, isLocation, isText, isQty, productLine } from './validate.js';

const PAGE = `query($loc: ID!, $after: String) { location(id: $loc) { inventoryLevels(first: 250, after: $after) {
  pageInfo { hasNextPage endCursor }
  nodes { quantities(names: ["on_hand"]) { name quantity }
    item { id tracked variant { id title sku barcodes(first: 1) { nodes { value } } product { title status } } } } } } }`;
const BATCH = 100; // products per update request, well inside the Worker's per-request limits

const all = async (stmt) => (await stmt.all()).results;
// uncounted products are only touched when the stocktake says to zero them
const PENDING = `stocktake_id = ? AND applied = 0 AND skipped = 0 AND (counted IS NOT NULL
  OR ((SELECT zero_uncounted FROM stocktakes WHERE id = stocktake_lines.stocktake_id) = 1 AND expected != 0))`;

export async function listStocktakes(db) {
  return { stocktakes: await all(db.prepare(`SELECT s.*, COUNT(l.counted) AS products, COALESCE(SUM(l.counted), 0) AS units
    FROM stocktakes s LEFT JOIN stocktake_lines l ON l.stocktake_id = s.id GROUP BY s.id ORDER BY s.id DESC LIMIT 100`)) };
}

export async function createStocktake(db, body) {
  if (!isLocation(body?.locationId) || !isText(body.name, 100)) throw bad('invalid_body');
  return db.prepare("INSERT INTO stocktakes (location_id, name, status, created_at) VALUES (?,?,'open',?) RETURNING id")
    .bind(body.locationId, body.name.trim(), new Date().toISOString()).first();
}

async function find(db, id) {
  const row = await db.prepare('SELECT * FROM stocktakes WHERE id = ?').bind(id).first();
  if (!row) throw bad('not_found');
  return row;
}

export async function getStocktake(db, id) {
  const st = await find(db, id);
  return { ...st, lines: await all(db.prepare('SELECT * FROM stocktake_lines WHERE stocktake_id = ? ORDER BY title').bind(id)) };
}

/**
 * Copies one page of the location's products into the stocktake; call again with `next` until it is null.
 * Takes tracked variants that are active or physically in stock. Safe to repeat: counts are kept.
 */
export async function loadProducts(env, db, id, body, fetchImpl) {
  const st = await find(db, id);
  if (st.status !== 'open') throw bad('not_open');
  const data = await adminGraphql(env, PAGE, { loc: st.location_id, after: body?.after || null }, fetchImpl);
  const page = data.location.inventoryLevels;
  const rows = [];
  for (const level of page.nodes) {
    const { item } = level;
    const v = item.variant;
    const onHand = quantity(level, 'on_hand') ?? 0;
    if (!item.tracked || !v || (v.product.status !== 'ACTIVE' && onHand === 0)) continue;
    const title = v.title && v.title !== 'Default Title' ? `${v.product.title} — ${v.title}` : v.product.title;
    rows.push([v.id, item.id, title, v.sku, v.barcodes.nodes[0]?.value ?? null, onHand]);
  }
  await db.prepare(`INSERT INTO stocktake_lines (stocktake_id, variant_id, inventory_item_id, title, sku, barcode, expected)
    SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
      json_extract(value, '$[4]'), json_extract(value, '$[5]') FROM json_each(?) WHERE true
    ON CONFLICT(stocktake_id, variant_id) DO UPDATE SET title = excluded.title, sku = excluded.sku, barcode = excluded.barcode,
      expected = CASE WHEN counted IS NULL OR expected IS NULL THEN excluded.expected ELSE expected END`)
    .bind(id, JSON.stringify(rows)).run();
  const next = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  if (!next) await db.prepare('UPDATE stocktakes SET loaded = 1 WHERE id = ?').bind(id).run();
  const { n } = await db.prepare('SELECT COUNT(*) AS n FROM stocktake_lines WHERE stocktake_id = ?').bind(id).first();
  return { next, products: n };
}

/**
 * {variantId, counted}: the total counted so far (absolute, so a repeat is harmless); 0 = none on the shelf,
 * null = not counted. {variantId, skipped}: leave this product out of the update.
 */
export async function setCount(db, id, body) {
  const st = await find(db, id);
  const skip = typeof body?.skipped === 'boolean';
  if (st.status === 'applied' || (st.status === 'applying' && !skip)) throw bad('not_open');
  const variantId = String(body?.variantId ?? '');
  if (skip) {
    await db.prepare('UPDATE stocktake_lines SET skipped = ? WHERE stocktake_id = ? AND variant_id = ?').bind(body.skipped ? 1 : 0, id, variantId).run();
    return { ok: true };
  }
  if (body?.counted !== null && !isQty(body?.counted, 0, 100000)) throw bad('invalid_body');
  const done = await db.prepare('UPDATE stocktake_lines SET counted = ?, skipped = 0 WHERE stocktake_id = ? AND variant_id = ?')
    .bind(body.counted, id, variantId).run();
  if (!done.meta.changes && body.counted !== null) { // scanned something that was not in the loaded list
    const l = productLine(body, { key: 'counted', min: 0, max: 100000 });
    await db.prepare('INSERT INTO stocktake_lines (stocktake_id, variant_id, inventory_item_id, title, sku, expected, counted) VALUES (?,?,?,?,?,?,?)')
      .bind(id, l.variantId, l.inventoryItemId, l.title, l.sku, Number.isInteger(body.expected) ? body.expected : null, l.counted).run();
  }
  return { ok: true };
}

/** Live On hand for up to 500 products of the stocktake, for the review screen. */
export async function liveLevels(env, db, id, body, fetchImpl) {
  const st = await find(db, id);
  const ids = body?.variantIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw bad('invalid_body');
  const rows = await all(db.prepare('SELECT variant_id, inventory_item_id FROM stocktake_lines WHERE stocktake_id = ? AND variant_id IN (SELECT value FROM json_each(?))')
    .bind(id, JSON.stringify(ids)));
  const levels = await readLevels(env, rows.map((r) => r.inventory_item_id), st.location_id, fetchImpl);
  return { onHand: Object.fromEntries(rows.map((r) => [r.variant_id, levels.get(r.inventory_item_id)?.onHand ?? null])) };
}

/**
 * Sets On hand for the next batch of products; call with a new actionId until `remaining` is 0.
 * zeroUncounted is fixed by the first call.
 */
export async function applyStocktake(env, db, id, body, opts = {}) {
  if (!isText(body?.actionId, 100)) throw bad('invalid_body');
  const remaining = async () => (await db.prepare(`SELECT COUNT(*) AS n FROM stocktake_lines WHERE ${PENDING}`).bind(id).first()).n;
  const done = await doneResult(db, body.actionId);
  if (done !== undefined) return { changed: done.changed, remaining: await remaining() };

  const st = await find(db, id);
  if (st.status === 'applied') throw bad('not_open');
  if (st.status === 'open') {
    const zero = body.zeroUncounted === true;
    if (zero && !st.loaded) throw bad('invalid_body'); // "uncounted" means nothing until every product is loaded
    const { n } = await db.prepare('SELECT COUNT(counted) AS n FROM stocktake_lines WHERE stocktake_id = ?').bind(id).first();
    if (!n && !zero) throw bad('invalid_body');
    await db.prepare("UPDATE stocktakes SET status = 'applying', zero_uncounted = ? WHERE id = ?").bind(zero ? 1 : 0, id).run();
  }
  const rows = await all(db.prepare(`SELECT * FROM stocktake_lines WHERE ${PENDING} ORDER BY variant_id LIMIT ${BATCH}`).bind(id));
  if (!rows.length) {
    await db.prepare("UPDATE stocktakes SET status = 'applied' WHERE id = ?").bind(id).run();
    return { changed: 0, remaining: 0 };
  }
  const result = await applyStockChange(env, db, {
    actionId: body.actionId, kind: 'stocktake', locationId: st.location_id, reason: 'cycle_count_available', source: 'stocktake', mode: 'set',
    note: `Stocktake ${st.name}`,
    lines: rows.map((l) => ({ variantId: l.variant_id, inventoryItemId: l.inventory_item_id, title: l.title, sku: l.sku, qty: l.counted ?? 0 })),
  }, {
    ...opts,
    writes: (plan) => [
      db.prepare('UPDATE stocktake_lines SET applied = 1, counted = COALESCE(counted, 0) WHERE stocktake_id = ? AND variant_id IN (SELECT value FROM json_each(?))')
        .bind(id, JSON.stringify(plan.map((l) => l.variantId))),
      db.prepare(`UPDATE stocktakes SET status = CASE WHEN EXISTS (SELECT 1 FROM stocktake_lines WHERE ${PENDING}) THEN 'applying' ELSE 'applied' END WHERE id = ?`)
        .bind(id, id),
    ],
  });
  return { changed: result.changed, remaining: await remaining() };
}

export async function deleteStocktake(db, id) {
  if ((await find(db, id)).status === 'applying') throw bad('not_open');
  await db.batch([
    db.prepare('DELETE FROM stocktake_lines WHERE stocktake_id = ?').bind(id),
    db.prepare('DELETE FROM stocktakes WHERE id = ?').bind(id),
  ]);
  return { ok: true };
}
