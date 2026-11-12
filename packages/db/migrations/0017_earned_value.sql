-- 0017: earned value. Tasks carry a cost code, a budget and a percent complete;
-- every progress measurement is kept so the S-curve can be redrawn for any date.

ALTER TABLE pm_tasks
  ADD COLUMN cost_code_id     uuid,
  ADD COLUMN budget           numeric(18, 2) NOT NULL DEFAULT 0 CHECK (budget >= 0),
  ADD COLUMN percent_complete smallint NOT NULL DEFAULT 0 CHECK (percent_complete BETWEEN 0 AND 100),
  ADD CONSTRAINT pm_tasks_cost_code_fk FOREIGN KEY (tenant_id, cost_code_id) REFERENCES cost_codes (tenant_id, id);
CREATE INDEX pm_tasks_cost_code ON pm_tasks (tenant_id, cost_code_id) WHERE cost_code_id IS NOT NULL;

-- Milestone, meeting and cost code on the task's own project; completion time
-- follows the status, and a finished task is 100% complete.
CREATE OR REPLACE FUNCTION pm_tasks_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.milestone_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pm_milestones m WHERE m.id = NEW.milestone_id AND m.project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'milestone belongs to another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.meeting_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pm_meetings m WHERE m.id = NEW.meeting_id AND m.project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'meeting belongs to another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.cost_code_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cost_codes c WHERE c.id = NEW.cost_code_id AND c.project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'cost code belongs to another project' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'done' AND (TG_OP = 'INSERT' OR OLD.status <> 'done') THEN
    NEW.completed_at := now();
  ELSIF NEW.status <> 'done' THEN
    NEW.completed_at := NULL;
  END IF;
  IF NEW.status = 'done' THEN
    NEW.percent_complete := 100;
  END IF;
  RETURN NEW;
END;
$$;

-- Progress measurements: append-only. A task's percent_complete is its latest.
CREATE TABLE pm_progress_updates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  task_id     uuid NOT NULL,
  as_of       date NOT NULL,
  percent     smallint NOT NULL CHECK (percent BETWEEN 0 AND 100),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES pm_tasks (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_progress_updates_task ON pm_progress_updates (tenant_id, task_id, as_of, created_at);

-- Measurements go forward in time: none dated before the task's latest one.
CREATE FUNCTION pm_progress_updates_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pm_progress_updates u WHERE u.task_id = NEW.task_id AND u.as_of > NEW.as_of) THEN
    RAISE EXCEPTION 'progress is already recorded after %', NEW.as_of USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_progress_updates_check BEFORE INSERT ON pm_progress_updates FOR EACH ROW EXECUTE FUNCTION pm_progress_updates_check();

ALTER TABLE pm_progress_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm_progress_updates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pm_progress_updates USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT ON pm_progress_updates TO constructos_ai;
GRANT SELECT, INSERT ON pm_progress_updates TO constructos_app;  -- append-only
