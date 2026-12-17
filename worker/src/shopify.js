/**
 * Talks to the Shopify Admin GraphQL API.
 *
 * Access token: "client credentials" grant. Because this app and the store
 * belong to the same organization, the app can exchange its client ID +
 * client secret for a short-lived (about 24 h) Admin API token. There is no
 * long-lived token stored anywhere; we cache it in memory until shortly
 * before it expires.
 */

export const ADMIN_API_VERSION = '2026-10';

/** @type {{ token: string, expiresAt: number } | null} */
let cachedToken = null;

/**
 * @param {{ SHOP_DOMAIN: string, SHOPIFY_API_KEY: string, SHOPIFY_API_SECRET: string }} env
 * @param {typeof fetch} fetchImpl
 */
async function getAccessToken(env, fetchImpl) {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.token;
  const response = await fetchImpl(`https://${env.SHOP_DOMAIN}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.SHOPIFY_API_KEY,
      client_secret: env.SHOPIFY_API_SECRET,
    }),
  });
  if (!response.ok) throw new Error(`token_request_failed_${response.status}`);
  const data = await response.json();
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  return cachedToken.token;
}

/** Forgets the cached token (used in tests and after a 401). */
export function resetTokenCache() {
  cachedToken = null;
}

/**
 * Runs one Admin GraphQL request.
 * @param {any} env Worker environment
 * @param {string} query GraphQL document
 * @param {Record<string, unknown>} variables
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<any>} the `data` object
 */
export async function adminGraphql(env, query, variables, fetchImpl = fetch) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getAccessToken(env, fetchImpl);
    const response = await fetchImpl(
      `https://${env.SHOP_DOMAIN}/admin/api/${ADMIN_API_VERSION}/graphql.json`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({ query, variables }),
      },
    );
    if (response.status === 401 && attempt === 0) {
      resetTokenCache(); // token expired early – get a new one and retry once
      continue;
    }
    if (!response.ok) throw new Error(`admin_api_${response.status}`);
    const body = await response.json();
    if (body.errors?.length) throw new Error(`graphql_error:${JSON.stringify(body.errors).slice(0, 300)}`);
    return body.data;
  }
  throw new Error('admin_api_unauthorized');
}
