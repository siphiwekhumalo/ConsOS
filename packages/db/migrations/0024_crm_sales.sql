-- =============================================================================
-- 0024: CRM sales features (in the style of a sales cloud), on top of 0012.
--
--   * leads: people and companies not yet qualified, with status, rating,
--     assignment rules and one-step conversion to account + contact + opportunity;
--   * campaigns and campaign members (leads or contacts), and the campaign an
--     opportunity came from (campaign influence and ROI);
--   * account hierarchy (parent account) and account type;
--   * opportunity contact roles, forecast category, next step, source lead;
--   * opportunity stage history (written by a trigger, so it is complete);
--   * monthly sales quotas per person (forecast attainment);
--   * saved list views (personal or shared).
--
-- Enforced IN THE DATABASE:
--   * lead status machine: converted is final and needs the conversion links;
--     unqualified needs a reason;
--   * an account cannot be its own ancestor;
--   * a campaign member is exactly one of a lead or a contact;
--   * quotas are per calendar month.
-- =============================================================================

ALTER TABLE doc_counters DROP CONSTRAINT doc_counters_kind_check;
ALTER TABLE doc_counters ADD CONSTRAINT doc_counters_kind_check CHECK (kind IN (
  'journal', 'customer_invoice', 'payment_in', 'payment_out', 'purchase_order', 'rfq', 'goods_receipt',
  'work_order', 'incident', 'ncr', 'inspection', 'employee', 'opportunity', 'stock_doc', 'pm_task', 'pm_risk',
  'field_rfi', 'field_si', 'pm_job', 'pm_transmittal', 'lead'
));

-- ---------------------------------------------------------------------------
-- Accounts: hierarchy and type
-- ---------------------------------------------------------------------------
ALTER TABLE customers
  ADD COLUMN parent_id    uuid,
  ADD COLUMN account_type text NOT NULL DEFAULT 'customer' CHECK (account_type IN ('prospect', 'customer', 'partner', 'competitor')),
  ADD COLUMN annual_revenue numeric(18, 2) CHECK (annual_revenue >= 0),
  ADD COLUMN employees    integer CHECK (employees >= 0),
  ADD FOREIGN KEY (tenant_id, parent_id) REFERENCES customers (tenant_id, id),
  ADD CHECK (parent_id IS DISTINCT FROM id);

CREATE FUNCTION customers_no_cycle() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    WITH RECURSIVE up AS (
      SELECT id, parent_id, 1 AS depth FROM customers WHERE id = NEW.parent_id
      UNION ALL
      SELECT c.id, c.parent_id, up.depth + 1 FROM customers c JOIN up ON c.id = up.parent_id WHERE up.depth < 50
    )
    SELECT 1 FROM up WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'an account cannot sit under one of its own subsidiaries' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER customers_no_cycle BEFORE INSERT OR UPDATE OF parent_id ON customers FOR EACH ROW EXECUTE FUNCTION customers_no_cycle();

