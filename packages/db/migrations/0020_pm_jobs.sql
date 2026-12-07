-- =============================================================================
-- 0020: Jobs: scope, pricing, approvals and client purchase orders
-- (see docs/pm-work-management.md).
--
-- A job is one piece of client work (a work order / job control entry): its
-- header, the scope captured against it (scaffolding, labour, insulation,
-- coatings), immutable priced versions, approval requests with signed steps,
-- and the client's purchase orders matched to it.
--
-- Enforced IN THE DATABASE (not only the API):
--   * job header rules: a shutdown is priority 3 without SMOP or overtime;
--     at most one of shutdown, priority 1/2, overtime and SMOP;
--   * every status change is written to the status history, with who and why
--     (the history is append-only);
--   * a priced version and its lines are never changed or removed;
--   * approval steps: a decision is final, and nobody signs two steps of the
--     same request;
--   * one client PO number per organisation, linked to at most one job.
-- =============================================================================

ALTER TABLE doc_counters DROP CONSTRAINT doc_counters_kind_check;
ALTER TABLE doc_counters ADD CONSTRAINT doc_counters_kind_check CHECK (kind IN (
  'journal', 'customer_invoice', 'payment_in', 'payment_out', 'purchase_order', 'rfq', 'goods_receipt',
  'work_order', 'incident', 'ncr', 'inspection', 'employee', 'opportunity', 'stock_doc', 'pm_task', 'pm_risk',
  'field_rfi', 'field_si', 'pm_job', 'pm_transmittal'
));

