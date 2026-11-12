// End-to-end smoke test of phase 8 (analytics) through the real API.
// Usage: node analytics.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const roles = { owner: 'owner', finance: 'finance', pm: 'project_manager', foreman: 'site_foreman', viewer: 'viewer' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const project = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'bi-' + Date.now().toString(36)}, 'BI', ${['mod_commercial', 'mod_finance', 'mod_procurement', 'mod_hse']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@bi.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into projects (id, tenant_id, code, name, contract_value) values (${project}, ${tenant}, 'BI-1', 'Analytics project', 1000000)`;
  });
  await sql.end();
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- who may see what
  await call('foreman', 'GET', '/analytics/trends', undefined, 403);
  await call('viewer', 'GET', '/analytics/trends', undefined, 403);
  await call('pm', 'GET', '/analytics/cashflow', undefined, 403);
  await call('pm', 'GET', '/analytics/trends');

  // ---- set up books, a cost, revenue and an overhead
  await call('owner', 'POST', '/finance/setup');
  const accounts = await call('finance', 'GET', '/finance/accounts');
  const acc = (code) => accounts.find((a) => a.code === code).id;
  await call('finance', 'POST', '/finance/journals', { entryDate: today, description: 'Capital', lines: [{ accountId: acc('1000'), debit: '100000.00' }, { accountId: acc('3000'), credit: '100000.00' }] });
  await call('finance', 'POST', '/finance/journals', { entryDate: today, description: 'Sales', lines: [{ accountId: acc('1100'), debit: '40000.00' }, { accountId: acc('4000'), credit: '40000.00' }] });
  await call('finance', 'POST', '/finance/journals', { entryDate: today, description: 'Rent', lines: [{ accountId: acc('6100'), debit: '5000.00' }, { accountId: acc('1000'), credit: '5000.00' }] });
  const ctl = await call('owner', 'POST', `/projects/${project}/cost-codes`, { code: '100', description: 'Labour', budget: '500000.00' });
  const code = ctl.costCodes[0].id;
  await call('pm', 'POST', `/projects/${project}/costs`, { costCodeId: code, entryDate: today, category: 'labour', description: 'Crew', amount: '12500.00' });

  const tr = await call('pm', 'GET', '/analytics/trends?months=3');
  const now = tr.months?.at(-1);
  check('trends cover the requested months', tr.months?.length === 3, JSON.stringify(tr.months?.map((m) => m.month)));
  check('this month: cost, revenue and overheads from the ledger', now?.cost === '12500.00' && now?.revenue === '40000.00' && now?.overheads === '5000.00' && now?.netProfit === '35000.00', JSON.stringify(now));
  check('cost by category', tr.costByCategory?.at(-1)?.labour === '12500.00', JSON.stringify(tr.costByCategory?.at(-1)));
  await call('pm', 'GET', '/analytics/trends?months=99', undefined, 400);

  const cf = await call('finance', 'GET', '/analytics/cashflow?weeks=4');
  check('cash forecast opens at the bank balance', cf.opening === '95000.00' && cf.rows?.length === 4 && cf.closing === '95000.00', JSON.stringify({ opening: cf.opening, closing: cf.closing }));

  // ---- alerts
  await call('pm', 'POST', `/projects/${project}/variations`, { ref: 'VO-01', title: 'Extra lagging', notifiedOn: daysAgo(54), timeBarDays: 56, valueClaimed: '30000.00', costEstimate: '20000.00', costCodeId: code });
  await call('pm', 'POST', '/inventory/items', { sku: 'PPE-1', name: 'Hard hat', unit: 'each', category: 'ppe', reorderLevel: '10', reorderQty: '50' });
  const ids = async (who) => (await call(who, 'GET', '/analytics/alerts')).alerts?.map((a) => a.id) ?? [];
  const owner = await ids('owner');
  const pm = await ids('pm');
  const foreman = await ids('foreman');
  const viewer = await ids('viewer');
  const al = await call('owner', 'GET', '/analytics/alerts');
  const bar = al.alerts?.find((a) => a.id === 'variations.time_bar');
  check('time bar about to lapse is critical, with the claim value', bar?.severity === 'critical' && bar?.amount === '30000.00' && bar?.detail.includes('VO-01 on BI-1: 2 days left'), JSON.stringify(bar));
  check('owner sees finance housekeeping', owner.includes('period.lock'), JSON.stringify(owner));
  check('project manager sees projects but not finance housekeeping', pm.includes('variations.time_bar') && !pm.includes('period.lock'), JSON.stringify(pm));
  check('foreman sees stores, not projects or finance', foreman.includes('stores.reorder') && !foreman.includes('variations.time_bar') && !foreman.includes('period.lock'), JSON.stringify(foreman));
  check('viewer sees no commercial or finance alerts', !viewer.some((id) => /^(variations|valuations|ar|ap|bank|period|po|stores)\./.test(id)), JSON.stringify(viewer));
  check('modules not subscribed raise nothing', !owner.some((id) => /^(people|payroll|plant|crm)\./.test(id)), JSON.stringify(owner));
  check('most severe first', (al.alerts ?? []).every((a, i, all) => i === 0 || ['critical', 'warning', 'info'].indexOf(all[i - 1].severity) <= ['critical', 'warning', 'info'].indexOf(a.severity)));

  console.log(failures ? `\n${failures} ANALYTICS SMOKE CHECK(S) FAILED` : '\nALL ANALYTICS SMOKE CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
