-- every product of the location, counted or not (replaces stocktake_counts, which is left in place)
CREATE TABLE stocktake_lines (
  stocktake_id INTEGER NOT NULL,
  variant_id TEXT NOT NULL,
  inventory_item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sku TEXT,
  barcode TEXT,
  expected INTEGER,            -- On hand when loaded; frozen once counted
  counted INTEGER,             -- NULL = not counted
  skipped INTEGER NOT NULL DEFAULT 0, -- left out of the update at review
  applied INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (stocktake_id, variant_id)
);

ALTER TABLE stocktakes ADD COLUMN loaded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE stocktakes ADD COLUMN zero_uncounted INTEGER NOT NULL DEFAULT 0;

INSERT INTO stocktake_lines (stocktake_id, variant_id, inventory_item_id, title, sku, counted, applied)
SELECT c.stocktake_id, c.variant_id, c.inventory_item_id, c.title, c.sku, c.counted, s.status = 'applied'
FROM stocktake_counts c JOIN stocktakes s ON s.id = c.stocktake_id;
