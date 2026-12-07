-- =============================================================================
-- 0021: Planning: people and crews, activities (one per scope item per phase),
-- service agreement (SA/SNA), progress and hindrances, and the client's work
-- pack with its findings (see docs/pm-work-management.md).
--
-- Enforced IN THE DATABASE (not only the API):
--   * a person is in one crew at a time; a crew's lead and unit are on its site;
--   * SA/SNA and progress are append-only histories (the latest row counts);
--   * an agreement cannot go back to "not agreed" once progress is recorded;
--   * progress is 0–100 %, hours never negative; plans run forwards in time;
--   * an answered finding stays answered.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- People (workers on site; separate from system users) and crews
-- ---------------------------------------------------------------------------
CREATE TABLE pm_people (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  site_id       uuid NOT NULL,
  employee_no   text NOT NULL DEFAULT '' CHECK (length(employee_no) <= 50),
  first_name    text NOT NULL CHECK (length(btrim(first_name)) BETWEEN 1 AND 100),
  last_name     text NOT NULL CHECK (length(btrim(last_name)) BETWEEN 1 AND 100),
  national_id   text CHECK (length(national_id) BETWEEN 1 AND 30),
  badge_no      text CHECK (length(badge_no) BETWEEN 1 AND 30),   -- the gate access key
  trade         text NOT NULL DEFAULT '' CHECK (length(trade) <= 80),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id)
);
CREATE UNIQUE INDEX pm_people_national_id ON pm_people (tenant_id, site_id, national_id) WHERE national_id IS NOT NULL;
CREATE INDEX pm_people_badge ON pm_people (tenant_id, badge_no) WHERE badge_no IS NOT NULL;
CREATE TRIGGER pm_people_touch BEFORE UPDATE ON pm_people FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE pm_crews (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  site_id         uuid NOT NULL,
  unit_id         uuid,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  lead_person_id  uuid,
  work_type       text NOT NULL DEFAULT 'maintenance' CHECK (work_type IN ('maintenance', 'shutdown', 'project')),
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, site_id, name),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id),
  FOREIGN KEY (tenant_id, unit_id) REFERENCES pm_units (tenant_id, id),
  FOREIGN KEY (tenant_id, lead_person_id) REFERENCES pm_people (tenant_id, id)
);
CREATE UNIQUE INDEX pm_crews_one_lead ON pm_crews (tenant_id, lead_person_id) WHERE lead_person_id IS NOT NULL AND is_active;

CREATE TABLE pm_crew_members (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  crew_id     uuid NOT NULL,
  person_id   uuid NOT NULL,
  role        text NOT NULL DEFAULT 'member' CHECK (length(role) BETWEEN 1 AND 40),
  PRIMARY KEY (tenant_id, person_id),                          -- one crew per person
  FOREIGN KEY (tenant_id, crew_id) REFERENCES pm_crews (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, person_id) REFERENCES pm_people (tenant_id, id) ON DELETE CASCADE
);

CREATE FUNCTION pm_crews_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.unit_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pm_units u WHERE u.id = NEW.unit_id AND u.site_id = NEW.site_id) THEN
    RAISE EXCEPTION 'the crew''s unit is on another site' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.lead_person_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pm_people p WHERE p.id = NEW.lead_person_id AND p.site_id = NEW.site_id) THEN
    RAISE EXCEPTION 'the crew lead works on another site' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_crews_check BEFORE INSERT OR UPDATE ON pm_crews FOR EACH ROW EXECUTE FUNCTION pm_crews_check();

CREATE FUNCTION pm_crew_members_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm_crews c JOIN pm_people p ON p.id = NEW.person_id WHERE c.id = NEW.crew_id AND c.site_id = p.site_id) THEN
    RAISE EXCEPTION 'a crew member must work on the crew''s site' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_crew_members_check BEFORE INSERT OR UPDATE ON pm_crew_members FOR EACH ROW EXECUTE FUNCTION pm_crew_members_check();

