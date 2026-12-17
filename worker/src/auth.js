/**
 * Verifies the Shopify admin session token sent by the embedded app (App Bridge).
 *
 * The token is a JWT (HS256) signed by Shopify with this app's client secret.
 * We check: signature, expiry (exp / nbf), audience (= our client ID) and that
 * it was issued for OUR shop (dest). Anything else is rejected.
 */

const encoder = new TextEncoder();

/** base64url → Uint8Array */
function base64UrlToBytes(input) {
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** base64url → parsed JSON */
function decodeJson(part) {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(part)));
}

/** "https://x.myshopify.com/admin" or "x.myshopify.com" → "x.myshopify.com" */
export function normalizeShopDomain(value) {
  return String(value || '')
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

/**
 * @param {string} token the raw JWT
 * @param {{ secret: string, clientId: string, shopDomain: string, now?: number }} options
 *   now: current time in seconds (only for tests)
 * @returns {Promise<Record<string, any>>} the token payload
 * @throws {Error} with message 'invalid_token' (details never sent to the client)
 */
export async function verifySessionToken(token, { secret, clientId, shopDomain, now }) {
  const fail = () => {
    throw new Error('invalid_token');
  };
  if (typeof token !== 'string') fail();
  const parts = token.split('.');
  if (parts.length !== 3) fail();
  const [headerPart, payloadPart, signaturePart] = parts;

  let header;
  let payload;
  try {
    header = decodeJson(headerPart);
    payload = decodeJson(payloadPart);
  } catch {
    fail();
  }
  if (header.alg !== 'HS256') fail();

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  let signature;
  try {
    signature = base64UrlToBytes(signaturePart);
  } catch {
    fail();
  }
  // crypto.subtle.verify compares in constant time.
  const valid = await crypto.subtle.verify('HMAC', key, signature, encoder.encode(`${headerPart}.${payloadPart}`));
  if (!valid) fail();

  const nowSeconds = now ?? Math.floor(Date.now() / 1000);
  const leeway = 10; // seconds of clock difference we accept
  if (typeof payload.exp !== 'number' || payload.exp + leeway < nowSeconds) fail();
  if (typeof payload.nbf === 'number' && payload.nbf - leeway > nowSeconds) fail();

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(clientId)) fail();

  if (normalizeShopDomain(payload.dest) !== normalizeShopDomain(shopDomain)) fail();

  return payload;
}
