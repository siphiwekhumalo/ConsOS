/**
 * Inventory guarantees (migration 0013), enforced by the database as the app role.
 * Required env: DATABASE_URL_OWNER, DATABASE_URL_APP
 */
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';

const OWNER_URL = process.env.DATABASE_URL_OWNER;
const APP_URL = process.env.DATABASE_URL_APP;

const run = Date.now().toString(36);
const T = { id: randomUUID(), slug: `inv-a-${run}`, user: randomUUID(), p1: randomUUID(), p2: randomUUID(), c1: randomUUID(), c2: randomUUID(), item: randomUUID(), yard: randomUUID(), site: randomUUID() };
const OTHER = { id: randomUUID(), slug: `inv-b-${run}` };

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

let doc = 0;
const move = (store: string, kind: string, qty: number, extra: { cost?: number | null; project?: string; code?: string; other?: string } = {}) =>
  as(app, T.id, (tx) => tx`
    insert into stock_movements (tenant_id, doc_no, item_id, store_id, kind, quantity, unit_cost, moved_on, project_id, cost_code_id, other_store_id, created_by)
    values (${T.id}, ${++doc}, ${T.item}, ${store}, ${kind}, ${qty}, ${extra.cost ?? null}, '2026-11-10', ${extra.project ?? null}, ${extra.code ?? null}, ${extra.other ?? null}, ${T.user})
    returning unit_cost, value`);
const balance = (store: string) => as(app, T.id, (tx) => tx`select quantity, value, avg_cost from stock_balances where item_id = ${T.item} and store_id = ${store}`);

describe.skipIf(!OWNER_URL || !APP_URL)('inventory (0013)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    for (const t of [T, OTHER]) await as(owner, t.id, (tx) => tx`insert into tenants (id, slug, name) values (${t.id}, ${t.slug}, ${t.slug})`);
    await as(owner, T.id, async (tx) => {
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.user}, ${T.id}, 'store@x.test', 'Store', 'x', 'site_foreman')`;
      await tx`insert into projects (id, tenant_id, code, name) values (${T.p1}, ${T.id}, 'P-1', 'One'), (${T.p2}, ${T.id}, 'P-2', 'Two')`;
      await tx`insert into cost_codes (id, tenant_id, project_id, code, description) values (${T.c1}, ${T.id}, ${T.p1}, '200', 'Materials'), (${T.c2}, ${T.id}, ${T.p2}, '200', 'Materials')`;
      await tx`insert into stock_items (id, tenant_id, sku, name, unit, category) values (${T.item}, ${T.id}, 'MW-50', 'Mineral wool 50 mm', 'm2', 'material')`;
      await tx`insert into stores (id, tenant_id, code, name, kind) values (${T.yard}, ${T.id}, 'YARD', 'Central yard', 'central')`;
      await tx`insert into stores (id, tenant_id, code, name, kind, project_id) values (${T.site}, ${T.id}, 'P1-SITE', 'P-1 site store', 'site', ${T.p1})`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('values receipts at weighted-average cost', async () => {
    expect(await rejects(move(T.yard, 'receipt', 10))).toMatch(/needs a unit cost/);
    await move(T.yard, 'receipt', 100, { cost: 40 });
    await move(T.yard, 'receipt', 50, { cost: 46 });
    expect((await balance(T.yard))[0]).toMatchObject({ quantity: '150.000', value: '6300.00', avg_cost: '42.0000' });
  });

  it('costs issues at the average, and never lets stock go negative', async () => {
    const [m] = await move(T.yard, 'issue', -30, { project: T.p1, code: T.c1 });
    expect(m).toMatchObject({ unit_cost: '42.0000', value: '-1260.00' });
    expect(await rejects(move(T.yard, 'issue', -500, { project: T.p1, code: T.c1 }))).toMatch(/only 120.000 in stock in YARD/);
    expect(await rejects(move(T.yard, 'issue', -1, { project: T.p1, code: T.c2 }))).toMatch(/cost code does not belong/);
  });

  it('lets a site store issue only to its own project', async () => {
    await move(T.yard, 'transfer_out', -20, { other: T.site });
    await move(T.site, 'transfer_in', 20, { cost: 42, other: T.yard });
    expect(await rejects(move(T.site, 'issue', -1, { project: T.p2, code: T.c2 }))).toMatch(/only issues to its own project/);
    await move(T.site, 'issue', -5, { project: T.p1, code: T.c1 });
  });

  it('takes the exact remaining value with the last unit', async () => {
    await as(owner, T.id, (tx) => tx`insert into stock_items (id, tenant_id, sku, name, unit, category) values (${randomUUID()}, ${T.id}, 'X', 'x', 'ea', 'consumable')`);
    const [b] = await balance(T.yard);
    const [m] = await move(T.yard, 'issue', -Number(b!.quantity), { project: T.p1, code: T.c1 });
    expect(m!.value).toBe(`-${b!.value}`);
    expect((await balance(T.yard))[0]).toMatchObject({ quantity: '0.000', value: '0.00', avg_cost: '0.0000' });
  });

  it('keeps movements append-only and balances out of reach of the app', async () => {
    expect(await rejects(as(app, T.id, (tx) => tx`update stock_movements set quantity = 1 where item_id = ${T.item}`))).toMatch(/permission denied/);
    expect(await rejects(as(app, T.id, (tx) => tx`update stock_balances set quantity = 999 where item_id = ${T.item}`))).toMatch(/permission denied/);
  });

  it('isolates stock between tenants', async () => {
    for (const table of ['stock_items', 'stores', 'stock_balances', 'stock_movements']) {
      expect(await as(app, OTHER.id, (tx) => tx`select 1 from ${tx(table)} where tenant_id = ${T.id}`), table).toHaveLength(0);
    }
  });
});