-- ---------------------------------------------------------------------------
-- Jobs
-- ---------------------------------------------------------------------------
CREATE TABLE pm_jobs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_no                 integer NOT NULL,
  number                 text CHECK (length(btrim(number)) BETWEEN 1 AND 30),    -- the client's job / JCE number
  work_order             text NOT NULL DEFAULT '' CHECK (length(work_order) <= 30),
  operation              text NOT NULL DEFAULT '' CHECK (length(operation) <= 30),
  pr_number              text NOT NULL DEFAULT '' CHECK (length(pr_number) <= 30),
  unit_id                uuid,                                                  -- NULL = "lost": triage
  project_id             uuid,                                                  -- the contract its costs book to
  work_type              text CHECK (work_type IN ('maintenance', 'shutdown', 'project')),
  priority               smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 3),
  scope_type             text CHECK (scope_type IN ('scaffolding', 'insulation', 'coatings')),
  scope_of_work          text NOT NULL DEFAULT '' CHECK (length(scope_of_work) <= 4000),
  functional_location    text NOT NULL DEFAULT '' CHECK (length(functional_location) <= 120),
  location_description   text NOT NULL DEFAULT '' CHECK (length(location_description) <= 1000),
  smop                   boolean NOT NULL DEFAULT false,
  overtime               boolean NOT NULL DEFAULT false,
  standby                boolean NOT NULL DEFAULT false,
  design_cost            numeric(14, 2) NOT NULL DEFAULT 0 CHECK (design_cost >= 0),
  status                 text NOT NULL DEFAULT 'draft',
  status_changed_at      timestamptz NOT NULL DEFAULT now(),
  status_changed_by      uuid,
  on_hold                boolean NOT NULL DEFAULT false,
  on_hold_reason         text NOT NULL DEFAULT '' CHECK (length(on_hold_reason) <= 500),
  estimator_id           uuid,
  planner_id             uuid,
  created_by             uuid NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, job_no),
  CHECK (work_type IS DISTINCT FROM 'shutdown' OR (priority = 3 AND NOT smop AND NOT overtime)),
  CHECK ((work_type IS NOT DISTINCT FROM 'shutdown')::int + (priority IN (1, 2))::int + overtime::int + smop::int <= 1),
  CHECK (NOT on_hold OR length(btrim(on_hold_reason)) > 0),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES pm_units (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, status_changed_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, estimator_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, planner_id) REFERENCES users (tenant_id, id)
);
CREATE UNIQUE INDEX pm_jobs_number ON pm_jobs (tenant_id, lower(number)) WHERE number IS NOT NULL;
CREATE INDEX pm_jobs_status ON pm_jobs (tenant_id, status, status_changed_at);
CREATE INDEX pm_jobs_unit ON pm_jobs (tenant_id, unit_id);
CREATE INDEX pm_jobs_work_order ON pm_jobs (tenant_id, work_order, operation);
CREATE TRIGGER pm_jobs_touch BEFORE UPDATE ON pm_jobs FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Status history: written by the database on every change, so it cannot be skipped.
-- The API sets app.job_action / app.job_reason for the transaction.
CREATE TABLE pm_job_status_history (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id       uuid NOT NULL,
  from_status  text,
  to_status    text NOT NULL,
  action       text NOT NULL DEFAULT '',
  reason       text NOT NULL DEFAULT '',
  actor_id     uuid,
  at           timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX pm_job_status_history_job ON pm_job_status_history (tenant_id, job_id, at);

CREATE FUNCTION pm_jobs_status_log() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_changed_at := now();
    INSERT INTO pm_job_status_history (tenant_id, job_id, from_status, to_status, action, reason, actor_id)
    VALUES (NEW.tenant_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status,
            coalesce(nullif(current_setting('app.job_action', true), ''), CASE WHEN TG_OP = 'INSERT' THEN 'created' ELSE 'manual' END),
            left(coalesce(current_setting('app.job_reason', true), ''), 500),
            NEW.status_changed_by);
  END IF;
  RETURN NEW;
END;
$$;
-- AFTER for INSERT (the row must exist for the history FK); BEFORE for UPDATE (stamps the time).
CREATE FUNCTION pm_jobs_status_log_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pm_job_status_history (tenant_id, job_id, from_status, to_status, action, actor_id)
  VALUES (NEW.tenant_id, NEW.id, NULL, NEW.status, 'created', NEW.created_by);
  RETURN NULL;
END;
$$;
CREATE TRIGGER pm_jobs_status_log_ins AFTER INSERT ON pm_jobs FOR EACH ROW EXECUTE FUNCTION pm_jobs_status_log_insert();
CREATE TRIGGER pm_jobs_status_log_upd BEFORE UPDATE OF status ON pm_jobs FOR EACH ROW EXECUTE FUNCTION pm_jobs_status_log();

-- ---------------------------------------------------------------------------
-- Scope: scaffolding
-- ---------------------------------------------------------------------------
CREATE TABLE pm_scaffolds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id              uuid NOT NULL,
  idx                 integer NOT NULL CHECK (idx > 0),
  description         text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  length              numeric(8, 3) NOT NULL DEFAULT 0 CHECK (length >= 0),
  width               numeric(8, 3) NOT NULL DEFAULT 0 CHECK (width >= 0),
  height              numeric(8, 3) NOT NULL DEFAULT 0 CHECK (height >= 0),
  agl                 numeric(8, 3) NOT NULL DEFAULT 0 CHECK (agl >= 0),
  pf_number           smallint NOT NULL DEFAULT 1 CHECK (pf_number BETWEEN 0 AND 50),
  platform_length     numeric(8, 3) CHECK (platform_length >= 0),
  platform_width      numeric(8, 3) CHECK (platform_width >= 0),
  erect_date          date,
  dismantle_date      date,
  green_tag_date      date,
  linked_group        uuid,
  cleaning            boolean NOT NULL DEFAULT false,
  confined_space      boolean NOT NULL DEFAULT false,
  corrosion_protection boolean NOT NULL DEFAULT false,
  dry_rate            boolean NOT NULL DEFAULT false,
  bonus_dry_rate      boolean NOT NULL DEFAULT false,
  invoice_type        text NOT NULL DEFAULT 'bhd' CHECK (invoice_type IN ('bhd', 'bh', 'hd', 'h')),
  dismantle_priority  smallint CHECK (dismantle_priority BETWEEN 1 AND 3),
  handover_no         text NOT NULL DEFAULT '' CHECK (length(handover_no) <= 50),
  -- Computed on save from the dimensions and the settings (see scope-calc.ts).
  scaffold_type       text NOT NULL DEFAULT 'tower' CHECK (scaffold_type IN ('tower', 'independent', 'birdcage', 'platform', 'barricade')),
  volume_m3           numeric(12, 3) NOT NULL DEFAULT 0,
  area_m2             numeric(12, 3) NOT NULL DEFAULT 0,
  total_height        numeric(8, 3) NOT NULL DEFAULT 0,
  tons                numeric(12, 3) NOT NULL DEFAULT 0,
  hire_days           integer NOT NULL DEFAULT 1,
  budgeted_manhours   numeric(12, 3) NOT NULL DEFAULT 0,
  is_active           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, idx),
  CHECK (dismantle_date IS NULL OR erect_date IS NULL OR dismantle_date >= erect_date),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE
);
CREATE TRIGGER pm_scaffolds_touch BEFORE UPDATE ON pm_scaffolds FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Scope: labour (blocks → trade × shift slots → planned hours per day)
-- ---------------------------------------------------------------------------
CREATE TABLE pm_labour_blocks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id      uuid NOT NULL,
  idx         integer NOT NULL CHECK (idx > 0),
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, idx),
  CHECK (end_date >= start_date AND end_date - start_date <= 366),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE pm_labour_slots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  block_id    uuid NOT NULL,
  trade       text NOT NULL CHECK (length(btrim(trade)) BETWEEN 1 AND 80),
  shift       text NOT NULL DEFAULT 'day' CHECK (shift IN ('day', 'night')),
  qty         smallint NOT NULL DEFAULT 1 CHECK (qty BETWEEN 0 AND 500),
  UNIQUE (tenant_id, id),
  UNIQUE (block_id, trade, shift),
  FOREIGN KEY (tenant_id, block_id) REFERENCES pm_labour_blocks (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE pm_labour_days (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  slot_id     uuid NOT NULL,
  work_date   date NOT NULL,
  hours       numeric(5, 2) NOT NULL DEFAULT 0 CHECK (hours BETWEEN 0 AND 24),
  nt          numeric(5, 2) NOT NULL DEFAULT 0 CHECK (nt >= 0),
  ot          numeric(5, 2) NOT NULL DEFAULT 0 CHECK (ot >= 0),
  dt          numeric(5, 2) NOT NULL DEFAULT 0 CHECK (dt >= 0),
  PRIMARY KEY (tenant_id, slot_id, work_date),
  CHECK (nt + ot + dt <= 24),
  FOREIGN KEY (tenant_id, slot_id) REFERENCES pm_labour_slots (tenant_id, id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Scope: insulation and coatings (headers + measured items)
-- ---------------------------------------------------------------------------
CREATE TABLE pm_insulation_headers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id           uuid NOT NULL,
  insulation_spec  text NOT NULL CHECK (length(insulation_spec) BETWEEN 1 AND 80),
  cladding_spec    text CHECK (length(cladding_spec) <= 80),
  wrapping_spec    text CHECK (length(wrapping_spec) <= 80),
  wrap_qty         smallint NOT NULL DEFAULT 0 CHECK (wrap_qty BETWEEN 0 AND 10),
  thickness_mm     smallint NOT NULL CHECK (thickness_mm BETWEEN 0 AND 500),
  service          text NOT NULL DEFAULT 'hot' CHECK (service IN ('hot', 'cold')),
  scope_action     text NOT NULL DEFAULT 'remove_and_install' CHECK (scope_action IN ('install_only', 'remove_only', 'remove_and_install')),
  is_confined      boolean NOT NULL DEFAULT false,
  reuse            boolean NOT NULL DEFAULT false,
  double_time      boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE pm_insulation_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  header_id          uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('piping', 'equipment')),
  description        text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  section_type       text NOT NULL DEFAULT 'straight' CHECK (length(section_type) <= 40),
  nominal_size       text NOT NULL DEFAULT '' CHECK (length(nominal_size) <= 20),
  shape              text CHECK (length(shape) <= 40),
  qty                numeric(10, 3) NOT NULL DEFAULT 1 CHECK (qty >= 0),
  length_m           numeric(10, 3) CHECK (length_m >= 0),
  area_per_unit      numeric(12, 4) CHECK (area_per_unit >= 0),
  box_length_m       numeric(10, 3) CHECK (box_length_m >= 0),
  box_circ_m         numeric(10, 3) CHECK (box_circ_m >= 0),
  dims               jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(dims) = 'object'),
  area_m2            numeric(14, 3) NOT NULL DEFAULT 0,
  volume_m3          numeric(14, 4) NOT NULL DEFAULT 0,
  budgeted_manhours  numeric(12, 3) NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, header_id) REFERENCES pm_insulation_headers (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE pm_coating_headers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id           uuid NOT NULL,
  cleaning_site    text NOT NULL DEFAULT 'site' CHECK (cleaning_site IN ('yard', 'site')),
  cleaning_types   text[] NOT NULL DEFAULT '{}' CHECK (cardinality(cleaning_types) <= 12),
  pricing_type     text NOT NULL DEFAULT 'blast_and_paint' CHECK (pricing_type IN ('blast_only', 'blast_and_paint')),
  application      text CHECK (application IN ('brush', 'roller', 'spray')),
  paint_system     text CHECK (length(paint_system) <= 120),
  coats            smallint NOT NULL DEFAULT 3 CHECK (coats BETWEEN 0 AND 20),
  qty_blast        smallint NOT NULL DEFAULT 1 CHECK (qty_blast BETWEEN 0 AND 10),
  qty_paint        smallint NOT NULL DEFAULT 1 CHECK (qty_paint BETWEEN 0 AND 10),
  client_air       boolean NOT NULL DEFAULT false,
  is_confined      boolean NOT NULL DEFAULT false,
  is_insulated     boolean NOT NULL DEFAULT false,
  is_facility      boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE pm_coating_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  header_id       uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('piping', 'structural', 'vessel')),
  section         text NOT NULL CHECK (length(section) BETWEEN 1 AND 40),
  description     text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  qty             numeric(10, 3) NOT NULL DEFAULT 1 CHECK (qty >= 0),
  length_m        numeric(10, 3) CHECK (length_m >= 0),
  diameter_inch   numeric(6, 2) CHECK (diameter_inch >= 0),
  area_per_metre  numeric(12, 4) CHECK (area_per_metre >= 0),
  height_m        numeric(8, 3) CHECK (height_m >= 0),
  width_m         numeric(8, 3) CHECK (width_m >= 0),
  manual_area     numeric(14, 3) CHECK (manual_area >= 0),
  dims            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(dims) = 'object'),
  area_m2         numeric(14, 3) NOT NULL DEFAULT 0,
  clean_manhours  numeric(12, 3) NOT NULL DEFAULT 0,
  coat_manhours   numeric(12, 3) NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, header_id) REFERENCES pm_coating_headers (tenant_id, id) ON DELETE CASCADE
);

