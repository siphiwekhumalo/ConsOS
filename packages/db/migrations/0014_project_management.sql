-- =============================================================================
-- 0014 — Project management (replaces the Commercial Intake module's front
-- page; estimates and baselines stay as one of its pages).
--
-- Tasks on a Kanban board (backlog → to do → in progress → review → done),
-- grouped under project milestones, with checklists, dependencies, comments
-- and assignees; a risk and issue register scored likelihood × impact; and
-- meetings whose action items are tasks.
--
-- Enforced IN THE DATABASE (not only the API):
--   * a task's milestone and meeting belong to the task's own project;
--   * completed_at is stamped when a task reaches done and cleared if reopened;
--   * a task cannot depend on itself; dates run forwards;
--   * comments are append-only;
--   * a risk's score is always likelihood × impact.
-- =============================================================================

ALTER TABLE doc_counters DROP CONSTRAINT doc_counters_kind_check;
ALTER TABLE doc_counters ADD CONSTRAINT doc_counters_kind_check CHECK (kind IN (
  'journal', 'customer_invoice', 'payment_in', 'payment_out', 'purchase_order', 'rfq', 'goods_receipt',
  'work_order', 'incident', 'ncr', 'inspection', 'employee', 'opportunity', 'stock_doc', 'pm_task', 'pm_risk'
));

CREATE TYPE pm_task_status AS ENUM ('backlog', 'todo', 'in_progress', 'review', 'done');
CREATE TYPE pm_priority AS ENUM ('low', 'medium', 'high', 'urgent');

CREATE TABLE pm_milestones (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  project_id    uuid NOT NULL,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description   text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  due_on        date NOT NULL,
  completed_on  date,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_milestones_project ON pm_milestones (tenant_id, project_id, due_on);
CREATE TRIGGER pm_milestones_touch BEFORE UPDATE ON pm_milestones FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE pm_meetings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  project_id  uuid NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  held_on     date NOT NULL,
  kind        text NOT NULL DEFAULT 'progress' CHECK (kind IN ('progress', 'site', 'client', 'design', 'safety', 'other')),
  attendees   text NOT NULL DEFAULT '' CHECK (length(attendees) <= 2000),
  notes       text NOT NULL DEFAULT '' CHECK (length(notes) <= 20000),
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_meetings_project ON pm_meetings (tenant_id, project_id, held_on DESC);
CREATE TRIGGER pm_meetings_touch BEFORE UPDATE ON pm_meetings FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE pm_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  task_no         integer NOT NULL,
  project_id      uuid NOT NULL,
  milestone_id    uuid REFERENCES pm_milestones (id) ON DELETE SET NULL,
  meeting_id      uuid REFERENCES pm_meetings (id) ON DELETE SET NULL,
  title           text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description     text NOT NULL DEFAULT '' CHECK (length(description) <= 10000),
  status          pm_task_status NOT NULL DEFAULT 'todo',
  priority        pm_priority NOT NULL DEFAULT 'medium',
  assignee_id     uuid,
  start_on        date,
  due_on          date,
  estimate_hours  numeric(8, 2) CHECK (estimate_hours >= 0),
  labels          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(labels) <= 10),
  checklist       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(checklist) = 'array'),
  depends_on      uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(depends_on) <= 20 AND NOT (id = ANY (depends_on))),
  position        double precision NOT NULL DEFAULT 0,
  completed_at    timestamptz,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_no),
  UNIQUE (tenant_id, id),
  CHECK (due_on IS NULL OR start_on IS NULL OR due_on >= start_on),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_tasks_board ON pm_tasks (tenant_id, status, position);
CREATE INDEX pm_tasks_project ON pm_tasks (tenant_id, project_id);
CREATE INDEX pm_tasks_assignee ON pm_tasks (tenant_id, assignee_id) WHERE status <> 'done';
CREATE TRIGGER pm_tasks_touch BEFORE UPDATE ON pm_tasks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Milestone and meeting on the task's own project; completion time follows the status.
CREATE FUNCTION pm_tasks_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.milestone_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pm_milestones m WHERE m.id = NEW.milestone_id AND m.project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'milestone belongs to another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.meeting_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pm_meetings m WHERE m.id = NEW.meeting_id AND m.project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'meeting belongs to another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'done' AND (TG_OP = 'INSERT' OR OLD.status <> 'done') THEN
    NEW.completed_at := now();
  ELSIF NEW.status <> 'done' THEN
    NEW.completed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_tasks_check BEFORE INSERT OR UPDATE ON pm_tasks FOR EACH ROW EXECUTE FUNCTION pm_tasks_check();

CREATE TABLE pm_task_comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  task_id     uuid NOT NULL REFERENCES pm_tasks (id) ON DELETE CASCADE,
  author_id   uuid NOT NULL,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, author_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_task_comments_task ON pm_task_comments (task_id, created_at);

CREATE TABLE pm_risks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  risk_no      integer NOT NULL,
  project_id   uuid NOT NULL,
  kind         text NOT NULL DEFAULT 'risk' CHECK (kind IN ('risk', 'issue')),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  category     text NOT NULL DEFAULT 'other' CHECK (category IN ('safety', 'commercial', 'programme', 'technical', 'client', 'supply_chain', 'environmental', 'other')),
  likelihood   smallint NOT NULL CHECK (likelihood BETWEEN 1 AND 5),
  impact       smallint NOT NULL CHECK (impact BETWEEN 1 AND 5),
  score        smallint GENERATED ALWAYS AS (likelihood * impact) STORED,
  owner_id     uuid,
  mitigation   text NOT NULL DEFAULT '' CHECK (length(mitigation) <= 4000),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'mitigating', 'closed')),
  review_on    date,
  closed_on    date,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, risk_no),
  CHECK ((status = 'closed') = (closed_on IS NOT NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_risks_project ON pm_risks (tenant_id, project_id, status);
CREATE TRIGGER pm_risks_touch BEFORE UPDATE ON pm_risks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security + least privilege
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pm_milestones', 'pm_meetings', 'pm_tasks', 'pm_task_comments', 'pm_risks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON pm_milestones, pm_meetings, pm_tasks, pm_risks TO constructos_app;
GRANT SELECT, INSERT                 ON pm_task_comments TO constructos_app;  -- append-only