-- ---------------------------------------------------------------------------
-- Campaigns
-- ---------------------------------------------------------------------------
CREATE TABLE campaigns (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind              text NOT NULL DEFAULT 'other' CHECK (kind IN ('email', 'event', 'trade_show', 'webinar', 'advertising', 'referral', 'site_visit_day', 'other')),
  status            text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'completed', 'aborted')),
  starts_on         date,
  ends_on           date,
  budgeted_cost     numeric(18, 2) CHECK (budgeted_cost >= 0),
  actual_cost       numeric(18, 2) CHECK (actual_cost >= 0),
  expected_revenue  numeric(18, 2) CHECK (expected_revenue >= 0),
  description       text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  owner_id          uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR starts_on <= ends_on)
);
CREATE TRIGGER campaigns_touch BEFORE UPDATE ON campaigns FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Leads
-- ---------------------------------------------------------------------------
CREATE TABLE leads (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  lead_no                   integer NOT NULL,
  full_name                 text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 200),
  company                   text NOT NULL CHECK (length(company) BETWEEN 1 AND 200),
  job_title                 text CHECK (length(job_title) <= 100),
  email                     text CHECK (length(email) <= 200),
  phone                     text CHECK (length(phone) <= 40),
  website                   text CHECK (length(website) <= 200),
  sector                    text CHECK (sector IN ('mining', 'petrochemical', 'power', 'manufacturing', 'infrastructure', 'government', 'commercial', 'other')),
  province                  text CHECK (province IN ('EC', 'FS', 'GP', 'KZN', 'LP', 'MP', 'NC', 'NW', 'WC')),
  source                    text NOT NULL DEFAULT 'other' CHECK (source IN ('client_rfq', 'tender_bulletin', 'etender_portal', 'referral', 'repeat_client', 'website', 'trade_show', 'cold_call', 'campaign', 'other')),
  status                    text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'working', 'nurturing', 'unqualified', 'converted')),
  rating                    text CHECK (rating IN ('hot', 'warm', 'cold')),
  estimated_value           numeric(18, 2) CHECK (estimated_value >= 0),
  description               text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  owner_id                  uuid NOT NULL,
  campaign_id               uuid,
  unqualified_reason        text CHECK (length(unqualified_reason) <= 1000),
  marketing_opt_out         boolean NOT NULL DEFAULT false,
  converted_at              timestamptz,
  converted_customer_id     uuid,
  converted_contact_id      uuid,
  converted_opportunity_id  uuid,
  created_by                uuid NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, lead_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id)                 REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by)               REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, campaign_id)              REFERENCES campaigns (tenant_id, id),
  FOREIGN KEY (tenant_id, converted_customer_id)    REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, converted_contact_id)     REFERENCES contacts (tenant_id, id),
  FOREIGN KEY (tenant_id, converted_opportunity_id) REFERENCES opportunities (tenant_id, id),
  CHECK (status <> 'converted' OR (converted_at IS NOT NULL AND converted_customer_id IS NOT NULL AND converted_contact_id IS NOT NULL)),
  CHECK (status = 'converted' OR (converted_at IS NULL AND converted_customer_id IS NULL AND converted_contact_id IS NULL AND converted_opportunity_id IS NULL)),
  CHECK (status <> 'unqualified' OR unqualified_reason IS NOT NULL)
);
CREATE INDEX leads_status_idx ON leads (tenant_id, status, owner_id);
CREATE INDEX leads_email_idx ON leads (tenant_id, lower(email)) WHERE email IS NOT NULL;
CREATE TRIGGER leads_touch BEFORE UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE FUNCTION leads_guard() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'converted' THEN
      RAISE EXCEPTION 'a lead is converted from an existing lead, not created converted' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'converted' THEN
    -- Only the opt-out may change after conversion (people can always withdraw consent).
    IF (to_jsonb(NEW) - ARRAY['marketing_opt_out', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['marketing_opt_out', 'updated_at']) THEN
      RAISE EXCEPTION 'lead % is converted and cannot change', OLD.lead_no USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER leads_guard BEFORE INSERT OR UPDATE ON leads FOR EACH ROW EXECUTE FUNCTION leads_guard();

CREATE TABLE campaign_members (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  campaign_id   uuid NOT NULL,
  lead_id       uuid,
  contact_id    uuid,
  status        text NOT NULL DEFAULT 'sent' CHECK (status IN ('planned', 'sent', 'responded', 'attended')),
  responded_on  date,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, campaign_id) REFERENCES campaigns (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, lead_id)     REFERENCES leads (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id)  REFERENCES contacts (tenant_id, id) ON DELETE CASCADE,
  CHECK ((lead_id IS NULL) <> (contact_id IS NULL)),
  CHECK (status NOT IN ('responded', 'attended') OR responded_on IS NOT NULL)
);
CREATE UNIQUE INDEX campaign_members_lead ON campaign_members (campaign_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE UNIQUE INDEX campaign_members_contact ON campaign_members (campaign_id, contact_id) WHERE contact_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Lead assignment rules: first matching active rule (by priority) assigns the
-- lead round-robin among its people. Criteria are all optional; empty = any.
-- ---------------------------------------------------------------------------
CREATE TABLE crm_assignment_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  priority    integer NOT NULL DEFAULT 100 CHECK (priority BETWEEN 1 AND 10000),
  sectors     text[] NOT NULL DEFAULT '{}',
  provinces   text[] NOT NULL DEFAULT '{}',
  sources     text[] NOT NULL DEFAULT '{}',
  assignees   uuid[] NOT NULL CHECK (cardinality(assignees) BETWEEN 1 AND 100),
  next_index  integer NOT NULL DEFAULT 0 CHECK (next_index >= 0),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TRIGGER crm_assignment_rules_touch BEFORE UPDATE ON crm_assignment_rules FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Opportunities: forecast category, next step, campaign and lead of origin
-- ---------------------------------------------------------------------------
ALTER TABLE opportunities
  ADD COLUMN forecast_category text CHECK (forecast_category IN ('pipeline', 'best_case', 'commit', 'omitted')),
  ADD COLUMN next_step         text CHECK (length(next_step) <= 255),
  ADD COLUMN campaign_id       uuid,
  ADD COLUMN lead_id           uuid,
  ADD FOREIGN KEY (tenant_id, campaign_id) REFERENCES campaigns (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, lead_id)     REFERENCES leads (tenant_id, id);

CREATE TABLE opportunity_contact_roles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  opportunity_id  uuid NOT NULL,
  contact_id      uuid NOT NULL,
  role            text NOT NULL CHECK (role IN ('decision_maker', 'economic_buyer', 'technical_evaluator', 'influencer', 'procurement', 'site_contact', 'other')),
  is_primary      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (opportunity_id, contact_id),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id)     REFERENCES contacts (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX opportunity_contact_roles_one_primary ON opportunity_contact_roles (opportunity_id) WHERE is_primary;

-- Stage history: one row per stage the opportunity entered, written by trigger.
CREATE TABLE opportunity_stage_history (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  opportunity_id  uuid NOT NULL,
  from_stage      opportunity_stage,
  to_stage        opportunity_stage NOT NULL,
  amount          numeric(18, 2),
  probability     integer,
  changed_by      uuid,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, opportunity_id) REFERENCES opportunities (tenant_id, id)
);
CREATE INDEX opportunity_stage_history_opp_idx ON opportunity_stage_history (opportunity_id, changed_at);

