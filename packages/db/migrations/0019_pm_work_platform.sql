-- =============================================================================
-- 0019: Work management platform (see docs/pm-work-management.md).
--
-- The foundation for scoping, pricing, planning, execution and invoicing of
-- client work:
--   * sites (per client) and units, each unit carrying a complexity class;
--   * site scope: which sites a person works on;
--   * accountability: per-unit roles (supervisor, requestor, planner,
--     budget owner), per-site two-tier approval limits, dated stand-ins;
--   * sign-off PINs for approvers;
--   * rate catalogues: the unit rates the pricing engine reads;
--   * per-organisation work settings (factors and rules, JSON over defaults).
--
-- Enforced IN THE DATABASE (not only the API):
--   * a unit's site, a unit role's unit, and so on all belong to the tenant;
--   * tier 2 approval limit above tier 1, by two different people;
--   * a stand-in never covers for themselves, and the dates run forwards;
--   * a rate catalogue is frozen once active: its rates never change, only a
--     new catalogue replaces it; and only one catalogue per client is active
--     at a time.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Sites and units
-- ---------------------------------------------------------------------------
CREATE TABLE pm_sites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  customer_id  uuid NOT NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  code         text CHECK (length(code) <= 20),
  latitude     numeric(10, 7) CHECK (latitude BETWEEN -90 AND 90),
  longitude    numeric(10, 7) CHECK (longitude BETWEEN -180 AND 180),
  -- Where worked hours usually come from: typed, gate access events, or an import.
  time_system  text NOT NULL DEFAULT 'manual' CHECK (time_system IN ('manual', 'gate', 'import')),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, customer_id, name),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);