-- Public holidays: Sunday-rate days for the labour calendar.
CREATE TABLE pm_public_holidays (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  day        date NOT NULL,
  name       text NOT NULL DEFAULT '' CHECK (length(name) <= 80),
  PRIMARY KEY (tenant_id, day)
);

-- ---------------------------------------------------------------------------
-- Pricing: immutable versions
-- ---------------------------------------------------------------------------
CREATE TABLE pm_pricing_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id          uuid NOT NULL,
  version         integer NOT NULL CHECK (version > 0),
  kind            text NOT NULL DEFAULT 'estimate' CHECK (kind IN ('estimate', 'invoice', 'admin')),
  catalogue_id    uuid,
  total           numeric(16, 2) NOT NULL,
  gross_total     numeric(16, 2) NOT NULL,
  errors          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(errors) = 'array'),
  scope_snapshot  jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(scope_snapshot) = 'object'),
  scope_hash      text NOT NULL DEFAULT '',
  reason          text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, version),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, catalogue_id) REFERENCES pm_rate_catalogues (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE TABLE pm_pricing_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  version_id     uuid NOT NULL,
  line_no        integer NOT NULL,
  discipline     text NOT NULL CHECK (discipline IN ('scaffolding', 'labour', 'insulation', 'coatings', 'general')),
  line_type      text NOT NULL CHECK (line_type IN ('material', 'labour', 'other')),
  scope_item_id  uuid,
  rate_item_id   uuid,
  code           text NOT NULL DEFAULT '',
  rate_key       text NOT NULL,
  category       text NOT NULL DEFAULT '',
  description    text NOT NULL DEFAULT '',
  qty            numeric(18, 6) NOT NULL,
  unit           text NOT NULL DEFAULT '',
  unit_price     numeric(14, 4) NOT NULL,
  total          numeric(16, 2) NOT NULL,
  phase          text CHECK (phase IN ('build', 'hire', 'dismantle')),
  included       boolean NOT NULL DEFAULT true,
  UNIQUE (version_id, line_no),
  FOREIGN KEY (tenant_id, version_id) REFERENCES pm_pricing_versions (tenant_id, id) ON DELETE CASCADE
);

