CREATE TABLE bins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id TEXT NOT NULL,
  code TEXT NOT NULL,
  UNIQUE (location_id, code)
);

CREATE TABLE bin_items (
  bin_id INTEGER NOT NULL,
  variant_id TEXT NOT NULL,
  inventory_item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sku TEXT,
  qty INTEGER NOT NULL,
  PRIMARY KEY (bin_id, variant_id)
);
CREATE INDEX idx_bin_items_variant ON bin_items(variant_id);

CREATE TABLE purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier TEXT NOT NULL,
  location_id TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL, -- draft | ordered | partial | received | closed
  created_at TEXT NOT NULL
);

CREATE TABLE po_lines (
  po_id INTEGER NOT NULL,
  variant_id TEXT NOT NULL,
  inventory_item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sku TEXT,
  barcode TEXT,
  qty INTEGER NOT NULL,
  cost REAL,
  received INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (po_id, variant_id)
);

CREATE TABLE stocktakes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL, -- open | applied
  created_at TEXT NOT NULL
);

CREATE TABLE stocktake_counts (
  stocktake_id INTEGER NOT NULL,
  variant_id TEXT NOT NULL,
  inventory_item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sku TEXT,
  counted INTEGER NOT NULL,
  PRIMARY KEY (stocktake_id, variant_id)
);

-- one number per variant, so creating a barcode twice gives the same code
CREATE TABLE barcode_seq (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id TEXT NOT NULL UNIQUE
);
