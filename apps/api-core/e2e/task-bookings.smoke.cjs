// End-to-end smoke: time, plant and stores booked against PM tasks, and cost by task.
// Usage: node task-bookings.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
  const users = { owner: crypto.randomUUID(), pm: crypto.randomUUID(), finance: crypto.randomUUID(), foreman: crypto.randomUUID() };
  const roles = { owner: 'owner', pm: 'project_manager', finance: 'finance', foreman: 'site_foreman' };
  const project = crypto.randomUUID();
  const other = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'tb-' + Date.now().toString(36)}, 'Bookings', ${['mod_commercial', 'mod_finance', 'mod_payroll', 'mod_fleet', 'mod_procurement']})`;
    for (const k of Object.keys(users)) {
      await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@tb.test'}, ${k}, 'x', ${roles[k]})`;
    }
    await tx`insert into projects (id, tenant_id, code, name, contract_value) values (${project}, ${tenant}, 'TB-1', 'Refinery lagging', 2000000), (${other}, ${tenant}, 'TB-2', 'Other', 1)`;
  });
  await sql.end();
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  await call('owner', 'POST', '/finance/setup');
  await call('owner', 'POST', `/projects/${project}/cost-codes`, { code: '100', description: 'Lagging', budget: '500000.00' });
  const ctl = await call('owner', 'POST', `/projects/${project}/cost-codes`, { code: '200', description: 'Cladding', budget: '300000.00' });
  const lagging = ctl.costCodes.find((c) => c.code === '100').id;
  const cladding = ctl.costCodes.find((c) => c.code === '200').id;

  // ---- tasks: one on a cost code with a budget, one without a code
  const lag = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'Lag pipe rack 3', costCodeId: lagging, budget: '20000.00', estimateHours: '40', startOn: day(-10), dueOn: day(10) });
  const clean = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'Site clean-up' });
  const elsewhere = await call('pm', 'POST', '/pm/tasks', { projectId: other, title: 'Other job' });
  const forTime = await call('foreman', 'GET', `/payroll/projects/${project}/tasks`);
  check('foreman lists the project’s tasks to book time to', forTime.length === 2 && forTime.find((t) => t.id === lag.id)?.costCodeId === lagging && /^PT-\d{4}$/.test(forTime[0].ref), JSON.stringify(forTime));
  check('plant and stores list the same tasks', (await call('foreman', 'GET', `/plant/projects/${project}/tasks`)).length === 2 && (await call('foreman', 'GET', `/inventory/projects/${project}/tasks`)).length === 2);

  // ---- time
  const emp = await call('finance', 'POST', '/payroll/employees', { employeeNo: 'E01', firstName: 'Sipho', lastName: 'Ndlovu', occupation: 'Insulator', employmentType: 'permanent', payBasis: 'hourly', rate: '60.00', startDate: '2025-01-06', private: { idNumber: '9504105800081', dateOfBirth: '1995-04-10' } });
  const te = (extra, date = day(-2)) => ({ employeeId: emp.id, projectId: project, workDate: date, normalHours: '4', ...extra });
  const cap = await call('foreman', 'POST', '/payroll/timesheets', { entries: [te({ taskId: lag.id }), te({ taskId: lag.id, overtimeHours: '2' }, day(-1))] });
  check('time booked to a task takes the task’s cost code', cap.captured === 2, JSON.stringify(cap));
  await call('foreman', 'POST', '/payroll/timesheets', { entries: [te({ taskId: lag.id, costCodeId: cladding }, day(-3))] }, 400);
  await call('foreman', 'POST', '/payroll/timesheets', { entries: [te({ taskId: clean.id }, day(-3))] }, 400);
  await call('foreman', 'POST', '/payroll/timesheets', { entries: [te({ taskId: elsewhere.id, costCodeId: lagging }, day(-3))] }, 400);
  await call('foreman', 'POST', '/payroll/timesheets', { entries: [te({})] }, 400);
  await call('foreman', 'POST', '/payroll/timesheets', { entries: [te({ taskId: clean.id, costCodeId: cladding }, day(-3))] });
  const sheets = await call('pm', 'GET', `/payroll/timesheets?from=${day(-5)}&projectId=${project}`);
  const lagSheets = sheets.filter((s) => s.taskId === lag.id);
  check('timesheets show the task and its cost code', lagSheets.length === 2 && lagSheets.every((s) => s.costCodeId === lagging && s.taskRef === forTime.find((t) => t.id === lag.id).ref), JSON.stringify(sheets.map((s) => [s.taskRef, s.costCode])));

  // ---- plant
  const asset = await call('pm', 'POST', '/plant/assets', { assetNo: 'CR-01', name: 'Cherry picker', category: 'lifting', meterUnit: 'hours', rateUnit: 'day', chargeRate: '1800.00' });
  await call('foreman', 'POST', `/plant/assets/${asset.id}/usage`, { projectId: project, taskId: lag.id, usedOn: day(-1), quantity: '1' });
  await call('foreman', 'POST', `/plant/assets/${asset.id}/usage`, { projectId: project, taskId: lag.id, costCodeId: cladding, usedOn: day(-1), quantity: '1' }, 400);

  // ---- stores: 10 out, 2 back, at R50 each
  const wool = await call('pm', 'POST', '/inventory/items', { sku: 'MW-50', name: 'Mineral wool 50 mm', unit: 'm2', category: 'material' });
  const store = await call('pm', 'POST', '/inventory/stores', { code: 'SITE', name: 'Site store', kind: 'site', projectId: project });
  await call('owner', 'POST', '/inventory/opening', { storeId: store.id, movedOn: day(-5), reference: 'Opening', lines: [{ itemId: wool.id, quantity: '100', unitCost: '50.00' }] });
  const iss = await call('foreman', 'POST', '/inventory/issues', { storeId: store.id, projectId: project, taskId: lag.id, movedOn: day(-1), lines: [{ itemId: wool.id, quantity: '10' }] });
  check('stores issue to a task is costed', iss.total === '500.00', JSON.stringify(iss));
  await call('foreman', 'POST', '/inventory/returns', { storeId: store.id, projectId: project, taskId: lag.id, movedOn: day(0), lines: [{ itemId: wool.id, quantity: '2' }] });
  // Not on the task: still on the project's cost code, outside task reporting.
  await call('foreman', 'POST', '/inventory/issues', { storeId: store.id, projectId: project, costCodeId: lagging, movedOn: day(0), lines: [{ itemId: wool.id, quantity: '1' }] });

  // ---- cost by task
  await call('pm', 'POST', `/pm/tasks/${lag.id}/progress`, { percent: 25 });
  await call('foreman', 'GET', `/pm/task-costs?projectId=${project}`, undefined, 403);
  const tc = await call('pm', 'GET', `/pm/task-costs?projectId=${project}`);
  const row = tc.tasks?.find((t) => t.id === lag.id);
  check('task actual = plant + stores net of returns', row?.actual === '2200.00' && row.byCategory.plant === '1800.00' && row.byCategory.material === '400.00', JSON.stringify(row));
  check('hours booked, not yet costed by payroll', row?.hours === '10.00' && row.hoursNotCosted === '10.00' && row.hoursPercent === 25, JSON.stringify(row && [row.hours, row.hoursNotCosted, row.hoursPercent]));
  check('earned value and variance per task', row?.earned === '5000.00' && row.variance === '17800.00' && row.cpi === 2.27, JSON.stringify(row && [row.earned, row.variance, row.cpi]));
  check('project cost off any task is shown', tc.totals?.untasked === '50.00' && tc.totals.actual === '2200.00', JSON.stringify(tc.totals));

  const detail = await call('pm', 'GET', `/pm/tasks/${lag.id}/costs`);
  check('task detail lists its time, plant and stores', detail.time?.length === 2 && detail.time.some((t) => t.hours === '6.00') && detail.plant?.length === 1 && detail.stores?.length === 2 && detail.stores.some((s) => s.value === '500.00') && detail.stores.some((s) => s.value === '-100.00'), JSON.stringify({ t: detail.time, p: detail.plant, s: detail.stores }));

  // ---- payroll finalised: labour lands on the task, split by hours
  const pending = await call('pm', 'GET', `/payroll/timesheets?from=${day(-5)}&status=submitted`);
  await call('pm', 'POST', '/payroll/timesheets/approve', { ids: pending.map((t) => t.id) });
  const period = day(-1).slice(0, 7);
  const run = await call('finance', 'POST', '/payroll/pay-runs', { period, payDate: `${period}-25` });
  const done = await call('finance', 'POST', `/payroll/pay-runs/${run.id}/finalise`);
  check('pay run finalised', done.status === 'finalised', JSON.stringify(done).slice(0, 200));
  const after = await call('pm', 'GET', `/pm/task-costs?projectId=${project}`);
  const lagAfter = after.tasks.find((t) => t.id === lag.id);
  const cleanAfter = after.tasks.find((t) => t.id === clean.id);
  const labour = Number(lagAfter.byCategory.labour) + Number(cleanAfter.byCategory.labour);
  check('labour costed to each task by its hours', Number(lagAfter.byCategory.labour) > 0 && Number(cleanAfter.byCategory.labour) > 0 && Math.abs(Number(lagAfter.byCategory.labour) / labour - 10 / 14) < 0.01 && lagAfter.hoursNotCosted === '0.00', JSON.stringify([lagAfter.byCategory, cleanAfter.byCategory, lagAfter.hoursNotCosted]));

  // ---- the booked task is locked to its cost code and cannot be deleted
  await call('pm', 'PATCH', `/pm/tasks/${lag.id}`, { costCodeId: cladding }, 400);
  await call('owner', 'DELETE', `/pm/tasks/${lag.id}`, undefined, 400);

  console.log(failures ? `\n${failures} failure(s)` : '\nall task booking checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
