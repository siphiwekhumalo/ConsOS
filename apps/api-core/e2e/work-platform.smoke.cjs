// End-to-end smoke test of the work management platform (sites, units, access,
// approval limits, stand-ins, PINs, rate catalogues, settings) through the real API.
// Usage: node work-platform.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
  const roles = { admin: 'admin', pm: 'project_manager', foreman: 'site_foreman', finance: 'finance' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const client = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'wk-' + Date.now().toString(36)}, 'Work', ${['mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@wk.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into customers (id, tenant_id, name) values (${client}, ${tenant}, 'Refinery Co')`;
  });
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- /me carries permissions
  const me = await call('foreman', 'GET', '/me');
  check('/me lists permissions', Array.isArray(me.permissions) && me.permissions.includes('pm.view') && !me.permissions.includes('pm.setup'), JSON.stringify(me.permissions));

  // ---- sites and units
  await call('pm', 'POST', '/pm/work/sites', { customerId: client, name: 'North' }, 403);
  const north = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'North', timeSystem: 'gate', latitude: '-26.5', longitude: '29.1' });
  const south = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'South' });
  await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'North' }, 409);
  const u50 = await call('admin', 'POST', '/pm/work/units', { siteId: north.id, number: '050', complexityClass: 'C' });
  await call('admin', 'POST', '/pm/work/units', { siteId: north.id, number: '051', complexityClass: 'Z' }, 400);
  const dry = await call('admin', 'POST', `/pm/work/sites/${north.id}/units/import`, { csv: 'Number,Name,Complexity\n050,Cracker,D\n060,Boiler,\n070,Bad,Q', dryRun: true });
  check('unit upload checks every line first', dry.errors.length === 1 && !dry.applied && /Line 4/.test(dry.errors[0]), JSON.stringify(dry));
  const done = await call('admin', 'POST', `/pm/work/sites/${north.id}/units/import`, { csv: 'Number,Name,Complexity\n050,Cracker,D\n060,Boiler,' });
  check('unit upload adds and updates', done.applied && done.added === 1 && done.updated === 1, JSON.stringify(done));
  const units = await call('pm', 'GET', `/pm/work/sites/${north.id}/units`);
  check('units listed with updated complexity', units.length === 2 && units.find((u) => u.number === '050').complexityClass === 'D', JSON.stringify(units));

  // ---- site scope: the foreman sees only allocated sites
  check('without allocation a foreman sees no sites', (await call('foreman', 'GET', '/pm/work/sites')).length === 0);
  check('the PM sees every site', (await call('pm', 'GET', '/pm/work/sites')).length === 2);
  await call('foreman', 'GET', `/pm/work/sites/${north.id}/units`, undefined, 403);
  await call('admin', 'PUT', `/pm/work/access/${users.foreman}`, { siteIds: [north.id], unitRoles: [{ unitId: u50.id, role: 'supervisor' }] });
  const fsites = await call('foreman', 'GET', '/pm/work/sites');
  check('allocated site is visible', fsites.length === 1 && fsites[0].id === north.id, JSON.stringify(fsites));
  await call('foreman', 'GET', `/pm/work/sites/${south.id}/units`, undefined, 403);
  const roleUnits = await call('foreman', 'GET', `/pm/work/sites/${north.id}/units`);
  check('unit role shows on the unit', roleUnits.find((u) => u.id === u50.id).roles[0]?.role === 'supervisor');
  await call('pm', 'GET', '/pm/work/access', undefined, 403);

  // ---- approval limits, stand-ins and PINs
  await call('admin', 'PUT', `/pm/work/sites/${north.id}/approval-limits`, { tier1UserId: users.pm, tier1Limit: '50000', tier2UserId: users.pm, tier2Limit: '250000' }, 400);
  await call('admin', 'PUT', `/pm/work/sites/${north.id}/approval-limits`, { tier1UserId: users.pm, tier1Limit: '50000', tier2UserId: users.finance, tier2Limit: '25000' }, 400);
  await call('admin', 'PUT', `/pm/work/sites/${north.id}/approval-limits`, { tier1UserId: users.pm, tier1Limit: '50000', tier2UserId: users.finance, tier2Limit: '250000' });
  const withLimits = (await call('pm', 'GET', '/pm/work/sites')).find((s) => s.id === north.id);
  check('site carries its limits', withLimits.limits && withLimits.limits.tier2Limit === '250000.00', JSON.stringify(withLimits.limits));
  await call('pm', 'PUT', `/pm/work/sites/${north.id}/approval-limits`, { tier1UserId: users.pm, tier1Limit: '1', tier2UserId: users.finance, tier2Limit: '2' }, 403);
  await call('admin', 'POST', '/pm/work/delegations', { fromUserId: users.pm, toUserId: users.pm, startsOn: today, endsOn: today }, 400);
  const cover = await call('admin', 'POST', '/pm/work/delegations', { fromUserId: users.pm, toUserId: users.admin, startsOn: today, endsOn: '2099-01-01', reason: 'absence' });
  check('stand-in listed as current', (await call('admin', 'GET', '/pm/work/delegations?current=true')).some((d) => d.id === cover.id && d.toName === 'admin'));
  await call('admin', 'PUT', `/pm/work/pins/${users.pm}`, { pin: '12a45' }, 400);
  await call('admin', 'PUT', `/pm/work/pins/${users.pm}`, { pin: '12345' });
  const access = await call('admin', 'GET', '/pm/work/access');
  check('PIN shows as set, never the PIN', access.find((a) => a.id === users.pm).pinSetAt && !JSON.stringify(access).includes('12345'));

  // ---- rate catalogues
  const cat = await call('admin', 'POST', '/pm/work/catalogues', { name: '2027 rates', customerId: client, effectiveFrom: today });
  await call('pm', 'POST', `/pm/work/catalogues/${cat.id}/import`, { csv: 'x', mode: 'replace' }, 403);
  const bad = await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { csv: 'rate key,discipline,unit,unit price\nrate_build_structure,scaffolding,m3,abc', mode: 'replace' }, 400);
  check('bad rates name the line', Array.isArray(bad.errors) && /Line 2/.test(bad.errors[0]), JSON.stringify(bad));
  const csv = [
    'Activity Number,Rate Key,Category,Event,Discipline,Short Text,UoM,Unit Rate,Type',
    'S001,rate_build_structure,tower,,scaffolding,Build tower,m3,125.50,',
    'S002,rate_hire_structure,tower,,scaffolding,Hire tower,m3/day,1.20,',
    'S003,rate_priority_build,1,,scaffolding,Priority 1,%,0.2,factor',
  ].join('\n');
  const loaded = await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { csv, mode: 'replace' });
  check('rates loaded', loaded.loaded === 3 && loaded.total === 3, JSON.stringify(loaded));
  const added = await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { csv: 'rate key,discipline,unit,unit price\nrate_build_structure,scaffolding,m3,130\nrate_dismantle_structure,scaffolding,m3,60', mode: 'add' });
  check('add mode adds a rate per category', added.total === 5, JSON.stringify(added));
  const detail = await call('pm', 'GET', `/pm/work/catalogues/${cat.id}`);
  const anyBuild = detail.items.find((i) => i.rateKey === 'rate_build_structure' && i.category === '');
  check('catalogue detail shows rates', detail.items.length === 5 && anyBuild && anyBuild.unitPrice === '130.0000' && detail.items.find((i) => i.rateKey === 'rate_priority_build').isFactor, JSON.stringify(detail.items.map((i) => [i.rateKey, i.category, i.unitPrice])));
  const live = await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/activate`);
  check('catalogue goes live', live.status === 'active');
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { csv, mode: 'add' }, 400);
  const copy = await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/copy`, { name: '2027 rates v2' });
  check('a copy is a draft with every rate', copy.status === 'draft' && (await call('admin', 'GET', `/pm/work/catalogues/${copy.id}`)).items.length === 5);
  await call('admin', 'POST', `/pm/work/catalogues/${copy.id}/activate`);
  const list = await call('pm', 'GET', '/pm/work/catalogues');
  check('the old live catalogue is retired by the new one', list.find((c) => c.id === cat.id).status === 'retired' && list.find((c) => c.id === copy.id).status === 'active', JSON.stringify(list.map((c) => [c.name, c.status])));
  await call('admin', 'DELETE', `/pm/work/catalogues/${copy.id}`, undefined, 400);

  // ---- settings
  const s0 = await call('foreman', 'GET', '/pm/work/settings');
  check('default settings', s0.settings.scaffold.manhoursPerTon === 28 && Object.keys(s0.overrides).length === 0);
  await call('pm', 'PATCH', '/pm/work/settings', { gate: { lunchHours: 0.5 } }, 403);
  const badS = await call('admin', 'PATCH', '/pm/work/settings', { gate: { lunchHours: 30 } }, 400);
  check('invalid settings explained', Array.isArray(badS.errors) && /gate\.lunchHours/.test(badS.errors[0]), JSON.stringify(badS));
  const s1 = await call('admin', 'PATCH', '/pm/work/settings', { gate: { lunchHours: 0.5 }, planning: { crewDayHours: 9 } });
  check('only differences are stored', JSON.stringify(s1.overrides) === JSON.stringify({ gate: { lunchHours: 0.5 }, planning: { crewDayHours: 9 } }), JSON.stringify(s1.overrides));
  const s2 = await call('admin', 'PATCH', '/pm/work/settings', { gate: null });
  check('a section resets to defaults', s2.settings.gate.lunchHours === 1 && !('gate' in s2.overrides) && s2.settings.planning.crewDayHours === 9);

  // ---- audit trail
  const [{ n }] = await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    return tx`select count(*)::int as n from audit_events where action like 'pm_%'`;
  });
  check('changes are audited', n >= 15, String(n));
  await sql.end();

  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL WORK PLATFORM CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
