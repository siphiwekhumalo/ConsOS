-- 0027 — Change orders on commitments, and budget revisions.
--
-- Commitment change orders: a subcontract or an approved purchase order is
-- changed only through a numbered change order (CO-001 per project), optionally
-- tied to the client variation that caused it. Approving the change order
-- applies it: the subcontract value moves, or the order lines are changed and
-- added and the order totals recomputed. The guards on subcontracts and orders
-- still freeze direct edits; they let through only the change order being
-- approved in this transaction.
--
-- Budget revisions: numbered (BR-001 per project) adjustments or transfers of
-- cost-code budgets, optionally tied to a variation. Approved revisions add to
-- the revised budget in the CVR; a variation with an approved revision no
-- longer adds its cost estimate automatically (the revision replaces it).

CREATE TYPE change_status AS ENUM ('draft', 'submitted', 'approved', 'rejected');

-- ---------------------------------------------------------------------------
-- Commitment change orders
-- ---------------------------------------------------------------------------
CREATE TABLE commitment_changes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  project_id     uuid NOT NULL,
  change_no      integer NOT NULL CHECK (change_no >= 1),
  subcontract_id uuid,
  po_id          uuid,
  variation_id   uuid,
  description    text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  -- Change in value excl. VAT (negative for omissions). Subcontracts: entered;
  -- orders: the sum of the line changes, kept by the API.
  amount         numeric(18, 2) NOT NULL DEFAULT 0,
  status         change_status NOT NULL DEFAULT 'draft',
  submitted_at   timestamptz,
  decided_at     timestamptz,
  decided_by     uuid,
  decision_note  text CHECK (length(decision_note) <= 2000),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, change_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id)     REFERENCES projects (tenant_id, id),
  FOREIGN KEY (tenant_id, subcontract_id) REFERENCES subcontracts (tenant_id, id),
  FOREIGN KEY (tenant_id, po_id)          REFERENCES purchase_orders (tenant_id, id),
  FOREIGN KEY (tenant_id, variation_id)   REFERENCES variations (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by)     REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)     REFERENCES users (tenant_id, id),
  CHECK ((subcontract_id IS NULL) <> (po_id IS NULL)),
  CHECK (status NOT IN ('approved', 'rejected') OR (decided_at IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE INDEX commitment_changes_sub_idx ON commitment_changes (subcontract_id) WHERE subcontract_id IS NOT NULL;
CREATE INDEX commitment_changes_po_idx  ON commitment_changes (po_id) WHERE po_id IS NOT NULL;
CREATE TRIGGER commitment_changes_touch BEFORE UPDATE ON commitment_changes FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Order lines on a change order: a change to an existing line (new quantity
-- and/or price) or a new line on the order.
CREATE TABLE commitment_change_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  change_id    uuid NOT NULL,
  po_line_id   uuid,
  description  text CHECK (length(description) BETWEEN 1 AND 300),
  unit         text CHECK (length(unit) BETWEEN 1 AND 20),
  quantity     numeric(18, 3) NOT NULL CHECK (quantity > 0),
  unit_price   numeric(18, 2) NOT NULL CHECK (unit_price >= 0),
  vat_rate     numeric(5, 2) CHECK (vat_rate IN (0, 15)),
  cost_code_id uuid,
  category     cost_category,
  UNIQUE (tenant_id, id),
  UNIQUE (change_id, po_line_id),
  FOREIGN KEY (tenant_id, change_id)    REFERENCES commitment_changes (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, po_line_id)   REFERENCES purchase_order_lines (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_code_id) REFERENCES cost_codes (tenant_id, id),
  -- A new line needs everything an order line needs.
  CHECK (po_line_id IS NOT NULL OR (description IS NOT NULL AND unit IS NOT NULL AND vat_rate IS NOT NULL AND cost_code_id IS NOT NULL AND category IS NOT NULL))
);
CREATE INDEX commitment_change_lines_change_idx ON commitment_change_lines (change_id);

/** True while change order `app.applying_change` (approved in this transaction) changes this subcontract or order. */
CREATE FUNCTION commitment_change_applying(p_target uuid) RETURNS boolean
  LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM commitment_changes
     WHERE id::text = nullif(current_setting('app.applying_change', true), '')
       AND status = 'approved' AND decided_at = now()
       AND p_target IN (subcontract_id, po_id)
  )
