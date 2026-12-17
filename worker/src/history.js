/** Turkish-aware fold: lower-case, strip accents, dotless i -> i. Used for stored and queried text. */
export function foldForSearch(text) {
  return String(text ?? '')
    .toLocaleLowerCase('tr')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i');
}

/** Idempotent: unique (action_id, variant_id) + INSERT OR IGNORE, so a re-run adds nothing. */
export async function recordChanges(db, rows) {
  if (!rows.length) return;
  const at = new Date().toISOString();
  const values = rows.map((r) => [
    r.actionId, at, r.locationId, r.variantId, r.title, r.sku ?? null, r.delta, r.reason, r.source,
    r.orderName ?? null, r.note ?? null,
    foldForSearch(`${r.title} ${r.sku ?? ''} ${r.orderName ?? ''} ${r.note ?? ''}`),
  ]);
  const columns = values[0].map((_, i) => `json_extract(value, '$[${i}]')`).join(', ');
  await db
    .prepare(`INSERT OR IGNORE INTO stock_changes (action_id, created_at, location_id, variant_id, title, sku, delta, reason, source, order_name, note, search)
      SELECT ${columns} FROM json_each(?)`)
    .bind(JSON.stringify(values))
    .run();
}

/** Newest first. q matches title, sku, order_name, note (Turkish-aware, % and _ literal). */
export async function listHistory(db, { q, limit = 100 } = {}) {
  const n = Math.min(Math.max(Math.trunc(Number(limit)) || 100, 1), 500);
  let where = '';
  const args = [];
  if (q) {
    where = "WHERE search LIKE ? ESCAPE '\\'";
    args.push(`%${foldForSearch(q).replace(/[\\%_]/g, '\\$&')}%`);
  }
  const { results } = await db.prepare(`SELECT * FROM stock_changes ${where} ORDER BY id DESC LIMIT ?`).bind(...args, n).all();
  return results;
}
