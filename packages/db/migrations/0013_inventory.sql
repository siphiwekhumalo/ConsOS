-- =============================================================================
-- 0013 — Inventory & site stores (Procurement module).
--
-- Stock lives in stores (a central yard, or a store on a project site). Every
-- change is a row in stock_movements (append-only). Balances are kept by a
-- trigger at weighted-average cost and cannot be written by the app.
--
-- Enforced IN THE DATABASE (not only the API):
--   * movements are append-only; balances only change through movements;
--   * stock can never go negative;
--   * outflows are costed at the current average; inflows need a unit cost;
--   * issues go to a cost code on the project, and a site store only issues
--     to its own project.
-- =============================================================================

ALTER TABLE doc_counters DROP CONSTRAINT doc_counters_kind_check;
ALTER TABLE doc_counters ADD CONSTRAINT doc_counters_kind_check CHECK (kind IN (
  'journal', 'customer_invoice', 'payment_in', 'payment_out', 'purchase_order', 'rfq', 'goods_receipt',
  'work_order', 'incident', 'ncr', 'inspection', 'employee', 'opportunity', 'stock_doc'
));

ALTER TYPE journal_source ADD VALUE 'stores';

-- Stock issued to a project is a project cost with source 'stores'.
ALTER TABLE cost_entries DROP CONSTRAINT cost_entries_source_check;
ALTER TABLE cost_entries ADD CONSTRAINT cost_entries_source_check
  CHECK (source IN ('manual', 'import', 'ap_invoice', 'payroll', 'plant', 'stores'));

CREATE TABLE stock_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  sku            text NOT NULL CHECK (length(sku) BETWEEN 1 AND 40),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  unit           text NOT NULL CHECK (length(unit) BETWEEN 1 AND 20),
  category       text NOT NULL CHECK (category IN ('material', 'consumable', 'ppe', 'spares', 'tools')),
  reorder_level  numeric(14, 3) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  reorder_qty    numeric(14, 3) NOT NULL DEFAULT 0 CHECK (reorder_qty >= 0),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sku),
  UNIQUE (tenant_id, id)
);
CREATE TRIGGER stock_items_touch BEFORE UPDATE ON stock_items FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE stores (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  code        text NOT NULL CHECK (length(code) BETWEEN 1 AND 20),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind        text NOT NULL CHECK (kind IN ('central', 'site')),
  project_id  uuid,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id),
  CHECK ((kind = 'site') = (project_id IS NOT NULL))
);

CREATE TABLE stock_balances (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  item_id    uuid NOT NULL,
  store_id   uuid NOT NULL,
  quantity   numeric(14, 3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  value      numeric(18, 2) NOT NULL DEFAULT 0 CHECK (value >= 0),
  avg_cost   numeric(18, 4) NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, store_id),
  FOREIGN KEY (tenant_id, item_id)  REFERENCES stock_items (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id)
);

CREATE TYPE stock_movement_kind AS ENUM ('receipt', 'issue', 'return', 'transfer_out', 'transfer_in', 'adjustment');

CREATE TABLE stock_movements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  doc_no         integer NOT NULL,                       -- groups the lines of one issue / transfer / count
  item_id        uuid NOT NULL,
  store_id       uuid NOT NULL,
  kind           stock_movement_kind NOT NULL,
  quantity       numeric(14, 3) NOT NULL CHECK (quantity <> 0),   -- + into the store, − out of it
  unit_cost      numeric(18, 4),                          -- set by the trigger for outflows
  value          numeric(18, 2),                          -- signed, set by the trigger
  moved_on       date NOT NULL,
  project_id     uuid,
  cost_code_id   uuid,
  goods_receipt_id uuid,
  other_store_id uuid,                                    -- the other side of a transfer
  reference      text CHECK (length(reference) <= 100),
  note           text CHECK (length(note) <= 500),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)          REFERENCES stock_items (tenant_id, id),
  FOREIGN KEY (tenant_id, store_id)         REFERENCES stores (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id)       REFERENCES projects (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_code_id)     REFERENCES cost_codes (tenant_id, id),
  FOREIGN KEY (tenant_id, goods_receipt_id) REFERENCES goods_receipts (tenant_id, id),
  FOREIGN KEY (tenant_id, other_store_id)   REFERENCES stores (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)       REFERENCES users (tenant_id, id),
  CHECK (kind NOT IN ('receipt', 'return', 'transfer_in') OR quantity > 0),
  CHECK (kind NOT IN ('issue', 'transfer_out') OR quantity < 0),
  CHECK ((kind IN ('issue', 'return')) = (project_id IS NOT NULL AND cost_code_id IS NOT NULL)),
  CHECK ((kind IN ('transfer_in', 'transfer_out')) = (other_store_id IS NOT NULL))
);
CREATE INDEX stock_movements_item_idx ON stock_movements (item_id, store_id, moved_on DESC);
CREATE INDEX stock_movements_project_idx ON stock_movements (tenant_id, project_id) WHERE project_id IS NOT NULL;

