import { verifySessionToken } from './auth.js';
import { listOrders, getOrder } from './orders.js';
import { completePack } from './pack.js';
import { lookupVariant, quickAdjust, searchVariants } from './stock.js';
import { listHistory } from './history.js';
import { listBins, createBin, getBin, productBins, putAway, moveFromBin, outOfSync, deleteBin } from './bins.js';
import { listPurchaseOrders, getPurchaseOrder, savePurchaseOrder, setPurchaseOrderStatus, receivePurchaseOrder } from './po.js';
import { listStocktakes, createStocktake, getStocktake, loadProducts, setCount, liveLevels, applyStocktake, deleteStocktake } from './stocktake.js';
import { updateInventory } from './update.js';
import { missingBarcodes, assignBarcodes, allBarcodes, labelPrices, fixDuplicates } from './barcodes.js';

/** Wraps a handler: requires a valid Shopify admin session token. */
export function withAuth(handler) {
  return async (request, env, ctx) => {
    const token = (request.headers.get('Authorization') || '').replace(/^Bearer /i, '');
    let payload;
    try {
      payload = await verifySessionToken(token, {
        secret: env.SHOPIFY_API_SECRET,
        clientId: env.SHOPIFY_API_KEY,
        shopDomain: env.SHOP_DOMAIN,
      });
    } catch {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    return handler(request, env, payload, ctx);
  };
}

const ordersRoute = withAuth(async (request, env) => {
  const url = new URL(request.url);
  const locationId = url.searchParams.get('location') || env.DEFAULT_LOCATION_ID;
  const m = url.pathname.match(/^\/api\/orders(?:\/([^/]*))?$/);
  if (!m) return Response.json({ error: 'not_found' }, { status: 404 });
  if (m[1] === undefined) return Response.json(await listOrders(env, env.DB, { locationId, q: url.searchParams.get('q') }));
  if (!/^\d+$/.test(m[1])) return Response.json({ error: 'bad_id' }, { status: 400 });
  const order = await getOrder(env, env.DB, m[1], locationId);
  return order ? Response.json(order) : Response.json({ error: 'not_found' }, { status: 404 });
});

const packRoute = withAuth(async (request, env, _p, _ctx) => {
  const id = new URL(request.url).pathname.split('/')[3];
  let body = null;
  try { body = await request.json(); } catch { /* invalid_body below */ }
  try {
    return Response.json(await completePack(env, env.DB, id, body));
  } catch (e) {
    if (e.message === 'in_progress' || e.message === 'over_scan' || e.code === 'already_packed') return Response.json({ error: e.message }, { status: 409 });
    if (e.code === 'invalid_body') return Response.json({ error: 'invalid_body' }, { status: 400 });
    if (e.code === 'not_found') return Response.json({ error: 'not_found' }, { status: 404 });
    return Response.json({ error: 'shopify_failed' }, { status: 502 });
  }
});

const lookupRoute = withAuth(async (request, env) => {
  const p = new URL(request.url).searchParams;
  try {
    return Response.json(await lookupVariant(env, p.get('code'), p.get('location') || env.DEFAULT_LOCATION_ID));
  } catch (e) {
    if (e.code === 'invalid_body') return Response.json({ error: 'invalid_body' }, { status: 400 });
    if (e.code === 'not_found') return Response.json({ error: 'not_found' }, { status: 404 });
    if (e.code === 'ambiguous') return Response.json({ error: 'ambiguous' }, { status: 409 });
    console.error('lookup failed', e);
    return Response.json({ error: 'shopify_failed' }, { status: 502 });
  }
});

const adjustRoute = withAuth(async (request, env) => {
  let body = null;
  try { body = await request.json(); } catch { /* invalid_body below */ }
  try {
    return Response.json(await quickAdjust(env, env.DB, body));
  } catch (e) {
    if (e.message === 'in_progress') return Response.json({ error: 'in_progress' }, { status: 409 });
    if (e.code === 'invalid_body') return Response.json({ error: 'invalid_body' }, { status: 400 });
    console.error('stock adjust failed', e);
    return Response.json({ error: 'shopify_failed' }, { status: 502 });
  }
});

const historyRoute = withAuth(async (request, env) => {
  const p = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Math.trunc(Number(p.get('limit'))) || 50, 1), 200);
  return Response.json({ rows: await listHistory(env.DB, { q: p.get('q') || '', limit }) });
});

const CONFLICTS = ['in_progress', 'ambiguous', 'stock_changed', 'over_receive', 'over_on_hand', 'not_enough', 'not_open', 'not_stocked', 'exists'];
const loc = (env, p) => p.get('location') || env.DEFAULT_LOCATION_ID;

