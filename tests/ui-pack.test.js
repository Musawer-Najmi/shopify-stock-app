import test from 'node:test';
import assert from 'node:assert/strict';
import { applyScan } from '../web/src/scan.js';
import { initialState, hasScans, isLineDone, toggleArrived, packBody, outcome, attempt, parseDelta, fmtDelta } from '../web/src/packLogic.js';
import { fmtTime, historyUrl } from '../web/src/historyFormat.js';

const order = {
  lines: [
    { lineItemId: 'A', barcodes: ['111'], sku: 'X', needed: 2, packed: 0, available: -2 },
    { lineItemId: 'B', barcodes: ['222'], sku: 'Y', needed: 1, packed: 0, available: 4 },
  ],
};
const err = (status, code) => Object.assign(new Error(code ?? 'x'), { status, code });

test('initialState: nothing scanned, nothing to post', () => {
  const s = initialState(order);
  assert.equal(hasScans(s), false);
  assert.deepEqual(s.lines.map((l) => [l.scanned, l.arrivedUnits]), [[0, []], [0, []]]);
  assert.equal(order.lines[0].scanned, undefined); // input untouched
});

test('packBody: omits unscanned lines, arrived = ticked units, binSource null', () => {
  let s = initialState(order);
  s = applyScan(s, '111').state;
  s = applyScan(s, '111').state; // short by 2: both default ticked
  assert.deepEqual(packBody(s, 'act-1', 'gid://shopify/Location/1'), {
    actionId: 'act-1', locationId: 'gid://shopify/Location/1', binSource: null,
    lines: [{ lineItemId: 'A', scanned: 2, arrived: 2 }],
  });
  s = toggleArrived(s, 'A', 1);
  assert.equal(packBody(s, 'a', 'l').lines[0].arrived, 1);
  s = applyScan(s, '222').state; // in stock: not arrived
  assert.deepEqual(packBody(s, 'a', 'l').lines[1], { lineItemId: 'B', scanned: 1, arrived: 0 });
  assert.equal(hasScans(s), true);
  assert.equal(isLineDone(s.lines[0]), true);
});

test('toggleArrived flips one unit only and leaves other lines alone', () => {
  let s = applyScan(applyScan(initialState(order), '111').state, '111').state;
  const t = toggleArrived(s, 'A', 0);
  assert.deepEqual(t.lines[0].arrivedUnits, [false, true]);
  assert.equal(t.lines[1], s.lines[1]);
  assert.deepEqual(toggleArrived(t, 'A', 0).lines[0].arrivedUnits, [true, true]);
});

test('outcome: only certain outcomes drop the actionId', () => {
  assert.deepEqual(outcome({ status: 'done' }).kind, 'done');
  assert.equal(outcome({ status: 'done' }).keep, false);
  assert.equal(outcome({ available: 3 }).kind, 'done'); // quick adjust result
  assert.deepEqual([outcome({ status: 'failed_tag' }).kind, outcome({ status: 'failed_tag' }).keep], ['failed_tag', true]);
  const cases = [
    [err(409, 'in_progress'), 'wait', true],
    [err(409, 'over_scan'), 'over_scan', false],
    [err(400, 'invalid_body'), 'rejected', false],
    [err(404, 'not_found'), 'not_found', false],
    [err(401), 'unauthorized', true],
    [err(502, 'shopify_failed'), 'retry', true],
    [new TypeError('Failed to fetch'), 'retry', true],
  ];
  for (const [e, kind, keep] of cases) assert.deepEqual([outcome(undefined, e).kind, outcome(undefined, e).keep], [kind, keep], e.message);
});

test('attempt: waits 2 s on in_progress and repeats the same call', async () => {
  const slept = [];
  let n = 0;
  const o = await attempt(async () => { if (++n < 3) throw err(409, 'in_progress'); return { status: 'done' }; }, { sleep: async (ms) => slept.push(ms) });
  assert.equal(o.kind, 'done');
  assert.equal(n, 3);
  assert.deepEqual(slept, [2000, 2000]);
});

test('attempt: gives up as retry (keep id) when in_progress never clears', async () => {
  let n = 0;
  const o = await attempt(async () => { n++; throw err(409, 'in_progress'); }, { sleep: async () => {}, tries: 2 });
  assert.deepEqual([o.kind, o.keep, n], ['retry', true, 3]);
});

test('attempt: a 502 is returned at once, not retried silently', async () => {
  let n = 0;
  const o = await attempt(async () => { n++; throw err(502, 'shopify_failed'); }, { sleep: async () => {} });
  assert.deepEqual([o.kind, o.keep, n], ['retry', true, 1]);
});

test('parseDelta: whole non-zero numbers within ±500', () => {
  assert.equal(parseDelta('3'), 3);
  assert.equal(parseDelta(' -2 '), -2);
  assert.equal(parseDelta('−1'), -1);
  assert.equal(parseDelta('+500'), 500);
  for (const bad of ['', '0', '-0', '501', '1.5', 'abc', '1e2', null]) assert.equal(parseDelta(bad), null, String(bad));
});

test('fmtDelta always carries a sign', () => {
  assert.equal(fmtDelta(2), '+2');
  assert.equal(fmtDelta(-1), '−1');
});

test('fmtTime: Istanbul time, short English month, 24h', () => {
  assert.equal(fmtTime('2026-12-17T11:05:00.000Z'), '17 Dec, 14:05');
  assert.equal(fmtTime('2026-09-01T21:30:00.000Z'), '2 Sep, 00:30');
});

test('historyUrl: trims and encodes the search', () => {
  assert.equal(historyUrl('  '), '/api/history?limit=100');
  assert.equal(historyUrl(' #10050 & co'), '/api/history?limit=100&q=%2310050%20%26%20co');
});
