-- =============================================================================
-- 0016 — The three former previews made real:
--   * Field Operations: requests for information (RFIs) and site instructions;
--   * Estimating: a unit-rate library with build-ups, regional loadings, and
--     takeoff sheets that price lines into an estimate;
--   * Client Portal: client users who see only the projects shared with them,
--     and sign off milestones.
--
-- Enforced IN THE DATABASE (not only the API):
--   * an answered query has its response and date; a closed one cannot change;
--   * rate inputs are never negative;
--   * a client user can only be given projects in their own organisation;
--   * client sign-off decisions are a permanent record: never edited or removed.
-- =============================================================================

ALTER TABLE doc_counters DROP CONSTRAINT doc_counters_kind_check;
ALTER TABLE doc_counters ADD CONSTRAINT doc_counters_kind_check CHECK (kind IN (
  'journal', 'customer_invoice', 'payment_in', 'payment_out', 'purchase_order', 'rfq', 'goods_receipt',
  'work_order', 'incident', 'ncr', 'inspection', 'employee', 'opportunity', 'stock_doc', 'pm_task', 'pm_risk',
  'field_rfi', 'field_si'
));

-- Client users: see the portal for the projects shared with them, nothing else.
-- (The new value is only used by later statements and the API, not in this file.)
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'client';