// [method, path, handler(env, {id, query, body})]
const ROUTES = [
  ['GET', /^\/api\/orders\/waiting$/, async (env, { query }) => {
    const product = await lookupVariant(env, query.get('code'), loc(env, query));
    return { product, ...await listOrders(env, env.DB, { locationId: loc(env, query), variantId: product.variantId }) };
  }],
  ['GET', /^\/api\/variants\/search$/, (env, { query }) => searchVariants(env, query.get('q'), loc(env, query))],
  ['POST', /^\/api\/inventory\/update$/, (env, { body }) => updateInventory(env, env.DB, body)],
  ['GET', /^\/api\/bins$/, (env, { query }) => listBins(env.DB, loc(env, query))],
  ['POST', /^\/api\/bins$/, (env, { body }) => createBin(env.DB, body)],
  ['GET', /^\/api\/bins\/out-of-sync$/, (env, { query }) => outOfSync(env, env.DB, loc(env, query))],
  ['GET', /^\/api\/bins\/product$/, (env, { query }) => productBins(env, env.DB, { variantId: query.get('variantId'), inventoryItemId: query.get('inventoryItemId'), locationId: loc(env, query) })],
  ['GET', /^\/api\/bins\/(\d+)$/, (env, { id }) => getBin(env.DB, id)],
  ['POST', /^\/api\/bins\/(\d+)\/put$/, (env, { id, body }) => putAway(env, env.DB, id, body)],
  ['POST', /^\/api\/bins\/(\d+)\/move$/, (env, { id, body }) => moveFromBin(env.DB, id, body)],
  ['POST', /^\/api\/bins\/(\d+)\/delete$/, (env, { id }) => deleteBin(env.DB, id)],
  ['GET', /^\/api\/pos$/, (env) => listPurchaseOrders(env.DB)],
  ['POST', /^\/api\/pos$/, (env, { body }) => savePurchaseOrder(env.DB, null, body)],
  ['GET', /^\/api\/pos\/(\d+)$/, (env, { id }) => getPurchaseOrder(env.DB, id)],
  ['POST', /^\/api\/pos\/(\d+)$/, (env, { id, body }) => savePurchaseOrder(env.DB, id, body)],
  ['POST', /^\/api\/pos\/(\d+)\/status$/, (env, { id, body }) => setPurchaseOrderStatus(env.DB, id, body?.status)],
  ['POST', /^\/api\/pos\/(\d+)\/receive$/, (env, { id, body }) => receivePurchaseOrder(env, env.DB, id, body)],
  ['GET', /^\/api\/stocktakes$/, (env) => listStocktakes(env.DB)],
  ['POST', /^\/api\/stocktakes$/, (env, { body }) => createStocktake(env.DB, body)],
  ['GET', /^\/api\/stocktakes\/(\d+)$/, (env, { id }) => getStocktake(env.DB, id)],
  ['POST', /^\/api\/stocktakes\/(\d+)\/load$/, (env, { id, body }) => loadProducts(env, env.DB, id, body)],
  ['POST', /^\/api\/stocktakes\/(\d+)\/levels$/, (env, { id, body }) => liveLevels(env, env.DB, id, body)],
  ['POST', /^\/api\/stocktakes\/(\d+)\/delete$/, (env, { id }) => deleteStocktake(env.DB, id)],
  ['POST', /^\/api\/stocktakes\/(\d+)\/count$/, (env, { id, body }) => setCount(env.DB, id, body)],
  ['POST', /^\/api\/stocktakes\/(\d+)\/apply$/, (env, { id, body }) => applyStocktake(env, env.DB, id, body)],
  ['GET', /^\/api\/barcodes\/missing$/, (env, { query }) => missingBarcodes(env, { q: query.get('q'), after: query.get('after') })],
  ['POST', /^\/api\/barcodes$/, (env, { body }) => assignBarcodes(env, env.DB, body)],
  ['GET', /^\/api\/barcodes\/all$/, (env, { query }) => allBarcodes(env, query.get('after'))],
  ['POST', /^\/api\/barcodes\/prices$/, (env, { body }) => labelPrices(env, body)],
  ['POST', /^\/api\/barcodes\/fix$/, (env, { body }) => fixDuplicates(env, env.DB, body)],
];

const tableRoute = (handler, id) => withAuth(async (request, env) => {
  let body = null;
  if (request.method === 'POST') {
    try { body = await request.json(); } catch { /* handlers reject a missing body */ }
  }
  try {
    return Response.json(await handler(env, { id: id && Number(id), query: new URL(request.url).searchParams, body }));
  } catch (e) {
    const code = e.code ?? (e.message === 'in_progress' ? e.message : null);
    const status = code === 'invalid_body' ? 400 : code === 'not_found' ? 404 : CONFLICTS.includes(code) ? 409 : 502;
    if (status === 502) console.error('request failed', e);
    return Response.json({ error: status === 502 ? 'shopify_failed' : code, detail: e.detail }, { status });
  }
});

const notFound = withAuth(() => Response.json({ error: 'not_found' }, { status: 404 }));

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/health') return new Response('ok');
    for (const [method, pattern, handler] of ROUTES) {
      const m = request.method === method && pathname.match(pattern);
      if (m) return tableRoute(handler, m[1])(request, env, ctx);
    }
    if (request.method === 'POST' && /^\/api\/orders\/[^/]*\/pack$/.test(pathname)) {
      if (!/^\d+$/.test(pathname.split('/')[3])) return withAuth(() => Response.json({ error: 'bad_id' }, { status: 400 }))(request, env, ctx);
      return packRoute(request, env, ctx);
    }
    if (request.method === 'GET' && (pathname === '/api/orders' || pathname.startsWith('/api/orders/'))) return ordersRoute(request, env, ctx);
    if (request.method === 'GET' && pathname === '/api/variants/lookup') return lookupRoute(request, env, ctx);
    if (request.method === 'POST' && pathname === '/api/stock/adjust') return adjustRoute(request, env, ctx);
    if (request.method === 'GET' && pathname === '/api/history') return historyRoute(request, env, ctx);
    if (pathname.startsWith('/api/')) return notFound(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
