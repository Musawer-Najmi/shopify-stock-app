# Stock App

An embedded Shopify app for a shop that packs orders and counts stock with a barcode scanner.
It runs as one Cloudflare Worker (React UI plus JSON API) with a D1 database.

## Features

- Pack unfulfilled orders by scanning, including make-to-order items
- Update stock, with a history of every change
- Stocktakes that load every product of a location and show the differences before updating
- Purchase orders and bin locations
- Barcodes: create missing ones, fix duplicates, print labels with price and logo

## Setup

Requires Node 22.5 or newer, a Shopify app (Dev Dashboard) and a Cloudflare account.

1. `npm install`
2. Replace the placeholders in `shopify.app.toml`, `worker/wrangler.toml` and `web/src/locations.js`.
3. Copy `web/.env.example` to `web/.env` and set your client ID.
4. `npx wrangler d1 create stock-app`, then put its ID in `worker/wrangler.toml`.
5. `npx wrangler d1 migrations apply stock-app --remote -c worker/wrangler.toml`
6. `npx wrangler secret put SHOPIFY_API_SECRET -c worker/wrangler.toml`
7. `npm run build`, then `npx wrangler deploy -c worker/wrangler.toml`
8. `npx shopify app deploy` to release the access scopes, then install the app on your store.

Never commit the API secret.

## Tests

`npm test`
