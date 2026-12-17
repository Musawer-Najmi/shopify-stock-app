import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifySessionToken } from '../worker/src/auth.js';
import { adminGraphql, resetTokenCache } from '../worker/src/shopify.js';
import worker from '../worker/src/index.js';

const SECRET = 'test-secret';
const CLIENT_ID = 'test-client-id';
const SHOP = 'your-store.myshopify.com';
const NOW = 1_800_000_000;
const ENV = { SHOPIFY_API_SECRET: SECRET, SHOPIFY_API_KEY: CLIENT_ID, SHOP_DOMAIN: SHOP };
const opts = { secret: SECRET, clientId: CLIENT_ID, shopDomain: SHOP, now: NOW };

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function makeToken(claims = {}, secret = SECRET) {
  const header = b64({ alg: 'HS256', typ: 'JWT' });
  const payload = b64({ aud: CLIENT_ID, dest: `https://${SHOP}`, exp: NOW + 60, nbf: NOW - 5, ...claims });
  const sig = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

test('valid token is accepted', async () => {
  assert.equal((await verifySessionToken(makeToken(), opts)).aud, CLIENT_ID);
});

for (const [name, token] of [
  ['wrong secret', () => makeToken({}, 'other')],
  ['expired', () => makeToken({ exp: NOW - 100 })],
  ['wrong aud', () => makeToken({ aud: 'someone-else' })],
  ['wrong dest', () => makeToken({ dest: 'https://evil.myshopify.com' })],
  ['garbage', () => 'abc.def.ghi'],
]) {
  test(`token rejected: ${name}`, async () => {
    await assert.rejects(verifySessionToken(token(), opts), { message: 'invalid_token' });
  });
}

test('/api/orders without token -> 401 JSON', async () => {
  const res = await worker.fetch(new Request('https://x/api/orders'), ENV);
  assert.equal(res.status, 401);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.deepEqual(await res.json(), { error: 'unauthorized' });
});

test('/api/health stays open', async () => {
  const res = await worker.fetch(new Request('https://x/api/health'), ENV);
  assert.equal(res.status, 200);
});

test('unknown /api route with a real token -> 404 (token verified by exp, so use far-future exp)', async () => {
  const token = makeToken({ exp: Math.floor(Date.now() / 1000) + 60, nbf: 0 });
  const res = await worker.fetch(new Request('https://x/api/nope', { headers: { Authorization: `Bearer ${token}` } }), ENV);
  assert.equal(res.status, 404);
});

// ---------- admin client ----------
beforeEach(() => resetTokenCache());

function fakeFetch(graphqlResponses) {
  const calls = [];
  const f = async (url, init) => {
    calls.push(url);
    if (url.endsWith('/oauth/access_token')) return Response.json({ access_token: `t${calls.length}`, expires_in: 86400 });
    return graphqlResponses.shift();
  };
  f.calls = calls;
  return f;
}

test('adminGraphql returns data', async () => {
  const f = fakeFetch([Response.json({ data: { a: 1 } })]);
  assert.deepEqual(await adminGraphql(ENV, '{a}', {}, f), { a: 1 });
});

test('adminGraphql throws graphql_error on top-level errors', async () => {
  const f = fakeFetch([Response.json({ errors: [{ message: 'boom' }] })]);
  await assert.rejects(adminGraphql(ENV, '{a}', {}, f), /^Error: graphql_error:.*boom/);
});

test('adminGraphql retries once after 401 with a fresh token', async () => {
  const f = fakeFetch([new Response('', { status: 401 }), Response.json({ data: { ok: true } })]);
  assert.deepEqual(await adminGraphql(ENV, '{a}', {}, f), { ok: true });
  assert.equal(f.calls.filter((u) => u.endsWith('/oauth/access_token')).length, 2);
});
