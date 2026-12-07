-- =============================================================================
-- 0025: time, plant and stores booked against PM tasks.
--
-- A timesheet line, a plant usage record and a stores issue or return can name
-- the task the work was for. The cost entry each one produces carries the same
-- task, so a task's actual cost is the sum of its cost entries and earned value
-- can be measured per task, not only per cost code.
--
-- Enforced IN THE DATABASE:
--   * the task is on the same project as the booking;
--   * a booking on a task with a cost code uses that cost code (filled in when
--     left blank, refused when different);
--   * a reversing cost entry stays on the task of the entry it reverses;
--   * a task's cost code cannot change once anything is booked to it;
--   * a task with bookings cannot be deleted (foreign keys).
-- =============================================================================

ALTER TABLE time_entries
  ADD COLUMN task_id uuid,
  ADD CONSTRAINT time_entries_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES pm_tasks (tenant_id, id);
CREATE INDEX time_entries_task_idx ON time_entries (tenant_id, task_id) WHERE task_id IS NOT NULL;

ALTER TABLE plant_usage
  ADD COLUMN task_id uuid,
  ADD CONSTRAINT plant_usage_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES pm_tasks (tenant_id, id);
CREATE INDEX plant_usage_task_idx ON plant_usage (tenant_id, task_id) WHERE task_id IS NOT NULL;

ALTER TABLE stock_movements
  ADD COLUMN task_id uuid,
  ADD CONSTRAINT stock_movements_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES pm_tasks (tenant_id, id),
  ADD CONSTRAINT stock_movements_task_on_project CHECK (task_id IS NULL OR kind IN ('issue', 'return'));
CREATE INDEX stock_movements_task_idx ON stock_movements (tenant_id, task_id) WHERE task_id IS NOT NULL;

ALTER TABLE cost_entries
  ADD COLUMN task_id uuid,
  ADD CONSTRAINT cost_entries_task_fk FOREIGN KEY (tenant_id, task_id) REFERENCES pm_tasks (tenant_id, id);
CREATE INDEX cost_entries_task_idx ON cost_entries (tenant_id, task_id) WHERE task_id IS NOT NULL;

-- One check for all four tables: each has project_id, cost_code_id and task_id.
CREATE FUNCTION booking_task_check() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  t record;
BEGIN
  -- Nested: NEW.reverses_id only exists on cost_entries.
  IF TG_TABLE_NAME = 'cost_entries' THEN
    IF NEW.task_id IS NULL AND NEW.reverses_id IS NOT NULL THEN
      SELECT task_id INTO NEW.task_id FROM cost_entries WHERE id = NEW.reverses_id;
    END IF;
  END IF;
  IF NEW.task_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT project_id, cost_code_id, task_no INTO t FROM pm_tasks WHERE id = NEW.task_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- the foreign key reports it
  END IF;
  IF NEW.project_id IS DISTINCT FROM t.project_id THEN
    RAISE EXCEPTION 'task PT-% belongs to another project', lpad(t.task_no::text, 4, '0') USING ERRCODE = '23514';
  END IF;
  IF t.cost_code_id IS NOT NULL THEN
    IF NEW.cost_code_id IS NULL THEN
      NEW.cost_code_id := t.cost_code_id;
    ELSIF NEW.cost_code_id <> t.cost_code_id THEN
      RAISE EXCEPTION 'task PT-% is on another cost code; book it to the task''s cost code', lpad(t.task_no::text, 4, '0') USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER time_entries_task BEFORE INSERT OR UPDATE OF task_id, cost_code_id, project_id ON time_entries
  FOR EACH ROW EXECUTE FUNCTION booking_task_check();
CREATE TRIGGER plant_usage_task BEFORE INSERT OR UPDATE OF task_id, cost_code_id, project_id ON plant_usage
  FOR EACH ROW EXECUTE FUNCTION booking_task_check();
CREATE TRIGGER stock_movements_task BEFORE INSERT OR UPDATE OF task_id, cost_code_id, project_id ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION booking_task_check();
CREATE TRIGGER cost_entries_task BEFORE INSERT OR UPDATE OF task_id, cost_code_id, project_id ON cost_entries
  FOR EACH ROW EXECUTE FUNCTION booking_task_check();

-- Moving a task to another cost code would split its bookings across two codes.
CREATE FUNCTION pm_tasks_cost_code_locked() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.cost_code_id IS DISTINCT FROM OLD.cost_code_id AND (
       EXISTS (SELECT 1 FROM time_entries WHERE task_id = OLD.id)
    OR EXISTS (SELECT 1 FROM plant_usage WHERE task_id = OLD.id)
    OR EXISTS (SELECT 1 FROM stock_movements WHERE task_id = OLD.id)
    OR EXISTS (SELECT 1 FROM cost_entries WHERE task_id = OLD.id)) THEN
    RAISE EXCEPTION 'time, plant or stores are already booked to PT-% on its cost code; it cannot move to another', lpad(OLD.task_no::text, 4, '0') USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_tasks_cost_code_locked BEFORE UPDATE OF cost_code_id ON pm_tasks
  FOR EACH ROW EXECUTE FUNCTION pm_tasks_cost_code_locked();