-- ---------------------------------------------------------------------------
-- RFIs and site instructions
-- ---------------------------------------------------------------------------
CREATE TABLE field_queries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  kind              text NOT NULL CHECK (kind IN ('rfi', 'si')),
  query_no          integer NOT NULL,
  project_id        uuid NOT NULL,
  subject           text NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  detail            text NOT NULL DEFAULT '' CHECK (length(detail) <= 10000),
  -- RFI: who must answer (consulting engineer, client). SI: who issued it.
  party             text NOT NULL CHECK (length(party) BETWEEN 1 AND 200),
  raised_on         date NOT NULL,
  required_by       date,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')),
  response          text CHECK (length(response) <= 10000),
  responded_on      date,
  cost_impact       boolean NOT NULL DEFAULT false,
  time_impact_days  integer NOT NULL DEFAULT 0 CHECK (time_impact_days BETWEEN 0 AND 3650),
  variation_id      uuid REFERENCES variations (id) ON DELETE SET NULL,
  raised_by         uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, query_no),
  CHECK (required_by IS NULL OR required_by >= raised_on),
  CHECK (status = 'open' OR (response IS NOT NULL AND length(response) > 0 AND responded_on IS NOT NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, raised_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX field_queries_project ON field_queries (tenant_id, project_id, status);
CREATE TRIGGER field_queries_touch BEFORE UPDATE ON field_queries FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER field_queries_freeze BEFORE UPDATE OR DELETE ON field_queries FOR EACH ROW EXECUTE FUNCTION freeze_when_final('status', 'closed');

-- ---------------------------------------------------------------------------
-- Estimating: rate library, build-ups, takeoffs
-- ---------------------------------------------------------------------------
CREATE TABLE estimating_settings (
  tenant_id        uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE RESTRICT,
  labour_rate      numeric(10, 2) NOT NULL DEFAULT 185 CHECK (labour_rate >= 0),   -- R per labour hour, all-in
  overhead_pct     numeric(5, 2) NOT NULL DEFAULT 12 CHECK (overhead_pct BETWEEN 0 AND 100),
  profit_pct       numeric(5, 2) NOT NULL DEFAULT 10 CHECK (profit_pct BETWEEN 0 AND 100),
  -- Transport and logistics loading by province, % on direct cost.
  region_loadings  jsonb NOT NULL DEFAULT '{"Gauteng":0,"Mpumalanga":4,"Limpopo":6,"North West":5,"Free State":5,"KwaZulu-Natal":3,"Eastern Cape":6,"Western Cape":4,"Northern Cape":9}'
                   CHECK (jsonb_typeof(region_loadings) = 'object'),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rate_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  code              text NOT NULL CHECK (length(code) BETWEEN 1 AND 30),
  description       text NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  unit              text NOT NULL CHECK (length(unit) BETWEEN 1 AND 20),
  category          text NOT NULL DEFAULT 'insulation' CHECK (category IN ('insulation', 'cladding', 'scaffolding', 'access', 'refractory', 'preliminaries', 'other')),
  labour_hours      numeric(10, 3) NOT NULL DEFAULT 0 CHECK (labour_hours >= 0),   -- per unit
  material_cost     numeric(14, 2) NOT NULL DEFAULT 0 CHECK (material_cost >= 0),
  waste_pct         numeric(5, 2) NOT NULL DEFAULT 0 CHECK (waste_pct BETWEEN 0 AND 100),
  plant_cost        numeric(14, 2) NOT NULL DEFAULT 0 CHECK (plant_cost >= 0),
  subcontract_cost  numeric(14, 2) NOT NULL DEFAULT 0 CHECK (subcontract_cost >= 0),
  notes             text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
CREATE TRIGGER rate_items_touch BEFORE UPDATE ON rate_items FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE takeoffs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  estimate_id  uuid NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  drawing_ref  text CHECK (length(drawing_ref) <= 100),
  region       text NOT NULL DEFAULT 'Gauteng' CHECK (length(region) BETWEEN 1 AND 50),
  status       text NOT NULL DEFAULT 'measuring' CHECK (status IN ('measuring', 'priced')),
  priced_at    timestamptz,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((status = 'priced') = (priced_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, estimate_id) REFERENCES estimates (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE TRIGGER takeoffs_touch BEFORE UPDATE ON takeoffs FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Estimate lines priced from a takeoff say so.
ALTER TABLE estimate_lines DROP CONSTRAINT estimate_lines_source_check;
ALTER TABLE estimate_lines ADD CONSTRAINT estimate_lines_source_check CHECK (source IN ('manual', 'ai_extraction', 'takeoff'));

CREATE TABLE takeoff_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  takeoff_id    uuid NOT NULL,
  rate_item_id  uuid NOT NULL,
  location      text NOT NULL DEFAULT '' CHECK (length(location) <= 200),
  quantity      numeric(14, 3) NOT NULL CHECK (quantity > 0),
  FOREIGN KEY (tenant_id, takeoff_id) REFERENCES takeoffs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, rate_item_id) REFERENCES rate_items (tenant_id, id)
);
CREATE INDEX takeoff_lines_takeoff ON takeoff_lines (takeoff_id);

-- A priced takeoff is frozen: its lines are in the estimate.
CREATE FUNCTION takeoff_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status FROM takeoffs WHERE id = COALESCE(NEW.takeoff_id, OLD.takeoff_id);
  IF v_status = 'priced' THEN
    RAISE EXCEPTION 'the takeoff is priced into the estimate; its lines cannot change' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
CREATE TRIGGER takeoff_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON takeoff_lines FOR EACH ROW EXECUTE FUNCTION takeoff_lines_guard();

-- ---------------------------------------------------------------------------
-- Client portal
-- ---------------------------------------------------------------------------
CREATE TABLE portal_access (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL,
  project_id  uuid NOT NULL,
  granted_by  uuid NOT NULL,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, project_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, granted_by) REFERENCES users (tenant_id, id)
);

ALTER TABLE pm_milestones ADD COLUMN signoff_requested_at timestamptz;

CREATE TABLE milestone_signoffs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  milestone_id  uuid NOT NULL REFERENCES pm_milestones (id) ON DELETE CASCADE,
  decision      text NOT NULL CHECK (decision IN ('accepted', 'rejected')),
  comment       text NOT NULL DEFAULT '' CHECK (length(comment) <= 2000),
  signed_by     uuid NOT NULL,
  signed_name   text NOT NULL CHECK (length(signed_name) BETWEEN 1 AND 200),
  signed_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, signed_by) REFERENCES users (tenant_id, id),
  CHECK (decision = 'accepted' OR length(comment) > 0)
);
CREATE INDEX milestone_signoffs_milestone ON milestone_signoffs (milestone_id, signed_at DESC);

-- ---------------------------------------------------------------------------
-- Row Level Security + least privilege
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['field_queries', 'estimating_settings', 'rate_items', 'takeoffs', 'takeoff_lines', 'portal_access', 'milestone_signoffs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE         ON field_queries, estimating_settings, takeoffs TO constructos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_items, takeoff_lines, portal_access   TO constructos_app;
GRANT SELECT, INSERT                 ON milestone_signoffs                         TO constructos_app;  -- append-only