CREATE FUNCTION pm_pricing_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- A job being deleted takes its versions with it; nothing else changes them.
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'a priced version is a permanent record: price again to make a new version' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER pm_pricing_versions_frozen BEFORE UPDATE OR DELETE ON pm_pricing_versions FOR EACH ROW EXECUTE FUNCTION pm_pricing_frozen();
CREATE TRIGGER pm_pricing_lines_frozen BEFORE UPDATE OR DELETE ON pm_pricing_lines FOR EACH ROW EXECUTE FUNCTION pm_pricing_frozen();

-- ---------------------------------------------------------------------------
-- Approvals
-- ---------------------------------------------------------------------------
CREATE TABLE pm_approval_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id              uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('scope', 'financial', 'invoice', 'po_cancellation')),
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'approved', 'rejected', 'cancelled')),
  trigger_reason      text NOT NULL DEFAULT '' CHECK (trigger_reason IN ('', 'threshold', 'decrease', 'po_shortfall', 'po_cancellation', 'requested')),
  trigger_detail      jsonb NOT NULL DEFAULT '{}',
  pricing_version_id  uuid,
  total               numeric(16, 2),
  submitted_by        uuid NOT NULL,
  submitted_at        timestamptz NOT NULL DEFAULT now(),
  decided_at          timestamptz,
  last_reminded_at    timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, pricing_version_id) REFERENCES pm_pricing_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, submitted_by) REFERENCES users (tenant_id, id)
);
-- One open request of a kind per job.
CREATE UNIQUE INDEX pm_approval_requests_open ON pm_approval_requests (tenant_id, job_id, kind) WHERE status IN ('pending', 'in_progress');

