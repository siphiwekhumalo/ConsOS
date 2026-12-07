-- =============================================================================
-- 0023: Invoicing: job completion certificates (JCCs), transmittals and their
-- returns, client remittances, and in-app notifications
-- (see docs/pm-work-management.md).
--
-- Enforced IN THE DATABASE (not only the API):
--   * an issued JCC is a permanent record (a correction is a new version);
--   * a transmittal reference is unique; a job is on one open transmittal;
--   * a remittance line is recorded once (document + clearing document).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Job completion certificates
-- ---------------------------------------------------------------------------
CREATE TABLE pm_jccs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id              uuid NOT NULL,
  client_po_id        uuid,
  version             integer NOT NULL CHECK (version > 0),
  pricing_version_id  uuid,
  -- The client's certificate lines, and what we claim against each.
  lines               jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lines) = 'array'),
  unclaimable         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(unclaimable) = 'array'),
  claimed_total       numeric(16, 2) NOT NULL DEFAULT 0,
  stranded_value      numeric(16, 2) NOT NULL DEFAULT 0,
  actual_start        date,
  actual_end          date,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'accepted', 'rejected')),
  signed_by           uuid,
  signed_at           timestamptz,
  decided_by          uuid,
  decided_at          timestamptz,
  decision_note       text NOT NULL DEFAULT '' CHECK (length(decision_note) <= 500),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, version),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, client_po_id) REFERENCES pm_client_pos (tenant_id, id),
  FOREIGN KEY (tenant_id, pricing_version_id) REFERENCES pm_pricing_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, signed_by) REFERENCES users (tenant_id, id)
);

CREATE FUNCTION pm_jccs_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.lines IS DISTINCT FROM OLD.lines OR NEW.claimed_total <> OLD.claimed_total OR NEW.signed_by IS DISTINCT FROM OLD.signed_by) THEN
    RAISE EXCEPTION 'an issued JCC cannot change: make a new version' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('accepted', 'rejected') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'this JCC has been decided' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_jccs_frozen BEFORE UPDATE ON pm_jccs FOR EACH ROW EXECUTE FUNCTION pm_jccs_frozen();

-- ---------------------------------------------------------------------------
-- Transmittals: batches of jobs sent to the client, and what comes back
-- ---------------------------------------------------------------------------
CREATE TABLE pm_transmittals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  reference        text NOT NULL CHECK (reference ~ '^(TR|RTN)-\d{8}-\d{2,4}$'),
  site_id          uuid,
  transmittal_date date NOT NULL DEFAULT current_date,
  recipient        text NOT NULL DEFAULT '' CHECK (length(recipient) <= 200),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'returned', 'cancelled')),
  notes            text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  sent_at          timestamptz,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reference),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE TABLE pm_transmittal_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  transmittal_id   uuid NOT NULL,
  job_id           uuid NOT NULL,
  client_po_id     uuid,
  -- A snapshot of what was sent.
  work_order       text NOT NULL DEFAULT '',
  po_number        text NOT NULL DEFAULT '',
  description      text NOT NULL DEFAULT '',
  unit_number      text NOT NULL DEFAULT '',
  amount           numeric(16, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  outgoing         text NOT NULL CHECK (outgoing IN ('new_calc', 'new_calc_scope_change', 'deviation_ours', 'deviation_client', 'final_sign_off', 'scope_change', 'filing')),
  incoming         text CHECK (incoming IN ('service_entry', 'deviation', 'original_card', 'scope_change_completed')),
  line_state       text NOT NULL DEFAULT 'pending' CHECK (line_state IN ('pending', 'transmitted', 'returned')),
  returned_at      timestamptz,
  UNIQUE (transmittal_id, job_id),
  FOREIGN KEY (tenant_id, transmittal_id) REFERENCES pm_transmittals (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id),
  FOREIGN KEY (tenant_id, client_po_id) REFERENCES pm_client_pos (tenant_id, id)
);
CREATE INDEX pm_transmittal_lines_job ON pm_transmittal_lines (tenant_id, job_id);

-- What a job goes out as when it is ready: its outgoing category and value (frozen at mark-ready).
ALTER TABLE pm_jobs
  ADD COLUMN outgoing_category text CHECK (outgoing_category IN ('new_calc', 'new_calc_scope_change', 'deviation_ours', 'deviation_client', 'final_sign_off', 'scope_change', 'filing')),
  ADD COLUMN transmittal_amount numeric(16, 2);

-- ---------------------------------------------------------------------------
-- Client remittances: what the client says it paid, settled against POs
-- ---------------------------------------------------------------------------
CREATE TABLE pm_remittances (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  document           text NOT NULL CHECK (length(document) BETWEEN 1 AND 40),
  clearing_document  text NOT NULL DEFAULT '' CHECK (length(clearing_document) <= 40),
  po_number          text NOT NULL DEFAULT '' CHECK (length(po_number) <= 30),
  reference          text NOT NULL DEFAULT '' CHECK (length(reference) <= 100),
  amount_incl_vat    numeric(16, 2) NOT NULL,
  payment_date       date,
  client_po_id       uuid,
  status             text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('applied', 'unmatched', 'discarded')),
  imported_by        uuid NOT NULL,
  imported_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document, clearing_document),
  FOREIGN KEY (tenant_id, client_po_id) REFERENCES pm_client_pos (tenant_id, id),
  FOREIGN KEY (tenant_id, imported_by) REFERENCES users (tenant_id, id)
);
ALTER TABLE pm_client_pos ADD COLUMN remitted_total numeric(16, 2);

-- ---------------------------------------------------------------------------
-- In-app notifications
-- ---------------------------------------------------------------------------
CREATE TABLE pm_notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL,
  kind        text NOT NULL CHECK (length(kind) <= 40),
  title       text NOT NULL CHECK (length(title) <= 200),
  body        text NOT NULL DEFAULT '' CHECK (length(body) <= 1000),
  link        text NOT NULL DEFAULT '' CHECK (length(link) <= 300),
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX pm_notifications_user ON pm_notifications (tenant_id, user_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pm_jccs', 'pm_transmittals', 'pm_transmittal_lines', 'pm_remittances', 'pm_notifications'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO constructos_app', t);
  END LOOP;
END $$;
