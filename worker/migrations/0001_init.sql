CREATE TABLE actions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL, -- pending | done | failed_tag | failed
  result TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE pack_progress (
  order_id TEXT NOT NULL,
  line_item_id TEXT NOT NULL,
  packed_qty INTEGER NOT NULL,
  PRIMARY KEY (order_id, line_item_id)
);

CREATE TABLE stock_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  location_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sku TEXT,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  order_name TEXT,
  note TEXT
);
CREATE INDEX idx_stock_changes_created_at ON stock_changes(created_at);
