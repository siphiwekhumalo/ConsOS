/**
 * Change orders on subcontracts and purchase orders, and budget revisions
 * (migration 0027), enforced by the database as the app role.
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
  slug: `cc-a-${run}`,
  user: randomUUID(),
  project: randomUUID(),
  other: randomUUID(),
  code: randomUUID(),
  code2: randomUUID(),
  otherCode: randomUUID(),
  supplier: randomUUID(),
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

let changeNo = 0;
const change = (target: { subcontract?: string; po?: string }, amount = 0, project = T.project) =>
  as(app, T.id, (tx) => tx`insert into commitment_changes (tenant_id, project_id, change_no, subcontract_id, po_id, description, amount, created_by)
    values (${T.id}, ${project}, ${++changeNo}, ${target.subcontract ?? null}, ${target.po ?? null}, 'Extra cladding', ${amount}, ${T.user}) returning id`).then((r) => r[0]!.id as string);
const submit = (id: string) => as(app, T.id, (tx) => tx`update commitment_changes set status = 'submitted', submitted_at = now() where id = ${id}`);
const approve = (id: string) => as(app, T.id, (tx) => tx`update commitment_changes set status = 'approved', decided_at = now(), decided_by = ${T.user} where id = ${id}`);

describe.skipIf(!OWNER_URL || !APP_URL)('Commitment change orders and budget revisions (0027)', () => {
  let sc = '';
  let po = '';
  let line = '';

  beforeAll(async () => {
    await migrate(OWNER_URL!, () => {});
    owner = postgres(OWNER_URL!, { max: 1, onnotice: () => {} });
    await as(owner, T.id, async (tx) => {
      await tx`insert into tenants (id, slug, name) values (${T.id}, ${T.slug}, ${T.slug})`;
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${T.user}, ${T.id}, 'pm@x.test', 'PM', 'x', 'project_manager')`;
      await tx`insert into projects (id, tenant_id, code, name) values (${T.project}, ${T.id}, 'P-1', 'One'), (${T.other}, ${T.id}, 'P-2', 'Two')`;
      await tx`insert into cost_codes (id, tenant_id, project_id, code, description, budget) values
        (${T.code}, ${T.id}, ${T.project}, '100', 'Cladding', 100000), (${T.code2}, ${T.id}, ${T.project}, '900', 'Contingency', 50000),
        (${T.otherCode}, ${T.id}, ${T.other}, '100', 'Other', 1)`;
      await tx`insert into suppliers (id, tenant_id, name, is_subcontractor) values (${T.supplier}, ${T.id}, 'Clad SA', true)`;
    });
    app = postgres(APP_URL!, { max: 1, onnotice: () => {} });
    await as(app, T.id, async (tx) => {
      const [s] = await tx`insert into subcontracts (tenant_id, project_id, supplier_id, ref, scope, cost_code_id, contract_value, created_by)
        values (${T.id}, ${T.project}, ${T.supplier}, 'SC-01', 'Cladding', ${T.code}, 100000, ${T.user}) returning id`;
      sc = s!.id;
      const [o] = await tx`insert into purchase_orders (tenant_id, po_no, supplier_id, project_id, order_date, subtotal, vat_total, total, created_by)
        values (${T.id}, 1, ${T.supplier}, ${T.project}, '2026-11-01', 1000, 150, 1150, ${T.user}) returning id`;
      po = o!.id;
      const [l] = await tx`insert into purchase_order_lines (tenant_id, po_id, line_no, description, unit, quantity, unit_price, project_id, cost_code_id, category)
        values (${T.id}, ${po}, 1, 'Sheeting', 'm2', 10, 100, ${T.project}, ${T.code}, 'material') returning id`;
      line = l!.id;
      await tx`update purchase_orders set status = 'submitted' where id = ${po}`;
      await tx`update purchase_orders set status = 'approved', approved_at = now(), approved_by = ${T.user} where id = ${po}`;
    });
  });

  afterAll(async () => {
    await app?.end({ timeout: 5 });
    await owner?.end({ timeout: 5 });
  });

  it('raises change orders only on live subcontracts and orders on the same project', async () => {
    expect(await rejects(change({ subcontract: sc }, 5000))).toMatch(/active subcontracts only/);
    await as(app, T.id, (tx) => tx`update subcontracts set status = 'active' where id = ${sc}`);
    expect(await rejects(change({ subcontract: sc }, 5000, T.other))).toMatch(/another project/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into commitment_changes (tenant_id, project_id, change_no, subcontract_id, po_id, description, created_by)
      values (${T.id}, ${T.project}, 99, ${sc}, ${po}, 'Both', ${T.user})`))).toMatch(/one subcontract or one purchase order/);
  });

  it('applies an approved subcontract change to its value, never below what is certified', async () => {
    // Direct edits stay frozen, even pretending to apply an old change order.
    expect(await rejects(as(app, T.id, (tx) => tx`update subcontracts set contract_value = 150000 where id = ${sc}`))).toMatch(/raise a change order/);
    const up = await change({ subcontract: sc }, 25000);
    await submit(up);
    await approve(up);
    const [s1] = await as(app, T.id, (tx) => tx`select contract_value from subcontracts where id = ${sc}`);
    expect(s1!.contract_value).toBe('125000.00');
    expect(
      await rejects(as(app, T.id, async (tx) => {
        await tx`select set_config('app.applying_change', ${up}, true)`;
        await tx`update subcontracts set contract_value = 999999 where id = ${sc}`;
      })),
    ).toMatch(/raise a change order/);
    // An approved change order is frozen.
    expect(await rejects(as(app, T.id, (tx) => tx`update commitment_changes set amount = 1 where id = ${up}`))).toMatch(/is approved and cannot change/);

    await as(app, T.id, async (tx) => {
      await tx`insert into subcontract_certificates (tenant_id, subcontract_id, cert_no, period_end, work_done_to_date, retention_to_date, net_to_date, amount_due, created_by)
        values (${T.id}, ${sc}, 1, '2026-11-30', 110000, 5500, 104500, 104500, ${T.user})`;
      await tx`update subcontract_certificates set status = 'certified', certified_at = now(), certified_by = ${T.user} where subcontract_id = ${sc}`;
    });
    const down = await change({ subcontract: sc }, -20000);
    await submit(down);
    expect(await rejects(approve(down))).toMatch(/below the 110000.00 already certified/);
  });

  it('changes and adds order lines on approval and recomputes the order totals', async () => {
    const co = await change({ po });
    await as(app, T.id, (tx) => tx`insert into commitment_change_lines (tenant_id, change_id, po_line_id, quantity, unit_price) values (${T.id}, ${co}, ${line}, 12, 100)`);
    expect(
      await rejects(as(app, T.id, (tx) => tx`insert into commitment_change_lines (tenant_id, change_id, description, unit, quantity, unit_price, vat_rate, cost_code_id, category)
        values (${T.id}, ${co}, 'Flashing', 'm', 5, 40, 15, ${T.otherCode}, 'material')`)),
    ).toMatch(/does not belong to this project/);
    await as(app, T.id, (tx) => tx`insert into commitment_change_lines (tenant_id, change_id, description, unit, quantity, unit_price, vat_rate, cost_code_id, category)
      values (${T.id}, ${co}, 'Flashing', 'm', 5, 40, 15, ${T.code}, 'material')`);
    // Lines are still frozen outside a change order.
    expect(await rejects(as(app, T.id, (tx) => tx`update purchase_order_lines set quantity = 50 where id = ${line}`))).toMatch(/raise a change order/);
    await submit(co);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from commitment_change_lines where change_id = ${co}`))).toMatch(/frozen once it is submitted/);
    await approve(co);
    const lines = await as(app, T.id, (tx) => tx`select line_no, quantity, unit_price from purchase_order_lines where po_id = ${po} order by line_no`);
    expect(lines.map((l) => [l.line_no, l.quantity, l.unit_price])).toEqual([[1, '12.000', '100.00'], [2, '5.000', '40.00']]);
    const [o] = await as(app, T.id, (tx) => tx`select subtotal, vat_total, total from purchase_orders where id = ${po}`);
    expect([o!.subtotal, o!.vat_total, o!.total]).toEqual(['1400.00', '210.00', '1610.00']);
  });

  it('never cuts an order line below what was received', async () => {
    await as(app, T.id, async (tx) => {
      const [g] = await tx`insert into goods_receipts (tenant_id, grn_no, po_id, received_on, received_by) values (${T.id}, 1, ${po}, '2026-11-03', ${T.user}) returning id`;
      await tx`insert into goods_receipt_lines (tenant_id, receipt_id, po_line_id, quantity) values (${T.id}, ${g!.id}, ${line}, 8)`;
    });
    const co = await change({ po });
    await as(app, T.id, (tx) => tx`insert into commitment_change_lines (tenant_id, change_id, po_line_id, quantity, unit_price) values (${T.id}, ${co}, ${line}, 6, 100)`);
    await submit(co);
    expect(await rejects(approve(co))).toMatch(/less than already received/);
  });

  it('revises budgets through numbered revisions, at most once per variation', async () => {
    const [v] = await as(app, T.id, (tx) => tx`insert into variations (tenant_id, project_id, ref, title, notified_on, cost_estimate, cost_code_id, created_by)
      values (${T.id}, ${T.project}, 'VO-001', 'Extra cladding', '2026-11-02', 30000, ${T.code}, ${T.user}) returning id`);
    const rev = async (no: number, variation: string | null) =>
      (await as(app, T.id, (tx) => tx`insert into budget_revisions (tenant_id, project_id, revision_no, reason, variation_id, created_by)
        values (${T.id}, ${T.project}, ${no}, 'Fund extra cladding', ${variation}, ${T.user}) returning id`))[0]!.id as string;
    const r1 = await rev(1, v!.id);
    expect(await rejects(as(app, T.id, (tx) => tx`update budget_revisions set status = 'submitted' where id = ${r1}`))).toMatch(/at least one line/);
    expect(await rejects(as(app, T.id, (tx) => tx`insert into budget_revision_lines (tenant_id, revision_id, cost_code_id, amount) values (${T.id}, ${r1}, ${T.otherCode}, 100)`))).toMatch(/does not belong/);
    await as(app, T.id, (tx) => tx`insert into budget_revision_lines (tenant_id, revision_id, cost_code_id, amount) values (${T.id}, ${r1}, ${T.code}, 35000), (${T.id}, ${r1}, ${T.code2}, -5000)`);
    await as(app, T.id, (tx) => tx`update budget_revisions set status = 'submitted' where id = ${r1}`);
    expect(await rejects(as(app, T.id, (tx) => tx`update budget_revisions set status = 'approved', decided_at = now(), decided_by = ${T.user} where id = ${r1}`))).toMatch(/approve the variation/);
    await as(app, T.id, async (tx) => {
      await tx`update variations set status = 'submitted' where id = ${v!.id}`;
      await tx`update variations set status = 'approved', value_approved = 40000, decided_at = now() where id = ${v!.id}`;
    });
    await as(app, T.id, (tx) => tx`update budget_revisions set status = 'approved', decided_at = now(), decided_by = ${T.user} where id = ${r1}`);
    expect(await rejects(as(app, T.id, (tx) => tx`update budget_revision_lines set amount = 1 where revision_id = ${r1}`))).toMatch(/frozen once it is approved/);
    expect(await rejects(as(app, T.id, (tx) => tx`delete from budget_revisions where id = ${r1}`))).toMatch(/cannot be deleted/);

    const r2 = await rev(2, v!.id);
    await as(app, T.id, (tx) => tx`insert into budget_revision_lines (tenant_id, revision_id, cost_code_id, amount) values (${T.id}, ${r2}, ${T.code}, 1000)`);
    await as(app, T.id, (tx) => tx`update budget_revisions set status = 'submitted' where id = ${r2}`);
    expect(await rejects(as(app, T.id, (tx) => tx`update budget_revisions set status = 'approved', decided_at = now(), decided_by = ${T.user} where id = ${r2}`))).toMatch(/duplicate key/);
  });
});
