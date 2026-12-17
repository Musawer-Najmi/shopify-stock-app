// Pure scan logic for the pack screen. No imports, no React.

export const normalizeCode = (raw) => String(raw ?? '').replace(/[\r\n]/g, '').trim().replace(/^#/, '');

// ready stock in a bin is used before assuming the unit just arrived from production
export const defaultArrived = (line) => line.available != null && line.available < 0 && !line.bins?.length;

export const binStock = (line) => line.bins?.find((b) => b.binId === line.binId)?.qty ?? 0;

const full = (l) => l.packed + l.scanned >= l.needed;

/** @returns {{state, result: 'ok'|'unknown'|'complete'|'order'|'ambiguous', lineItemId?: string}} */
export function applyScan(state, raw) {
  const code = normalizeCode(raw);
  const { lines } = state;
  if (!code) return { state, result: 'unknown' };

  const byBarcode = lines.filter((l) => l.barcodes.includes(code));
  let hit = byBarcode.find((l) => !full(l)) ?? byBarcode[0];

  if (!hit) {
    if (/^#?\d{4,6}$/.test(String(raw).trim())) return { state, result: 'order' };
    const bySku = lines.filter((l) => l.sku && l.sku.toLowerCase() === code.toLowerCase());
    if (bySku.length > 1) return { state, result: 'ambiguous' }; // SKUs are shared across sizes
    hit = bySku[0];
  }
  if (!hit) return { state, result: 'unknown' };
  return addUnit(state, hit.lineItemId);
}

/** Counts one unit of a line (a matching scan, or "Confirm item" for products without a barcode). */
export function addUnit(state, lineItemId) {
  const { lines } = state;
  const hit = lines.find((l) => l.lineItemId === lineItemId);
  if (full(hit)) return { state, result: 'complete', lineItemId };

  const short = Math.max(0, -(hit.available ?? 0));
  const fromShelf = hit.arrivedUnits.filter((v) => !v).length;
  const arrived = fromShelf >= binStock(hit) && hit.arrivedUnits.filter(Boolean).length < short;
  const next = { ...hit, scanned: hit.scanned + 1, arrivedUnits: [...hit.arrivedUnits, arrived] };
  return {
    state: { ...state, lines: lines.map((l) => (l === hit ? next : l)) },
    result: 'ok',
    lineItemId: hit.lineItemId,
  };
}

export const isComplete = (state) => state.lines.every((l) => l.needed <= 0 || full(l));
