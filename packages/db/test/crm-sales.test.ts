/**
 * CRM sales guarantees (migration 0024), enforced by the database as the app role.
 * Required env: DATABASE_URL_OWNER, DATABASE_URL_APP
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';

const OWNER_URL = process.env.DATABASE_URL_OWNER;
const APP_URL = process.env.DATABASE_URL_APP;

const run = Date.now().toString(36);
const T = { id: randomUUID(), slug: `crms-a-${run}`, user: randomUUID(), customer: randomUUID(), contact: randomUUID() };
const OTHER = { id: randomUUID(), slug: `crms-b-${run}` };

let owner: postgres.Sql;
let app: postgres.Sql;

async function as<R>(db: postgres.Sql, tenant: string, fn: (tx: postgres.TransactionSql) => Promise<R>) {
  return db.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    return fn(tx);
  }) as Promise<R>;
}
async function rejects(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected rejection');
}

let leadNo = 0;
const newLead = (extra = '') =>
  as(app, T.id, (tx) => tx.unsafe(`insert into leads (tenant_id, lead_no, full_name, company, owner_id, created_by${extra ? ', status' : ''})
    values ('${T.id}', ${++leadNo}, 'Thandi M', 'Coal Co', '${T.user}', '${T.user}'${extra ? `, '${extra}'` : ''}) returning id`));

describe.skipIf(!OWNER_URL || !APP_URL)('CRM sales (0024)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    for (const t of [T, OTHER]) await as(owner, t.id, (tx) => tx`insert into tenants (id, slug, name) values (${t.id}, ${t.slug}, ${t.slug})`);
    await as(owner, T.id, async (tx) => {
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.user}, ${T.id}, 'bd@x.test', 'BD', 'x', 'project_manager')`;
      await tx`insert into customers (id, tenant_id, name) values (${T.customer}, ${T.id}, 'Coal Co')`;
      await tx`insert into contacts (id, tenant_id, customer_id, full_name) values (${T.contact}, ${T.id}, ${T.customer}, 'Thandi M')`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('never creates a lead already converted, and needs a reason to unqualify', async () => {
    expect(await rejects(newLead('converted'))).toMatch(/not created converted/);
    const [l] = await newLead();
    expect(await rejects(as(app, T.id, (tx) => tx`update leads set status = 'unqualified' where id = ${l!.id}`))).toMatch(/check constraint/);
    await as(app, T.id, (tx) => tx`update leads set status = 'unqualified', unqualified_reason = 'No budget' where id = ${l!.id}`);
  });

  it('converts only with the account and contact links, then freezes the lead except its opt-out', async () => {
    const [l] = await newLead();
    expect(await rejects(as(app, T.id, (tx) => tx`update leads set status = 'converted', converted_at = now() where id = ${l!.id}`))).toMatch(/check constraint/);
    await as(app, T.id, (tx) => tx`update leads set status = 'converted', converted_at = now(), converted_customer_id = ${T.customer}, converted_contact_id = ${T.contact} where id = ${l!.id}`);
    expect(await rejects(as(app, T.id, (tx) => tx`update leads set company = 'Other' where id = ${l!.id}`))).toMatch(/is converted and cannot change/);
    await as(app, T.id, (tx) => tx`update leads set marketing_opt_out = true where id = ${l!.id}`);
  });

  it('cannot delete leads (the app role has no DELETE)', async () => {
    const [l] = await newLead();
    expect(await rejects(as(app, T.id, (tx) => tx`delete from leads where id = ${l!.id}`))).toMatch(/permission denied/);
  });

  it('refuses account hierarchy cycles', async () => {
    const [a] = await as(app, T.id, (tx) => tx`insert into customers (tenant_id, name, parent_id) values (${T.id}, 'Coal Co North', ${T.customer}) returning id`);
    const [b] = await as(app, T.id, (tx) => tx`insert into customers (tenant_id, name, parent_id) values (${T.id}, 'Coal Co North Mine 1', ${a!.id}) returning id`);
    expect(await rejects(as(app, T.id, (tx) => tx`update customers set parent_id = ${b!.id} where id = ${T.customer}`))).toMatch(/own subsidiaries/);
    expect(await rejects(as(app, T.id, (tx) => tx`update customers set parent_id = id where id = ${T.customer}`))).toMatch(/check constraint|own subsidiaries/);
  });

  it('records every stage an opportunity enters, with the actor', async () => {
    const [o] = await as(app, T.id, (tx) => tx`
      insert into opportunities (tenant_id, opp_no, customer_id, title, owner_id, created_by, estimated_value)
      values (${T.id}, 1, ${T.customer}, 'Lagging', ${T.user}, ${T.user}, 1000000) returning id`);
    await as(app, T.id, async (tx) => {
      await tx`select set_config('app.actor', ${T.user}, true)`;
      await tx`update opportunities set stage = 'qualifying' where id = ${o!.id}`;
      await tx`update opportunities set title = 'Lagging 2' where id = ${o!.id}`; // not a stage change
    });
    const h = await as(app, T.id, (tx) => tx`select from_stage, to_stage, changed_by from opportunity_stage_history where opportunity_id = ${o!.id} order by id`);
    expect(h.map((r) => `${r.from_stage ?? '-'}>${r.to_stage}`)).toEqual(['->lead', 'lead>qualifying']);
    expect(h[1]!.changed_by).toBe(T.user);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from opportunity_stage_history where opportunity_id = ${o!.id}`))).toMatch(/permission denied/);
  });

  it('keeps campaign members to exactly one of lead or contact, once per campaign', async () => {
    const [c] = await as(app, T.id, (tx) => tx`insert into campaigns (tenant_id, name, owner_id) values (${T.id}, 'Mining Indaba', ${T.user}) returning id`);
    const [l] = await newLead();
    expect(await rejects(as(app, T.id, (tx) => tx`insert into campaign_members (tenant_id, campaign_id) values (${T.id}, ${c!.id})`))).toMatch(/check constraint/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into campaign_members (tenant_id, campaign_id, lead_id, contact_id) values (${T.id}, ${c!.id}, ${l!.id}, ${T.contact})`))).toMatch(/check constraint/);
    await as(app, T.id, (tx) => tx`insert into campaign_members (tenant_id, campaign_id, lead_id) values (${T.id}, ${c!.id}, ${l!.id})`);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into campaign_members (tenant_id, campaign_id, lead_id) values (${T.id}, ${c!.id}, ${l!.id})`))).toMatch(/duplicate key/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into campaign_members (tenant_id, campaign_id, contact_id, status) values (${T.id}, ${c!.id}, ${T.contact}, 'responded')`))).toMatch(/check constraint/);
  });

  it('keeps quotas monthly and activities attached to an account or a lead', async () => {
    expect(await rejects(as(app, T.id, (tx) => tx`insert into sales_quotas (tenant_id, user_id, period, amount) values (${T.id}, ${T.user}, '2027-01-15', 100)`))).toMatch(/check constraint/);
    await as(app, T.id, (tx) => tx`insert into sales_quotas (tenant_id, user_id, period, amount) values (${T.id}, ${T.user}, '2027-01-01', 100)`);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into crm_activities (tenant_id, kind, occurred_on, summary, created_by) values (${T.id}, 'call', current_date, 'x', ${T.user})`))).toMatch(/check constraint/);
    const [l] = await newLead();
    await as(app, T.id, (tx) => tx`insert into crm_activities (tenant_id, lead_id, kind, occurred_on, summary, created_by, assigned_to) values (${T.id}, ${l!.id}, 'call', current_date, 'Intro call', ${T.user}, ${T.user})`);
  });

  it('isolates tenants', async () => {
    const rows = await as(app, OTHER.id, (tx) => tx`select id from leads`);
    expect(rows).toHaveLength(0);
    expect(await rejects(as(app, OTHER.id, (tx) => tx`insert into campaigns (tenant_id, name, owner_id) values (${T.id}, 'Sneaky', ${T.user})`))).toMatch(/row-level security/);
  });
});
