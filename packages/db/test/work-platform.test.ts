/**
 * Work management platform guarantees (migrations 0018 roles, 0019 work platform),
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
const T = { id: randomUUID(), slug: `wk-a-${run}`, a: randomUUID(), b: randomUUID(), client: randomUUID(), site: randomUUID() };
const OTHER = { id: randomUUID(), slug: `wk-b-${run}`, client: randomUUID(), site: randomUUID() };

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

const catalogue = (status = 'draft', customer: string | null = T.client) =>
  as(app, T.id, async (tx) => {
    const [c] = await tx`insert into pm_rate_catalogues (tenant_id, name, customer_id, effective_from, created_by) values (${T.id}, 'Rates', ${customer}, '2026-11-01', ${T.a}) returning id`;
    return c!.id as string;
  }).then(async (id) => {
    if (status !== 'draft') {
      await as(app, T.id, (tx) => tx`insert into pm_rate_items (tenant_id, catalogue_id, rate_key, discipline, unit, unit_price) values (${T.id}, ${id}, 'rate_build_structure', 'scaffolding', 'm3', 10)`);
      await as(app, T.id, (tx) => tx`update pm_rate_catalogues set status = ${status === 'retired' ? 'active' : status} where id = ${id}`);
      if (status === 'retired') await as(app, T.id, (tx) => tx`update pm_rate_catalogues set status = 'retired' where id = ${id}`);
    }
    return id;
  });

describe.skipIf(!OWNER_URL || !APP_URL)('work management platform (0018, 0019)', () => {
  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    for (const t of [T, OTHER]) {
      await as(owner, t.id, async (tx) => {
        await tx`insert into tenants (id, slug, name) values (${t.id}, ${t.slug}, ${t.slug})`;
        await tx`insert into customers (id, tenant_id, name) values (${t.client}, ${t.id}, 'Plant Co')`;
        await tx`insert into pm_sites (id, tenant_id, customer_id, name) values (${t.site}, ${t.id}, ${t.client}, 'North plant')`;
      });
    }
    await as(owner, T.id, (tx) => tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.a}, ${T.id}, 'a@x.test', 'A', 'x', 'admin'), (${T.b}, ${T.id}, 'b@x.test', 'B', 'x', 'project_manager')`);
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('keeps each organisation’s sites to itself', async () => {
    const mine = await as(app, T.id, (tx) => tx`select id from pm_sites`);
    expect(mine.map((r) => r.id)).toEqual([T.site]);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_units (tenant_id, site_id, number) values (${T.id}, ${OTHER.site}, '050')`))).toMatch(/foreign key/);
  });

  it('unit numbers are unique per site and never blank', async () => {
    await as(app, T.id, (tx) => tx`insert into pm_units (tenant_id, site_id, number, complexity_class) values (${T.id}, ${T.site}, '050', 'C')`);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_units (tenant_id, site_id, number) values (${T.id}, ${T.site}, '050')`))).toMatch(/duplicate key/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_units (tenant_id, site_id, number) values (${T.id}, ${T.site}, '  ')`))).toMatch(/check constraint/);
  });

  it('tier 2 must be above tier 1, signed by two different people', async () => {
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_site_approval_limits (tenant_id, site_id, tier1_user_id, tier1_limit, tier2_user_id, tier2_limit) values (${T.id}, ${T.site}, ${T.a}, 1000, ${T.b}, 1000)`))).toMatch(/check constraint/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_site_approval_limits (tenant_id, site_id, tier1_user_id, tier1_limit, tier2_user_id, tier2_limit) values (${T.id}, ${T.site}, ${T.a}, 1000, ${T.a}, 5000)`))).toMatch(/check constraint/);
    await as(app, T.id, (tx) => tx`insert into pm_site_approval_limits (tenant_id, site_id, tier1_user_id, tier1_limit, tier2_user_id, tier2_limit) values (${T.id}, ${T.site}, ${T.a}, 1000, ${T.b}, 5000)`);
  });

  it('a stand-in never covers for themselves, and dates run forwards', async () => {
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_approval_delegations (tenant_id, from_user_id, to_user_id, starts_on, ends_on, created_by) values (${T.id}, ${T.a}, ${T.a}, '2026-11-01', '2026-11-05', ${T.a})`))).toMatch(/check constraint/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_approval_delegations (tenant_id, from_user_id, to_user_id, starts_on, ends_on, created_by) values (${T.id}, ${T.a}, ${T.b}, '2026-11-05', '2026-11-01', ${T.a})`))).toMatch(/check constraint/);
  });

  it('a draft catalogue needs rates before it goes live', async () => {
    const id = await catalogue();
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_rate_catalogues set status = 'active' where id = ${id}`))).toMatch(/needs rates/);
    await as(app, T.id, (tx) => tx`delete from pm_rate_catalogues where id = ${id}`);
  });

  it('freezes a live catalogue’s rates, client and date', async () => {
    const id = await catalogue('active');
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_rate_items set unit_price = 99 where catalogue_id = ${id}`))).toMatch(/in use/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_rate_items (tenant_id, catalogue_id, rate_key, discipline, unit, unit_price) values (${T.id}, ${id}, 'rate_hire_structure', 'scaffolding', 'm3', 1)`))).toMatch(/in use/);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from pm_rate_items where catalogue_id = ${id}`))).toMatch(/in use/);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_rate_catalogues set effective_from = '2026-12-01' where id = ${id}`))).toMatch(/cannot change client or date/);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from pm_rate_catalogues where id = ${id}`))).toMatch(/only a draft/);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_rate_catalogues set status = 'draft' where id = ${id}`))).toMatch(/cannot go from active back to draft/);
  });

  it('only one live catalogue per client', async () => {
    const second = await catalogue();
    await as(app, T.id, (tx) => tx`insert into pm_rate_items (tenant_id, catalogue_id, rate_key, discipline, unit, unit_price) values (${T.id}, ${second}, 'rate_build_structure', 'scaffolding', 'm3', 11)`);
    expect(await rejects(as(app, T.id, (tx) => tx`update pm_rate_catalogues set status = 'active' where id = ${second}`))).toMatch(/duplicate key/);
    // Our standard (no client) catalogue is separate.
    await catalogue('active', null);
  });

  it('rate keys are unique per category and work type, and never negative', async () => {
    const id = await catalogue();
    const add = (category: string, workType: string, price = 1) =>
      as(app, T.id, (tx) => tx`insert into pm_rate_items (tenant_id, catalogue_id, rate_key, category, work_type, discipline, unit, unit_price) values (${T.id}, ${id}, 'rate_build_structure', ${category}, ${workType}, 'scaffolding', 'm3', ${price})`);
    await add('tower', '');
    await add('tower', 'shutdown');
    expect(await rejects(add('tower', 'shutdown'))).toMatch(/duplicate key/);
    expect(await rejects(add('birdcage', 'outage'))).toMatch(/check constraint/);
    expect(await rejects(add('birdcage', '', -1))).toMatch(/check constraint/);
  });

  it('PINs are stored only as a salted hash', async () => {
    expect(await rejects(as(app, T.id, (tx) => tx`insert into pm_signing_pins (tenant_id, user_id, salt, pin_hash, set_by) values (${T.id}, ${T.b}, 'abcdefabcdefabcdef', '12345', ${T.a})`))).toMatch(/check constraint/);
  });

  it('only configurable built-in roles can be overridden', async () => {
    await as(app, T.id, (tx) => tx`insert into roles (tenant_id, key, name, is_system, permissions) values (${T.id}, 'finance', 'Finance', true, '{pm.view}')`);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into roles (tenant_id, key, name, is_system) values (${T.id}, 'owner', 'Owner', true)`))).toMatch(/check constraint/);
    const [r] = await as(app, T.id, (tx) => tx`insert into roles (tenant_id, key, name, permissions) values (${T.id}, 'planner', 'Planner', '{pm.view}') returning id`);
    await as(app, T.id, (tx) => tx`update users set custom_role_id = ${r!.id} where id = ${T.b}`);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from roles where id = ${r!.id}`))).toMatch(/foreign key/);
  });
});
