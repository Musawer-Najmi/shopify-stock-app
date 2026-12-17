export const bad = (code) => Object.assign(new Error(code), { code });

export const isLocation = (s) => /^gid:\/\/shopify\/Location\/\d+$/.test(s);
export const isText = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;
export const isQty = (n, min = 1, max = 5000) => Number.isInteger(n) && n >= min && n <= max;

/** A product row sent by the UI: ids, name and a whole quantity. */
export function productLine(l, { min = 1, max = 5000, key = 'qty' } = {}) {
  if (!/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(l?.variantId) || !/^gid:\/\/shopify\/InventoryItem\/\d+$/.test(l.inventoryItemId)
    || !isText(l.title, 300) || (l.sku != null && typeof l.sku !== 'string') || !isQty(l[key], min, max)) throw bad('invalid_body');
  return { variantId: l.variantId, inventoryItemId: l.inventoryItemId, title: l.title, sku: l.sku ?? null, [key]: l[key] };
}

/** One row per variant; quantities of repeated rows add up. */
export function mergeLines(lines) {
  const map = new Map();
  for (const l of lines) {
    const e = map.get(l.variantId);
    if (e) e.qty += l.qty;
    else map.set(l.variantId, { ...l });
  }
  return [...map.values()];
}
