// Pure helpers for the Pack page and Quick stock panel. No React, no DOM.

/** Pack state from GET /api/orders/:id: nothing scanned yet. */
export const initialState = (order) => ({
  lines: order.lines.map((l) => ({ ...l, scanned: 0, arrivedUnits: [], ...(l.bins?.length ? { binId: l.bins[0].binId } : {}) })),
});

export const setBin = (state, lineItemId, binId) => ({
  ...state,
  lines: state.lines.map((l) => (l.lineItemId === lineItemId ? { ...l, binId } : l)),
});

export const hasScans = (state) => state.lines.some((l) => l.scanned > 0);

export const isLineDone = (l) => l.packed + l.scanned >= l.needed;

/** Flip one scanned unit's "Arrived from production" tick. */
export function toggleArrived(state, lineItemId, unit) {
  return {
    ...state,
    lines: state.lines.map((l) =>
      l.lineItemId === lineItemId ? { ...l, arrivedUnits: l.arrivedUnits.map((v, i) => (i === unit ? !v : v)) } : l),
  };
}

/** POST /api/orders/:id/pack body. Lines with nothing scanned are left out; arrived = ticked units. */
export function packBody(state, actionId, locationId) {
  return {
    actionId,
    locationId,
    binSource: null,
    lines: state.lines
      .filter((l) => l.scanned > 0)
      .map((l) => ({ lineItemId: l.lineItemId, scanned: l.scanned, arrived: l.arrivedUnits.filter(Boolean).length, ...(l.binId ? { binId: l.binId } : {}) })),
  };
}

// 409s where the server certainly changed nothing
const REFUSED = ['stock_changed', 'over_receive', 'over_on_hand', 'not_enough', 'not_open', 'not_stocked', 'exists', 'ambiguous', 'already_packed'];

/**
 * What one submit attempt means. keep = the next try MUST reuse the same actionId, because the
 * server may already have changed stock under it. Only outcomes where the server certainly did
 * nothing new (or finished) drop the id.
 */
export function outcome(res, err) {
  if (!err) return res?.status === 'failed_tag' ? { kind: 'failed_tag', keep: true, res } : { kind: 'done', keep: false, res };
  if (err.status === 409 && err.code === 'in_progress') return { kind: 'wait', keep: true, err };
  if (err.status === 409 && err.code === 'over_scan') return { kind: 'over_scan', keep: false, err };
  if (err.status === 400 || (err.status === 409 && REFUSED.includes(err.code))) return { kind: 'rejected', keep: false, err };
  if (err.status === 404) return { kind: 'not_found', keep: false, err };
  if (err.status === 401) return { kind: 'unauthorized', keep: true, err };
  return { kind: 'retry', keep: true, err }; // network error, 502, anything unknown
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs call(); while the server says in_progress, waits 2 s and repeats (same call, same actionId). */
export async function attempt(call, { sleep = wait, tries = 5 } = {}) {
  for (let i = 0; ; i++) {
    let res, err;
    try { res = await call(); } catch (e) { err = e; }
    const o = outcome(res, err);
    if (o.kind !== 'wait') return o;
    if (i >= tries) return { kind: 'retry', keep: true, err };
    await sleep(2000);
  }
}

/** Quick stock amount field → whole delta the API accepts, or null. */
export function parseDelta(text) {
  const s = String(text ?? '').trim().replace('−', '-');
  if (!/^[+-]?\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n !== 0 && Math.abs(n) <= 500 ? n : null;
}

/** "−1" / "+2": the sign is always shown, so colour is never the only cue. */
export const fmtDelta = (n) => (n > 0 ? `+${n}` : `−${Math.abs(n)}`);
