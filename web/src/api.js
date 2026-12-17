// Global fetch: Shopify App Bridge adds the session token. No retries here;
// callers own retries (reusing the same actionId).
async function request(path, init) {
  const res = await fetch(path, init);
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON body */ }
  if (!res.ok) {
    const err = new Error(data?.error || `http_${res.status}`);
    err.status = res.status;
    err.code = data?.error;
    err.detail = data?.detail;
    throw err;
  }
  return data;
}

export const getJson = (path) => request(path);

export const postJson = (path, body) =>
  request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
