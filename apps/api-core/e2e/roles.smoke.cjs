// End-to-end smoke test of roles and permissions through the real API:
// built-in role changes, custom roles, assignment, no escalation, owner/client fixed.
// Usage: node roles.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
    console.log(`FAIL ${who} ${method} ${path} -> ${res.status} (wanted ${expectStatus ?? '2xx'}) ${JSON.stringify(json).slice(0, 300)}`);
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
  const roles = { owner: 'owner', admin: 'admin', pm: 'project_manager', viewer: 'viewer', client: 'client' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'rl-' + Date.now().toString(36)}, 'Roles', ${['mod_commercial', 'mod_finance']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@rl.test'}, ${k}, 'x', ${roles[k]})`;
  });
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- who may manage roles
  await call('pm', 'GET', '/roles', undefined, 403);
  await call('client', 'GET', '/roles', undefined, 403);
  const ov = await call('admin', 'GET', '/roles');
  check('overview lists the catalogue and seven built-in roles', ov.catalogue.length > 50 && ov.builtIn.length === 7, JSON.stringify(ov.builtIn?.map((r) => r.role)));
  check('an admin may only grant what they hold', Array.isArray(ov.grantable) && !ov.grantable.includes('portal.signoff'));
  check('owner overview grants everything', (await call('owner', 'GET', '/roles')).grantable === null);

  // ---- built-in role change takes effect (cache 0 in smoke runs)
  check('viewer cannot write diaries by default', !(await call('viewer', 'GET', '/me')).permissions.includes('diary.write'));
  const viewerDefaults = ov.builtIn.find((r) => r.role === 'viewer').permissions;
  await call('admin', 'PUT', '/roles/built-in/viewer', { permissions: [...viewerDefaults, 'diary.write'] });
  check('viewer gains diary.write after the change', (await call('viewer', 'GET', '/me')).permissions.includes('diary.write'));
  await call('admin', 'PUT', '/roles/built-in/owner', { permissions: [] }, 400);
  await call('admin', 'PUT', '/roles/built-in/client', { permissions: [] }, 400);
  await call('admin', 'PUT', '/roles/built-in/admin', { permissions: ['projects.view'] }, 400);
  await call('admin', 'DELETE', '/roles/built-in/viewer');
  check('reset puts the viewer back to defaults', !(await call('viewer', 'GET', '/me')).permissions.includes('diary.write'));

  // ---- escalation: an admin cannot grant what they do not hold
  await call('admin', 'PUT', '/roles/built-in/admin', { permissions: ov.builtIn.find((r) => r.role === 'admin').permissions.filter((k) => k !== 'finance.post') });
  await call('admin', 'POST', '/roles', { name: 'Bookkeeper', permissions: ['finance.view', 'finance.post'] }, 403);
  await call('admin', 'PUT', '/roles/built-in/viewer', { permissions: ['projects.view', 'finance.post'] }, 403);
  await call('owner', 'DELETE', '/roles/built-in/admin');

  // ---- custom role: create, assign, effect, delete protection
  const qs = await call('admin', 'POST', '/roles', { name: 'Quantity surveyor', description: 'Estimates and valuations', permissions: ['projects.view', 'estimates.view', 'estimates.edit', 'controls.view', 'nonsense.key'] });
  check('custom role keys are prefixed and unknown permissions dropped', qs.key === 'c_quantity_surveyor' && !qs.permissions.includes('nonsense.key') && qs.permissions.length === 4, JSON.stringify(qs));
  await call('admin', 'POST', '/roles', { name: 'Quantity surveyor', permissions: [] }, 409);
  const pick = await call('admin', 'GET', '/roles/assignable');
  check('assignable roles list the new role', pick.some((r) => r.id === qs.id));
  await call('admin', 'PATCH', `/users/${users.viewer}`, { customRoleId: qs.id });
  const vme = await call('viewer', 'GET', '/me');
  check('the custom role replaces the built-in permissions', vme.permissions.includes('estimates.edit') && !vme.permissions.includes('diary.view'), JSON.stringify(vme.permissions));
  await call('viewer', 'GET', '/projects');
  await call('viewer', 'GET', '/projects/00000000-0000-0000-0000-000000000000/diary', undefined, 403);
  const listed = await call('admin', 'GET', '/users');
  check('users list shows the custom role', listed.find((u) => u.id === users.viewer)?.customRoleName === 'Quantity surveyor');
  await call('admin', 'PATCH', `/users/${users.client}`, { customRoleId: qs.id }, 400);
  await call('admin', 'DELETE', `/roles/${qs.id}`, undefined, 409);
  await call('admin', 'PATCH', `/roles/${qs.id}`, { permissions: ['projects.view'] });
  check('editing the custom role applies at once', !(await call('viewer', 'GET', '/me')).permissions.includes('estimates.edit'));
  await call('admin', 'PATCH', `/users/${users.viewer}`, { customRoleId: null });
  check('clearing the custom role restores the built-in permissions', (await call('viewer', 'GET', '/me')).permissions.includes('diary.view'));
  await call('admin', 'DELETE', `/roles/${qs.id}`);

  // ---- audit trail
  const [{ n }] = await sql`select count(*)::int as n from audit_events where tenant_id = ${tenant} and action like 'role.%'`;
  check('role changes are audited', n >= 6, `n=${n}`);

  await sql.end();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL OK');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
