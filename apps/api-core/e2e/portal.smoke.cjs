// End-to-end smoke test of the client portal (and its security), RFIs and estimating.
// Usage: node portal.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
    console.log(`FAIL ${who} ${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
  }
  return json;
}
function check(label, cond, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ` ${detail}`}`);
}
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const roles = { pm: 'project_manager', foreman: 'site_foreman', client: 'client', other: 'client' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const [p1, p2] = [crypto.randomUUID(), crypto.randomUUID()];
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'pt-' + Date.now().toString(36)}, 'Portal', ${['mod_commercial', 'mod_finance', 'mod_field', 'mod_estimating', 'mod_portal', 'mod_hse', 'mod_procurement']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@pt.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into projects (id, tenant_id, code, name, contract_value) values (${p1}, ${tenant}, 'PT-1', 'Shared project', 1000000), (${p2}, ${tenant}, 'PT-2', 'Private project', 2000000)`;
  });
  await sql.end();
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- a client account reaches the portal and nothing else
  const me = await call('client', 'GET', '/me');
  check('client can ask who they are', me.user?.role === 'client', JSON.stringify(me).slice(0, 120));
  for (const path of ['/projects', `/projects/${p1}/controls`, `/projects/${p1}/diary`, '/files', '/estimates', '/finance/accounts', '/pm/tasks', '/field/queries', '/estimating/rates', '/analytics/alerts', '/audit/events', '/users', '/portal/access', '/hse/incidents', '/procurement/purchase-orders']) {
    await call('client', 'GET', path, undefined, 403);
  }
  check('client is refused by every internal endpoint', failures === 0);
  let mine = await call('client', 'GET', '/portal/projects');
  check('client sees no projects until one is shared', Array.isArray(mine) && mine.length === 0, JSON.stringify(mine));
  await call('pm', 'POST', '/portal/access', { userId: users.foreman, projectId: p1 }, 400); // staff are not portal users
  await call('pm', 'POST', '/portal/access', { userId: users.client, projectId: p1 });
  mine = await call('client', 'GET', '/portal/projects');
  check('client sees only the shared project', mine.length === 1 && mine[0].code === 'PT-1', JSON.stringify(mine.map((m) => m.code)));
  await call('client', 'GET', `/portal/projects/${p2}`, undefined, 403);
  await call('other', 'GET', `/portal/projects/${p1}`, undefined, 403); // another client
  const detail = await call('client', 'GET', `/portal/projects/${p1}`);
  const text = JSON.stringify(detail);
  check('portal shows no internal cost or margin', !/internal|costToDate|margin|costCode|budget|unitPrice/i.test(text), text.slice(0, 200));
  const staffView = await call('pm', 'GET', '/portal/projects');
  check('staff see every project in the portal', staffView.length === 2);

  // ---- milestone sign-off
  const ms = await call('pm', 'POST', '/pm/milestones', { projectId: p1, name: 'Scaffold handed over', dueOn: day(-10) });
  await call('client', 'POST', `/portal/milestones/${ms.id}/signoff`, { decision: 'accepted' }, 409); // not requested
  await call('pm', 'POST', `/portal/milestones/${ms.id}/request-signoff`, undefined, 400); // not complete yet
  await call('pm', 'POST', `/pm/milestones/${ms.id}/complete`, { completedOn: day(0) });
  await call('pm', 'POST', `/portal/milestones/${ms.id}/request-signoff`);
  await call('pm', 'POST', `/portal/milestones/${ms.id}/signoff`, { decision: 'accepted' }, 403); // staff cannot sign for the client
  await call('client', 'POST', `/portal/milestones/${ms.id}/signoff`, { decision: 'rejected' }, 400); // needs a reason
  let after = await call('client', 'POST', `/portal/milestones/${ms.id}/signoff`, { decision: 'rejected', comment: 'Handrail missing on level 3' });
  check('client rejects with a reason', after[0].signoff === 'rejected' && after[0].history[0].comment === 'Handrail missing on level 3', JSON.stringify(after[0]));
  await call('pm', 'POST', `/portal/milestones/${ms.id}/request-signoff`);
  after = await call('client', 'POST', `/portal/milestones/${ms.id}/signoff`, { decision: 'accepted' });
  check('client accepts after the fix; history kept', after[0].signoff === 'accepted' && after[0].history.length === 2, JSON.stringify(after[0].history));
  await call('pm', 'POST', `/portal/milestones/${ms.id}/request-signoff`, undefined, 409); // already accepted

  // ---- RFIs and site instructions
  const q = await call('foreman', 'POST', '/field/queries', { kind: 'rfi', projectId: p1, subject: 'Insulation thickness?', party: 'Engineer', raisedOn: day(5), requiredBy: day(1) });
  check('RFI numbered and overdue', q.ref === 'RFI-001' && q.overdue === true, JSON.stringify(q).slice(0, 160));
  await call('foreman', 'POST', `/field/queries/${q.id}/close`, undefined, 403);
  await call('pm', 'POST', `/field/queries/${q.id}/close`, undefined, 400); // not answered
  const ans = await call('foreman', 'POST', `/field/queries/${q.id}/answer`, { response: '100 mm', respondedOn: day(2), costImpact: true, timeImpactDays: 2 });
  check('answered with impact', ans.status === 'answered' && ans.costImpact && ans.timeImpactDays === 2 && ans.daysOpen === 3, JSON.stringify(ans).slice(0, 200));
  await call('pm', 'POST', `/field/queries/${q.id}/close`);
  await call('foreman', 'PATCH', `/field/queries/${q.id}`, { subject: 'Changed' }, 409); // closed is frozen
  const si = await call('foreman', 'POST', '/field/queries', { kind: 'si', projectId: p1, subject: 'Add valve boxes', party: 'Engineer', raisedOn: day(0) });
  check('site instructions numbered separately', si.ref === 'SI-001');

  // ---- estimating: rate, takeoff, price into the estimate
  const rate = await call('pm', 'POST', '/estimating/rates', { code: 'MW50', description: 'Mineral wool 50 mm', unit: 'm', category: 'insulation', labourHours: '0.5', materialCost: '100', wastePct: '10', plantCost: '20', subcontractCost: '0' });
  await call('pm', 'PATCH', '/estimating/settings', { labourRate: '200.00', overheadPct: '10.00', profitPct: '20.00' });
  const lib = await call('pm', 'GET', '/estimating/rates?region=Gauteng');
  check('rate built up', lib.items[0].buildUp.costRate === '253.00' && lib.items[0].buildUp.sellRate === '303.60', JSON.stringify(lib.items[0].buildUp));
  const est = await call('pm', 'POST', '/estimates', { ref: 'JCE-PT1', title: 'Duct', clientName: 'Client' });
  let to = await call('pm', 'POST', '/estimating/takeoffs', { estimateId: est.id, title: 'Duct A', region: 'Gauteng' });
  await call('pm', 'POST', `/estimating/takeoffs/${to.id}/price`, undefined, 400); // nothing measured
  to = await call('pm', 'POST', `/estimating/takeoffs/${to.id}/lines`, { rateItemId: rate.id, location: 'North', quantity: '10' });
  check('takeoff priced from the library', to.totals.sell === '3036.00' && to.totals.cost === '2530.00', JSON.stringify(to.totals));
  to = await call('pm', 'POST', `/estimating/takeoffs/${to.id}/price`);
  const estAfter = await call('pm', 'GET', `/estimates/${est.id}`);
  const line = estAfter.lines?.find((l) => l.lineNo === 'T1.1');
  check('takeoff became an estimate line at sell and cost rates', to.status === 'priced' && line && line.clientRate === '303.60' && line.internalRate === '253.00' && line.source === 'takeoff', JSON.stringify(line));
  await call('pm', 'POST', `/estimating/takeoffs/${to.id}/lines`, { rateItemId: rate.id, quantity: '1' }, 409); // priced takeoffs are frozen
  await call('pm', 'DELETE', `/estimating/rates/${rate.id}`, undefined, 409); // in use

  console.log(failures ? `\n${failures} PORTAL SMOKE CHECK(S) FAILED` : '\nALL PORTAL SMOKE CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
