/**
 * Job guarantees (migration 0020), enforced by the database as the app role.
 * Required env: DATABASE_URL_OWNER, DATABASE_URL_APP
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';

const OWNER_URL = process.env.DATABASE_URL_OWNER;
const APP_URL = process.env.DATABASE_URL_APP;
const run = Date.now().toString(36);
const T = { id: randomUUID(), slug: `jobs-${run}`, a: randomUUID(), b: randomUUID(), client: randomUUID(), site: randomUUID(), unit: randomUUID() };

let owner: postgres.Sql;
let app: postgres.Sql;
async function as<R>(db: postgres.Sql, fn: (tx: postgres.TransactionSql) => Promise<R>, setup?: (tx: postgres.TransactionSql) => Promise<unknown>) {
  return db.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${T.id}, true)`;
    if (setup) await setup(tx);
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
let no = 0;
const job = (extra: { workType?: string | null; priority?: number; smop?: boolean; overtime?: boolean; number?: string | null } = {}) =>
  as(app, (tx) => tx`
    insert into pm_jobs (tenant_id, job_no, number, unit_id, work_type, priority, smop, overtime, created_by)
    values (${T.id}, ${++no}, ${extra.number ?? null}, ${T.unit}, ${extra.workType === undefined ? 'maintenance' : extra.workType}, ${extra.priority ?? 3}, ${extra.smop ?? false}, ${extra.overtime ?? false}, ${T.a})
    returning id`).then((r) => r[0]!.id as string);

describe.skipIf(!OWNER_URL || !APP_URL)('jobs (0020)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    await as(owner, async (tx) => {
      await tx`insert into tenants (id, slug, name) values (${T.id}, ${T.slug}, ${T.slug})`;
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.a}, ${T.id}, 'a@x.test', 'A', 'x', 'admin'), (${T.b}, ${T.id}, 'b@x.test', 'B', 'x', 'finance')`;
      await tx`insert into customers (id, tenant_id, name) values (${T.client}, ${T.id}, 'Client')`;
      await tx`insert into pm_sites (id, tenant_id, customer_id, name) values (${T.site}, ${T.id}, ${T.client}, 'Site')`;
      await tx`insert into pm_units (id, tenant_id, site_id, number) values (${T.unit}, ${T.id}, ${T.site}, '050')`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('enforces the job header rules', async () => {
    await job({ workType: 'shutdown', priority: 3 });
    expect(await rejects(job({ workType: 'shutdown', priority: 2 }))).toMatch(/check constraint/);
    expect(await rejects(job({ workType: 'shutdown', priority: 3, overtime: true }))).toMatch(/check constraint/);
    expect(await rejects(job({ priority: 1, smop: true }))).toMatch(/check constraint/);
    await job({ priority: 3, smop: true });
  });

  it('job numbers are unique ignoring case', async () => {
    await job({ number: 'WP-001' });
    expect(await rejects(job({ number: 'wp-001' }))).toMatch(/duplicate key/);
  });

  it('logs every status change with who and why, and keeps the log', async () => {
    const id = await job();
    await as(app, (tx) => tx`update pm_jobs set status = 'created', status_changed_by = ${T.a} where id = ${id}`);
    await as(app, (tx) => tx`update pm_jobs set status = 'scoping_in_progress', status_changed_by = ${T.b} where id = ${id}`, (tx) => tx`select set_config('app.job_action', 'start_scoping', true), set_config('app.job_reason', 'first scope', true)`);
    const h = await as(app, (tx) => tx`select from_status, to_status, action, reason, actor_id from pm_job_status_history where job_id = ${id} order by id`);
    expect(h.map((r) => [r.from_status, r.to_status, r.action])).toEqual([[null, 'draft', 'created'], ['draft', 'created', 'manual'], ['created', 'scoping_in_progress', 'start_scoping']]);
    expect(h[2]).toMatchObject({ reason: 'first scope', actor_id: T.b });
    expect(await rejects(as(app, (tx) => tx`delete from pm_job_status_history where job_id = ${id}`))).toMatch(/permission denied/);
    expect(await rejects(as(app, (tx) => tx`update pm_job_status_history set reason = 'x' where job_id = ${id}`))).toMatch(/permission denied/);
  });

  it('a priced version and its lines are permanent, but go with their job', async () => {
    const id = await job();
    const [v] = await as(app, (tx) => tx`insert into pm_pricing_versions (tenant_id, job_id, version, total, gross_total, created_by) values (${T.id}, ${id}, 1, 100, 100, ${T.a}) returning id`);
    await as(app, (tx) => tx`insert into pm_pricing_lines (tenant_id, version_id, line_no, discipline, line_type, rate_key, qty, unit_price, total) values (${T.id}, ${v!.id}, 1, 'scaffolding', 'material', 'x', 1, 100, 100)`);
    expect(await rejects(as(app, (tx) => tx`update pm_pricing_lines set total = 1 where version_id = ${v!.id}`))).toMatch(/permission denied|permanent record/);
    expect(await rejects(as(app, (tx) => tx`delete from pm_pricing_versions where id = ${v!.id}`))).toMatch(/permission denied|permanent record/);
    expect(await rejects(as(owner, (tx) => tx`update pm_pricing_versions set total = 1 where id = ${v!.id}`))).toMatch(/permanent record/);
    await as(app, (tx) => tx`delete from pm_jobs where id = ${id}`);
    expect(await as(owner, (tx) => tx`select id from pm_pricing_versions where id = ${v!.id}`)).toHaveLength(0);
  });

  it('approval decisions are final, one open request per kind, and nobody signs twice', async () => {
    const id = await job();
    const [r] = await as(app, (tx) => tx`insert into pm_approval_requests (tenant_id, job_id, kind, submitted_by) values (${T.id}, ${id}, 'financial', ${T.a}) returning id`);
    expect(await rejects(as(app, (tx) => tx`insert into pm_approval_requests (tenant_id, job_id, kind, submitted_by) values (${T.id}, ${id}, 'financial', ${T.a})`))).toMatch(/duplicate key/);
    const steps = await as(app, (tx) => tx`insert into pm_approval_steps (tenant_id, request_id, sequence, role, approver_id) values (${T.id}, ${r!.id}, 1, 'tier1', ${T.a}), (${T.id}, ${r!.id}, 2, 'tier2', ${T.b}) returning id`);
    expect(await rejects(as(app, (tx) => tx`update pm_approval_steps set status = 'rejected', acted_by = ${T.a}, acted_at = now() where id = ${steps[0]!.id}`))).toMatch(/check constraint/); // a rejection needs notes
    await as(app, (tx) => tx`update pm_approval_steps set status = 'signed', acted_by = ${T.a}, acted_at = now() where id = ${steps[0]!.id}`);
    expect(await rejects(as(app, (tx) => tx`update pm_approval_steps set status = 'signed', acted_by = ${T.a}, acted_at = now() where id = ${steps[1]!.id}`))).toMatch(/duplicate key/);
    expect(await rejects(as(app, (tx) => tx`update pm_approval_steps set status = 'pending' where id = ${steps[0]!.id}`))).toMatch(/has been decided/);
  });

  it('a client PO number is unique, and dates run forwards', async () => {
    const add = (n: string, start: string | null = null, end: string | null = null) => as(app, (tx) => tx`insert into pm_client_pos (tenant_id, po_number, planned_start, planned_end, created_by) values (${T.id}, ${n}, ${start}, ${end}, ${T.a})`);
    await add('PO-1');
    expect(await rejects(add('po-1'))).toMatch(/duplicate key/);
    expect(await rejects(add('PO-2', '2026-12-10', '2026-12-01'))).toMatch(/check constraint/);
  });

  it('labour days hold at most 24 hours', async () => {
    const id = await job();
    const [b] = await as(app, (tx) => tx`insert into pm_labour_blocks (tenant_id, job_id, idx, start_date, end_date) values (${T.id}, ${id}, 1, '2026-11-16', '2026-11-20') returning id`);
    const [s] = await as(app, (tx) => tx`insert into pm_labour_slots (tenant_id, block_id, trade, shift, qty) values (${T.id}, ${b!.id}, 'Scaffolder', 'day', 2) returning id`);
    expect(await rejects(as(app, (tx) => tx`insert into pm_labour_days (tenant_id, slot_id, work_date, nt, ot, dt) values (${T.id}, ${s!.id}, '2026-11-16', 12, 10, 3)`))).toMatch(/check constraint/);
  });
});
