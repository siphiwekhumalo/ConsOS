/**
 * Time, plant and stores booked against PM tasks (migration 0025), enforced by
 * the database as the app role.
 * Required env: DATABASE_URL_OWNER, DATABASE_URL_APP
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';

const OWNER_URL = process.env.DATABASE_URL_OWNER;
const APP_URL = process.env.DATABASE_URL_APP;

const run = Date.now().toString(36);
const T = {
  id: randomUUID(),
  slug: `tb-a-${run}`,
  user: randomUUID(),
  project: randomUUID(),
  other: randomUUID(),
  code: randomUUID(),
  code2: randomUUID(),
  otherCode: randomUUID(),
  emp: randomUUID(),
  task: randomUUID(),
  loose: randomUUID(),
  elsewhere: randomUUID(),
  asset: randomUUID(),
  item: randomUUID(),
  store: randomUUID(),
};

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

let day = 0;
const time = (task: string, code: string | null, project = T.project) =>
  as(app, T.id, (tx) => tx`
    insert into time_entries (tenant_id, employee_id, project_id, cost_code_id, task_id, work_date, normal_hours, captured_by)
    values (${T.id}, ${T.emp}, ${project}, ${code}, ${task}, ${`2026-11-${String(++day).padStart(2, '0')}`}, 8, ${T.user}) returning id, cost_code_id`);

describe.skipIf(!OWNER_URL || !APP_URL)('Task bookings (0025)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    await as(owner, T.id, async (tx) => {
      await tx`insert into tenants (id, slug, name) values (${T.id}, ${T.slug}, ${T.slug})`;
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.user}, ${T.id}, 'pm@x.test', 'PM', 'x', 'project_manager')`;
      await tx`insert into projects (id, tenant_id, code, name) values (${T.project}, ${T.id}, 'P-1', 'One'), (${T.other}, ${T.id}, 'P-2', 'Two')`;
      await tx`insert into cost_codes (id, tenant_id, project_id, code, description) values
        (${T.code}, ${T.id}, ${T.project}, '100', 'Lagging'), (${T.code2}, ${T.id}, ${T.project}, '200', 'Cladding'), (${T.otherCode}, ${T.id}, ${T.other}, '100', 'Other')`;
      await tx`insert into pm_tasks (id, tenant_id, task_no, project_id, title, created_by, cost_code_id) values
        (${T.task}, ${T.id}, 1, ${T.project}, 'Lag pipe rack', ${T.user}, ${T.code}),
        (${T.loose}, ${T.id}, 2, ${T.project}, 'Site clean', ${T.user}, null),
        (${T.elsewhere}, ${T.id}, 3, ${T.other}, 'Other job', ${T.user}, ${T.otherCode})`;
      await tx`insert into employees (id, tenant_id, employee_no, first_name, last_name, occupation, employment_type, pay_basis, rate, start_date)
        values (${T.emp}, ${T.id}, 'E001', 'Sipho', 'Ndlovu', 'Insulator', 'permanent', 'hourly', 65, '2025-01-06')`;
      await tx`insert into assets (id, tenant_id, asset_no, name, category, meter_unit, charge_rate) values (${T.asset}, ${T.id}, 'EX-01', '20t excavator', 'earthmoving', 'hours', 4500)`;
      await tx`insert into stock_items (id, tenant_id, sku, name, unit, category) values (${T.item}, ${T.id}, 'MW-50', 'Mineral wool', 'm2', 'material')`;
      await tx`insert into stores (id, tenant_id, code, name, kind) values (${T.store}, ${T.id}, 'YARD', 'Yard', 'central')`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('fills in the task’s cost code and refuses a different one', async () => {
    const [t] = await time(T.task, null);
    expect(t!.cost_code_id).toBe(T.code);
    await time(T.task, T.code);
    expect(await rejects(time(T.task, T.code2))).toMatch(/PT-0001 is on another cost code/);
  });

  it('keeps a task booking on the task’s own project', async () => {
    expect(await rejects(time(T.elsewhere, T.code))).toMatch(/PT-0003 belongs to another project/);
  });

  it('takes any cost code on a task that has none', async () => {
    const [t] = await time(T.loose, T.code2);
    expect(t!.cost_code_id).toBe(T.code2);
  });

  it('books plant usage to a task', async () => {
    const [u] = await as(app, T.id, (tx) => tx`
      insert into plant_usage (tenant_id, asset_id, project_id, cost_code_id, task_id, used_on, quantity, rate_unit, rate, amount, recorded_by)
      values (${T.id}, ${T.asset}, ${T.project}, ${T.code}, ${T.task}, '2026-11-02', 2, 'hour', 4500, 9000, ${T.user}) returning task_id`);
    expect(u!.task_id).toBe(T.task);
    expect(
      await rejects(as(app, T.id, (tx) => tx`
        insert into plant_usage (tenant_id, asset_id, project_id, cost_code_id, task_id, used_on, quantity, rate_unit, rate, amount, recorded_by)
        values (${T.id}, ${T.asset}, ${T.project}, ${T.code2}, ${T.task}, '2026-11-02', 2, 'hour', 4500, 9000, ${T.user})`)),
    ).toMatch(/another cost code/);
  });

  it('keeps a reversing cost entry on the original task', async () => {
    const [ce] = await as(app, T.id, (tx) => tx`
      insert into cost_entries (tenant_id, project_id, cost_code_id, task_id, entry_date, category, description, amount, created_by)
      values (${T.id}, ${T.project}, ${T.code}, ${T.task}, '2026-11-02', 'material', 'Lagging', 1200, ${T.user}) returning id`);
    const [rev] = await as(app, T.id, (tx) => tx`
      insert into cost_entries (tenant_id, project_id, cost_code_id, entry_date, category, description, amount, reverses_id, created_by)
      values (${T.id}, ${T.project}, ${T.code}, '2026-11-03', 'material', 'Reversal', -1200, ${ce!.id}, ${T.user}) returning task_id`);
    expect(rev!.task_id).toBe(T.task);
  });

  it('locks a booked task’s cost code and stops it being deleted', async () => {
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_tasks set cost_code_id = ${T.code2} where id = ${T.task}`))).toMatch(/already booked to PT-0001/);
    await as(app, T.id, (tx) => tx`update pm_tasks set title = 'Lag pipe rack A' where id = ${T.task}`);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from pm_tasks where id = ${T.task}`))).toMatch(/foreign key/);
  });

  it('only issues and returns name a task', async () => {
    expect(
      await rejects(as(owner, T.id, (tx) => tx`
        insert into stock_movements (tenant_id, doc_no, item_id, store_id, kind, quantity, unit_cost, moved_on, task_id, created_by)
        values (${T.id}, 1, ${T.item}, ${T.store}, 'receipt', 1, 10, '2026-11-02', ${T.task}, ${T.user})`)),
    ).toMatch(/another project|stock_movements_task_on_project/);
  });
});
