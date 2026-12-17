import { adminGraphql } from './shopify.js';

// 2026-10 requires @idempotent on this mutation; the key is the client's actionId.
const ADJUST = `mutation Adjust($input: InventoryAdjustQuantitiesInput!, $idempotencyKey: String!) {
  inventoryAdjustQuantities(input: $input) @idempotent(key: $idempotencyKey) {
    inventoryAdjustmentGroup { id }
    userErrors { code field message }
  }
}`;

/**
 * One inventoryAdjustQuantities call; "available" also moves on_hand by the same delta.
 * Zero deltas are skipped; no changes left means no Shopify call.
 * @param {any} env
 * @param {{actionId:string, locationId:string, reason:string, changes:{inventoryItemId:string, delta:number, changeFromQuantity?:number}[]}} p
 * @param {typeof fetch} [fetchImpl]
 */
export async function adjustStock(env, { actionId, locationId, reason, changes }, fetchImpl = fetch) {
  const real = changes.filter((c) => c.delta !== 0);
  if (!real.length) return;
  const data = await adminGraphql(
    env,
    ADJUST,
    {
      idempotencyKey: actionId,
      input: {
        name: 'available',
        reason,
        referenceDocumentUri: `gid://stock-app/Action/${actionId}`,
        changes: real.map((c) => ({ inventoryItemId: c.inventoryItemId, locationId, delta: c.delta, changeFromQuantity: c.changeFromQuantity ?? null })),
      },
    },
    fetchImpl,
  );
  const payload = data?.inventoryAdjustQuantities;
  if (!payload) throw new Error('inventory_failed:no_payload');
  const errs = payload.userErrors;
  if (errs?.length) throw new Error(`inventory_failed:${errs.map((e) => e.message).join('; ')}`);
}