CREATE TABLE pm_approval_steps (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  request_id         uuid NOT NULL,
  sequence           smallint NOT NULL CHECK (sequence BETWEEN 1 AND 10),
  role               text NOT NULL CHECK (role IN ('tier1', 'tier2', 'supervisor', 'requestor', 'planner', 'budget_owner')),
  approver_id        uuid,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'signed', 'rejected', 'cancelled')),
  acted_by           uuid,
  acted_at           timestamptz,
  via_delegation     boolean NOT NULL DEFAULT false,
  conflict_reason    text NOT NULL DEFAULT '',
  verification       text NOT NULL DEFAULT 'none' CHECK (verification IN ('none', 'pin')),
  verification_ok    boolean,
  pin_attempts       smallint NOT NULL DEFAULT 0,
  override_reason    text NOT NULL DEFAULT '' CHECK (length(override_reason) <= 500),
  notes              text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  UNIQUE (request_id, sequence),
  FOREIGN KEY (tenant_id, request_id) REFERENCES pm_approval_requests (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, approver_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, acted_by) REFERENCES users (tenant_id, id),
  CHECK (status NOT IN ('signed', 'rejected') OR (acted_by IS NOT NULL AND acted_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR length(btrim(notes)) > 0)
);
CREATE UNIQUE INDEX pm_approval_steps_one_signer ON pm_approval_steps (request_id, acted_by) WHERE status = 'signed';

