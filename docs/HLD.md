# High-Level Design: Stock App

An embedded Shopify app for packing, stock control and barcode labels.

[Back to README](../README.md)

**Contents:** [Goals](#1-goals-and-scope) · [Context](#2-system-context) · [Components](#3-components) · [Data model](#4-data-model) · [Sign-in](#5-sign-in-and-authorisation) · [Safe writes](#6-safe-writes) · [Packing](#7-packing-an-order) · [Stocktake](#8-stocktake) · [Purchase orders](#9-purchase-orders) · [Barcodes](#10-barcodes-and-labels) · [Deployment](#11-deployment) · [Quality attributes](#12-quality-attributes) · [Limits](#13-known-limits)

## 1. Goals and scope

| Goal | How the design meets it |
|---|---|
| One scan books arrived stock and packs the order | Pack flow adjusts inventory, then tags the order |
| Stock is never changed twice | Action IDs in D1 plus Shopify idempotency keys |
| Shopify stays the source of truth for stock | Quantities are read live, never mirrored for decisions |
| Nothing to operate | One Worker and one D1 database |

Out of scope: fulfilling orders, shipping, payments and customer data.

## 2. System context

```mermaid
flowchart TB
  subgraph people["People"]
    packer["Packer"]
    keeper["Stock keeper"]
  end
  subgraph shopify["Shopify"]
    admin["Shopify admin<br/>hosts the embedded app"]
    api["Admin GraphQL API<br/>orders, products, inventory"]
  end
  app["Stock App<br/>Cloudflare Worker + D1"]
  printer["Label printer<br/>through the browser"]

  packer -- "scans" --> admin
  keeper -- "counts and receives" --> admin
  admin -- "loads in a frame" --> app
  app -- "reads and writes" --> api
  admin -- "prints labels" --> printer
```

## 3. Components

```mermaid
flowchart LR
  subgraph browser["Browser: React app"]
    pages["Pages<br/>Orders, Pack, Update, PO,<br/>Bins, Stocktake, Barcodes, History"]
    scan["Scanner input<br/>and matching logic"]
    labels["Label renderer<br/>Code 128"]
  end

  subgraph edge["Cloudflare Worker"]
    router["Router + session check"]
    orders["orders, pack"]
    stock["stock, update, change, inventory"]
    count["stocktake"]
    po["po, bins"]
    codes["barcodes"]
    actions["actions<br/>run once"]
    history["history"]
    client["Shopify client<br/>token cache"]
  end

  d1[("D1")]
  api["Shopify Admin API"]

  pages --> scan
  pages --> labels
  pages -- "/api" --> router
  router --> orders & stock & count & po & codes
  orders & stock & po --> actions
  orders & stock --> history
  count --> stock
  actions --> d1
  history --> d1
  count --> d1
  po --> d1
  codes --> d1
  orders & stock & count & codes --> client
  client --> api
```

| Module | Responsibility |
|---|---|
| `worker/src/index.js` | Routes, session token check, error codes |
| `orders.js`, `pack.js` | Unfulfilled orders, packing, packed tag |
| `change.js`, `inventory.js` | Shared stock change: plan, apply, record |
| `stocktake.js` | Load products, count, compare, apply |
| `po.js`, `bins.js` | Purchase orders and bin locations |
| `barcodes.js` | Create, deduplicate and price barcodes |
| `actions.js`, `history.js` | Run-once guard and change log |

## 4. Data model

D1 holds only what Shopify does not: progress, bins, purchase orders, counts and history. The relations are logical; the schema declares no foreign keys.

```mermaid
erDiagram
  ACTIONS ||--o{ STOCK_CHANGES : "logs"
  BINS ||--o{ BIN_ITEMS : "holds"
  PURCHASE_ORDERS ||--o{ PO_LINES : "has"
  STOCKTAKES ||--o{ STOCKTAKE_LINES : "lists"

  ACTIONS {
    text id PK
    text kind
    text status
    text result
  }
  STOCK_CHANGES {
    int id PK
    text action_id
    text variant_id
    int delta
    text reason
    text source
  }
  PACK_PROGRESS {
    text order_id PK
    text line_item_id PK
    int packed_qty
  }
  BINS {
    int id PK
    text location_id
    text code
  }
  BIN_ITEMS {
    int bin_id PK
    text variant_id PK
    int qty
  }
  PURCHASE_ORDERS {
    int id PK
    text supplier
    text status
  }
  PO_LINES {
    int po_id PK
    text variant_id PK
    int qty
    int received
    real cost
  }
  STOCKTAKES {
    int id PK
    text status
    int loaded
    int zero_uncounted
  }
  STOCKTAKE_LINES {
    int stocktake_id PK
    text variant_id PK
    int expected
    int counted
    int applied
  }
  BARCODE_SEQ {
    int id PK
    text variant_id
  }
```

## 5. Sign-in and authorisation

Two separate tokens: the browser proves who is calling the Worker, and the Worker proves itself to Shopify.

```mermaid
sequenceDiagram
  participant B as Browser in Shopify admin
  participant W as Worker
  participant S as Shopify

  B->>W: API request with session token (JWT)
  W->>W: Verify signature, expiry, app ID and shop
  alt invalid
    W-->>B: 401
  else valid
    opt no cached Admin token
      W->>S: client_credentials grant
      S-->>W: access token, about 24 hours
    end
    W->>S: GraphQL request
    S-->>W: data
    W-->>B: JSON
  end
```

The app secret is a Worker secret. No long-lived access token is stored.

## 6. Safe writes

Every save from the browser carries an `actionId`. An unconfirmed save is retried with the same ID and the same body.

```mermaid
flowchart TD
  start["Request with actionId"] --> seen{"Action stored?"}
  seen -- "done" --> replay["Return the stored result"]
  seen -- "pending, under 60 s" --> busy["Reject: in progress"]
  seen -- "new, failed or stale" --> plan["Plan the change<br/>and save a checkpoint"]
  plan --> send["Send to Shopify<br/>actionId = idempotency key"]
  send --> ok{"Accepted?"}
  ok -- "refused, stock moved" --> drop["Forget the plan<br/>ask the user to retry"]
  ok -- "accepted" --> commit["Write history, then commit<br/>result and data together"]
```

## 7. Packing an order

"Arrived" units are items that reached the shelf only now, so their stock is added before the order is tagged.

```mermaid
sequenceDiagram
  actor P as Packer
  participant B as App
  participant W as Worker
  participant D as D1
  participant S as Shopify

  P->>B: Open order, scan items
  B->>B: Match barcode or SKU to lines
  P->>B: Complete packing
  B->>W: pack (actionId, scanned, arrived, bin)
  W->>S: Read the order again
  W->>W: Refuse over-scan or already packed
  W->>D: Save checkpoint with the tag
  opt some units just arrived
    W->>S: Add stock (idempotent)
    W->>D: Record history
  end
  W->>S: Add the "Packed at" tag
  W->>D: Save progress, take from bins, mark done
  W-->>B: done, or tag failed (safe to retry)
```

## 8. Stocktake

```mermaid
sequenceDiagram
  actor K as Stock keeper
  participant B as App
  participant W as Worker
  participant S as Shopify

  K->>B: Start stocktake
  loop 250 products per request
    B->>W: load next page
    W->>S: Inventory levels of the location
    W-->>B: cursor and running total
  end
  K->>B: Scan items
  B->>W: save total counted per product
  K->>B: Review differences
  B->>W: ask for current stock
  W->>S: Live On hand
  K->>B: Leave uncounted, or set them to 0
  loop 100 products per request
    B->>W: apply
    W->>S: Set On hand, checked against the value just read
    W-->>B: remaining
  end
```

```mermaid
stateDiagram-v2
  [*] --> open : start
  open --> open : load and count
  open --> applying : first apply
  applying --> applying : next batch, or resume
  applying --> applied : nothing left
  applied --> [*]
```

A stocktake can be deleted while open or applied, not while applying. Deleting never changes Shopify stock.

## 9. Purchase orders

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> draft : edit
  draft --> ordered : mark as ordered
  ordered --> partial : receive some
  partial --> partial : receive some
  ordered --> received : receive all
  partial --> received : receive the rest
  draft --> closed : close
  ordered --> closed : close
  partial --> closed : close
  received --> closed : close
```

Receiving adds stock through the same safe write path and can put the units straight into a bin.

## 10. Barcodes and labels

New codes are EAN-13 numbers in the range reserved for in-store use. Each variant gets its own sequence number, so creating a code twice gives the same code.

```mermaid
flowchart TD
  scan["Read all variants, 250 per page"] --> group["Group by barcode in the browser"]
  group --> dup{"Shared by 2 or more?"}
  dup -- "no" --> clean["Nothing to do"]
  dup -- "yes" --> keep["User picks who keeps the code<br/>default: active, most stock"]
  keep --> new["New code for the others<br/>checked against the store"]
  new --> write["Replace only the shared code<br/>keep other barcodes"]
  write --> print["Print replacement labels"]
```

Labels are rendered in the browser as Code 128 and printed with the normal print dialog. The label design is saved in that browser.

## 11. Deployment

```mermaid
flowchart LR
  dev["Developer machine"] -- "vite build" --> dist["web/dist"]
  dist -- "wrangler deploy" --> worker["Worker + static assets"]
  dev -- "d1 migrations apply" --> d1[("D1")]
  dev -- "wrangler secret put" --> secret["App secret"]
  dev -- "shopify app deploy" --> config["App config and scopes"]
  secret --> worker
  worker --> d1
  config --> store["Shopify store"]
  store -- "embeds" --> worker
```

## 12. Quality attributes

| Attribute | Approach |
|---|---|
| Security | Every data route needs a valid session token for this shop; GraphQL variables are used for input; no customer fields are requested |
| Reliability | Run-once actions, checkpoints, resumable batches, optimistic stock check |
| Platform limits | Large jobs are split into small requests that the browser repeats; bulk rows are written in one SQL statement |
| Testability | Tests run against an in-memory SQLite database and a fake Shopify, with no network |

## 13. Known limits

- Two receipts of the same purchase order saved at the same instant could over-receive.
- Locations and supplier names are set in code.
- Bins exist only in this app; Shopify does not know about them.
- One person should count a stocktake at a time, because counts are saved as totals.
- Label design is per browser.
- Shopify rate limit errors are retried only during the duplicate barcode check.
