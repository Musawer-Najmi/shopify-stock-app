/**
 * Runs `fn(prev)` at most once to success per action id.
 * prev = previously stored result (parsed) or null.
 * fn returns {status:'done'|'failed_tag', result}. A stored `done` is replayed without calling fn.
 * pending/failed/failed_tag rows re-run fn; Shopify's idempotency key stops a double stock change.
 */
export async function runOnce(db, { id, kind }, fn) {
  const ins = await db
    .prepare("INSERT OR IGNORE INTO actions (id, kind, status, result, created_at) VALUES (?, ?, 'pending', NULL, ?)")
    .bind(id, kind, new Date().toISOString())
    .run();
  let prev = null;
  if (ins.meta.changes === 0) {
    const row = await db.prepare('SELECT status, result, created_at FROM actions WHERE id = ?').bind(id).first();
    if (row?.status === 'pending' && Date.now() - Date.parse(row.created_at) < 60_000) throw new Error('in_progress');
    prev = row?.result ? JSON.parse(row.result) : null;
    if (row?.status === 'done') return { status: 'done', result: prev, replay: true };
  }
  let out;
  try {
    out = await fn(prev);
  } catch (e) {
    await db.prepare("UPDATE actions SET status = 'failed' WHERE id = ?").bind(id).run();
    throw e;
  }
  const done = db
    .prepare('UPDATE actions SET status = ?, result = ? WHERE id = ?')
    .bind(out.status, JSON.stringify(out.result ?? null), id);
  // out.writes (prepared statements) commit atomically with the status update
  try {
    if (out.writes?.length) await db.batch([...out.writes, done]);
    else await done.run();
  } catch (e) {
    await db.prepare("UPDATE actions SET status = 'failed' WHERE id = ?").bind(id).run().catch(() => {});
    throw e;
  }
  return { status: out.status, result: out.result, replay: false };
}

/** Saves progress of a still-running action so a retry after a crash resumes from it (status stays pending). */
export async function checkpoint(db, id, result) {
  await db.prepare('UPDATE actions SET result = ? WHERE id = ?').bind(JSON.stringify(result), id).run();
}
