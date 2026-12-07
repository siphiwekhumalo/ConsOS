// End-to-end smoke test of planning: activities, a work pack (findings, SA/SNA, commit),
// the PPM board with crews, progress and the execution rollup, through the real API.
// Usage: node planning.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const monday = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const roles = { admin: 'admin', pm: 'project_manager', foreman: 'site_foreman', finance: 'finance' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const client = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'pl-' + Date.now().toString(36)}, 'Plan', ${['mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@pl.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into customers (id, tenant_id, name) values (${client}, ${tenant}, 'Plant Co')`;
  });
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- set-up and a job with a PO (no approval needed: high limits)
  const site = await call('admin', 'POST', '/pm/work/sites', { customerId: client, name: 'North' });
  const unit = await call('admin', 'POST', '/pm/work/units', { siteId: site.id, number: '050' });
  await call('admin', 'PUT', `/pm/work/sites/${site.id}/approval-limits`, { tier1UserId: users.finance, tier1Limit: '9000000', tier2UserId: users.admin, tier2Limit: '9999999' });
  await call('admin', 'PUT', `/pm/work/access/${users.foreman}`, { siteIds: [site.id], unitRoles: [] });
  const cat = await call('admin', 'POST', '/pm/work/catalogues', { name: 'Rates', effectiveFrom: '2026-01-01' });
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/import`, { mode: 'replace', csv: ['rate key,discipline,unit,unit price', 'rate_build_structure,scaffolding,m3,100', 'rate_hire_structure,scaffolding,m3,2', 'rate_dismantle_structure,scaffolding,m3,50', 'rate_build_platform,scaffolding,m2,10', 'rate_hire_platform,scaffolding,m2,1', 'rate_dismantle_platform,scaffolding,m2,5', 'rate_management,general,ea,1', 'rate_deflector,scaffolding,ea,1'].join('\n') });
  await call('admin', 'POST', `/pm/work/catalogues/${cat.id}/activate`);
  await call('admin', 'PATCH', '/pm/work/settings', { planning: { workCentreDisciplines: [{ prefix: 'SCAF', discipline: 'scaffolding' }], plannableControlKeys: ['WRK'] } });
  const job = await call('pm', 'POST', '/pm/jobs', { number: 'J-1', workOrder: '7001', operation: '0010', unitId: unit.id, workType: 'maintenance', priority: 3, scopeType: 'scaffolding' });
  await call('pm', 'POST', `/pm/jobs/${job.id}/scaffolds`, { length: '2', width: '2', height: '6', erectDate: day(10), dismantleDate: day(30) });
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_scope' });
  let acts = await call('pm', 'GET', `/pm/jobs/${job.id}/activities`);
  check('scope complete builds erect and dismantle activities', acts.groups.map((g) => g.phase).join(',') === 'erect,dismantle' && acts.groups[0].activities.length === 1 && Number(acts.groups[0].activities[0].budgetHours) > 0, JSON.stringify(acts.groups.map((g) => [g.phase, g.activities.length])));
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'complete_estimate' });
  await call('pm', 'POST', `/pm/jobs/${job.id}/actions`, { action: 'submit_to_client' });
  await call('pm', 'POST', '/pm/client-pos', { poNumber: 'PO-1', workOrder: '7001', operation: '0010', total: '5000' });

  // ---- work pack 1: erect next week, dismantle the week after; an unscoped line
  const next = plus(monday(day(0)), 7);
  const pack1 = ['Order,Activity,Control Key,Work Centre,Functional Location,Earliest Start,Earliest End,Short Text,Priority,PR Number,PO Number,Status',
    `7001,0010,WRK,SCAF1,FL,${next},${plus(next, 2)},Erect scaffold,3,,PO-1,REL`,
    `7001,0020,WRK,SCAF1,FL,${plus(next, 7)},${plus(next, 8)},Dismantle scaffold,3,,PO-1,REL`,
    `7999,0010,WRK,SCAF1,FL,${day(1)},,Erect scaffold to tank,2,,,REL`].join('\n');
  await call('foreman', 'POST', '/pm/planning/packs', { siteId: site.id, filename: 'p1.csv', csv: pack1, packDate: day(0) }, 403);
  const a1 = await call('pm', 'POST', '/pm/planning/packs', { siteId: site.id, filename: 'p1.csv', csv: pack1, packDate: day(0) });
  check('pack analysed: three new lines, findings raised', a1.summary?.new === 3 && a1.findings >= 1, JSON.stringify(a1.summary));
  await call('pm', 'POST', '/pm/planning/packs', { siteId: site.id, filename: 'p2.csv', csv: pack1, packDate: day(0) }, 400); // last one not committed
  let review = await call('foreman', 'GET', `/pm/planning/packs/${a1.upload.id}/review`);
  const erectLine = review.rows.find((r) => r.operation === '0010' && r.workOrder === '7001');
  const orphan = review.rows.find((r) => r.workOrder === '7999');
  check('lines matched to the job with phases; the orphan lacks a job', erectLine.job?.id === job.id && erectLine.phase === 'erect' && erectLine.gaps.length === 0 && orphan.gaps[0] === 'NO_JOB' && orphan.findings.some((f) => f.code === 'DATE_FIRST_NO_SCOPE'), JSON.stringify({ erectLine, orphan }).slice(0, 600));
  await call('pm', 'PATCH', `/pm/planning/lines/${orphan.lineId}`, { decision: 'sa' }, 400); // needs a job first
  await call('pm', 'PATCH', `/pm/planning/lines/${erectLine.lineId}`, { decision: 'sa' });
  let j = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('SA on one phase: partially agreed', j.status === 'partially_service_agreed', j.status);
  const dismLine = review.rows.find((r) => r.operation === '0020');
  await call('pm', 'POST', '/pm/planning/lines/decide', { lineIds: [dismLine.lineId], decision: 'sa' });
  j = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('SA on every phase: ready for execution', j.status === 'ready_for_execution', j.status);
  const commit = await call('pm', 'POST', `/pm/planning/packs/${a1.upload.id}/commit`);
  check('commit writes the client windows and places cards', commit.windows === 2 && commit.placed === 2, JSON.stringify(commit));
  acts = await call('pm', 'GET', `/pm/jobs/${job.id}/activities`);
  check('cards placed on the window start', acts.groups[0].windowStart === next && acts.groups[0].activities[0].plannedStart === next, JSON.stringify(acts.groups[0]).slice(0, 300));

  // ---- crews and the board
  const lead = await call('foreman', 'POST', '/pm/workforce/people', { siteId: site.id, firstName: 'Sam', lastName: 'Lead', nationalId: '8001015009087', trade: 'Section leader' });
  await call('foreman', 'POST', '/pm/workforce/people', { siteId: site.id, firstName: 'Bad', lastName: 'Id', nationalId: '8001015009088' }, 400);
  const imp = await call('foreman', 'POST', '/pm/workforce/people/import', { siteId: site.id, csv: 'First name,Last name,ID number,Trade\nAli,One,,Scaffolder\nBo,Two,,Scaffolder' });
  check('people imported', imp.applied && imp.added === 2, JSON.stringify(imp));
  const crew = await call('foreman', 'POST', '/pm/workforce/crews', { siteId: site.id, unitId: unit.id, name: 'Crew A', leadPersonId: lead.id });
  const crews = await call('pm', 'GET', '/pm/workforce/crews');
  check('the lead is the crew’s first member', crews[0].members.length === 1 && crews[0].members[0].role === 'lead');
  let board = await call('foreman', 'GET', `/pm/planning/board?week=${next}`);
  const card = board.cards.find((c) => c.jobId === job.id && c.phase === 'erect');
  check('the board shows the card in its week, agreed', card && card.state === 'agreed' && card.ref === 'J-1', JSON.stringify(board.cards.map((c) => [c.ref, c.phase, c.state])));
  await call('foreman', 'PATCH', `/pm/planning/cards/${card.id}`, { version: card.version, crewId: crew.id }, 403);
  const moved = await call('pm', 'PATCH', `/pm/planning/cards/${card.id}`, { version: card.version, crewId: crew.id, plannedHours: '6' });
  await call('pm', 'PATCH', `/pm/planning/cards/${card.id}`, { version: card.version, planNote: 'stale' }, 409);
  const other = (await call('pm', 'GET', `/pm/planning/board?week=${next}&weeks=2`)).cards.find((c) => c.phase === 'dismantle');
  const over = await call('pm', 'PATCH', `/pm/planning/cards/${other.id}`, { version: other.version, crewId: crew.id, start: moved.plannedStart, end: moved.plannedStart, plannedHours: '5' }, 400);
  check('a move that overloads the crew day is refused with the days needed', /limit 8 h/.test(over.message ?? '') && /about 1 day/.test(over.message ?? ''), JSON.stringify(over));
  board = await call('pm', 'GET', `/pm/planning/board?week=${next}`);
  check('crew load shows on the board', Object.values(board.crews[0].load).some((h) => h > 0), JSON.stringify(board.crews[0].load));
  await call('pm', 'POST', `/pm/planning/cards/${card.id}/hindrances`, { startDate: day(0), endDate: day(1), reason: 'NOPE' }, 400);
  await call('pm', 'POST', `/pm/planning/cards/${card.id}/hindrances`, { startDate: day(0), endDate: day(1), reason: 'WEATHER', note: 'Wind' });

  // ---- progress drives the job's status
  await call('foreman', 'POST', `/pm/planning/activities/${card.id}/progress`, { percent: 40, hours: '3' });
  j = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('progress on one phase: partially in execution', j.status === 'partially_in_execution', j.status);
  await call('foreman', 'POST', `/pm/planning/activities/${card.id}/progress`, { percent: 20 }, 400); // going down needs a note
  await call('pm', 'POST', `/pm/planning/groups/${acts.groups[0].id}/agreement`, { status: 'sna' }, 400); // work started
  const hist = await call('pm', 'GET', `/pm/planning/activities/${card.id}/history`);
  check('card history: progress and hindrance', hist.progress.length === 1 && hist.hindrances[0].reason === 'WEATHER');
  await call('foreman', 'POST', `/pm/planning/activities/${card.id}/progress`, { percent: 100, hours: '3' });
  await call('foreman', 'POST', `/pm/planning/activities/${other.id}/progress`, { percent: 100, hours: '2' });
  j = await call('pm', 'GET', `/pm/jobs/${job.id}`);
  check('all work done: execution complete', j.status === 'execution_complete', j.status);
  acts = await call('pm', 'GET', `/pm/jobs/${job.id}/activities`);
  check('phase progress and hours roll up', acts.groups[0].percent === 100 && acts.groups[0].spentHours === 6, JSON.stringify(acts.groups.map((g) => [g.percent, g.spentHours])));

  // ---- pack 2: the orphan line disappears; the dismantle date moves later
  const pack2 = ['Order,Activity,Control Key,Work Centre,Functional Location,Earliest Start,Earliest End,Short Text,Priority,PR Number,PO Number,Status',
    `7001,0010,WRK,SCAF1,FL,${next},${plus(next, 2)},Erect scaffold,3,,PO-1,REL`,
    `7001,0020,WRK,SCAF1,FL,${plus(next, 14)},${plus(next, 15)},Dismantle scaffold,3,,PO-1,REL`].join('\n');
  const a2 = await call('pm', 'POST', '/pm/planning/packs', { siteId: site.id, filename: 'p2.csv', csv: pack2, packDate: day(0) });
  check('second pack: one changed, one unchanged, one deleted', a2.summary?.changed === 1 && a2.summary?.unchanged === 1 && a2.summary?.deleted === 1, JSON.stringify(a2.summary));
  review = await call('pm', 'GET', `/pm/planning/packs/${a2.upload.id}/review?kind=deleted`);
  check('deleted line reported for review', review.rows.length === 1 && review.rows[0].findings.some((f) => f.code === 'DELETE_UNKNOWN_STATE'), JSON.stringify(review.rows.map((r) => r.findings)));
  await call('pm', 'POST', `/pm/planning/lines/${review.rows[0].lineId}/complete`, { note: 'Done by others' });

  const report = await call('pm', 'GET', `/pm/planning/report?from=${next}&weeks=3`);
  check('planning report has hours and scaffold tons', report.hours.length >= 1 && report.materials.some((m) => m.unit === 't'), JSON.stringify(report).slice(0, 300));

  await sql.end();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PLANNING CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
