/**
 * Project management guarantees (migration 0014), enforced by the database as the app role.
 * Required env: DATABASE_URL_OWNER, DATABASE_URL_APP
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';

const OWNER_URL = process.env.DATABASE_URL_OWNER;
const APP_URL = process.env.DATABASE_URL_APP;

const run = Date.now().toString(36);
const T = { id: randomUUID(), slug: `pm-a-${run}`, user: randomUUID(), p1: randomUUID(), p2: randomUUID(), m1: randomUUID(), m2: randomUUID() };
const OTHER = { id: randomUUID(), slug: `pm-b-${run}` };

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

let no = 0;
const task = (extra: { project?: string; milestone?: string | null; status?: string; id?: string; deps?: string[]; start?: string; due?: string } = {}) =>
  as(app, T.id, (tx) => tx`
    insert into pm_tasks (id, tenant_id, task_no, project_id, milestone_id, title, status, depends_on, start_on, due_on, created_by)
    values (${extra.id ?? randomUUID()}, ${T.id}, ${++no}, ${extra.project ?? T.p1}, ${extra.milestone ?? null}, 'Task', ${extra.status ?? 'todo'},
            ${extra.deps ?? []}::uuid[], ${extra.start ?? null}, ${extra.due ?? null}, ${T.user})
    returning id, completed_at`);

describe.skipIf(!OWNER_URL || !APP_URL)('project management (0014)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    for (const t of [T, OTHER]) await as(owner, t.id, (tx) => tx`insert into tenants (id, slug, name) values (${t.id}, ${t.slug}, ${t.slug})`);
    await as(owner, T.id, async (tx) => {
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.user}, ${T.id}, 'pm@x.test', 'PM', 'x', 'project_manager')`;
      await tx`insert into projects (id, tenant_id, code, name) values (${T.p1}, ${T.id}, 'P-1', 'One'), (${T.p2}, ${T.id}, 'P-2', 'Two')`;
      await tx`insert into pm_milestones (id, tenant_id, project_id, name, due_on, created_by) values (${T.m1}, ${T.id}, ${T.p1}, 'Scaffold up', '2026-12-01', ${T.user}), (${T.m2}, ${T.id}, ${T.p2}, 'Handover', '2027-01-15', ${T.user})`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('a task’s milestone must be on the same project', async () => {
    await task({ milestone: T.m1 });
    expect(await rejects(task({ milestone: T.m2 }))).toMatch(/milestone belongs to another project/);
  });

  it('stamps completion when a task reaches done, and clears it when reopened', async () => {
    const [t] = await task({ status: 'done' });
    expect(t!.completed_at).not.toBeNull();
    const [reopened] = await as(app, T.id, (tx) => tx`update pm_tasks set status = 'in_progress' where id = ${t!.id} returning completed_at`);
    expect(reopened!.completed_at).toBeNull();
    const [again] = await as(app, T.id, (tx) => tx`update pm_tasks set status = 'done' where id = ${t!.id} returning completed_at`);
    expect(again!.completed_at).not.toBeNull();
  });

  it('a task cannot depend on itself, and dates run forwards', async () => {
    const id = randomUUID();
    expect(await rejects(task({ id, deps: [id] }))).toMatch(/check constraint/);
    expect(await rejects(task({ start: '2026-12-10', due: '2026-12-01' }))).toMatch(/check constraint/);
  });

  it('comments are append-only', async () => {
    const [t] = await task();
    await as(app, T.id, (tx) => tx`insert into pm_task_comments (tenant_id, task_id, author_id, body) values (${T.id}, ${t!.id}, ${T.user}, 'Scaffold inspected')`);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_task_comments set body = 'changed'`))).toMatch(/permission denied/);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from pm_task_comments`))).toMatch(/permission denied/);
  });

  it('a risk’s score is likelihood × impact, and closing needs a date', async () => {
    const [r] = await as(app, T.id, (tx) => tx`
      insert into pm_risks (tenant_id, risk_no, project_id, title, likelihood, impact, created_by)
      values (${T.id}, 1, ${T.p1}, 'Late scaffold handover', 4, 5, ${T.user}) returning id, score`);
    expect(r!.score).toBe(20);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_risks set score = 1 where id = ${r!.id}`))).toMatch(/can only be updated to DEFAULT|generated column/i);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_risks set status = 'closed' where id = ${r!.id}`))).toMatch(/check constraint/);
    await as(app, T.id, (tx) => tx`update pm_risks set status = 'closed', closed_on = '2026-11-12' where id = ${r!.id}`);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_risks (tenant_id, risk_no, project_id, title, likelihood, impact, created_by) values (${T.id}, 2, ${T.p1}, 'x', 6, 1, ${T.user})`))).toMatch(/check constraint/);
  });

  it('earned value (0017): cost code on the same project, percent in range, done is 100%', async () => {
    const [cc1, cc2] = [randomUUID(), randomUUID()];
    await as(owner, T.id, (tx) => tx`insert into cost_codes (id, tenant_id, project_id, code, description) values (${cc1}, ${T.id}, ${T.p1}, '100', 'Scaffold'), (${cc2}, ${T.id}, ${T.p2}, '100', 'Scaffold')`);
    const [t] = await task();
    await as(app, T.id, (tx) => tx`update pm_tasks set cost_code_id = ${cc1}, budget = 25000, percent_complete = 40 where id = ${t!.id}`);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_tasks set cost_code_id = ${cc2} where id = ${t!.id}`))).toMatch(/cost code belongs to another project/);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_tasks set percent_complete = 101 where id = ${t!.id}`))).toMatch(/check constraint/);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_tasks set budget = -1 where id = ${t!.id}`))).toMatch(/check constraint/);
    const [done] = await as(app, T.id, (tx) => tx`update pm_tasks set status = 'done' where id = ${t!.id} returning percent_complete`);
    expect(done!.percent_complete).toBe(100);
  });

  it('progress history is append-only and runs forwards in time', async () => {
    const [t] = await task();
    const put = (asOf: string, pct: number) => as(app, T.id, (tx) => tx`insert into pm_progress_updates (tenant_id, task_id, as_of, percent, created_by) values (${T.id}, ${t!.id}, ${asOf}, ${pct}, ${T.user})`);
    await put('2026-11-01', 20);
    await put('2026-11-08', 45);
    await put('2026-11-08', 50); // a correction on the same day
    expect(await rejects(put('2026-11-05', 30))).toMatch(/already recorded after 2026-11-05/);
    expect(await rejects(put('2026-11-09', 120))).toMatch(/check constraint/);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_progress_updates set percent = 99`))).toMatch(/permission denied/);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from pm_progress_updates`))).toMatch(/permission denied/);
  });

  it('another tenant sees none of it', async () => {
    const rows = await as(app, OTHER.id, (tx) => tx`select (select count(*) from pm_tasks) t, (select count(*) from pm_milestones) m, (select count(*) from pm_risks) r, (select count(*) from pm_progress_updates) u`);
    expect(rows[0]).toEqual({ t: '0', m: '0', r: '0', u: '0' });
  });
});
