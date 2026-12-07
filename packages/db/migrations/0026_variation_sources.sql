-- =============================================================================
-- 0026: variations raised from RFIs, site instructions and PM issues.
--
-- field_queries.variation_id (0016) and the new pm_risks.variation_id record the
-- variation an RFI, site instruction or issue became, so the variation register
-- shows where each claim came from and nothing with a cost impact is forgotten.
--
-- Enforced IN THE DATABASE:
--   * the variation is on the same project as its source;
--   * a source becomes at most one variation, and the link never changes once set;
--   * a variation comes from at most one source (across RFIs, SIs and issues);
--   * only issues (not risks, which have not happened) become variations;
--   * a closed RFI or SI can still be linked to its variation, but nothing else
--     about it can change.
-- =============================================================================

ALTER TABLE pm_risks
  ADD COLUMN variation_id uuid,
  ADD CONSTRAINT pm_risks_variation_fk FOREIGN KEY (tenant_id, variation_id) REFERENCES variations (tenant_id, id),
  ADD CONSTRAINT pm_risks_variation_issue CHECK (variation_id IS NULL OR kind = 'issue');
CREATE UNIQUE INDEX pm_risks_variation_uq ON pm_risks (variation_id) WHERE variation_id IS NOT NULL;
CREATE UNIQUE INDEX field_queries_variation_uq ON field_queries (variation_id) WHERE variation_id IS NOT NULL;

CREATE FUNCTION variation_source_check() RETURNS trigger
  LANGUAGE plpgsql
AS $$
DECLARE
  v record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.variation_id IS NOT DISTINCT FROM OLD.variation_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.variation_id IS NOT NULL THEN
    RAISE EXCEPTION 'this has already been raised as a variation; the link cannot change' USING ERRCODE = '42501';
  END IF;
  IF NEW.variation_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT project_id, ref INTO v FROM variations WHERE id = NEW.variation_id;
  IF NOT FOUND THEN
    RETURN NEW;  -- the foreign key reports it
  END IF;
  IF v.project_id <> NEW.project_id THEN
    RAISE EXCEPTION 'variation % is on another project', v.ref USING ERRCODE = '23514';
  END IF;
  IF (TG_TABLE_NAME = 'field_queries' AND EXISTS (SELECT 1 FROM pm_risks WHERE variation_id = NEW.variation_id))
     OR (TG_TABLE_NAME = 'pm_risks' AND EXISTS (SELECT 1 FROM field_queries WHERE variation_id = NEW.variation_id)) THEN
    RAISE EXCEPTION 'variation % already comes from another RFI, instruction or issue', v.ref USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER field_queries_variation BEFORE INSERT OR UPDATE OF variation_id ON field_queries
  FOR EACH ROW EXECUTE FUNCTION variation_source_check();
CREATE TRIGGER pm_risks_variation BEFORE INSERT OR UPDATE OF variation_id ON pm_risks
  FOR EACH ROW EXECUTE FUNCTION variation_source_check();

-- Closed RFIs and SIs stay frozen, except for linking the variation they became.
CREATE FUNCTION field_queries_freeze() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'closed' THEN
    IF TG_OP = 'UPDATE' AND OLD.variation_id IS NULL AND NEW.variation_id IS NOT NULL
       AND (to_jsonb(NEW) - 'variation_id' - 'updated_at') = (to_jsonb(OLD) - 'variation_id' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'field_queries is closed and cannot change' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER field_queries_freeze ON field_queries;
CREATE TRIGGER field_queries_freeze BEFORE UPDATE OR DELETE ON field_queries FOR EACH ROW EXECUTE FUNCTION field_queries_freeze();