$$;

CREATE FUNCTION commitment_changes_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_project uuid;
  v_status  text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'change order CO-% is % and cannot be deleted', lpad(OLD.change_no::text, 3, '0'), OLD.status USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.subcontract_id IS NULL) = (NEW.po_id IS NULL) THEN
    RAISE EXCEPTION 'a change order is for one subcontract or one purchase order' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'new change orders start as draft' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF OLD.status IN ('approved', 'rejected') THEN
      RAISE EXCEPTION 'change order CO-% is % and cannot change', lpad(OLD.change_no::text, 3, '0'), OLD.status USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'draft'     AND NEW.status = 'submitted')
      OR (OLD.status = 'submitted' AND NEW.status IN ('draft', 'approved', 'rejected'))
    ) THEN
      RAISE EXCEPTION 'invalid change order transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
    IF NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.subcontract_id IS DISTINCT FROM OLD.subcontract_id
       OR NEW.po_id IS DISTINCT FROM OLD.po_id OR NEW.change_no IS DISTINCT FROM OLD.change_no THEN
      RAISE EXCEPTION 'a change order cannot move to another subcontract or order' USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'submitted' AND NEW.status = 'submitted' AND (NEW.amount IS DISTINCT FROM OLD.amount OR NEW.description IS DISTINCT FROM OLD.description OR NEW.variation_id IS DISTINCT FROM OLD.variation_id) THEN
      RAISE EXCEPTION 'return the change order to draft before editing it' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- The subcontract or order must be on this project, and live when the
  -- change order is raised, submitted or approved.
  IF NEW.subcontract_id IS NOT NULL THEN
    SELECT project_id, status::text INTO v_project, v_status FROM subcontracts WHERE id = NEW.subcontract_id;
  ELSE
    SELECT project_id, status::text INTO v_project, v_status FROM purchase_orders WHERE id = NEW.po_id;
  END IF;
  IF TG_OP = 'INSERT' OR (NEW.status IN ('submitted', 'approved') AND NEW.status IS DISTINCT FROM OLD.status) THEN
    IF NEW.subcontract_id IS NOT NULL AND v_status <> 'active' THEN
      RAISE EXCEPTION 'change orders apply to active subcontracts only' USING ERRCODE = '23514';
    END IF;
    IF NEW.po_id IS NOT NULL AND v_status <> 'approved' THEN
      RAISE EXCEPTION 'change orders apply to approved, open purchase orders only' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF v_project IS DISTINCT FROM NEW.project_id THEN
    RAISE EXCEPTION 'the subcontract or order is on another project' USING ERRCODE = '23514';
  END IF;
  IF NEW.variation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM variations WHERE id = NEW.variation_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'the variation is on another project' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER commitment_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON commitment_changes
  FOR EACH ROW EXECUTE FUNCTION commitment_changes_guard();

CREATE FUNCTION commitment_change_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_change commitment_changes%ROWTYPE;
BEGIN
  SELECT * INTO v_change FROM commitment_changes WHERE id = COALESCE(NEW.change_id, OLD.change_id);
  IF NOT FOUND THEN
    RETURN COALESCE(NEW, OLD);  -- the draft change order itself is being deleted
  END IF;
  IF v_change.status <> 'draft' THEN
    RAISE EXCEPTION 'change order lines are frozen once it is %', v_change.status USING ERRCODE = '42501';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF v_change.po_id IS NULL THEN
      RAISE EXCEPTION 'subcontract change orders have no order lines' USING ERRCODE = '23514';
    END IF;
    IF NEW.po_line_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchase_order_lines WHERE id = NEW.po_line_id AND po_id = v_change.po_id) THEN
      RAISE EXCEPTION 'that line is on another order' USING ERRCODE = '23514';
    END IF;
    IF NEW.po_line_id IS NULL AND NOT EXISTS (SELECT 1 FROM cost_codes WHERE id = NEW.cost_code_id AND project_id = v_change.project_id) THEN
      RAISE EXCEPTION 'cost code does not belong to this project' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER commitment_change_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON commitment_change_lines
  FOR EACH ROW EXECUTE FUNCTION commitment_change_lines_guard();

