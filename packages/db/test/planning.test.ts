/**
 * Planning guarantees (migration 0021), enforced by the database as the app role.
 * Required env: DATABASE_URL_OWNER, DATABASE_URL_APP
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';

const OWNER_URL = process.env.DATABASE_URL_OWNER;
const APP_URL = process.env.DATABASE_URL_APP;
const run = Date.now().toString(36);
const T = { id: randomUUID(), slug: `plan-${run}`, user: randomUUID(), client: randomUUID(), site: randomUUID(), site2: randomUUID(), unit: randomUUID(), unit2: randomUUID(), job: randomUUID(), group: randomUUID(), act: randomUUID() };

let owner: postgres.Sql;
let app: postgres.Sql;
const as = <R,>(db: postgres.Sql, fn: (tx: postgres.TransactionSql) => Promise<R>) =>
  db.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${T.id}, true)`;
    return fn(tx);
  }) as Promise<R>;
async function rejects(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected rejection');
}
const person = (site: string, nationalId: string | null = null) => as(app, (tx) => tx`insert into pm_people (tenant_id, site_id, first_name, last_name, national_id) values (${T.id}, ${site}, 'A', 'B', ${nationalId}) returning id`).then((r) => r[0]!.id as string);

describe.skipIf(!OWNER_URL || !APP_URL)('planning (0021)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    await as(owner, async (tx) => {
      await tx`insert into tenants (id, slug, name) values (${T.id}, ${T.slug}, ${T.slug})`;
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.user}, ${T.id}, 'p@x.test', 'P', 'x', 'admin')`;
      await tx`insert into customers (id, tenant_id, name) values (${T.client}, ${T.id}, 'C')`;
      await tx`insert into pm_sites (id, tenant_id, customer_id, name) values (${T.site}, ${T.id}, ${T.client}, 'N'), (${T.site2}, ${T.id}, ${T.client}, 'S')`;
      await tx`insert into pm_units (id, tenant_id, site_id, number) values (${T.unit}, ${T.id}, ${T.site}, '1'), (${T.unit2}, ${T.id}, ${T.site2}, '2')`;
      await tx`insert into pm_jobs (id, tenant_id, job_no, unit_id, created_by) values (${T.job}, ${T.id}, 1, ${T.unit}, ${T.user})`;
      await tx`insert into pm_activity_groups (id, tenant_id, job_id, phase, sequence) values (${T.group}, ${T.id}, ${T.job}, 'erect', 1)`;
      await tx`insert into pm_activities (id, tenant_id, group_id, job_id, scope_item_type, label) values (${T.act}, ${T.id}, ${T.group}, ${T.job}, 'manual', 'Card')`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('one ID number per site; one crew per person; crews stay on their site', async () => {
    await person(T.site, '9001015009087');
    expect(await rejects(person(T.site, '9001015009087'))).toMatch(/duplicate key/);
    await person(T.site2, '9001015009087');
    const a = await person(T.site);
    const far = await person(T.site2);
    const [c1] = await as(app, (tx) => tx`insert into pm_crews (tenant_id, site_id, name, lead_person_id) values (${T.id}, ${T.site}, 'Crew 1', ${a}) returning id`);
    const [c2] = await as(app, (tx) => tx`insert into pm_crews (tenant_id, site_id, name) values (${T.id}, ${T.site}, 'Crew 2') returning id`);
    expect(await rejects(as(app, (tx) => tx`insert into pm_crews (tenant_id, site_id, name, unit_id) values (${T.id}, ${T.site}, 'Bad', ${T.unit2})`))).toMatch(/another site/);
    expect(await rejects(as(app, (tx) => tx`insert into pm_crews (tenant_id, site_id, name, lead_person_id) values (${T.id}, ${T.site}, 'Two leads', ${a})`))).toMatch(/duplicate key/);
    await as(app, (tx) => tx`insert into pm_crew_members (tenant_id, crew_id, person_id) values (${T.id}, ${c1!.id}, ${a})`);
    expect(await rejects(as(app, (tx) => tx`insert into pm_crew_members (tenant_id, crew_id, person_id) values (${T.id}, ${c2!.id}, ${a})`))).toMatch(/duplicate key/);
    expect(await rejects(as(app, (tx) => tx`insert into pm_crew_members (tenant_id, crew_id, person_id) values (${T.id}, ${c2!.id}, ${far})`))).toMatch(/crew's site/);
  });

  it('SA/SNA and progress are append-only; no SNA once work has started', async () => {
    await as(app, (tx) => tx`insert into pm_service_agreements (tenant_id, group_id, status, created_by) values (${T.id}, ${T.group}, 'sna', ${T.user})`);
    await as(app, (tx) => tx`insert into pm_progress (tenant_id, activity_id, percent, hours, created_by) values (${T.id}, ${T.act}, 30, 4, ${T.user})`);
    expect(await rejects(as(app, (tx) => tx`insert into pm_service_agreements (tenant_id, group_id, status, created_by) values (${T.id}, ${T.group}, 'sna', ${T.user})`))).toMatch(/cannot be set back/);
    await as(app, (tx) => tx`insert into pm_service_agreements (tenant_id, group_id, status, created_by) values (${T.id}, ${T.group}, 'sa', ${T.user})`);
    expect(await rejects(as(app, (tx) => tx`update pm_progress set percent = 10 where activity_id = ${T.act}`))).toMatch(/permission denied/);
    expect(await rejects(as(app, (tx) => tx`insert into pm_progress (tenant_id, activity_id, percent, created_by) values (${T.id}, ${T.act}, 120, ${T.user})`))).toMatch(/check constraint/);
  });

  it('plans run forwards and answered findings stay answered', async () => {
    expect(await rejects(as(app, (tx) => tx`update pm_activities set planned_start = '2026-12-10', planned_end = '2026-12-01' where id = ${T.act}`))).toMatch(/check constraint/);
    const [l] = await as(app, (tx) => tx`insert into pm_pack_lines (tenant_id, site_id, diff_key, work_order, first_seen, last_seen) values (${T.id}, ${T.site}, 'k', 'W', '2026-11-16', '2026-11-16') returning id`);
    const [f] = await as(app, (tx) => tx`insert into pm_pack_findings (tenant_id, line_id, code, severity, lifetime, dedup_key, first_raised, last_seen) values (${T.id}, ${l!.id}, 'X', 'review', 'event', 'k|X', '2026-11-16', '2026-11-16') returning id`);
    await as(app, (tx) => tx`update pm_pack_findings set state = 'accepted' where id = ${f!.id}`);
    expect(await rejects(as(app, (tx) => tx`update pm_pack_findings set state = 'open' where id = ${f!.id}`))).toMatch(/stays answered/);
  });
});
