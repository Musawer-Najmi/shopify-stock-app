ALTER TABLE stock_changes ADD COLUMN search TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX stock_changes_action_variant ON stock_changes(action_id, variant_id);