/** Approving a change order applies it to the subcontract or order. */
CREATE FUNCTION commitment_changes_apply() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_value     numeric(18, 2);
  v_certified numeric(18, 2);
  r           record;
  v_next      integer;
BEGIN
  IF NOT (NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved') THEN
    RETURN NEW;
  END IF;
  PERFORM set_config('app.applying_change', NEW.id::text, true);

  IF NEW.subcontract_id IS NOT NULL THEN
    SELECT contract_value + NEW.amount INTO v_value FROM subcontracts WHERE id = NEW.subcontract_id;
    SELECT coalesce(max(work_done_to_date), 0) INTO v_certified FROM subcontract_certificates
     WHERE subcontract_id = NEW.subcontract_id AND status = 'certified';
    IF v_value <= 0 OR v_value < v_certified THEN
      RAISE EXCEPTION 'the subcontract value would fall to %, below the % already certified', v_value, v_certified USING ERRCODE = '23514';
    END IF;
    UPDATE subcontracts SET contract_value = v_value WHERE id = NEW.subcontract_id;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM commitment_change_lines WHERE change_id = NEW.id) THEN
      RAISE EXCEPTION 'an order change needs at least one line' USING ERRCODE = '23514';
    END IF;
    SELECT coalesce(max(line_no), 0) INTO v_next FROM purchase_order_lines WHERE po_id = NEW.po_id;
    FOR r IN SELECT * FROM commitment_change_lines WHERE change_id = NEW.id ORDER BY po_line_id NULLS LAST, id LOOP
      IF r.po_line_id IS NOT NULL THEN
        -- Never below what was delivered or invoiced.
        IF r.quantity < (SELECT coalesce(sum(quantity), 0) FROM goods_receipt_lines WHERE po_line_id = r.po_line_id) THEN
          RAISE EXCEPTION 'order line % would be less than already received', (SELECT line_no FROM purchase_order_lines WHERE id = r.po_line_id) USING ERRCODE = '23514';
        END IF;
        UPDATE purchase_order_lines
           SET quantity = r.quantity, unit_price = r.unit_price,
               description = coalesce(r.description, description), unit = coalesce(r.unit, unit)
         WHERE id = r.po_line_id;
      ELSE
        v_next := v_next + 1;
        INSERT INTO purchase_order_lines (tenant_id, po_id, line_no, description, unit, quantity, unit_price, vat_rate, project_id, cost_code_id, category)
        VALUES (NEW.tenant_id, NEW.po_id, v_next, r.description, r.unit, r.quantity, r.unit_price, r.vat_rate, NEW.project_id, r.cost_code_id, r.category);
      END IF;
    END LOOP;
    UPDATE purchase_orders o SET subtotal = t.subtotal, vat_total = t.vat, total = t.subtotal + t.vat
      FROM (SELECT coalesce(sum(round(quantity * unit_price, 2)), 0) AS subtotal,
                   coalesce(sum(round(round(quantity * unit_price, 2) * vat_rate / 100, 2)), 0) AS vat
              FROM purchase_order_lines WHERE po_id = NEW.po_id) t
     WHERE o.id = NEW.po_id;
  END IF;

  PERFORM set_config('app.applying_change', '', true);
  RETURN NEW;
END
$$;
CREATE TRIGGER commitment_changes_apply AFTER UPDATE ON commitment_changes
  FOR EACH ROW EXECUTE FUNCTION commitment_changes_apply();