CREATE FUNCTION pm_approval_steps_final() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('signed', 'rejected', 'cancelled') AND (NEW.status <> OLD.status OR NEW.acted_by IS DISTINCT FROM OLD.acted_by OR NEW.notes <> OLD.notes) THEN
    RAISE EXCEPTION 'this approval step has been decided' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_approval_steps_final BEFORE UPDATE ON pm_approval_steps FOR EACH ROW EXECUTE FUNCTION pm_approval_steps_final();

-- ---------------------------------------------------------------------------
-- Client purchase orders (the client's orders to us; supplier POs are purchase_orders)
-- ---------------------------------------------------------------------------
CREATE TABLE pm_client_pos (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  po_number            text NOT NULL CHECK (length(btrim(po_number)) BETWEEN 1 AND 30),
  pr_number            text NOT NULL DEFAULT '' CHECK (length(pr_number) <= 30),
  work_order           text NOT NULL DEFAULT '' CHECK (length(work_order) <= 30),
  operation            text NOT NULL DEFAULT '' CHECK (length(operation) <= 30),
  functional_location  text NOT NULL DEFAULT '' CHECK (length(functional_location) <= 120),
  scope_of_work        text NOT NULL DEFAULT '' CHECK (length(scope_of_work) <= 4000),
  scope_type           text CHECK (scope_type IN ('scaffolding', 'insulation', 'coatings')),
  unit_id              uuid,
  total                numeric(16, 2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  po_version           smallint NOT NULL DEFAULT 1 CHECK (po_version > 0),
  po_type              text NOT NULL DEFAULT 'new' CHECK (po_type IN ('new', 'changed', 'cancelled')),
  priority             smallint CHECK (priority BETWEEN 0 AND 3),
  planned_start        date,
  planned_end          date,
  job_id               uuid,
  created_by           uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end >= planned_start),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES pm_units (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE UNIQUE INDEX pm_client_pos_number ON pm_client_pos (tenant_id, lower(po_number));
CREATE INDEX pm_client_pos_job ON pm_client_pos (tenant_id, job_id);
CREATE INDEX pm_client_pos_match ON pm_client_pos (tenant_id, work_order, operation) WHERE job_id IS NULL;
CREATE TRIGGER pm_client_pos_touch BEFORE UPDATE ON pm_client_pos FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pm_jobs', 'pm_job_status_history', 'pm_scaffolds', 'pm_labour_blocks', 'pm_labour_slots', 'pm_labour_days', 'pm_insulation_headers', 'pm_insulation_items',
                           'pm_coating_headers', 'pm_coating_items', 'pm_public_holidays', 'pm_pricing_versions', 'pm_pricing_lines', 'pm_approval_requests', 'pm_approval_steps', 'pm_client_pos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON pm_jobs, pm_scaffolds, pm_labour_blocks, pm_labour_slots, pm_labour_days, pm_insulation_headers, pm_insulation_items,
  pm_coating_headers, pm_coating_items, pm_public_holidays, pm_approval_requests, pm_approval_steps, pm_client_pos TO constructos_app;
-- Append-only. Deleting a job still removes its history and versions: foreign-key
-- cascades run as the table owner, and the frozen trigger allows a cascade only.
GRANT SELECT, INSERT ON pm_job_status_history, pm_pricing_versions, pm_pricing_lines TO constructos_app;