CREATE TRIGGER pm_sites_touch BEFORE UPDATE ON pm_sites FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE pm_units (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  site_id          uuid NOT NULL,
  number           text NOT NULL CHECK (length(btrim(number)) BETWEEN 1 AND 60),
  name             text NOT NULL DEFAULT '' CHECK (length(name) <= 160),
  group_label      text NOT NULL DEFAULT '' CHECK (length(group_label) <= 60),
  planner_group    text NOT NULL DEFAULT '' CHECK (length(planner_group) <= 60),
  -- A code from the organisation's complexity classes (settings); blank = none.
  complexity_class text NOT NULL DEFAULT '' CHECK (length(complexity_class) <= 10),
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, site_id, number),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id)
);
CREATE TRIGGER pm_units_touch BEFORE UPDATE ON pm_units FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Site scope and accountability
-- ---------------------------------------------------------------------------
CREATE TABLE pm_user_sites (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL,
  site_id     uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, site_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE pm_unit_roles (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL,
  unit_id     uuid NOT NULL,
  role        text NOT NULL CHECK (role IN ('supervisor', 'requestor', 'planner', 'budget_owner')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, unit_id, role),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES pm_units (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX pm_unit_roles_unit ON pm_unit_roles (tenant_id, unit_id, role);

-- Two tiers, in Rand excl. VAT: below tier 1 needs nobody; from tier 1 the
-- tier-1 approver signs; from tier 2 both sign.
CREATE TABLE pm_site_approval_limits (
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  site_id       uuid NOT NULL,
  tier1_user_id uuid NOT NULL,
  tier1_limit   numeric(14, 2) NOT NULL CHECK (tier1_limit >= 0),
  tier2_user_id uuid NOT NULL,
  tier2_limit   numeric(14, 2) NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, site_id),
  CHECK (tier2_limit > tier1_limit),
  CHECK (tier1_user_id <> tier2_user_id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES pm_sites (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, tier1_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, tier2_user_id) REFERENCES users (tenant_id, id)
);
CREATE TRIGGER pm_site_approval_limits_touch BEFORE UPDATE ON pm_site_approval_limits FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE pm_approval_delegations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  from_user_id  uuid NOT NULL,
  to_user_id    uuid NOT NULL,
  starts_on     date NOT NULL,
  ends_on       date NOT NULL,
  reason        text NOT NULL DEFAULT 'absence' CHECK (reason IN ('absence', 'conflict', 'other')),
  note          text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user_id <> to_user_id),
  CHECK (ends_on >= starts_on),
  FOREIGN KEY (tenant_id, from_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, to_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX pm_approval_delegations_from ON pm_approval_delegations (tenant_id, from_user_id, starts_on);

-- Sign-off PINs: salted SHA-256, set only by an administrator.
CREATE TABLE pm_signing_pins (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL,
  salt        text NOT NULL CHECK (length(salt) BETWEEN 16 AND 64),
  pin_hash    text NOT NULL CHECK (pin_hash ~ '^[0-9a-f]{64}$'),
  set_by      uuid NOT NULL,
  set_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, set_by) REFERENCES users (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Rate catalogues
-- ---------------------------------------------------------------------------
CREATE TABLE pm_rate_catalogues (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  customer_id     uuid,                 -- NULL = our standard rates, any client
  effective_from  date NOT NULL,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE UNIQUE INDEX pm_rate_catalogues_one_active ON pm_rate_catalogues (tenant_id, coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status = 'active';
CREATE TRIGGER pm_rate_catalogues_touch BEFORE UPDATE ON pm_rate_catalogues FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE pm_rate_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  catalogue_id  uuid NOT NULL,
  code          text NOT NULL DEFAULT '' CHECK (length(code) <= 40),   -- the client's activity / service number
  -- What the pricing rules ask for: rate key + category (scaffold type, height
  -- band "10,20", priority "1", "true", a unit number, or blank) + work type
  -- (blank = any). The most specific match wins.
  rate_key      text NOT NULL CHECK (rate_key ~ '^[a-z0-9_.:-]{1,80}$'),
  category      text NOT NULL DEFAULT '' CHECK (length(category) <= 60),
  work_type     text NOT NULL DEFAULT '' CHECK (work_type IN ('', 'maintenance', 'shutdown', 'project')),
  discipline    text NOT NULL CHECK (discipline IN ('scaffolding', 'labour', 'insulation', 'coatings', 'general')),
  description   text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  unit          text NOT NULL CHECK (length(unit) BETWEEN 1 AND 20),
  -- A price per unit, or for factor rates (surcharges) a fraction, e.g. 0.15.
  unit_price    numeric(14, 4) NOT NULL CHECK (unit_price >= 0),
  is_factor     boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, id),
  UNIQUE (catalogue_id, rate_key, category, work_type),
  FOREIGN KEY (tenant_id, catalogue_id) REFERENCES pm_rate_catalogues (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX pm_rate_items_code ON pm_rate_items (tenant_id, catalogue_id, code);

-- Active and retired catalogues are frozen: priced work points at their rates.
CREATE FUNCTION pm_rate_items_frozen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cat uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.catalogue_id ELSE NEW.catalogue_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM pm_rate_catalogues c WHERE c.id = cat AND c.status <> 'draft') THEN
    RAISE EXCEPTION 'this rate catalogue is in use: copy it to a new draft to change rates' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.catalogue_id <> NEW.catalogue_id THEN
    RAISE EXCEPTION 'a rate cannot move between catalogues' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER pm_rate_items_frozen BEFORE INSERT OR UPDATE OR DELETE ON pm_rate_items FOR EACH ROW EXECUTE FUNCTION pm_rate_items_frozen();

-- Catalogue status only moves forward: draft → active → retired. Once active,
-- its client and date are fixed too.
CREATE FUNCTION pm_rate_catalogues_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'only a draft rate catalogue can be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.effective_from <> OLD.effective_from) THEN
    RAISE EXCEPTION 'an active rate catalogue cannot change client or date' USING ERRCODE = 'check_violation';
  END IF;
  IF (OLD.status = 'active' AND NEW.status = 'draft') OR (OLD.status = 'retired' AND NEW.status <> 'retired') THEN
    RAISE EXCEPTION 'rate catalogue status cannot go from % back to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'active' AND OLD.status = 'draft' AND NOT EXISTS (SELECT 1 FROM pm_rate_items i WHERE i.catalogue_id = NEW.id) THEN
    RAISE EXCEPTION 'a rate catalogue needs rates before it goes live' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pm_rate_catalogues_check BEFORE UPDATE OR DELETE ON pm_rate_catalogues FOR EACH ROW EXECUTE FUNCTION pm_rate_catalogues_check();

-- ---------------------------------------------------------------------------
-- Work settings: factors and rules, layered over the defaults in code.
-- ---------------------------------------------------------------------------
CREATE TABLE pm_work_settings (
  tenant_id   uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE RESTRICT,
  settings    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(settings) = 'object'),
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER pm_work_settings_touch BEFORE UPDATE ON pm_work_settings FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pm_sites', 'pm_units', 'pm_user_sites', 'pm_unit_roles', 'pm_site_approval_limits', 'pm_approval_delegations', 'pm_signing_pins', 'pm_rate_catalogues', 'pm_rate_items', 'pm_work_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO constructos_app', t);
    IF t <> 'pm_signing_pins' THEN
      EXECUTE format('GRANT SELECT ON %I TO constructos_ai', t);
    END IF;
  END LOOP;
END $$;
