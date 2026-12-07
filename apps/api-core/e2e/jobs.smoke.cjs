// End-to-end smoke test of jobs: scope → pricing → financial approval → client PO → cancellation,
// plus scope approval with PINs, copy scope, site scope and delete rules, through the real API.
// Usage: node jobs.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
    console.log(`FAIL ${who} ${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 500)}`);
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
  const roles = { admin: 'admin', pm: 'project_manager', pm2: 'project_manager', finance: 'finance', foreman: 'site_foreman', fin2: 'finance' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const client = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'jb-' + Date.now().toString(36)}, 'Jobs', ${['mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@jb.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into customers (id, tenant_id, name) values (${client}, ${tenant}, 'Plant Co')`;
  });
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- set-up: site, unit, limits, rates
  const site = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'North' });
  const other = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'South' });
  const unit = await call('admin', 'POST', '/pm/work/units', { siteId: site.id, number: '050', complexityClass: 'B' });
  const otherUnit = await call('admin', 'POST', '/pm/work/units', { siteId: other.id, number: '900' });
  await call('admin', 'PUT', `/pm/work/sites/${site.id}/approval-limits`, { tier1UserId: users.finance, tier1Limit: '1000', tier2UserId: users.admin, tier2Limit: '1000000' });
  const cat = await call('admin', 'POST', '/pm/work/catalogues', { name: 'Rates', customerId: client, effectiveFrom: '2026-01-01' });
  const csv = [
    'rate key,category,discipline,unit,unit price,type',
    'rate_build_structure,,scaffolding,m3,100,',
    'rate_hire_structure,,scaffolding,m3/day,2,',
    'rate_dismantle_structure,,scaffolding,m3,50,',
    'rate_build_platform,,scaffolding,m2,10,',
    'rate_hire_platform,,scaffolding,m2/day,0.5,',
    'rate_dismantle_platform,,scaffolding,m2,5,',
    'rate_height_build,"10,20",scaffolding,%,0.1,factor',
    'rate_height_dismantle,"10,20",scaffolding,%,0.1,factor',
    'rate_deflector,,scaffolding,ea,30,',
    'rate_management,,general,ea,1,',
    'labour_nt,Scaffolder,labour,h,200,',
    'labour_ot,Scaffolder,labour,h,300,',
  ].join('\n');
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { csv, mode: 'replace' });
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/activate`);
  await call('admin', 'PUT', `/pm/work/access/${users.foreman}`, { siteIds: [site.id], unitRoles: [{ unitId: unit.id, role: 'supervisor' }] });
  await call('admin', 'PUT', `/pm/work/access/${users.pm2}`, { siteIds: [site.id], unitRoles: [{ unitId: unit.id, role: 'requestor' }] });
  await call('admin', 'PUT', `/pm/work/pins/${users.pm2}`, { pin: '24680' });

  // ---- job header: draft until complete, header rules
  await call('pm', 'POST', '/pm/jobs', { workOrder: 'WO1', operation: '0010', workType: 'shutdown', priority: 1 }, 400);
  let job = await call('pm', 'POST', '/pm/jobs', { workOrder: 'WO1', operation: '0010', functionalLocation: 'FL-1' });
  check('a new job without its header is a draft', job.status === 'draft' && job.missing.scoping.length === 4, JSON.stringify(job.missing));
  job = await call('pm', 'PATCH', `/pm/jobs/${job.id}`, { unitId: unit.id, workType: 'maintenance', priority: 3, scopeType: 'scaffolding' });
  check('a complete header makes it created', job.status === 'created' && job.place?.siteName === 'North', job.status);
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_scope' }, 400); // no number, no scope

  // ---- scope
  let scope = await call('foreman', 'POST', `/pm/jobs/${job.id}/scaffolds`, { length: '2', width: '3', height: '12', agl: '0', erectDate: '2026-12-01', dismantleDate: '2026-12-11', copies: 2 });
  check('scaffolds measured and typed', scope.scaffolds.length === 2 && scope.scaffolds[0].scaffoldType === 'independent' && scope.scaffolds[0].volumeM3 === '72.000' && Number(scope.scaffolds[0].budgetedManhours) > 0, JSON.stringify(scope.scaffolds[0]).slice(0, 300));
  job = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('the first scope starts scoping', job.status === 'scoping_in_progress', job.status);
  scope = await call('foreman', 'POST', `/pm/jobs/${job.id}/labour`, { startDate: '2026-12-07', endDate: '2026-12-11', slots: [{ trade: 'Scaffolder', shift: 'day', qty: 2, hoursPerDay: 9 }] });
  check('labour block with weekday hours', scope.labour[0].slots[0].days.length === 5 && scope.totals.labourHours === '90.00', JSON.stringify(scope.totals));
  scope = await call('foreman', 'POST', `/pm/jobs/${job.id}/scaffolds/link`, { ids: scope.scaffolds.map((s) => s.id), link: true });
  check('linked scaffolds share a group', scope.scaffolds[0].linkedGroup && scope.scaffolds[0].linkedGroup === scope.scaffolds[1].linkedGroup);

  // ---- scope complete → priced; estimate complete → approval
  await call('pm', 'PATCH', `/pm/jobs/${job.id}`, { number: 'WP-100' });
  job = await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_scope' });
  check('scope complete prices the job', job.status === 'estimate_in_progress' && job.latest?.version === 1 && Number(job.latest.total) > 0 && job.latest.errors.length === 0, JSON.stringify(job.latest));
  const pricing = await call('foreman', 'GET', `/pm/jobs/${job.id}/pricing`);
  const build = pricing.lines.find((l) => l.rateKey === 'rate_build_structure');
  check('linked scaffolds price as one structure; estimating hire floor', build && build.qty === '144.000000' && pricing.lines.find((l) => l.rateKey === 'rate_hire_structure').qty === '2016.000000', JSON.stringify(pricing.lines.map((l) => [l.rateKey, l.qty])));
  check('labour and management fee priced', pricing.lines.some((l) => l.rateKey === 'labour_nt') && pricing.lines.some((l) => l.rateKey === 'rate_management'));
  job = await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_estimate' });
  check('above tier 1 goes to financial approval', job.status === 'financial_approval_pending' && job.approvals[0]?.kind === 'financial', job.status);
  await call('foreman', 'POST', `/pm/jobs/${job.id}/scaffolds`, { length: '1', width: '1', height: '1' }, 400); // scope locked

  // ---- approval: the approver signs; a stranger cannot; the pricer could not
  const inbox = await call('finance', 'GET', '/pm/approvals');
  const step = inbox.find((x) => x.step.status === 'pending' && x.job.id === job.id);
  check('the approver sees the step', Boolean(step), JSON.stringify(inbox).slice(0, 200));
  await call('fin2', 'POST', `/pm/approvals/steps/${step.step.id}/sign`, {}, 403);
  const detail = await call('finance', 'GET', `/pm/approvals/${step.request.id}`);
  check('approval page shows the pricing and who can act', detail.steps[0].canAct.ok === true && detail.pricing.lines.length > 0);
  const signed = await call('finance', 'POST', `/pm/approvals/steps/${step.step.id}/sign`, { notes: 'OK' });
  check('one tier signs; the job is estimate ready', signed.status === 'approved' && (await call('pm', 'GET', `/pm/jobs/${job.id}`)).status === 'estimate_ready');

  // ---- separation of duties: the admin prices a second job and, as its approver, cannot approve it; a stand-in can
  await call('finance', 'POST', `/pm/jobs/${job.id}/price`, {}, 403); // finance does not price
  await call('admin', 'PUT', `/pm/work/sites/${site.id}/approval-limits`, { tier1UserId: users.admin, tier1Limit: '1000', tier2UserId: users.finance, tier2Limit: '1000000' });
  const job2 = await call('pm', 'POST', '/pm/jobs', { number: 'WP-200', workOrder: 'WO2', operation: '0010', unitId: unit.id, workType: 'maintenance', priority: 3, scopeType: 'scaffolding' });
  await call('pm', 'POST', `/pm/jobs/${job2.id}/scaffolds`, { length: '2', width: '3', height: '12', erectDate: '2026-12-01', dismantleDate: '2026-12-11' });
  await call('pm', 'POST', `/pm/jobs/${job2.id}/actions`, { action: 'complete_scope' });
  await call('admin', 'POST', `/pm/jobs/${job2.id}/price`, { reason: 'Recheck' });
  await call('pm', 'POST', `/pm/jobs/${job2.id}/actions`, { action: 'complete_estimate' });
  const step2 = (await call('admin', 'GET', '/pm/approvals')).find((x) => x.job.id === job2.id && x.step.status === 'pending');
  const refused = await call('admin', 'POST', `/pm/approvals/steps/${step2.step.id}/sign`, {}, 403);
  check('whoever priced it cannot approve it', /priced this version/.test(refused.message ?? ''), JSON.stringify(refused));
  await call('admin', 'POST', '/pm/work/delegations', { fromUserId: users.admin, toUserId: users.fin2, startsOn: new Date().toISOString().slice(0, 10), endsOn: '2099-01-01', reason: 'conflict' });
  const rejectedNoNote = await call('fin2', 'POST', `/pm/approvals/steps/${step2.step.id}/reject`, {}, 400);
  check('a rejection needs a reason', /why/.test(rejectedNoNote.message ?? ''));
  await call('fin2', 'POST', `/pm/approvals/steps/${step2.step.id}/reject`, { notes: 'Too high' });
  check('a stand-in rejects it back to scoping', (await call('pm', 'GET', `/pm/jobs/${job2.id}`)).status === 'scoping_in_progress');
  await call('admin', 'PUT', `/pm/work/sites/${site.id}/approval-limits`, { tier1UserId: users.finance, tier1Limit: '1000', tier2UserId: users.admin, tier2Limit: '1000000' });

  // ---- client PO: auto-matched by work order and operation
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'submit_to_client' });
  const po = await call('pm', 'POST', '/pm/client-pos', { poNumber: '4500001', workOrder: 'WO1', operation: '0010', total: '50000' });
  check('PO auto-matched by work order', po.jobId === job.id && po.matchedBy === 'work_order' && po.unitId === unit.id, JSON.stringify(po));
  check('PO received moves the job', (await call('pm', 'GET', `/pm/jobs/${job.id}`)).status === 'po_received');
  await call('pm', 'POST', '/pm/client-pos', { poNumber: '4500001' }, 409);
  const orphan = await call('pm', 'POST', '/pm/client-pos', { poNumber: '4500099', workOrder: 'NOPE', operation: '1' });
  check('an unmatched PO says why', orphan.jobId === null && orphan.matchedBy === 'no_job');

  // ---- cancellation: both tiers must sign
  await call('pm', 'PATCH', `/pm/client-pos/${po.id}`, { poType: 'cancelled' });
  let j1 = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('a cancelled PO raises a two-signature approval', j1.status === 'po_cancellation_pending' && j1.approvals[0].kind === 'po_cancellation', j1.status);
  const cancelReq = await call('admin', 'GET', `/pm/approvals/${j1.approvals[0].id}`);
  check('cancellation needs both tiers', cancelReq.steps.length === 2);
  await call('finance', 'POST', `/pm/approvals/steps/${cancelReq.steps[0].id}/sign`, {});
  await call('admin', 'POST', `/pm/approvals/steps/${cancelReq.steps[1].id}/sign`, {});
  j1 = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('approved cancellation closes the job', j1.status === 'closed', j1.status);
  check('history records every move', j1.history.length >= 8 && j1.history.some((h) => h.action === 'po_cancellation_approved'), JSON.stringify(j1.history.map((h) => h.action)));

  // ---- scope approval with PINs
  const req = await call('pm', 'POST', `/pm/jobs/${job2.id}/scope-approval`);
  const scopeReq = await call('pm2', 'GET', `/pm/approvals/${req.id}`);
  check('scope approval has the unit’s people', scopeReq.steps.map((s) => s.role).join(',') === 'supervisor,requestor', JSON.stringify(scopeReq.steps.map((s) => s.role)));
  const reqStep = scopeReq.steps.find((s) => s.role === 'requestor');
  const wrong = await call('pm2', 'POST', `/pm/approvals/steps/${reqStep.id}/sign`, { pin: '11111' }, 400);
  check('a wrong PIN is refused and counted', /4 tries left/.test(wrong.message ?? ''), JSON.stringify(wrong));
  await call('pm2', 'POST', `/pm/approvals/steps/${reqStep.id}/sign`, { pin: '24680' });
  await call('foreman', 'POST', `/pm/approvals/steps/${scopeReq.steps[0].id}/sign`, {});
  check('scope approved without moving the job', (await call('pm', 'GET', `/pm/approvals/${req.id}`)).request.status === 'approved' && (await call('pm', 'GET', `/pm/jobs/${job2.id}`)).status === 'scoping_in_progress');

  // ---- copy scope (same site only) and site scope
  const job3 = await call('pm', 'POST', '/pm/jobs', { workOrder: 'WO3', operation: '0010', unitId: unit.id, workType: 'maintenance', priority: 3, scopeType: 'scaffolding' });
  const copied = await call('pm', 'POST', `/pm/jobs/${job3.id}/copy-scope`, { fromJobId: job2.id, mode: 'add' });
  check('scope copied with new dates', copied.scaffolds.length === 1 && copied.scaffolds[0].erectDate !== '2026-12-01', JSON.stringify(copied.scaffolds[0]?.erectDate));
  const far = await call('pm', 'POST', '/pm/jobs', { workOrder: 'WO4', operation: '0010', unitId: otherUnit.id, workType: 'maintenance', priority: 3, scopeType: 'scaffolding' });
  await call('pm', 'POST', `/pm/jobs/${far.id}/copy-scope`, { fromJobId: job2.id, mode: 'add' }, 400);
  await call('foreman', 'GET', `/pm/jobs/${far.id}`, undefined, 403);
  const fjobs = await call('foreman', 'GET', '/pm/jobs');
  check('the foreman lists only their site’s jobs', fjobs.length > 0 && fjobs.every((j) => j.siteName === 'North'), JSON.stringify(fjobs.map((j) => j.siteName)));
  const lost = await call('pm', 'POST', '/pm/jobs', { workOrder: 'WO5', operation: '1' });
  check('a job without a unit is lost', (await call('pm', 'GET', '/pm/jobs?lost=true')).some((j) => j.id === lost.id) && !(await call('foreman', 'GET', '/pm/jobs?lost=true')).length);
  const dash = await call('pm', 'GET', '/pm/jobs/dashboard?phase=scoping');
  check('scoping dashboard counts', dash.cards.some((c) => c.status === 'scoping_in_progress' && c.count >= 1) && dash.lost >= 1, JSON.stringify(dash.cards.map((c) => [c.status, c.count])));

  // ---- delete rules
  await call('admin', 'DELETE', `/pm/jobs/${job.id}`, undefined, 400);
  await call('admin', 'DELETE', `/pm/jobs/${job3.id}`);
  await call('pm', 'DELETE', `/pm/jobs/${far.id}`, undefined, 403);

  await sql.end();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL JOBS CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
