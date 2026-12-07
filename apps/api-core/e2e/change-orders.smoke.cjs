// End-to-end smoke: change orders on subcontracts and purchase orders, and budget revisions.
// Usage: node change-orders.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
const { createRequire } = require('node:module');
const crypto = require('node:crypto');
const [repo, base, ownerUrl, secret] = process.argv.slice(2);
const postgres = createRequire(`${repo}/packages/db/package.json`)('postgres');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(claims) {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ ...claims, iss: 'constructos', iat: now, exp: now + 900 });
  return `${head}.${body}.${crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
}

let failures = 0;
const tokens = {};
async function call(who, method, path, body, expectStatus) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  const ok = expectStatus ? res.status === expectStatus : res.ok;
  if (!ok) {
    failures++;
    console.log(`FAIL ${who} ${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 400)}`);
  }
  return json;
}
function check(label, cond, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ` ${detail}`}`);
}

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const users = { owner: crypto.randomUUID(), pm: crypto.randomUUID(), finance: crypto.randomUUID(), foreman: crypto.randomUUID() };
  const roles = { owner: 'owner', pm: 'project_manager', finance: 'finance', foreman: 'site_foreman' };
  const project = crypto.randomUUID();
  const code = crypto.randomUUID();
  const contingency = crypto.randomUUID();
  const supplier = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'co-' + Date.now().toString(36)}, 'Change orders', ${['mod_finance', 'mod_procurement', 'mod_commercial']})`;
    for (const k of Object.keys(users)) {
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@co.test'}, ${k}, 'x', ${roles[k]})`;
    }
    await tx`insert into projects (id, tenant_id, code, name, contract_value) values (${project}, ${tenant}, 'CO-1', 'Boiler house', 5000000)`;
    await tx`insert into cost_codes (id, tenant_id, project_id, code, description, budget) values
      (${code}, ${tenant}, ${project}, '300', 'Cladding', 400000), (${contingency}, ${tenant}, ${project}, '900', 'Contingency', 100000)`;
    await tx`insert into suppliers (id, tenant_id, name, is_subcontractor) values (${supplier}, ${tenant}, 'Clad Works', true)`;
  });
  await sql.end();
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- subcontract change order
  let sc = await call('pm', 'POST', '/procurement/subcontracts', { projectId: project, supplierId: supplier, ref: 'SC-01', scope: 'Cladding', costCodeId: code, contractValue: '200000.00' });
  await call('pm', 'POST', `/procurement/subcontracts/${sc.id}/transition`, { to: 'active' });
  await call('pm', 'PATCH', `/procurement/subcontracts/${sc.id}`, { contractValue: '250000.00' }, 409);
  await call('foreman', 'POST', '/procurement/change-orders', { subcontractId: sc.id, description: 'x', amount: '1.00' }, 403);
  let r = await call('pm', 'POST', '/procurement/change-orders', { subcontractId: sc.id, description: 'Clad the extra stair core', amount: '35000.00' });
  const co1 = r.created;
  check('first change order is CO-001', co1?.ref === 'CO-001', JSON.stringify(co1));
  check('pending change shows in the story', r.story?.pendingChanges === '35000.00' && r.story.revisedValue === '200000.00' && r.story.projectedValue === '235000.00', JSON.stringify(r.story));
  await call('pm', 'POST', `/procurement/change-orders/${co1.id}/transition`, { to: 'submitted' });
  await call('pm', 'POST', `/procurement/change-orders/${co1.id}/transition`, { to: 'approved' }, 403); // raised it
  r = await call('finance', 'POST', `/procurement/change-orders/${co1.id}/transition`, { to: 'approved' });
  check('approving applies the change to the subcontract', r.story?.revisedValue === '235000.00' && r.story.originalValue === '200000.00' && r.changes[0].status === 'approved', JSON.stringify(r.story));
  sc = await call('pm', 'GET', `/procurement/subcontracts/${sc.id}`);
  check('subcontract value revised', sc.contractValue === '235000.00', sc.contractValue);
  await call('pm', 'PATCH', `/procurement/change-orders/${co1.id}`, { amount: '1.00' }, 409);

  // ---- purchase order change order
  const line = (description, quantity, unitPrice) => ({ description, unit: 'm2', quantity, unitPrice, vatRate: '15', projectId: project, costCodeId: code, category: 'material' });
  let po = await call('pm', 'POST', '/procurement/purchase-orders', { supplierId: supplier, projectId: project, orderDate: '2026-11-02', lines: [line('Sheeting', '100', '200.00')] });
  await call('pm', 'POST', `/procurement/purchase-orders/${po.id}/transition`, { to: 'submitted' });
  po = await call('owner', 'POST', `/procurement/purchase-orders/${po.id}/transition`, { to: 'approved' });
  const l1 = po.lines[0];
  await call('pm', 'POST', `/procurement/purchase-orders/${po.id}/receive`, { receivedOn: '2026-11-04', lines: [{ poLineId: l1.id, quantity: '60' }] });
  // Below what was received is refused up front.
  await call('pm', 'POST', '/procurement/change-orders', { poId: po.id, description: 'Cut', lines: [{ poLineId: l1.id, quantity: '50', unitPrice: '200.00' }] }, 400);
  r = await call('pm', 'POST', '/procurement/change-orders', {
    poId: po.id,
    description: 'More sheeting and flashings',
    lines: [{ poLineId: l1.id, quantity: '120', unitPrice: '200.00' }, { description: 'Flashing', unit: 'm', quantity: '40', unitPrice: '50.00', vatRate: '15', costCodeId: code, category: 'material' }],
  });
  const co2 = r.created;
  check('order change numbered per project and priced as the difference', co2?.ref === 'CO-002' && r.changes.find((c) => c.id === co2.id)?.amount === '6000.00', JSON.stringify(r.changes?.[0]));
  await call('pm', 'POST', `/procurement/change-orders/${co2.id}/transition`, { to: 'submitted' });
  r = await call('finance', 'POST', `/procurement/change-orders/${co2.id}/transition`, { to: 'approved', note: 'Agreed with buyer' });
  po = await call('pm', 'GET', `/procurement/purchase-orders/${po.id}`);
  check('order lines changed and added', po.lines.length === 2 && po.lines[0].quantity === '120.000' && po.lines[1].description === 'Flashing', JSON.stringify(po.lines.map((l) => [l.lineNo, l.quantity])));
  check('order totals recomputed', po.subtotal === '26000.00' && po.vatTotal === '3900.00' && po.total === '29900.00', `${po.subtotal} ${po.vatTotal} ${po.total}`);
  check('order story', r.story?.originalValue === '20000.00' && r.story.approvedChanges === '6000.00', JSON.stringify(r.story));
  // A rejected change needs a reason.
  r = await call('pm', 'POST', '/procurement/change-orders', { subcontractId: sc.id, description: 'Remove canopy', amount: '-5000.00' });
  await call('pm', 'POST', `/procurement/change-orders/${r.created.id}/transition`, { to: 'submitted' });
  await call('finance', 'POST', `/procurement/change-orders/${r.created.id}/transition`, { to: 'rejected' }, 400);
  await call('finance', 'POST', `/procurement/change-orders/${r.created.id}/transition`, { to: 'rejected', note: 'Canopy stays' });
  const all = await call('pm', 'GET', `/procurement/change-orders?projectId=${project}`);
  check('project register lists every change order', all.changes?.length === 3 && all.changes.map((c) => c.ref).join() === 'CO-003,CO-002,CO-001', JSON.stringify(all.changes?.map((c) => c.ref)));

  // ---- CVR commitments follow the changes
  let c = await call('pm', 'GET', `/projects/${project}/controls`);
  const cl = c.costCodes.find((x) => x.id === code);
  // subcontract 235000 + order (26000 - 60*200 invoiced? no: nothing invoiced) = 235000 + 26000
  check('commitments include approved changes', cl?.committed === '261000.00', cl?.committed);

  // ---- budget revisions
  const vo = await call('pm', 'POST', `/projects/${project}/variations`, { ref: 'VO-001', title: 'Extra stair core', notifiedOn: '2026-11-01', valueClaimed: '60000.00', costEstimate: '35000.00', costCodeId: code });
  const vid = vo.variations.find((v) => v.ref === 'VO-001').id;
  await call('pm', 'POST', `/projects/${project}/variations/${vid}/transition`, { to: 'submitted' });
  c = await call('finance', 'POST', `/projects/${project}/variations/${vid}/transition`, { to: 'approved' });
  check('approved variation still budgets automatically', c.costCodes.find((x) => x.id === code).variationBudget === '35000.00' && c.revisableVariations.some((v) => v.id === vid));
  await call('foreman', 'POST', `/projects/${project}/budget-revisions`, { reason: 'x', lines: [{ costCodeId: code, amount: '1.00' }] }, 403);
  c = await call('pm', 'POST', `/projects/${project}/budget-revisions`, {
    reason: 'Fund VO-001 and top up from contingency',
    variationId: vid,
    lines: [{ costCodeId: code, amount: '45000.00' }, { costCodeId: contingency, amount: '-10000.00' }],
  });
  const br = c.created;
  check('budget revision BR-001 drafted', br?.ref === 'BR-001' && c.budgetRevisions[0].net === '35000.00' && !c.budgetRevisions[0].transfer, JSON.stringify(c.budgetRevisions?.[0]));
  await call('pm', 'POST', `/projects/${project}/budget-revisions/${br.id}/transition`, { to: 'submitted' });
  await call('pm', 'POST', `/projects/${project}/budget-revisions/${br.id}/transition`, { to: 'approved' }, 403);
  c = await call('finance', 'POST', `/projects/${project}/budget-revisions/${br.id}/transition`, { to: 'approved' });
  const a = c.costCodes.find((x) => x.id === code);
  const k = c.costCodes.find((x) => x.id === contingency);
  check('revision replaces the variation budget', a.variationBudget === '0.00' && a.revisionBudget === '45000.00' && a.revisedBudget === '445000.00', JSON.stringify(a));
  check('contingency drawn down', k.revisedBudget === '90000.00', k.revisedBudget);
  check('variation no longer awaiting a revision', !c.revisableVariations.some((v) => v.id === vid));
  await call('pm', 'DELETE', `/projects/${project}/budget-revisions/${br.id}`, undefined, 409);
  // A pure transfer.
  c = await call('pm', 'POST', `/projects/${project}/budget-revisions`, { reason: 'Move contingency', lines: [{ costCodeId: code, amount: '5000.00' }, { costCodeId: contingency, amount: '-5000.00' }] });
  check('transfer recognised', c.budgetRevisions.find((x) => x.id === c.created.id)?.transfer === true);
  c = await call('pm', 'DELETE', `/projects/${project}/budget-revisions/${c.created.id}`);
  check('draft revision deleted', c.budgetRevisions.length === 1);

  console.log(failures ? `\n${failures} failure(s)` : '\nall change order checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
