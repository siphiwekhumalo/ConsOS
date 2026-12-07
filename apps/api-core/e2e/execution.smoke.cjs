// End-to-end smoke test of execution: labour actuals capture, gate times and
// time-and-attendance imports, populate, reconciliation and the timesheet.
// Usage: node execution.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
async function call(who, method, path, body, expectStatus, raw) {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${tokens[who]}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = raw ? await res.text() : await res.json().catch(() => ({}));
  if (expectStatus ? res.status !== expectStatus : !res.ok) {
    failures++;
    console.log(`FAIL ${who} ${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 500)}`);
  }
  return json;
}
function check(label, cond, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ` ${detail}`}`);
}
// A recent Monday, so the block is in the past and gate times exist for it.
const lastMonday = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7); return d.toISOString().slice(0, 10); })();
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const roles = { admin: 'admin', pm: 'project_manager', foreman: 'site_foreman', finance: 'finance' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const client = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'ex-' + Date.now().toString(36)}, 'Exec', ${['mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@ex.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into customers (id, tenant_id, name) values (${client}, ${tenant}, 'Plant Co')`;
  });
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  const site = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'North', timeSystem: 'gate' });
  const other = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'South' });
  const unit = await call('admin', 'POST', '/pm/work/units', { siteId: site.id, number: '050' });
  await call('admin', 'PUT', `/pm/work/sites/${site.id}/approval-limits`, { tier1UserId: users.finance, tier1Limit: '9000000', tier2UserId: users.admin, tier2Limit: '9999999' });
  await call('admin', 'PUT', `/pm/work/access/${users.foreman}`, { siteIds: [site.id], unitRoles: [] });
  const cat = await call('admin', 'POST', '/pm/work/catalogues', { name: 'Rates', effectiveFrom: '2026-01-01' });
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { mode: 'replace', csv: ['rate key,category,discipline,unit,unit price', 'labour_nt,Scaffolder,labour,h,200', 'labour_ot,Scaffolder,labour,h,300', 'labour_nt,Rigger,labour,h,220', 'labour_ot,Rigger,labour,h,320'].join('\n') });
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/activate`);

  // A labour-only job, agreed and ready for execution.
  const job = await call('pm', 'POST', '/pm/jobs', { number: 'L-1', workOrder: '8001', operation: '0010', unitId: unit.id, workType: 'maintenance', priority: 3, scopeType: 'scaffolding' });
  const scope = await call('pm', 'POST', `/pm/jobs/${job.id}/labour`, { startDate: lastMonday, endDate: plus(lastMonday, 4), slots: [{ trade: 'Scaffolder', shift: 'day', qty: 2, hoursPerDay: 9 }, { trade: 'Rigger', shift: 'day', qty: 1, hoursPerDay: 8 }] });
  const [scaf, rig] = scope.labour[0].slots;
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_scope' });
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_estimate' });
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'submit_to_client' });
  await call('pm', 'POST', '/pm/client-pos', { poNumber: 'PO-L1', workOrder: '8001', operation: '0010', total: '20000' });
  const acts = await call('pm', 'GET', `/pm/jobs/${job.id}/activities`);
  for (const g of acts.groups) await call('pm', 'POST', `/pm/planning/groups/${g.id}/agreement`, { status: 'sa' });
  check('labour-only job is ready for execution', (await call('pm', 'GET', `/pm/jobs/${job.id}`)).status === 'ready_for_execution');

  // People with badges and IDs.
  const ann = await call('foreman', 'POST', '/pm/workforce/people', { siteId: site.id, firstName: 'Ann', lastName: 'Gate', badgeNo: '501', nationalId: '8001015009087', trade: 'Scaffolder' });
  const ben = await call('foreman', 'POST', '/pm/workforce/people', { siteId: site.id, firstName: 'Ben', lastName: 'Typed', badgeNo: '502', trade: 'Scaffolder' });
  const far = await call('admin', 'POST', '/pm/workforce/people', { siteId: other.id, firstName: 'Far', lastName: 'Away' });

  // Gate events: Ann 06:55–16:10 on Monday (9.25 h → 8.25 worked).
  const gate = ['Badge,First Name,Last Name,Date,Time,Direction,Terminal', `501,Ann,Gate,${lastMonday},06:55,Entry,Main`, `501,Ann,Gate,${lastMonday},16:10,Exit,Main`, `777,Who,Ever,${lastMonday},07:00,Entry,Main`].join('\n');
  const dry = await call('foreman', 'POST', '/pm/execution/gate-uploads', { filename: 'gate.csv', csv: gate, dryRun: true });
  check('gate preview: new rows, one unknown badge', dry.new === 3 && dry.noPerson === 1 && !dry.applied, JSON.stringify(dry));
  await call('foreman', 'POST', '/pm/execution/gate-uploads', { filename: 'gate.csv', csv: gate });
  const again = await call('foreman', 'POST', '/pm/execution/gate-uploads', { filename: 'gate.csv', csv: gate });
  check('a re-upload skips duplicates and warns', again.new === 0 && again.duplicate === 3 && /already uploaded/.test(again.warning ?? ''), JSON.stringify(again));

  // Capture: Ann in seat 1 (no hours yet), Ben typed 10 h in seat 2.
  await call('foreman', 'PUT', `/pm/jobs/${job.id}/labour-actuals`, { rows: [{ slotId: scaf.id, date: lastMonday, seat: 1, personId: far.id }] }, 400);
  let grid = await call('foreman', 'PUT', `/pm/jobs/${job.id}/labour-actuals`, { rows: [{ slotId: scaf.id, date: lastMonday, seat: 1, personId: ann.id }, { slotId: scaf.id, date: lastMonday, seat: 2, personId: ben.id, nt: 10, ot: 0, dt: 0 }] });
  const benRow = grid.slots.find((s) => s.id === scaf.id).actuals.find((a) => a.personId === ben.id);
  check('typed hours keep their total; the rate moves (8.5 NT + 1.5 OT on a Monday)', benRow.nt === '8.50' && benRow.ot === '1.50' && benRow.overridden, JSON.stringify(benRow));
  check('typed hours move the job to actuals approval', (await call('pm', 'GET', `/pm/jobs/${job.id}`)).status === 'actuals_approval_pending');
  const annRow = grid.slots.find((s) => s.id === scaf.id).actuals.find((a) => a.personId === ann.id);
  check('the grid shows Ann’s gate clocks beside her seat', annRow.gate?.in === '06:55' && annRow.gate?.worked === 8.25, JSON.stringify(annRow.gate));
  await call('foreman', 'PUT', `/pm/jobs/${job.id}/labour-actuals`, { rows: [{ slotId: scaf.id, date: lastMonday, seat: 3, personId: ann.id }] }, 409);

  const pop = await call('foreman', 'POST', `/pm/jobs/${job.id}/labour-actuals/populate`, { source: 'gate' });
  check('populate from gate fills Ann and leaves Ben’s typed hours', pop.filled === 1 && pop.skippedTyped === 1, JSON.stringify(pop));
  grid = await call('foreman', 'GET', `/pm/jobs/${job.id}/labour-actuals`);
  const annAfter = grid.slots.find((s) => s.id === scaf.id).actuals.find((a) => a.personId === ann.id);
  check('gate hours: 9.25 raw less lunch, split by the calendar', annAfter.total === '8.25' && annAfter.nt === '8.25' && annAfter.source === 'gate' && annAfter.gateHours === '9.25', JSON.stringify(annAfter));

  // Time and attendance for Ben, then populate with force.
  const hours = ['ID Number,Date,Normal,Overtime,Double Time,Clock In,Clock Out', `8001015009087,${lastMonday},8,1,0,06:30,16:30`, `0000000000000,${lastMonday},8,0,0,,`].join('\n');
  const hi = await call('foreman', 'POST', '/pm/execution/hours-imports', { csv: hours });
  check('time-and-attendance import matches by ID number', hi.matched === 1 && hi.unknownPeople.length === 1, JSON.stringify(hi));
  const forced = await call('foreman', 'POST', `/pm/jobs/${job.id}/labour-actuals/populate`, { source: 'import', force: true });
  check('populate from the import (forced) takes its approved split', forced.filled === 1, JSON.stringify(forced));
  grid = await call('foreman', 'GET', `/pm/jobs/${job.id}/labour-actuals`);
  check('Ann now carries the imported split', grid.slots.find((s) => s.id === scaf.id).actuals.find((a) => a.personId === ann.id).ot === '1.00');

  // Double count: Ben also on the rigger slot the same day.
  await call('foreman', 'PUT', `/pm/jobs/${job.id}/labour-actuals`, { rows: [{ slotId: rig.id, date: lastMonday, seat: 1, personId: ben.id, nt: 2 }] });
  const recon = await call('foreman', 'GET', `/pm/jobs/${job.id}/labour-reconciliation`);
  const mon = recon.rows.find((r) => r.slotId === scaf.id && r.date === lastMonday);
  check('reconciliation: 18 h estimated (9 × 2) against 19 h booked', mon.estimated === 18 && mon.actual === 19 && mon.flag === 'over', JSON.stringify(mon));
  check('Ben is booked twice that day', recon.doubles.length === 1 && recon.doubles[0].personId === ben.id, JSON.stringify(recon.doubles));
  check('days with no one booked are absent', recon.rows.some((r) => r.slotId === scaf.id && r.flag === 'absent'));
  const csv = await call('foreman', 'GET', `/pm/jobs/${job.id}/timesheet.csv`, undefined, undefined, true);
  check('timesheet CSV lists people and hours', csv.includes('Ann Gate') && csv.includes('Ben Typed') && csv.split('\n').length >= 4, csv.slice(0, 200));

  // Equipment register.
  await call('foreman', 'POST', '/pm/execution/equipment', { code: 'T-1', name: 'Torque wrench', kind: 'tool' });
  await call('foreman', 'POST', '/pm/execution/equipment', { code: 'T-1', name: 'Again' }, 409);
  await call('finance', 'POST', '/pm/execution/equipment', { code: 'T-2', name: 'x' }, 403);

  await sql.end();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL EXECUTION CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
