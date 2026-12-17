import { applyStockChange } from './change.js';
import { bad, isLocation, isText, productLine, mergeLines } from './validate.js';

/** The "Update stock" screen: add, subtract or set many products at once. */
export async function updateInventory(env, db, body, opts) {
  const note = body?.note ?? '';
  if (!isText(body?.actionId, 100) || !isLocation(body.locationId) || !['add', 'subtract', 'set'].includes(body.mode)
    || !Array.isArray(body.lines) || !body.lines.length || body.lines.length > 200
    || typeof note !== 'string' || note.length > 200) throw bad('invalid_body');
  const min = body.mode === 'set' ? 0 : 1;
  return applyStockChange(env, db, {
    actionId: body.actionId, kind: 'update', locationId: body.locationId, reason: 'correction', source: 'update', mode: body.mode,
    note: note.trim() || null, lines: mergeLines(body.lines.map((l) => productLine(l, { min }))),
  }, opts);
}