-- Let the approved change order through the existing freezes.
CREATE OR REPLACE FUNCTION subcontracts_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'new subcontracts start as draft' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cost_codes WHERE id = NEW.cost_code_id AND project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'cost code does not belong to this project' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('completed', 'terminated') THEN
    RAISE EXCEPTION 'subcontract % is % and cannot change', OLD.ref, OLD.status USING ERRCODE = '42501';
  END IF;
  -- Once active, the commercial terms are fixed: the value moves only through
  -- an approved change order.
  IF OLD.status = 'active' AND (
       (NEW.contract_value IS DISTINCT FROM OLD.contract_value AND NOT commitment_change_applying(OLD.id))
    OR NEW.retention_pct IS DISTINCT FROM OLD.retention_pct
    OR NEW.retention_limit_pct IS DISTINCT FROM OLD.retention_limit_pct OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
    OR NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.cost_code_id IS DISTINCT FROM OLD.cost_code_id) THEN
    RAISE EXCEPTION 'subcontract % is active; its value, retention and parties are fixed (raise a change order)', OLD.ref USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft'  AND NEW.status = 'active')
    OR (OLD.status = 'active' AND NEW.status IN ('completed', 'terminated'))
  ) THEN
    RAISE EXCEPTION 'invalid subcontract transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION purchase_orders_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_mutable text[] := ARRAY['status', 'closed_at', 'close_reason', 'updated_at'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'new purchase orders start as draft' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'only a draft order can be deleted; cancel it instead' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('closed', 'cancelled') THEN
    RAISE EXCEPTION 'purchase order % is % and cannot change', OLD.po_no, OLD.status USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'approved' AND commitment_change_applying(OLD.id) THEN
    v_mutable := v_mutable || ARRAY['subtotal', 'vat_total', 'total'];
  END IF;
  IF OLD.status = 'approved' AND (to_jsonb(NEW) - v_mutable) IS DISTINCT FROM (to_jsonb(OLD) - v_mutable) THEN
    RAISE EXCEPTION 'purchase order % is approved and cannot be edited (raise a change order)', OLD.po_no USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft'     AND NEW.status IN ('submitted', 'cancelled'))
    OR (OLD.status = 'submitted' AND NEW.status IN ('draft', 'approved', 'cancelled'))
    OR (OLD.status = 'approved'  AND NEW.status IN ('closed', 'cancelled'))
  ) THEN
    RAISE EXCEPTION 'invalid purchase order transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  -- Cancelling an approved order is only possible before anything was received.
  IF OLD.status = 'approved' AND NEW.status = 'cancelled' AND EXISTS (
       SELECT 1 FROM goods_receipt_lines g JOIN purchase_order_lines l ON l.id = g.po_line_id WHERE l.po_id = OLD.id) THEN
    RAISE EXCEPTION 'goods have been received against this order; close it instead of cancelling' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION purchase_order_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_status po_status;
BEGIN
  SELECT status INTO v_status FROM purchase_orders WHERE id = COALESCE(NEW.po_id, OLD.po_id);
  -- NULL: the draft order itself is being deleted.
  IF v_status IS NOT NULL AND v_status NOT IN ('draft', 'submitted')
     AND NOT (v_status = 'approved' AND TG_OP <> 'DELETE' AND commitment_change_applying(NEW.po_id)) THEN
    RAISE EXCEPTION 'order lines are frozen once the order is % (raise a change order)', v_status USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;

