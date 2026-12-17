// Pure helpers for labels and duplicate barcodes. No React, no DOM.

export const PRESETS = [[50, 30], [40, 30], [60, 40], [50, 25]];
export const DEFAULTS = { w: 50, h: 30, name: true, sku: true, price: true, compare: false, number: true, oneLine: false, text: 'm', header: '', footer: '', logo: '' };
export const TEXT_SIZES = { s: '6pt', m: '7pt', l: '9pt' };

export function money(amount, currency) {
  if (amount == null || !currency) return '';
  return new Intl.NumberFormat(currency === 'TRY' ? 'tr-TR' : 'en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(Number(amount));
}

/** Barcodes held by more than one variant. The first of each group is the suggested keeper: active, then most stock. */
export function groupDuplicates(items) {
  const byCode = new Map();
  for (const item of items) for (const code of new Set(item.codes)) byCode.set(code, [...(byCode.get(code) ?? []), item]);
  const rank = (a, b) => (b.status === 'ACTIVE') - (a.status === 'ACTIVE') || b.stock - a.stock;
  return [...byCode].filter(([, list]) => list.length > 1).map(([code, list]) => ({ code, items: [...list].sort(rank) }));
}

/** Every variant that needs a new code: all of a group except the keeper. keepers: {code: variantId} */
export const toFix = (groups, keepers) => groups.flatMap((g) => {
  const keep = keepers[g.code] ?? g.items[0].variantId;
  return g.items.filter((i) => i.variantId !== keep).map((i) => ({ variantId: i.variantId, code: g.code }));
});
