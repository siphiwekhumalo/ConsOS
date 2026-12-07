// End-to-end smoke test of invoicing: actuals → invoice (priced from actuals, approved) → JCC →
// transmittal → return → service entry → remittance → paid → closed; reports and notifications.
// Usage: node invoicing.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
const lastMonday = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7); return d.toISOString().slice(0, 10); })();
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const status = async (id) => (await call('pm', 'GET', `/pm/jobs/${id}`)).status;

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const roles = { admin: 'admin', pm: 'project_manager', foreman: 'site_foreman', finance: 'finance' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const client = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'iv-' + Date.now().toString(36)}, 'Inv', ${['mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@iv.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into customers (id, tenant_id, name) values (${client}, ${tenant}, 'Plant Co')`;
  });
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  const site = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'North' });
  const unit = await call('admin', 'POST', '/pm/work/units', { siteId: site.id, number: '050' });
  // Estimates pass straight through (high tier 1) until we lower it for the invoice.
  await call('admin', 'PUT', `/pm/work/sites/${site.id}/approval-limits`, { tier1UserId: users.finance, tier1Limit: '9000000', tier2UserId: users.admin, tier2Limit: '9999999' });
  await call('admin', 'PUT', `/pm/work/access/${users.foreman}`, { siteIds: [site.id], unitRoles: [] });
  const cat = await call('admin', 'POST', '/pm/work/catalogues', { name: 'Rates', effectiveFrom: '2026-01-01' });
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { mode: 'replace', csv: ['code,rate key,category,discipline,unit,unit price', 'L-NT,labour_nt,Scaffolder,labour,h,200', 'L-OT,labour_ot,Scaffolder,labour,h,300'].join('\n') });
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/activate`);

  const job = await call('pm', 'POST', '/pm/jobs', { number: 'INV-1', workOrder: '9001', operation: '0010', unitId: unit.id, workType: 'maintenance', priority: 3, scopeType: 'scaffolding', scopeOfWork: 'Labour support' });
  const scope = await call('pm', 'POST', `/pm/jobs/${job.id}/labour`, { startDate: lastMonday, endDate: plus(lastMonday, 1), slots: [{ trade: 'Scaffolder', shift: 'day', qty: 2, hoursPerDay: 8 }] });
  const slot = scope.labour[0].slots[0];
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_scope' });
  const est = (await call('pm', 'GET', `/pm/jobs/${job.id}`)).latest.total;
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_estimate' });
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'submit_to_client' });
  const po = await call('pm', 'POST', '/pm/client-pos', { poNumber: '4509001', workOrder: '9001', operation: '0010', total: '5000' });
  for (const g of (await call('pm', 'GET', `/pm/jobs/${job.id}/activities`)).groups) await call('pm', 'POST', `/pm/planning/groups/${g.id}/agreement`, { status: 'sa' });

  // Actuals: one person, 10 h on Monday only.
  const ann = await call('foreman', 'POST', '/pm/workforce/people', { siteId: site.id, firstName: 'Ann', lastName: 'Worker' });
  await call('foreman', 'PUT', `/pm/jobs/${job.id}/labour-actuals`, { rows: [{ slotId: slot.id, date: lastMonday, seat: 1, personId: ann.id, nt: 10 }] });
  check('actuals in: awaiting approval', (await status(job.id)) === 'actuals_approval_pending');
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'approve_actuals' });
  let j = await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'confirm_actuals' });
  check('confirming actuals reprices the job as an invoice, from what was worked', j.status === 'invoice_in_progress' && j.latest.kind === 'invoice' && j.latest.total === '2150.00' && est === '6400.00', JSON.stringify({ est, latest: j.latest }));

  // The invoice is below the PO by more than the threshold: approval needed.
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'submit_invoice' });
  j = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('an invoice well below the estimate and PO needs approval', j.status === 'invoice_approval_pending' && j.approvals[0].kind === 'invoice' && ['po_shortfall', 'decrease'].includes(j.approvals[0].triggerReason), JSON.stringify(j.approvals[0]));
  const bell = await call('finance', 'GET', '/pm/notifications');
  check('the approver is notified', bell.unread >= 1 && bell.items.some((n) => n.kind === 'approval_required'), JSON.stringify(bell).slice(0, 200));
  const inbox = await call('finance', 'GET', '/pm/approvals');
  await call('finance', 'POST', `/pm/approvals/steps/${inbox.find((x) => x.job.id === job.id && x.step.status === 'pending').step.id}/sign`, {});
  check('invoice approved', (await status(job.id)) === 'invoice_approved');
  check('the submitter hears back', (await call('pm', 'GET', '/pm/notifications')).items.some((n) => n.kind === 'approval_decided'));

  // JCC from the client's certificate.
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'create_jcc' }, 400); // no JCC yet
  const jcc = await call('pm', 'POST', `/pm/jobs/${job.id}/jcc`, { csv: 'Item,Service Number,Description,Order Qty,Unit Cost,Line Value\n10,L-NT,Normal time,8,200,1600\n20,L-OT,Overtime,10,300,3000' });
  check('JCC claim: normal time capped at the order, overtime as invoiced', jcc.lines[0].deliveredQty === '8.000' && jcc.lines[0].qtyCapped && jcc.lines[1].deliveredValue === '450.00' && jcc.claimedTotal === '2050.00' && jcc.strandedValue === '100.00', JSON.stringify(jcc));
  const edited = await call('pm', 'PATCH', `/pm/jccs/${jcc.id}`, { lines: [{ item: '10', deliveredQty: '8.5', deliveredValue: '1700' }], actualStart: lastMonday, actualEnd: lastMonday });
  check('a draft can be edited; an over-claim is flagged', edited.lines[0].qtyCapped && edited.claimedTotal === '2150.00');
  const issued = await call('pm', 'POST', `/pm/jccs/${jcc.id}/issue`);
  check('issuing the JCC creates it on the job', issued.status === 'jcc_created');
  await call('pm', 'PATCH', `/pm/jccs/${jcc.id}`, { lines: [] }, 400);

  // Transmittal.
  await call('pm', 'POST', `/pm/jobs/${job.id}/ready-for-transmittal`, { outgoing: 'new_calc' });
  const ready = await call('pm', 'GET', '/pm/transmittals/ready');
  check('the job is ready, valued at its invoice', ready.length === 1 && ready[0].amount === '2150.00', JSON.stringify(ready));
  const tr = await call('pm', 'POST', '/pm/transmittals', { jobIds: [job.id], recipient: 'Client hub' });
  check('a transmittal is numbered by day', /^TR-\d{8}-01$/.test(tr.reference), tr.reference);
  check('a job on an open transmittal is not offered again', (await call('pm', 'GET', '/pm/transmittals/ready')).length === 0);
  await call('pm', 'POST', `/pm/transmittals/${tr.id}/finalise`, {});
  check('sending transmits the job', (await status(job.id)) === 'transmitted');
  const back = await call('pm', 'POST', `/pm/transmittals/${tr.id}/returns`, { lines: [{ jobId: job.id, incoming: 'service_entry' }] });
  check('the return routes the job to service entry and closes the batch', back.status === 'returned' && (await status(job.id)) === 'service_entry_pending', JSON.stringify(back.status));
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_service_entry' });
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'approve_service_entry' });

  // Remittance: the client paid R 2 472.50 incl. VAT on the PO.
  const dry = await call('finance', 'POST', '/pm/remittances/import', { csv: 'Document,Clearing Document,PO Number,Amount,Payment Date\nINV-9,CL-1,4509001A,-2472.50,2026-11-14\nINV-10,CL-1,999,100,2026-11-14', dryRun: true });
  check('remittance preview matches the PO (letter suffix folded)', dry.new === 2 && dry.matched === 1, JSON.stringify(dry));
  const rem = await call('finance', 'POST', '/pm/remittances/import', { csv: 'Document,Clearing Document,PO Number,Amount,Payment Date\nINV-9,CL-1,4509001A,-2472.50,2026-11-14\nINV-10,CL-1,999,100,2026-11-14' });
  check('remittance pays the job', rem.paidJobs.length === 1 && (await status(job.id)) === 'paid', JSON.stringify(rem));
  const pos = await call('pm', 'GET', '/pm/client-pos');
  check('the PO total becomes the remitted value excl. VAT', pos.find((x) => x.id === po.id).total === '2150.00', JSON.stringify(pos.map((x) => x.total)));
  check('a re-import skips lines already loaded', (await call('finance', 'POST', '/pm/remittances/import', { csv: 'Document,Clearing Document,PO Number,Amount\nINV-9,CL-1,4509001A,-2472.50', dryRun: true })).duplicate === 1);
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'close' });
  check('closed', (await status(job.id)) === 'closed');

  // Reports.
  const ev = await call('pm', 'GET', `/pm/reports/earned-value?start=2026-01-01&end=${plus(new Date().toISOString().slice(0, 10), 1)}`);
  check('earned value shows the job as closed at the end date', ev.rows.some((r) => r.status === 'closed' && r.endCount === 1), JSON.stringify(ev.rows));
  const kpi = await call('pm', 'GET', '/pm/reports/admin-kpi');
  check('admin KPI counts throughput', kpi.throughput.some((t) => t.action === 'create_jcc'), JSON.stringify(kpi.throughput));
  const ts = await call('pm', 'GET', '/pm/reports/total-scope');
  check('total scope lists the job', ts.some((r) => r.ref === 'INV-1'));
  await call('foreman', 'GET', '/pm/reports/total-scope', undefined, 403);
  // Maintenance tasks (the stand-in for management commands).
  const rebuilt = await call('admin', 'POST', '/pm/work/maintenance/rebuild-activities', {});
  check('rebuild activities runs (closed jobs are left alone)', rebuilt.jobs === 0 && typeof rebuilt.created === 'number', JSON.stringify(rebuilt));
  const remeasured = await call('admin', 'POST', '/pm/work/maintenance/remeasure-scope', {});
  check('re-measure scope runs', typeof remeasured.jobs === 'number', JSON.stringify(remeasured));
  await call('pm', 'POST', '/pm/work/maintenance/remeasure-scope', {}, 403);
  await call('pm', 'POST', '/pm/notifications/read', {});
  check('notifications marked read', (await call('pm', 'GET', '/pm/notifications')).unread === 0);

  await sql.end();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL INVOICING CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
