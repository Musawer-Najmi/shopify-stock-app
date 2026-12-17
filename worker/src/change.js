import { adjustStock } from './inventory.js';
import { recordChanges } from './history.js';
import { runOnce, checkpoint } from './actions.js';
import { trimBins } from './bins.js';
import { readLevels } from './levels.js';
import { bad } from './validate.js';

const CHUNK = 200;

/** Stored result of a finished action, undefined when it has not finished. */
export async function doneResult(db, actionId) {
  const row = await db.prepare("SELECT result FROM actions WHERE id = ? AND status = 'done'").bind(actionId).first();
  return row ? JSON.parse(row.result ?? 'null') : undefined;
}

/**
 * Changes stock for many variants once per actionId and logs it in History.
 * mode add/subtract: qty is the change. mode set: qty is the counted On hand.
 * writes(plan) returns D1 statements committed together with the "done" mark.
 */
export async function applyStockChange(env, db, p, { fetchImpl = fetch, writes = () => [] } = {}) {
  const { actionId, kind, locationId, reason, source, mode, note, orderName, lines } = p;
  const out = await runOnce(db, { id: actionId, kind }, async (prev) => {
    let plan = prev?.plan;
    if (!plan) {
      if (mode === 'set') {
        const levels = await readLevels(env, lines.map((l) => l.inventoryItemId), locationId, fetchImpl);
        plan = lines.map((l) => {
          const level = levels.get(l.inventoryItemId);
          if (!level) throw Object.assign(bad('not_stocked'), { detail: l.title });
          return { ...l, delta: l.qty - level.onHand, from: level.available };
        });
      } else {
        plan = lines.map((l) => ({ ...l, delta: mode === 'add' ? l.qty : -l.qty }));
      }
      // a retry must send Shopify the same numbers under the same idempotency key
      await checkpoint(db, actionId, { plan });
    }
    const real = plan.filter((l) => l.delta !== 0);
    for (let i = 0; i * CHUNK < real.length; i++) {
      const chunk = real.slice(i * CHUNK, (i + 1) * CHUNK);
      try {
        await adjustStock(env, {
          actionId: i ? `${actionId}-${i}` : actionId, locationId, reason,
          changes: chunk.map((l) => ({ inventoryItemId: l.inventoryItemId, delta: l.delta, changeFromQuantity: l.from })),
        }, fetchImpl);
      } catch (e) {
        if (!e.message.startsWith('inventory_failed:') || e.message === 'inventory_failed:no_payload') throw e;
        // Shopify refused this chunk: forget the plan so the next try reads fresh numbers
        console.error('stock change refused', e.message);
        await db.prepare('UPDATE actions SET result = NULL WHERE id = ?').bind(actionId).run();
        throw bad('stock_changed');
      }
      await recordChanges(db, chunk.map((l) => ({
        actionId, locationId, variantId: l.variantId, title: l.title, sku: l.sku, delta: l.delta, reason, source, note, orderName,
      })));
    }
    return { status: 'done', result: { changed: real.length }, writes: writes(plan) };
  });
  if (!out.replay && mode !== 'add') await trimBins(env, db, locationId, lines, fetchImpl);
  return out.result;
}