-- ---------------------------------------------------------------------------
-- Budget revisions
-- ---------------------------------------------------------------------------
CREATE TABLE budget_revisions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  project_id    uuid NOT NULL,
  revision_no   integer NOT NULL CHECK (revision_no >= 1),
  reason        text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  variation_id  uuid,
  status        change_status NOT NULL DEFAULT 'draft',
  submitted_at  timestamptz,
  decided_at    timestamptz,
  decided_by    uuid,
  decision_note text CHECK (length(decision_note) <= 2000),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, revision_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id)   REFERENCES projects (tenant_id, id),
  FOREIGN KEY (tenant_id, variation_id) REFERENCES variations (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by)   REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)   REFERENCES users (tenant_id, id),
  CHECK (status NOT IN ('approved', 'rejected') OR (decided_at IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE TRIGGER budget_revisions_touch BEFORE UPDATE ON budget_revisions FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
-- One approved budget revision per variation (it replaces the variation's automatic budget).
CREATE UNIQUE INDEX budget_revisions_variation_once ON budget_revisions (variation_id) WHERE variation_id IS NOT NULL AND status = 'approved';

CREATE TABLE budget_revision_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  revision_id  uuid NOT NULL,
  cost_code_id uuid NOT NULL,
  amount       numeric(18, 2) NOT NULL CHECK (amount <> 0),
  UNIQUE (tenant_id, id),
  UNIQUE (revision_id, cost_code_id),
  FOREIGN KEY (tenant_id, revision_id)  REFERENCES budget_revisions (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cost_code_id) REFERENCES cost_codes (tenant_id, id)
);
CREATE INDEX budget_revision_lines_rev_idx ON budget_revision_lines (revision_id);

CREATE FUNCTION budget_revisions_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'budget revision BR-% is % and cannot be deleted', lpad(OLD.revision_no::text, 3, '0'), OLD.status USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'new budget revisions start as draft' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF OLD.status IN ('approved', 'rejected') THEN
      RAISE EXCEPTION 'budget revision BR-% is % and cannot change', lpad(OLD.revision_no::text, 3, '0'), OLD.status USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'draft'     AND NEW.status = 'submitted')
      OR (OLD.status = 'submitted' AND NEW.status IN ('draft', 'approved', 'rejected'))
    ) THEN
      RAISE EXCEPTION 'invalid budget revision transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
    IF NEW.project_id IS DISTINCT FROM OLD.project_id OR NEW.revision_no IS DISTINCT FROM OLD.revision_no THEN
      RAISE EXCEPTION 'a budget revision cannot move to another project' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'submitted' AND NOT EXISTS (SELECT 1 FROM budget_revision_lines WHERE revision_id = NEW.id) THEN
      RAISE EXCEPTION 'a budget revision needs at least one line' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.variation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM variations WHERE id = NEW.variation_id AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'the variation is on another project' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'approved' AND NEW.variation_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM variations WHERE id = NEW.variation_id AND status = 'approved') THEN
    RAISE EXCEPTION 'approve the variation before revising the budget for it' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER budget_revisions_guard BEFORE INSERT OR UPDATE OR DELETE ON budget_revisions
  FOR EACH ROW EXECUTE FUNCTION budget_revisions_guard();

CREATE FUNCTION budget_revision_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v_status  change_status;
  v_project uuid;
BEGIN
  SELECT status, project_id INTO v_status, v_project FROM budget_revisions WHERE id = COALESCE(NEW.revision_id, OLD.revision_id);
  IF NOT FOUND THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'budget revision lines are frozen once it is %', v_status USING ERRCODE = '42501';
  END IF;
  IF TG_OP <> 'DELETE' AND NOT EXISTS (SELECT 1 FROM cost_codes WHERE id = NEW.cost_code_id AND project_id = v_project) THEN
    RAISE EXCEPTION 'cost code does not belong to this project' USING ERRCODE = '23514';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER budget_revision_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON budget_revision_lines
  FOR EACH ROW EXECUTE FUNCTION budget_revision_lines_guard();

-- ---------------------------------------------------------------------------
-- Tenancy
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['commitment_changes', 'commitment_change_lines', 'budget_revisions', 'budget_revision_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
  END LOOP;
END
$$;
GRANT SELECT, INSERT, UPDATE, DELETE ON commitment_changes, commitment_change_lines, budget_revisions, budget_revision_lines TO constructos_app;
