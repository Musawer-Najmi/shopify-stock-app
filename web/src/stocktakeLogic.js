// Pure helpers for the stocktake screen. No React, no DOM.
import { foldForSearch } from '../../worker/src/history.js'; // Turkish-aware: "vizon" finds "VIZON"

/** Lines a scanned code identifies: by barcode, else by SKU (shared by all sizes, so maybe several). */
export function matchCode(lines, code) {
  const byBarcode = lines.filter((l) => l.barcode === code);
  return byBarcode.length ? byBarcode : lines.filter((l) => l.sku && l.sku.toLowerCase() === code.toLowerCase());
}

const inStock = (l) => l.expected != null && l.expected !== 0;

export const TABS = {
  todo: (l) => l.counted == null && inStock(l),
  counted: (l) => l.counted != null,
  differ: (l) => l.counted != null && l.expected != null && l.counted !== l.expected,
  all: () => true,
};

export function search(lines, text) {
  const words = foldForSearch(text).split(/\s+/).filter(Boolean);
  if (!words.length) return lines;
  return lines.filter((l) => {
    const hay = foldForSearch(`${l.title} ${l.sku ?? ''} ${l.barcode ?? ''}`);
    return words.every((w) => hay.includes(w));
  });
}

/** Rows the update would change, given live On hand by variant. */
export function differences(lines, live, zeroUncounted) {
  return lines
    .filter((l) => l.counted != null || (zeroUncounted && inStock(l)))
    .map((l) => ({ ...l, onHand: live[l.variant_id] ?? null, target: l.counted ?? 0 }))
    .filter((l) => l.onHand != null && l.target !== l.onHand)
    .map((l) => ({ ...l, delta: l.target - l.onHand, moved: l.expected != null && l.expected !== l.onHand }));
}

export function totals(rows) {
  const used = rows.filter((r) => !r.skipped);
  return {
    products: used.length,
    shortage: used.reduce((n, r) => n + Math.min(r.delta, 0), 0),
    surplus: used.reduce((n, r) => n + Math.max(r.delta, 0), 0),
  };
}

// a text cell must not start a spreadsheet formula
const cell = (v) => {
  if (typeof v === 'number') return String(v);
  const s = String(v ?? '');
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

export const csv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n');

export function toCsv(lines) {
  const head = ['Product', 'SKU', 'Barcode', 'On hand', 'Counted', 'Difference'];
  const body = lines.map((l) => [l.title, l.sku, l.barcode, l.expected ?? '', l.counted ?? '', l.counted == null || l.expected == null ? '' : l.counted - l.expected]);
  return csv([head, ...body]);
}
