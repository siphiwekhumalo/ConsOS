-- =============================================================================
-- 0018: Configurable roles (the storage behind apps/api-core/src/auth/permissions.ts).
--
-- A user's permissions come from their built-in role, unless:
--   * the organisation changed that built-in role's permissions: a row here
--     with is_system = true and key = the role name; or
--   * the user has a custom role: users.custom_role_id points at a row here
--     with is_system = false.
-- No rows = everyone has the defaults in permissions.ts, exactly as before.
-- Owner and client permissions are fixed in code and never read from here.
-- =============================================================================

CREATE TABLE roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  key          text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description  text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  is_system    boolean NOT NULL DEFAULT false,
  permissions  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(permissions) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key),
  -- Only the configurable built-in roles can be overridden; owner and client are fixed.
  CHECK (NOT is_system OR key IN ('admin', 'project_manager', 'finance', 'site_foreman', 'viewer'))
);
CREATE TRIGGER roles_touch BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

ALTER TABLE users
  ADD COLUMN custom_role_id uuid,
  ADD CONSTRAINT users_custom_role_fk FOREIGN KEY (tenant_id, custom_role_id) REFERENCES roles (tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON roles USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON roles TO constructos_app;
GRANT SELECT ON roles TO constructos_ai;
