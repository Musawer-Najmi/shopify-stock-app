// Pure helpers for the Orders page scan/search field.

/** @returns {{kind:'empty'|'barcode'|'order'|'text', q:string}} q is what to send to the API */
export function classifyInput(raw) {
  const q = String(raw ?? '').replace(/[\r\n]/g, '').trim().replace(/^#/, '');
  if (!q) return { kind: 'empty', q };
  // shortcut: any 8+ digit number is treated as a product barcode (orders are 4-6 digits).
  if (/^\d{8,}$/.test(q)) return { kind: 'barcode', q };
  if (/^\d+$/.test(q)) return { kind: 'order', q };
  return { kind: 'text', q };
}

/** The order to open for a search: the only result, or the one named exactly "#<digits>". */
export function pickOrder(orders, q) {
  if (orders.length === 1) return orders[0];
  return orders.find((o) => o.name === `#${q}`) ?? null;
}
