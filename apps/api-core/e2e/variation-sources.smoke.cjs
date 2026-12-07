// End-to-end smoke: variations raised in one click from RFIs, site instructions and PM issues.
// Usage: node variation-sources.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const users = { owner: crypto.randomUUID(), pm: crypto.randomUUID(), foreman: crypto.randomUUID() };
  const roles = { owner: 'owner', pm: 'project_manager', foreman: 'site_foreman' };
  const project = crypto.randomUUID();
  const other = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'vs-' + Date.now().toString(36)}, 'Variations', ${['mod_commercial', 'mod_finance', 'mod_field']})`;
    for (const k of Object.keys(users)) {
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@vs.test'}, ${k}, 'x', ${roles[k]})`;
    }
    await tx`insert into projects (id, tenant_id, code, name, contract_value) values (${project}, ${tenant}, 'VS-1', 'Tank farm', 3000000), (${other}, ${tenant}, 'VS-2', 'Other', 1)`;
  });
  await sql.end();
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- an existing variation sets the numbering
  await call('pm', 'POST', `/projects/${project}/variations`, { ref: 'VO-004', title: 'Earlier change', notifiedOn: day(-30) });

  // ---- a site instruction with cost and time impact shows as unclaimed
  const si = await call('foreman', 'POST', '/field/queries', { kind: 'si', projectId: project, subject: 'Clad tank 3 roof', detail: 'Add 0.8 mm aluminium cladding', party: 'Client engineer', raisedOn: day(-6) });
  await call('pm', 'POST', `/field/queries/${si.id}/answer`, { response: 'Proceed on daywork', respondedOn: day(-5), costImpact: true, timeImpactDays: 4 });
  let c = await call('pm', 'GET', `/projects/${project}/controls`);
  check('instruction with a cost impact is listed as unclaimed', c.unclaimed?.some((u) => u.id === si.id && u.ref === si.ref), JSON.stringify(c.unclaimed));

  // ---- one click
  await call('foreman', 'POST', `/projects/${project}/variations/from-source`, { kind: 'si', sourceId: si.id }, 403);
  c = await call('pm', 'POST', `/projects/${project}/variations/from-source`, { kind: 'si', sourceId: si.id, valueClaimed: '85000.00' });
  const vo = c.variations?.find((v) => v.id === c.created?.id);
  check('variation numbered after the highest VO', c.created?.ref === 'VO-005', JSON.stringify(c.created));
  check('variation filled from the instruction', vo && vo.title === 'Clad tank 3 roof' && vo.notifiedOn === day(-6) && vo.timeImpactDays === 4 && vo.valueClaimed === '85000.00' && vo.status === 'draft' && vo.instructionRef === `${si.ref} (Client engineer)` && /Proceed on daywork/.test(vo.description), JSON.stringify(vo));
  check('variation shows its source', vo?.source?.kind === 'si' && vo.source.id === si.id && vo.source.ref === si.ref, JSON.stringify(vo?.source));
  check('instruction no longer unclaimed', !c.unclaimed.some((u) => u.id === si.id));
  const siAfter = (await call('foreman', 'GET', `/field/queries?projectId=${project}`)).find((q) => q.id === si.id);
  check('instruction shows its variation', siAfter?.variation?.ref === 'VO-005' && siAfter.variation.status === 'draft', JSON.stringify(siAfter?.variation));
  await call('pm', 'POST', `/projects/${project}/variations/from-source`, { kind: 'si', sourceId: si.id }, 409);

  // ---- an RFI, closed before anyone raised the variation, can still be raised
  const rfi = await call('foreman', 'POST', '/field/queries', { kind: 'rfi', projectId: project, subject: 'Insulation thickness on line 7', party: 'Consultant', raisedOn: day(-10) });
  await call('pm', 'POST', `/field/queries/${rfi.id}/answer`, { response: 'Increase to 75 mm', respondedOn: day(-3), costImpact: true });
  await call('owner', 'POST', `/field/queries/${rfi.id}/close`);
  c = await call('pm', 'POST', `/projects/${project}/variations/from-source`, { kind: 'rfi', sourceId: rfi.id, ref: 'CE-01' });
  const vo2 = c.variations?.find((v) => v.id === c.created?.id);
  check('closed RFI becomes a variation dated from its answer', vo2?.ref === 'CE-01' && vo2.notifiedOn === day(-3) && vo2.source?.kind === 'rfi', JSON.stringify(vo2));
  // Wrong kind or project is refused.
  await call('pm', 'POST', `/projects/${project}/variations/from-source`, { kind: 'si', sourceId: rfi.id }, 404);
  await call('pm', 'POST', `/projects/${other}/variations/from-source`, { kind: 'rfi', sourceId: rfi.id }, 404);

  // ---- PM issues (not risks)
  const issue = await call('pm', 'POST', '/pm/risks', { projectId: project, kind: 'issue', title: 'Client permit office closed', description: 'Two days lost', mitigation: 'Claim standing time', category: 'client', likelihood: 5, impact: 3 });
  const risk = await call('pm', 'POST', '/pm/risks', { projectId: project, kind: 'risk', title: 'Wind at height', category: 'safety', likelihood: 3, impact: 4 });
  await call('pm', 'POST', `/projects/${project}/variations/from-source`, { kind: 'issue', sourceId: risk.id }, 400);
  c = await call('pm', 'POST', `/projects/${project}/variations/from-source`, { kind: 'issue', sourceId: issue.id });
  const vo3 = c.variations?.find((v) => v.id === c.created?.id);
  check('issue becomes the next variation', c.created?.ref === 'VO-006' && vo3?.source?.kind === 'issue' && /Claim standing time/.test(vo3.description), JSON.stringify(vo3));
  const reg = await call('pm', 'GET', `/pm/risks?projectId=${project}`);
  check('issue register shows the variation', reg.risks?.find((r) => r.id === issue.id)?.variation?.ref === 'VO-006');

  console.log(failures ? `\n${failures} failure(s)` : '\nall variation source checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
