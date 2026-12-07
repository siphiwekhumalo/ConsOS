-- =============================================================================
-- 0022: Execution: labour actuals (who worked which seat on which day, NT/OT/DT),
-- gate access events, time-and-attendance imports, and the equipment register
-- (see docs/pm-work-management.md).
--
-- Enforced IN THE DATABASE (not only the API):
--   * a day's billed hours are never negative and never more than 24;
--   * one person per seat per day, and a person once per slot per day;
--   * a gate event is recorded once (badge, date, time, direction);
--   * the person on a day works on the job's site.
-- =============================================================================

CREATE TABLE pm_labour_actuals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  slot_id        uuid NOT NULL,
  work_date      date NOT NULL,
  seat           smallint NOT NULL CHECK (seat BETWEEN 1 AND 500),
  person_id      uuid,
  nt             numeric(5, 2) NOT NULL DEFAULT 0 CHECK (nt >= 0),
  ot             numeric(5, 2) NOT NULL DEFAULT 0 CHECK (ot >= 0),
  dt             numeric(5, 2) NOT NULL DEFAULT 0 CHECK (dt >= 0),
  total          numeric(5, 2) GENERATED ALWAYS AS (nt + ot + dt) STORED,
  start_time     time,
  finish_time    time,
  source         text NOT NULL DEFAULT '' CHECK (source IN ('', 'manual', 'gate', 'import')),
  overridden     boolean NOT NULL DEFAULT false,      -- typed hours: gate and import never overwrite them
  is_cover       boolean NOT NULL DEFAULT false,      -- filling in for someone absent
  diary_no       text NOT NULL DEFAULT '' CHECK (length(diary_no) <= 50),
  gate_hours     numeric(6, 2),
  import_nt      numeric(5, 2),
  import_ot      numeric(5, 2),
  import_dt      numeric(5, 2),
  import_total   numeric(5, 2),
  clock_in       text CHECK (clock_in ~ '^\d{2}:\d{2}$'),
  clock_out      text CHECK (clock_out ~ '^\d{2}:\d{2}$'),
  updated_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (slot_id, work_date, seat),
  CHECK (nt + ot + dt <= 24),
  FOREIGN KEY (tenant_id, slot_id) REFERENCES pm_labour_slots (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES pm_people (tenant_id, id)
);
CREATE UNIQUE INDEX pm_labour_actuals_person ON pm_labour_actuals (slot_id, work_date, person_id) WHERE person_id IS NOT NULL;
CREATE INDEX pm_labour_actuals_person_day ON pm_labour_actuals (tenant_id, person_id, work_date);
CREATE TRIGGER pm_labour_actuals_touch BEFORE UPDATE ON pm_labour_actuals FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE FUNCTION pm_labour_actuals_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pm_labour_slots s JOIN pm_labour_blocks b ON b.id = s.block_id JOIN pm_jobs j ON j.id = b.job_id JOIN pm_units u ON u.id = j.unit_id JOIN pm_people p ON p.id = NEW.person_id
    WHERE s.id = NEW.slot_id AND p.site_id = u.site_id) THEN
    RAISE EXCEPTION 'that person does not work on this job''s site' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_labour_actuals_check BEFORE INSERT OR UPDATE OF person_id ON pm_labour_actuals FOR EACH ROW EXECUTE FUNCTION pm_labour_actuals_check();

-- ---------------------------------------------------------------------------
-- Gate access events
-- ---------------------------------------------------------------------------
CREATE TABLE pm_gate_uploads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  filename        text NOT NULL CHECK (length(filename) <= 200),
  file_hash       text NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  rows_total      integer NOT NULL DEFAULT 0,
  rows_created    integer NOT NULL DEFAULT 0,
  rows_duplicate  integer NOT NULL DEFAULT 0,
  rows_no_person  integer NOT NULL DEFAULT 0,
  rows_error      integer NOT NULL DEFAULT 0,
  warnings        jsonb NOT NULL DEFAULT '[]',
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE TABLE pm_gate_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  upload_id       uuid NOT NULL,
  badge           text NOT NULL CHECK (length(badge) BETWEEN 1 AND 30),
  person_id       uuid,
  match_status    text NOT NULL DEFAULT 'no_person' CHECK (match_status IN ('matched', 'no_person', 'ambiguous')),
  first_name      text NOT NULL DEFAULT '',
  last_name       text NOT NULL DEFAULT '',
  transit_date    date NOT NULL,
  transit_time    time NOT NULL,
  direction       text NOT NULL CHECK (direction IN ('entry', 'exit')),
  terminal        text NOT NULL DEFAULT '',
  UNIQUE (tenant_id, badge, transit_date, transit_time, direction),
  FOREIGN KEY (tenant_id, upload_id) REFERENCES pm_gate_uploads (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES pm_people (tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX pm_gate_events_badge_day ON pm_gate_events (tenant_id, badge, transit_date);

-- ---------------------------------------------------------------------------
-- Time-and-attendance imports (a cross-check; never billed until populated)
-- ---------------------------------------------------------------------------
CREATE TABLE pm_hours_imports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  person_id       uuid NOT NULL,
  work_date       date NOT NULL,
  nt              numeric(5, 2) NOT NULL DEFAULT 0,
  ot              numeric(5, 2) NOT NULL DEFAULT 0,
  dt              numeric(5, 2) NOT NULL DEFAULT 0,
  public_holiday  numeric(5, 2) NOT NULL DEFAULT 0,
  total           numeric(5, 2) NOT NULL DEFAULT 0,
  clock_in        text NOT NULL DEFAULT '',
  clock_out       text NOT NULL DEFAULT '',
  absence         text NOT NULL DEFAULT '',
  imported_at     timestamptz NOT NULL DEFAULT now(),
  imported_by     uuid NOT NULL,
  UNIQUE (tenant_id, person_id, work_date),
  FOREIGN KEY (tenant_id, person_id) REFERENCES pm_people (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, imported_by) REFERENCES users (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Equipment register
-- ---------------------------------------------------------------------------
CREATE TABLE pm_equipment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  code        text NOT NULL CHECK (length(btrim(code)) BETWEEN 1 AND 40),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind        text NOT NULL DEFAULT 'other' CHECK (kind IN ('scaffolding', 'vehicle', 'tool', 'machinery', 'safety', 'other')),
  status      text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'in_use', 'maintenance', 'retired')),
  site_id     uuid,
  notes       text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pm_labour_actuals', 'pm_gate_uploads', 'pm_gate_events', 'pm_hours_imports', 'pm_equipment'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO constructos_app', t);
  END LOOP;
END $$;