CREATE FUNCTION opportunities_history() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.stage IS DISTINCT FROM OLD.stage THEN
    INSERT INTO opportunity_stage_history (tenant_id, opportunity_id, from_stage, to_stage, amount, probability, changed_by)
    VALUES (
      NEW.tenant_id, NEW.id,
      CASE WHEN TG_OP = 'UPDATE' THEN OLD.stage END,
      NEW.stage,
      coalesce(NEW.awarded_value, NEW.estimated_value),
      NEW.probability,
      nullif(current_setting('app.actor', true), '')::uuid
    );
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER opportunities_history AFTER INSERT OR UPDATE OF stage ON opportunities FOR EACH ROW EXECUTE FUNCTION opportunities_history();

-- Existing opportunities: one history row at creation, and one at close if closed.
INSERT INTO opportunity_stage_history (tenant_id, opportunity_id, from_stage, to_stage, amount, probability, changed_by, changed_at)
SELECT tenant_id, id, NULL, CASE WHEN stage IN ('won', 'lost', 'no_bid') THEN 'lead'::opportunity_stage ELSE stage END, estimated_value, probability, created_by, created_at
FROM opportunities;
INSERT INTO opportunity_stage_history (tenant_id, opportunity_id, from_stage, to_stage, amount, probability, changed_by, changed_at)
SELECT tenant_id, id, 'lead', stage, coalesce(awarded_value, estimated_value), probability, NULL, closed_at
FROM opportunities WHERE stage IN ('won', 'lost', 'no_bid') AND closed_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Activities: on leads too, and follow-ups assignable to someone else
-- ---------------------------------------------------------------------------
ALTER TABLE crm_activities
  ALTER COLUMN customer_id DROP NOT NULL,
  ADD COLUMN lead_id     uuid,
  ADD COLUMN assigned_to uuid,
  ADD FOREIGN KEY (tenant_id, lead_id)     REFERENCES leads (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, assigned_to) REFERENCES users (tenant_id, id),
  ADD CHECK (customer_id IS NOT NULL OR lead_id IS NOT NULL);
CREATE INDEX crm_activities_lead_idx ON crm_activities (lead_id, occurred_on DESC) WHERE lead_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Quotas
-- ---------------------------------------------------------------------------
CREATE TABLE sales_quotas (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL,
  period      date NOT NULL CHECK (extract(day FROM period) = 1),
  amount      numeric(18, 2) NOT NULL CHECK (amount >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, period),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);
CREATE TRIGGER sales_quotas_touch BEFORE UPDATE ON sales_quotas FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Saved list views
-- ---------------------------------------------------------------------------
CREATE TABLE crm_saved_views (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE RESTRICT,
  object      text NOT NULL CHECK (object IN ('leads', 'opportunities', 'accounts')),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  filters     jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(filters) = 'object' AND length(filters::text) <= 4000),
  sort        text CHECK (length(sort) <= 60),
  owner_id    uuid NOT NULL,
  is_shared   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, owner_id, object, name),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id)
);
CREATE TRIGGER crm_saved_views_touch BEFORE UPDATE ON crm_saved_views FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security + least privilege
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['campaigns', 'leads', 'campaign_members', 'crm_assignment_rules', 'opportunity_contact_roles',
                           'opportunity_stage_history', 'sales_quotas', 'crm_saved_views'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON campaigns, campaign_members, crm_assignment_rules, opportunity_contact_roles, sales_quotas, crm_saved_views TO constructos_app;
GRANT SELECT, INSERT, UPDATE         ON leads TO constructos_app;             -- leads are never deleted: unqualify them
GRANT SELECT, INSERT                 ON opportunity_stage_history TO constructos_app;  -- append-only
GRANT SELECT ON campaigns, opportunity_stage_history, sales_quotas TO constructos_ai;  -- forecasting; no personal data
