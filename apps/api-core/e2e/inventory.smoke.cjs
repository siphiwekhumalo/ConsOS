// End-to-end smoke test of phase 7 (inventory & stores) through the real API.
// Usage: node inventory.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
const { createRequire } = require('node:module');
const crypto = require('node:crypto');
const [repo, base, ownerUrl, secret] = process.argv.slice(2);
const postgres = createRequire(`${repo}/packages/db/package.json`)('postgres');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(claims) {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({ ...claims, iss: 'constructos', iat: now, exp: now + 900, sat: now });
  return `${head}.${body}.${crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
}
let failures = 0;
const tokens = {};
async function call(who, method, path, body, expectStatus) {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${tokens[who]}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (expectStatus ? res.status !== expectStatus : !res.ok) {
    failures++;
    console.log(`FAIL ${who} ${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 400)}`);
  }
  return json;
}
function check(label, cond, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ` ${detail}`}`);
}
const today = new Date().toISOString().slice(0, 10);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const users = { owner: crypto.randomUUID(), pm: crypto.randomUUID(), foreman: crypto.randomUUID() };
  const roles = { owner: 'owner', pm: 'project_manager', foreman: 'site_foreman' };
  const project = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'inv-' + Date.now().toString(36)}, 'Inv', ${['mod_commercial', 'mod_finance', 'mod_procurement']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@inv.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into projects (id, tenant_id, code, name, contract_value) values (${project}, ${tenant}, 'IN-1', 'Stores project', 1000000)`;
  });
  await sql.end();
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  await call('owner', 'POST', '/finance/setup');
  const ctl = await call('owner', 'POST', `/projects/${project}/cost-codes`, { code: '200', description: 'Insulation materials', budget: '100000.00' });
  const code = ctl.costCodes[0].id;
  const supplier = await call('owner', 'POST', '/procurement/suppliers', { name: 'Thermal Supplies' });

  await call('foreman', 'POST', '/inventory/items', { sku: 'X', name: 'x', unit: 'ea', category: 'material' }, 403);
  const wool = await call('pm', 'POST', '/inventory/items', { sku: 'MW-50', name: 'Mineral wool 50 mm', unit: 'm2', category: 'material', reorderLevel: '100', reorderQty: '200' });
  await call('pm', 'POST', '/inventory/items', { sku: 'CL-AL', name: 'Aluminium cladding 0.8 mm', unit: 'sheet', category: 'material', reorderLevel: '50' });
  const yard = await call('pm', 'POST', '/inventory/stores', { code: 'YARD', name: 'Central yard', kind: 'central' });
  const site = await call('pm', 'POST', '/inventory/stores', { code: 'IN1-SITE', name: 'IN-1 site store', kind: 'site', projectId: project });

  // ---- buy stock on an order, receive it into the yard, match the invoice
  let po = await call('pm', 'POST', '/procurement/purchase-orders', { supplierId: supplier.id, orderDate: today, lines: [{ description: 'Mineral wool 50 mm', unit: 'm2', quantity: '300', unitPrice: '40.00', stockItemId: wool.id }] });
  await call('pm', 'POST', `/procurement/purchase-orders/${po.id}/transition`, { to: 'submitted' });
  po = await call('owner', 'POST', `/procurement/purchase-orders/${po.id}/transition`, { to: 'approved' });
  await call('foreman', 'POST', `/procurement/purchase-orders/${po.id}/receive`, { receivedOn: today, lines: [{ poLineId: po.lines[0].id, quantity: '300' }] }, 400);
  await call('foreman', 'POST', `/procurement/purchase-orders/${po.id}/receive`, { receivedOn: today, storeId: yard.id, lines: [{ poLineId: po.lines[0].id, quantity: '300' }] });
  let bal = await call('foreman', 'GET', `/inventory/balances?storeId=${yard.id}`);
  check('delivery received into the yard at the order price', bal[0]?.quantity === '300.000' && bal[0]?.value === '12000.00', JSON.stringify(bal[0]));
  const tbAt = async (code) => (await call('owner', 'GET', '/finance/reports/trial-balance')).rows.find((x) => x.code === code);
  let grni = await tbAt('2350');
  check('delivery accrues goods received not invoiced', grni?.credit === '12000.00' && (await tbAt('1400'))?.debit === '12000.00', JSON.stringify(grni));
  const r = await call('owner', 'POST', `/procurement/purchase-orders/${po.id}/invoice`, { invoiceNo: 'TS-881', invoiceDate: today, lines: [{ poLineId: po.lines[0].id, quantity: '300' }] });
  await call('owner', 'POST', `/finance/supplier-invoices/${r.invoiceId}/approve`, {});
  grni = await tbAt('2350');
  check('matched invoice clears GRNI without double-counting stock', (!grni || (Number(grni.debit ?? 0) === 0 && Number(grni.credit ?? 0) === 0)) && (await tbAt('1400'))?.debit === '12000.00', JSON.stringify(grni));

  // ---- transfer to site, issue to the project, return the surplus
  await call('foreman', 'POST', '/inventory/transfers', { fromStoreId: yard.id, toStoreId: site.id, movedOn: today, lines: [{ itemId: wool.id, quantity: '100' }] });
  const iss = await call('foreman', 'POST', '/inventory/issues', { storeId: site.id, projectId: project, costCodeId: code, movedOn: today, issuedTo: 'Lagging crew A', lines: [{ itemId: wool.id, quantity: '80' }] });
  check('issue costs the project at average cost', iss.total === '3200.00', JSON.stringify(iss));
  await call('foreman', 'POST', '/inventory/issues', { storeId: site.id, projectId: project, costCodeId: code, movedOn: today, lines: [{ itemId: wool.id, quantity: '50' }] }, 400); // only 20 left on site
  await call('foreman', 'POST', '/inventory/returns', { storeId: site.id, projectId: project, costCodeId: code, movedOn: today, lines: [{ itemId: wool.id, quantity: '10' }] });
  let controls = await call('owner', 'GET', `/projects/${project}/controls`);
  check('stores issues reach project CVR (net of returns)', controls.summary.costToDate === '2800.00' && controls.costs.some((c) => c.source === 'stores'), controls.summary.costToDate);

  // ---- stocktake
  const cnt = await call('pm', 'POST', '/inventory/counts', { storeId: yard.id, countedOn: today, reason: 'Month-end count', lines: [{ itemId: wool.id, countedQuantity: '195' }] });
  check('stocktake posts the shortage', cnt.adjustments === 1 && cnt.value === '-200.00', JSON.stringify(cnt));

  // ---- the stores ledger and the general ledger agree
  const val = await call('owner', 'GET', '/inventory/reports/valuation');
  const tb = await call('owner', 'GET', '/finance/reports/trial-balance');
  const row = (c) => tb.rows.find((x) => x.code === c);
  check('stock valuation equals the inventory account', val.total === '9000.00' && row('1400')?.debit === '9000.00', JSON.stringify([val.total, row('1400')]));
  check('materials and stock losses in the ledger', row('5010')?.debit === '2800.00' && row('6950')?.debit === '200.00' && tb.balanced, JSON.stringify([row('5010'), row('6950')]));
  const reorder = await call('pm', 'GET', '/inventory/reports/reorder');
  check('reorder list flags items at or below their level', reorder.length === 1 && reorder[0].sku === 'CL-AL' && reorder[0].suggestedOrder === '50.000', JSON.stringify(reorder));
  const moves = await call('foreman', 'GET', `/inventory/movements?itemId=${wool.id}`);
  check('movement history', moves.length === 6, String(moves.length));

  console.log(failures === 0 ? '\nALL INVENTORY SMOKE CHECKS PASSED' : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