-- ---------------------------------------------------------------------------
-- Activities: a job's phases (groups) and one card per scope item per phase
-- ---------------------------------------------------------------------------
CREATE TABLE pm_activity_groups (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  job_id            uuid NOT NULL,
  phase             text NOT NULL CHECK (phase IN ('erect', 'dismantle', 'remove', 'replace', 'blast', 'paint', 'modification')),
  sequence          smallint NOT NULL CHECK (sequence BETWEEN 1 AND 9),
  window_start      date,                 -- the client's date window for this phase (from the work pack)
  window_end        date,
  window_pack_date  date,
  UNIQUE (tenant_id, id),
  UNIQUE (job_id, phase),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE pm_activities (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  group_id          uuid NOT NULL,
  job_id            uuid NOT NULL,
  scope_item_type   text NOT NULL CHECK (scope_item_type IN ('scaffold', 'insulation_item', 'coating_item', 'labour_block', 'manual')),
  scope_item_id     uuid,
  label             text NOT NULL DEFAULT '' CHECK (length(label) <= 300),
  quantity          text NOT NULL DEFAULT '' CHECK (length(quantity) <= 60),
  budget_hours      numeric(12, 2) NOT NULL DEFAULT 0 CHECK (budget_hours >= 0),
  planned_start     date,
  planned_end       date,
  outside_window    boolean NOT NULL DEFAULT false,
  plan_status       text NOT NULL DEFAULT '' CHECK (plan_status IN ('', 'planned', 'active', 'hold', 'done', 'cancelled')),
  planned_hours     numeric(10, 2) CHECK (planned_hours >= 0),
  permit_required   boolean NOT NULL DEFAULT false,
  plan_note         text NOT NULL DEFAULT '' CHECK (length(plan_note) <= 200),
  crew_id           uuid,
  plan_order        integer NOT NULL DEFAULT 0,
  client_po_id      uuid,
  is_active         boolean NOT NULL DEFAULT true,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end >= planned_start),
  FOREIGN KEY (tenant_id, group_id) REFERENCES pm_activity_groups (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, crew_id) REFERENCES pm_crews (tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, client_po_id) REFERENCES pm_client_pos (tenant_id, id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX pm_activities_item ON pm_activities (group_id, scope_item_type, scope_item_id) WHERE scope_item_id IS NOT NULL;
CREATE INDEX pm_activities_plan ON pm_activities (tenant_id, planned_start) WHERE is_active;
CREATE INDEX pm_activities_job ON pm_activities (tenant_id, job_id);
CREATE TRIGGER pm_activities_touch BEFORE UPDATE ON pm_activities FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- SA / SNA per phase: append-only; the latest by (on_date, created_at) stands.
CREATE TABLE pm_service_agreements (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  group_id    uuid NOT NULL,
  status      text NOT NULL CHECK (status IN ('sa', 'sna')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  on_date     date NOT NULL DEFAULT current_date,
  source      text NOT NULL DEFAULT 'reported' CHECK (source IN ('reported', 'system', 'pack')),
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, group_id) REFERENCES pm_activity_groups (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_service_agreements_group ON pm_service_agreements (tenant_id, group_id, on_date, created_at);

-- Progress per activity: append-only snapshots; hours are those spent since the last one.
CREATE TABLE pm_progress (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  activity_id  uuid NOT NULL,
  percent      smallint NOT NULL CHECK (percent BETWEEN 0 AND 100),
  hours        numeric(8, 1) NOT NULL DEFAULT 0 CHECK (hours >= 0),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  on_date      date NOT NULL DEFAULT current_date,
  source       text NOT NULL DEFAULT 'reported' CHECK (source IN ('reported', 'system')),
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, activity_id) REFERENCES pm_activities (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_progress_activity ON pm_progress (tenant_id, activity_id, on_date, created_at);

-- No going back to "not agreed" once any work on the phase has started.
CREATE FUNCTION pm_service_agreements_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'sna' AND EXISTS (SELECT 1 FROM pm_progress p JOIN pm_activities a ON a.id = p.activity_id WHERE a.group_id = NEW.group_id AND p.percent > 0) THEN
    RAISE EXCEPTION 'work on this phase has started: it cannot be set back to not agreed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_service_agreements_check BEFORE INSERT ON pm_service_agreements FOR EACH ROW EXECUTE FUNCTION pm_service_agreements_check();

CREATE TABLE pm_hindrances (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  activity_id  uuid NOT NULL,
  start_date   date NOT NULL,
  end_date     date NOT NULL,
  start_time   time,
  end_time     time,
  reason       text NOT NULL CHECK (length(reason) BETWEEN 1 AND 20),
  note         text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  is_active    boolean NOT NULL DEFAULT true,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  FOREIGN KEY (tenant_id, activity_id) REFERENCES pm_activities (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_hindrances_activity ON pm_hindrances (tenant_id, activity_id);

-- ---------------------------------------------------------------------------
-- Work packs: the client's planning feed, compared pack to pack
-- ---------------------------------------------------------------------------
CREATE TABLE pm_pack_uploads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  site_id         uuid NOT NULL,
  filename        text NOT NULL CHECK (length(filename) <= 200),
  file_hash       text NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  pack_date       date NOT NULL,
  t0_monday       date NOT NULL,
  status          text NOT NULL DEFAULT 'analysed' CHECK (status IN ('analysed', 'committed')),
  rows_total      integer NOT NULL DEFAULT 0,
  rows_plannable  integer NOT NULL DEFAULT 0,
  warnings        jsonb NOT NULL DEFAULT '[]',
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  committed_at    timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_pack_uploads_site ON pm_pack_uploads (tenant_id, site_id, pack_date DESC);

CREATE TABLE pm_pack_rows (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  upload_id           uuid NOT NULL,
  diff_key            text NOT NULL CHECK (length(diff_key) <= 200),
  work_order          text NOT NULL,
  operation           text NOT NULL DEFAULT '',
  control_key         text NOT NULL DEFAULT '',
  work_centre         text NOT NULL DEFAULT '',
  functional_location text NOT NULL DEFAULT '',
  earliest_start      date,
  earliest_end        date,
  short_text          text NOT NULL DEFAULT '',
  priority            text NOT NULL DEFAULT '',
  pr_number           text NOT NULL DEFAULT '',
  po_number           text NOT NULL DEFAULT '',
  status              text[] NOT NULL DEFAULT '{}',
  raw                 jsonb NOT NULL DEFAULT '{}',
  plannable           boolean NOT NULL DEFAULT true,
  bucket              text NOT NULL DEFAULT 'none',
  diff_kind           text NOT NULL DEFAULT 'new' CHECK (diff_kind IN ('new', 'changed', 'unchanged', 'reopened', 'ambiguous')),
  changes             text[] NOT NULL DEFAULT '{}',
  job_id              uuid,
  match               text NOT NULL DEFAULT 'none' CHECK (match IN ('none', 'linked', 'suggested', 'ambiguous', 'manual', 'no_job_ok')),
  discipline          text CHECK (discipline IN ('scaffolding', 'insulation', 'coatings')),
  phase               text,
  phase_status        text NOT NULL DEFAULT 'no_word',
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, upload_id) REFERENCES pm_pack_uploads (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX pm_pack_rows_upload ON pm_pack_rows (tenant_id, upload_id, diff_kind);

-- The open set: every line of work seen, tracked across packs by (site, key).
CREATE TABLE pm_pack_lines (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  site_id                  uuid NOT NULL,
  diff_key                 text NOT NULL,
  state                    text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'deleted', 'retired')),
  work_order               text NOT NULL,
  operation                text NOT NULL DEFAULT '',
  earliest_start           date,
  earliest_end             date,
  priority                 text NOT NULL DEFAULT '',
  functional_location      text NOT NULL DEFAULT '',
  short_text               text NOT NULL DEFAULT '',
  status                   text[] NOT NULL DEFAULT '{}',
  bucket                   text NOT NULL DEFAULT 'none',
  job_id                   uuid,
  phase                    text,
  first_seen               date NOT NULL,
  last_seen                date NOT NULL,
  -- The planner's own answers: never overwritten by the next pack.
  job_pick                 uuid,
  job_pick_none            boolean NOT NULL DEFAULT false,
  discipline_pick          text CHECK (discipline_pick IN ('scaffolding', 'insulation', 'coatings')),
  phase_pick               text,
  po_pick                  text NOT NULL DEFAULT '',
  decision                 text NOT NULL DEFAULT 'undecided' CHECK (decision IN ('undecided', 'sa', 'sna')),
  decided_by               uuid,
  decided_at               timestamptz,
  plan_hours               numeric(10, 2) CHECK (plan_hours >= 0),
  plan_quantity            numeric(14, 3) CHECK (plan_quantity >= 0),
  completion_validated_at  timestamptz,
  completion_validated_by  uuid,
  completion_note          text NOT NULL DEFAULT '' CHECK (length(completion_note) <= 500),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, site_id, diff_key),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id),
  FOREIGN KEY (tenant_id, job_id) REFERENCES pm_jobs (tenant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (tenant_id, job_pick) REFERENCES pm_jobs (tenant_id, id) ON DELETE SET NULL
);

CREATE TABLE pm_pack_findings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  line_id       uuid NOT NULL,
  code          text NOT NULL CHECK (length(code) <= 60),
  severity      text NOT NULL CHECK (severity IN ('block', 'review', 'info')),
  lifetime      text NOT NULL CHECK (lifetime IN ('event', 'condition')),
  state         text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'rejected', 'resolved', 'stale')),
  dedup_key     text NOT NULL CHECK (length(dedup_key) <= 300),
  summary       text NOT NULL DEFAULT '',
  first_raised  date NOT NULL,
  last_seen     date NOT NULL,
  answered_by   uuid,
  answered_at   timestamptz,
  answer_note   text NOT NULL DEFAULT '' CHECK (length(answer_note) <= 500),
  UNIQUE (tenant_id, dedup_key),
  FOREIGN KEY (tenant_id, line_id) REFERENCES pm_pack_lines (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX pm_pack_findings_line ON pm_pack_findings (tenant_id, line_id, state);

CREATE FUNCTION pm_pack_findings_answered() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state IN ('accepted', 'rejected') AND NEW.state <> OLD.state THEN
    RAISE EXCEPTION 'an answered finding stays answered' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_pack_findings_answered BEFORE UPDATE ON pm_pack_findings FOR EACH ROW EXECUTE FUNCTION pm_pack_findings_answered();

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pm_people', 'pm_crews', 'pm_crew_members', 'pm_activity_groups', 'pm_activities', 'pm_service_agreements', 'pm_progress', 'pm_hindrances', 'pm_pack_uploads', 'pm_pack_rows', 'pm_pack_lines', 'pm_pack_findings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON pm_people, pm_crews, pm_crew_members, pm_activity_groups, pm_activities, pm_hindrances, pm_pack_uploads, pm_pack_rows, pm_pack_lines, pm_pack_findings TO constructos_app;
GRANT SELECT, INSERT ON pm_service_agreements, pm_progress TO constructos_app;  -- append-only