/**
 * Applies a movement to its balance at weighted-average cost. Runs as the
 * migration owner so the app can read balances but never write them directly.
 */
CREATE FUNCTION stock_movements_apply() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
DECLARE
  b       stock_balances%ROWTYPE;
  v_store stores%ROWTYPE;
BEGIN
  SELECT * INTO v_store FROM stores WHERE id = NEW.store_id;
  IF NOT v_store.is_active THEN
    RAISE EXCEPTION 'store % is closed', v_store.code USING ERRCODE = '23514';
  END IF;
  IF NEW.kind IN ('issue', 'return') THEN
    IF v_store.kind = 'site' AND v_store.project_id <> NEW.project_id THEN
      RAISE EXCEPTION 'site store % only issues to its own project', v_store.code USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cost_codes WHERE id = NEW.cost_code_id AND project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'cost code does not belong to this project' USING ERRCODE = '23514';
    END IF;
  END IF;

  INSERT INTO stock_balances (tenant_id, item_id, store_id) VALUES (NEW.tenant_id, NEW.item_id, NEW.store_id)
    ON CONFLICT (item_id, store_id) DO NOTHING;
  SELECT * INTO b FROM stock_balances WHERE item_id = NEW.item_id AND store_id = NEW.store_id FOR UPDATE;

  IF NEW.quantity > 0 THEN
    IF NEW.unit_cost IS NULL OR NEW.unit_cost < 0 THEN
      RAISE EXCEPTION 'stock coming in needs a unit cost' USING ERRCODE = '23514';
    END IF;
    NEW.value := round(NEW.quantity * NEW.unit_cost, 2);
    b.quantity := b.quantity + NEW.quantity;
    b.value := b.value + NEW.value;
    b.avg_cost := round(b.value / b.quantity, 4);
  ELSE
    IF b.quantity + NEW.quantity < 0 THEN
      RAISE EXCEPTION 'only % in stock in %; cannot take out %', b.quantity, v_store.code, -NEW.quantity USING ERRCODE = '23514';
    END IF;
    NEW.unit_cost := b.avg_cost;
    -- The last unit takes the remaining value exactly, so no cents are stranded.
    NEW.value := CASE WHEN b.quantity + NEW.quantity = 0 THEN -b.value ELSE round(NEW.quantity * b.avg_cost, 2) END;
    b.quantity := b.quantity + NEW.quantity;
    b.value := b.value + NEW.value;
    IF b.quantity = 0 THEN b.avg_cost := 0; END IF;
  END IF;

  UPDATE stock_balances SET quantity = b.quantity, value = b.value, avg_cost = b.avg_cost, updated_at = now()
   WHERE item_id = NEW.item_id AND store_id = NEW.store_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER stock_movements_apply BEFORE INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION stock_movements_apply();

-- Purchase order lines can be for stock, received into a store.
ALTER TABLE purchase_order_lines
  ADD COLUMN stock_item_id uuid,
  ADD FOREIGN KEY (tenant_id, stock_item_id) REFERENCES stock_items (tenant_id, id),
  ADD CONSTRAINT purchase_order_lines_stock_no_project CHECK (stock_item_id IS NULL OR project_id IS NULL);
ALTER TABLE goods_receipts
  ADD COLUMN store_id uuid,
  ADD FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

-- ---------------------------------------------------------------------------
-- Row Level Security + least privilege
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_items', 'stores', 'stock_balances', 'stock_movements'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON stock_items, stores TO constructos_app;
GRANT SELECT, INSERT         ON stock_movements      TO constructos_app;  -- append-only
GRANT SELECT                 ON stock_balances       TO constructos_app;  -- written only by the trigger
