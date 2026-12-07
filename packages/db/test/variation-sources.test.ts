/**
 * Variations raised from RFIs, site instructions and issues (migration 0026),
 * enforced by the database as the app role.
 * Required env: DATABASE_URL_OWNER, DATABASE_URL_APP
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';

const OWNER_URL = process.env.DATABASE_URL_OWNER;
const APP_URL = process.env.DATABASE_URL_APP;

const run = Date.now().toString(36);
const T = { id: randomUUID(), slug: `vs-a-${run}`, user: randomUUID(), project: randomUUID(), other: randomUUID() };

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

let n = 0;
const variation = (project = T.project) =>
  as(app, T.id, (tx) => tx`insert into variations (tenant_id, project_id, ref, title, notified_on, created_by)
    values (${T.id}, ${project}, ${`VO-${++n}`}, 'Extra lagging', '2026-11-02', ${T.user}) returning id`).then((r) => r[0]!.id as string);
const query = (status: 'open' | 'closed' = 'open') =>
  as(app, T.id, (tx) => tx`insert into field_queries (tenant_id, kind, query_no, project_id, subject, party, raised_on, status, response, responded_on, raised_by)
    values (${T.id}, 'si', ${++n}, ${T.project}, 'Add cladding to line 4', 'Client engineer', '2026-11-01', ${status},
      ${status === 'closed' ? 'Proceed' : null}, ${status === 'closed' ? '2026-11-02' : null}, ${T.user}) returning id`).then((r) => r[0]!.id as string);
const risk = (kind: 'risk' | 'issue') =>
  as(app, T.id, (tx) => tx`insert into pm_risks (tenant_id, risk_no, project_id, kind, title, likelihood, impact, created_by)
    values (${T.id}, ${++n}, ${T.project}, ${kind}, 'Scaffold late', 3, 3, ${T.user}) returning id`).then((r) => r[0]!.id as string);

describe.skipIf(!OWNER_URL || !APP_URL)('Variation sources (0026)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    await as(owner, T.id, async (tx) => {
      await tx`insert into tenants (id, slug, name) values (${T.id}, ${T.slug}, ${T.slug})`;
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.user}, ${T.id}, 'pm@x.test', 'PM', 'x', 'project_manager')`;
      await tx`insert into projects (id, tenant_id, code, name) values (${T.project}, ${T.id}, 'P-1', 'One'), (${T.other}, ${T.id}, 'P-2', 'Two')`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });

  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('links a query to a variation on its own project, once', async () => {
    const q = await query();
    const elsewhere = await variation(T.other);
    expect(await rejects(as(app, T.id, (tx) => tx`update field_queries set variation_id = ${elsewhere} where id = ${q}`))).toMatch(/is on another project/);
    const v = await variation();
    await as(app, T.id, (tx) => tx`update field_queries set variation_id = ${v} where id = ${q}`);
    const v2 = await variation();
    expect(await rejects(as(app, T.id, (tx) => tx`update field_queries set variation_id = ${v2} where id = ${q}`))).toMatch(/already been raised as a variation/);
    expect(await rejects(as(app, T.id, (tx) => tx`update field_queries set variation_id = null where id = ${q}`))).toMatch(/already been raised as a variation/);
    // Editing the query itself still works.
    await as(app, T.id, (tx) => tx`update field_queries set detail = 'Lines 4 and 5' where id = ${q}`);
  });

  it('gives a variation at most one source', async () => {
    const [v, q1, q2, i] = [await variation(), await query(), await query(), await risk('issue')];
    await as(app, T.id, (tx) => tx`update field_queries set variation_id = ${v} where id = ${q1}`);
    expect(await rejects(as(app, T.id, (tx) => tx`update field_queries set variation_id = ${v} where id = ${q2}`))).toMatch(/duplicate key/);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_risks set variation_id = ${v} where id = ${i}`))).toMatch(/already comes from another/);
  });

  it('turns issues, not risks, into variations', async () => {
    const [rv, r] = [await variation(), await risk('risk')];
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_risks set variation_id = ${rv} where id = ${r}`))).toMatch(/pm_risks_variation_issue/);
    const i = await risk('issue');
    const v = await variation();
    await as(app, T.id, (tx) => tx`update pm_risks set variation_id = ${v} where id = ${i}`);
  });

  it('lets a closed query be linked, and nothing else about it change', async () => {
    const q = await query('closed');
    expect(await rejects(as(app, T.id, (tx) => tx`update field_queries set detail = 'changed' where id = ${q}`))).toMatch(/closed and cannot change/);
    const cv = await variation();
    expect(await rejects(as(app, T.id, (tx) => tx`update field_queries set variation_id = ${cv}, detail = 'x' where id = ${q}`))).toMatch(/closed and cannot change/);
    await as(app, T.id, (tx) => tx`update field_queries set variation_id = ${cv} where id = ${q}`);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from field_queries where id = ${q}`))).toMatch(/closed and cannot change|permission denied/);
  });
});
