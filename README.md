<p align="center">
  <img src="docs/images/social-preview.png" alt="Stock App for Shopify: barcode packing, stocktakes and labels on Cloudflare Workers" width="100%">
</p>

# Stock App: Shopify inventory management with barcode scanning

**An embedded Shopify app for order packing, stocktakes, purchase orders, bin locations and barcode label printing.** Staff work with a barcode scanner inside Shopify admin. It runs on a single Cloudflare Worker with a D1 database, so there is no server to manage.

![Shopify Admin API](https://img.shields.io/badge/Shopify_Admin_API-2026--10-95BF47?logo=shopify&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers_+_D1-F38020?logo=cloudflare&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-7-646CFF?logo=vite&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A5_22.13-339933?logo=nodedotjs&logoColor=white)

[Features](#features) · [Screenshots](#screenshots) · [Architecture](#architecture) · [High-Level Design](docs/HLD.md) · [Quick start](#quick-start)

## Why

Shops that sell before the goods are on the shelf (made to order, pre-order, fast restocking) end up scanning the same item twice: once to add stock, once to pack it. This app does both in one scan, and keeps Shopify's inventory as the single source of truth.

## Features

| Area | What you can do |
|---|---|
| **Pick and pack** | Scan items against unfulfilled orders, book newly arrived units in the same step, tag the order as packed |
| **Update stock** | Add, subtract or set many products at once, with a history of every change |
| **Stocktake** | Load every product of a location, count by scanning, review differences against live stock, export CSV |
| **Purchase orders** | Draft, order and receive in parts, straight into Shopify stock |
| **Bin locations** | Put away, move and find products; see bins that no longer match stock |
| **Barcodes** | Create missing barcodes (EAN-13), find and fix duplicate barcodes |
| **Label printing** | Price, old price, SKU, logo and your own text, with a live preview and common label sizes |

Packing never fulfils an order and never subtracts stock, so it works alongside your shipping app.

## Screenshots

| Scan to pack | Review a stocktake |
|---|---|
| ![Packing an order by scanning barcodes](docs/images/pack.png) | ![Stocktake differences before updating Shopify](docs/images/stocktake.png) |
| **Design barcode labels** | **Fix duplicate barcodes** |
| ![Barcode label designer with price and preview](docs/images/labels.png) | ![Duplicate barcode finder](docs/images/duplicates.png) |

<sub>All screenshots use made-up demo products.</sub>

## Architecture

```mermaid
flowchart LR
  staff["Staff with<br/>barcode scanner"] --> ui["React app<br/>inside Shopify admin"]
  ui -- "session token" --> worker["Cloudflare Worker<br/>JSON API + static files"]
  worker --> d1[("D1 database")]
  worker -- "Admin GraphQL" --> shopify["Shopify<br/>products, orders, inventory"]
```

The full design, with data model, sequence and state charts, is in the **[High-Level Design](docs/HLD.md)**.

**Built to be safe to retry.** Every stock change carries an action ID that is stored in D1 and sent to Shopify as an idempotency key, so a lost connection or a double tap does not change stock twice.

## Quick start

You need Node 22.13 or newer, a Shopify app created in the Dev Dashboard, and a Cloudflare account. The app signs in with the client credentials grant, so **the app and the store must belong to the same Shopify organization**.

```bash
git clone https://github.com/Musawer-Najmi/shopify-stock-app.git
cd shopify-stock-app
npm install
```

1. Replace the placeholders in `shopify.app.toml`, `worker/wrangler.toml` and `web/src/locations.js`.
2. Copy `web/.env.example` to `web/.env` and set your client ID.
3. Create the database and put its ID in `worker/wrangler.toml`:
   ```bash
   npx wrangler d1 create stock-app
   npx wrangler d1 migrations apply stock-app --remote -c worker/wrangler.toml
   ```
4. Store the app secret, then build and deploy:
   ```bash
   npx wrangler secret put SHOPIFY_API_SECRET -c worker/wrangler.toml
   npm run build
   npx wrangler deploy -c worker/wrangler.toml
   ```
5. Release the access scopes with `npx shopify app deploy`, request protected customer data access (Shopify requires it for orders), and install the app on your store.

Never commit the app secret.

### Adjust for your shop

| Setting | File |
|---|---|
| Locations | `web/src/locations.js` and `DEFAULT_LOCATION_ID` in `worker/wrangler.toml` |
| Supplier names | `web/src/pages/PurchaseOrders.jsx` |
| Packed tag text and time zone | `worker/src/tags.js` |

## Project structure

```
web/          React 19 front end (Vite)
worker/src/   Cloudflare Worker: API routes and Shopify calls
worker/migrations/  D1 (SQLite) schema
tests/        node:test suite with an in-memory database and a fake Shopify
docs/         High-Level Design and screenshots
```

## Tests

```bash
npm test
```

---

**Keywords:** Shopify inventory management app, barcode scanner for Shopify, pick and pack, stocktake, stock count, warehouse management, bin locations, purchase orders, barcode label printing, duplicate barcodes, Cloudflare Workers example, Shopify embedded app template.

#Shopify #ShopifyApp #InventoryManagement #BarcodeScanner #Stocktake #WarehouseManagement #PickAndPack #BarcodeLabels #CloudflareWorkers #CloudflareD1 #ReactJS #GraphQL #Ecommerce
