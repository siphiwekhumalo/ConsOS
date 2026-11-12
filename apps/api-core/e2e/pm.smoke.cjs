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
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'pm-' + Date.now().toString(36)}, 'PM', ${['mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@pm.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into projects (id, tenant_id, code, name) values (${project}, ${tenant}, 'PM-1', 'Board project'), (${other}, ${tenant}, 'PM-2', 'Other project')`;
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

  console.log(failures ? `\n${failures} PM SMOKE CHECK(S) FAILED` : '\nALL PM SMOKE CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
