// End-to-end smoke test of project management through the real API.
// Usage: node pm.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const roles = { pm: 'project_manager', foreman: 'site_foreman', finance: 'finance', viewer: 'viewer' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const project = crypto.randomUUID();
  const other = crypto.randomUUID();
  const cc = { scaffold: crypto.randomUUID(), lagging: crypto.randomUUID(), spare: crypto.randomUUID(), foreign: crypto.randomUUID() };
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'pm-' + Date.now().toString(36)}, 'PM', ${['mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@pm.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into projects (id, tenant_id, code, name) values (${project}, ${tenant}, 'PM-1', 'Board project'), (${other}, ${tenant}, 'PM-2', 'Other project')`;
    await tx`insert into cost_codes (id, tenant_id, project_id, code, description, budget) values (${cc.scaffold}, ${tenant}, ${project}, '100', 'Scaffold', 10000), (${cc.lagging}, ${tenant}, ${project}, '200', 'Lagging', 20000), (${cc.spare}, ${tenant}, ${project}, '900', 'Unlinked', 0), (${cc.foreign}, ${tenant}, ${other}, '100', 'Scaffold', 0)`;
    for (const [code, d, amount] of [[cc.scaffold, 3, 9000], [cc.lagging, 1, 5000], [cc.spare, 2, 99999]]) {
      await tx`insert into cost_entries (tenant_id, project_id, cost_code_id, entry_date, category, description, amount, created_by) values (${tenant}, ${project}, ${code}, ${day(d)}, 'labour', 'Crew', ${amount}, ${users.pm})`;
    }
  });
  await sql.end();
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  await call('viewer', 'GET', '/pm/tasks', undefined, 403);
  const people = await call('foreman', 'GET', '/pm/people');
  check('people to assign work to', people.length === 4, JSON.stringify(people));

  // ---- milestones and tasks with a dependency
  const ms = await call('pm', 'POST', '/pm/milestones', { projectId: project, name: 'Scaffold up', dueOn: day(-20) });
  await call('foreman', 'POST', '/pm/milestones', { projectId: project, name: 'x', dueOn: day(-20) }, 403);
  const scaffold = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'Erect scaffold', milestoneId: ms.id, assigneeId: users.foreman, dueOn: day(-5), estimateHours: '40', checklist: [{ id: 'a', text: 'Base plates', done: false }] });
  check('task numbered and decorated', scaffold.ref === 'PT-0001' && scaffold.checklistTotal === 1 && !scaffold.overdue, JSON.stringify(scaffold).slice(0, 200));
  const lag = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'Lag lines', milestoneId: ms.id, assigneeId: users.foreman, dependsOn: [scaffold.id], dueOn: day(2) });
  check('dependency shows as waiting', lag.blockedBy.length === 1 && lag.blockedBy[0] === 'PT-0001' && lag.overdue, JSON.stringify(lag.blockedBy));
  await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'Starts blocked', status: 'in_progress', dependsOn: [scaffold.id] }, 400);
  await call('pm', 'POST', '/pm/tasks', { projectId: other, title: 'Cross-project', dependsOn: [scaffold.id] }, 400);
  await call('pm', 'PATCH', `/pm/tasks/${scaffold.id}`, { dependsOn: [lag.id] }, 400); // loop

  // ---- the board: dependency rule, ordering, permissions
  await call('foreman', 'POST', `/pm/tasks/${lag.id}/move`, { status: 'in_progress' }, 400);
  const moved = await call('foreman', 'POST', `/pm/tasks/${scaffold.id}/move`, { status: 'done' });
  check('done stamps completion', moved.status === 'done' && moved.completedAt, JSON.stringify(moved).slice(0, 120));
  await call('foreman', 'POST', `/pm/tasks/${lag.id}/move`, { status: 'in_progress' });
  const a = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'A', status: 'todo' });
  const b = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'B', status: 'todo' });
  const c = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'C', status: 'todo' });
  await call('pm', 'POST', `/pm/tasks/${c.id}/move`, { status: 'todo', beforeId: a.id, afterId: b.id });
  const todo = (await call('pm', 'GET', `/pm/tasks?projectId=${project}`)).filter((t) => t.status === 'todo').sort((x, y) => x.position - y.position).map((t) => t.title);
  check('dropping between two cards orders the column', todo.join('') === 'ACB', todo.join(','));
  await call('finance', 'PATCH', `/pm/tasks/${a.id}`, { title: 'Not mine' }, 403);
  await call('foreman', 'DELETE', `/pm/tasks/${a.id}`, undefined, 403);
  await call('pm', 'DELETE', `/pm/tasks/${scaffold.id}`, undefined, 400); // lag depends on it
  const commented = await call('finance', 'POST', `/pm/tasks/${a.id}/comments`, { body: 'Budget code confirmed' });
  check('anyone in the project can comment', commented.comments.length === 1 && commented.comments[0].authorName === 'finance');

  // ---- milestone sign-off needs its tasks done
  await call('pm', 'POST', `/pm/milestones/${ms.id}/complete`, { completedOn: day(0) }, 400);
  await call('foreman', 'POST', `/pm/tasks/${lag.id}/move`, { status: 'done' });
  await call('pm', 'POST', `/pm/milestones/${ms.id}/complete`, { completedOn: day(0) });
  const list = await call('foreman', 'GET', `/pm/milestones?projectId=${project}`);
  check('milestone complete with progress', list[0].state === 'complete' && list[0].progress === 100, JSON.stringify(list[0]));

  // ---- risks, meetings, dashboard, workload
  const r = await call('foreman', 'POST', '/pm/risks', { projectId: project, title: 'Wind at height', category: 'safety', likelihood: 4, impact: 4 });
  check('risk scored', r.score === 16 && r.riskNo === 1, JSON.stringify(r));
  await call('foreman', 'PATCH', `/pm/risks/${r.id}`, { status: 'closed' }, 403);
  const closed = await call('pm', 'PATCH', `/pm/risks/${r.id}`, { status: 'closed' });
  check('a manager closes a risk with a date', closed.status === 'closed' && closed.closedOn, JSON.stringify(closed));
  const reg = await call('pm', 'GET', '/pm/risks');
  check('closed risks leave the heat map', reg.heatMap.flat().reduce((s, n) => s + n, 0) === 0);
  const meeting = await call('pm', 'POST', '/pm/meetings', { projectId: project, title: 'Progress meeting 1', heldOn: day(0), actions: [{ title: 'Book crane', assigneeId: users.pm, dueOn: day(-3) }] });
  const md = await call('foreman', 'GET', `/pm/meetings/${meeting.id}`);
  check('meeting actions become tasks', md.actionItems.length === 1 && md.actionItems[0].title === 'Book crane' && md.actionItems[0].status === 'todo', JSON.stringify(md.actionItems));
  const dash = await call('foreman', 'GET', `/pm/dashboard?projectId=${project}`);
  check('dashboard counts', dash.counts.total === 6 && dash.counts.open === 4 && dash.health.length === 1 && dash.throughput.length === 8, JSON.stringify(dash.counts));
  const wl = await call('pm', 'GET', '/pm/workload?weeks=4');
  check('workload weeks', wl.weeks.length === 4 && Array.isArray(wl.people), JSON.stringify(wl).slice(0, 200));

  // ---- earned value
  const evA = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'Scaffold PR3', assigneeId: users.foreman, startOn: day(10), dueOn: day(1), costCodeId: cc.scaffold, budget: '10000.00' });
  const evB = await call('pm', 'POST', '/pm/tasks', { projectId: project, title: 'Lag PR3', assigneeId: users.foreman, startOn: day(4), dueOn: day(-5), costCodeId: cc.lagging, budget: '20000' });
  await call('pm', 'PATCH', `/pm/tasks/${evB.id}`, { costCodeId: cc.foreign }, 400); // another project's cost code
  await call('foreman', 'PATCH', `/pm/tasks/${evA.id}`, { budget: '1' }, 403); // budgets are the PM's
  await call('foreman', 'POST', `/pm/tasks/${evA.id}/progress`, { percent: 50, asOf: day(5), note: 'Lifts 1 and 2' });
  await call('foreman', 'POST', `/pm/tasks/${evA.id}/progress`, { percent: 40, asOf: day(6) }, 400); // before the last measurement
  await call('foreman', 'POST', `/pm/tasks/${evA.id}/progress`, { percent: 40 }, 400); // going down needs a note
  await call('foreman', 'POST', `/pm/tasks/${evA.id}/progress`, { percent: 60, asOf: day(-1) }, 400); // future
  const am = await call('foreman', 'POST', `/pm/tasks/${evA.id}/progress`, { percent: 80 });
  check('progress recorded with history', am.percentComplete === 80 && am.progress.length === 2 && am.progress[0].percent === 80 && am.costCode === '100', JSON.stringify(am.progress));
  await call('foreman', 'POST', `/pm/tasks/${evB.id}/progress`, { percent: 30 });
  await call('foreman', 'GET', `/pm/earned-value?projectId=${project}`, undefined, 403);
  let ev = await call('finance', 'GET', `/pm/earned-value?projectId=${project}`);
  check('earned value today', ev.bac === '30000.00' && ev.pv === '20000.00' && ev.ev === '14000.00' && ev.ac === '14000.00' && ev.cpi === 1 && ev.spi === 0.7 && ev.tasksInScope === 2, JSON.stringify({ ...ev, curve: ev.curve.length }));
  check('costs on unlinked codes are left out', ev.byCostCode.length === 2 && ev.byCostCode.every((c) => c.code !== '900'), JSON.stringify(ev.byCostCode.map((c) => c.code)));
  const past = await call('pm', 'GET', `/pm/earned-value?projectId=${project}&asOf=${day(5)}`);
  check('earned value as of a past date uses the history', past.ev === '5000.00' && past.pv === '6000.00' && past.ac === '0.00', JSON.stringify({ ev: past.ev, pv: past.pv, ac: past.ac }));
  check('S-curve stops actuals at the as-of date', ev.curve.at(-1).ev === null && ev.curve.find((p) => p.date === day(0)).ev === 14000, JSON.stringify(ev.curve.slice(-3)));
  const bd = await call('foreman', 'POST', `/pm/tasks/${evB.id}/move`, { status: 'done' });
  check('finishing a task records 100%', bd.percentComplete === 100 && bd.progress[0].percent === 100 && bd.progress[0].note === 'Task finished', JSON.stringify(bd.progress));
  await call('foreman', 'POST', `/pm/tasks/${evB.id}/progress`, { percent: 90, note: 'x' }, 400); // done: reopen first
  ev = await call('pm', 'GET', `/pm/earned-value?projectId=${project}`);
  check('earned value follows', ev.ev === '28000.00', ev.ev);

  console.log(failures ? `\n${failures} PM SMOKE CHECK(S) FAILED` : '\nALL PM SMOKE CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
