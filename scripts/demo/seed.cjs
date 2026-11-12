/**
 * ConstructOS demo company: a fully worked, fictional contractor that exercises
 * every module through the real API, so all of the business rules apply.
 *
 *   pnpm demo:seed                      # company "demo"
 *   pnpm demo:seed -- --slug=demo2      # another copy
 *   pnpm demo:seed -- --slug=demo-mining --add=pm
 *                                       # add project management data to a company
 *                                       # seeded before that module existed
 *
 * Needs the stack running (API reachable at CONSTRUCTOS_API, default
 * http://localhost:3000) and DATABASE_URL_OWNER (read from .env by the script
 * runner). Creates the company and its users directly, then does everything
 * else as those users through the API. A random password is printed once at
 * the end; it is not stored anywhere else.
 *
 * Every company, person, ID number and figure here is invented.
 */
const { createRequire } = require('node:module');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const postgres = createRequire(path.join(ROOT, 'packages/db/package.json'))('postgres');
const { hash } = createRequire(path.join(ROOT, 'apps/api-core/package.json'))('@node-rs/argon2');

const API = (process.env.CONSTRUCTOS_API ?? 'http://localhost:3000').replace(/\/$/, '');
const OWNER_URL = process.env.DATABASE_URL_OWNER;
const SLUG = (process.argv.find((a) => a.startsWith('--slug=')) ?? '--slug=demo').slice(7).toLowerCase();
/** --add=pm: add the project management data to a demo company that was seeded before it existed. */
const ADD = (process.argv.find((a) => a.startsWith('--add=')) ?? '').slice(6);

// ----------------------------------------------------------------- helpers

/** Deterministic pseudo-random numbers, so every run builds the same company. */
let seed = 20261113;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

const TODAY = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
const day = (n) => new Date(TODAY.getTime() - n * 86_400_000).toISOString().slice(0, 10); // n days ago
const at = (n, hour = 9) => new Date(TODAY.getTime() - n * 86_400_000 + hour * 3_600_000).toISOString();
const isWeekday = (iso) => ![0, 6].includes(new Date(`${iso}T00:00:00Z`).getUTCDay());
const weekdaysBetween = (from, to) => {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (isWeekday(d)) out.push(d);
  }
  return out;
};
/** The last day of each of the `n` completed months before today, oldest first. */
const monthEnds = (n) => {
  const out = [];
  for (let i = n; i >= 1; i--) out.push(new Date(Date.UTC(TODAY.getUTCFullYear(), TODAY.getUTCMonth() - i + 1, 0)).toISOString().slice(0, 10));
  return out;
};

const tokens = {};
let calls = 0;
async function api(who, method, p, body) {
  calls++;
  const res = await fetch(`${API}/api/v1${p}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && !api.retrying) {
    // Tokens last 15 minutes; sign in again and retry once.
    api.retrying = true;
    await login(who);
    api.retrying = false;
    return api(who, method, p, body);
  }
  if (!res.ok) throw new Error(`${who} ${method} ${p} -> ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}
let PASSWORD;
const USERS = {
  owner: { name: 'Nomvula Dlamini', role: 'owner' },
  finance: { name: 'Johan van der Merwe', role: 'finance' },
  pm: { name: 'Ayanda Nkosi', role: 'project_manager' },
  pm2: { name: 'Priya Naidoo', role: 'project_manager' },
  foreman: { name: 'Thabo Mahlangu', role: 'site_foreman' },
  viewer: { name: 'Grace Mokoena', role: 'viewer' },
  // An outside client: sees only the Client Portal for projects shared with them.
  client: { name: 'Lerato Molefe', role: 'client' },
};
const emailOf = (k) => `${USERS[k].name.toLowerCase().replace(/[^a-z]+/g, '.')}@demo.constructos.test`;
/**
 * In --add mode the demo password is not known (it was printed once), so the
 * script signs its own short-lived tokens with the API's JWT_SECRET, which the
 * script runner reads from .env. Nothing is changed on the users themselves.
 */
const MINTED = {};
function mint(who) {
  const { id, tenantId, role } = MINTED[who];
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ sub: id, tid: tenantId, role, iss: 'constructos', iat: now, exp: now + 900, sat: now });
  tokens[who] = `${head}.${body}.${crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
async function login(who) {
  if (MINTED[who]) return mint(who);
  const res = await fetch(`${API}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenant: SLUG, email: emailOf(who), password: PASSWORD }) });
  const json = await res.json();
  if (!res.ok) throw new Error(`Sign-in failed for ${who}: ${JSON.stringify(json)}`);
  tokens[who] = json.accessToken;
}
const step = (s) => console.log(`\n▸ ${s}`);

/**
 * Milestones, tasks (with checklists and dependencies), comments, sign-offs, risks
 * and a meeting with actions for each board. Days are "days ago": positive is past.
 * Task: [title, milestone, status, assignee, start, due, hours, priority, labels, checklist, depends-on]
 */
async function buildBoards(boards, who) {
  for (const b of boards) {
    const ms = [];
    for (const [name, due] of b.milestones) ms.push(await api(b.lead, 'POST', '/pm/milestones', { projectId: b.p.id, name, dueOn: day(due) }));
    const ids = [];
    for (const [title, m, status, assignee, start, due, hours, priority, labels, checklist, deps] of b.tasks) {
      const t = await api(b.lead, 'POST', '/pm/tasks', {
        projectId: b.p.id,
        title,
        milestoneId: ms[m].id,
        status,
        priority,
        assigneeId: who(assignee),
        startOn: start === null ? null : day(start),
        dueOn: day(due),
        estimateHours: String(hours),
        labels,
        checklist: checklist.map((text, i) => ({ id: `c${i}`, text, done: status === 'done' || (status !== 'todo' && status !== 'backlog' && i < checklist.length - 1) })),
        dependsOn: deps.map((d) => ids[d]),
      });
      ids.push(t.id);
    }
    b.ids = ids;
    for (const [i, author, body] of b.comments) await api(author, 'POST', `/pm/tasks/${ids[i]}/comments`, { body });
    for (const i of b.signOff) await api(b.lead, 'POST', `/pm/milestones/${ms[i].id}/complete`, { completedOn: day(b.milestones[i][1]) });
    for (const [kind, title, category, likelihood, impact, owner, status, mitigation, review] of b.risks) {
      const r = await api(b.lead, 'POST', '/pm/risks', { projectId: b.p.id, kind, title, category, likelihood, impact, ownerId: who(owner), mitigation, reviewOn: review === null ? null : day(review) });
      if (status !== 'open') await api(b.lead, 'PATCH', `/pm/risks/${r.id}`, { status });
    }
    const [title, held, kind, attendees, notes, actions] = b.meeting;
    await api(b.lead, 'POST', '/pm/meetings', { projectId: b.p.id, title, heldOn: day(held), kind, attendees, notes, actions: actions.map(([t, a, due, priority]) => ({ title: t, assigneeId: who(a), dueOn: day(due), priority })) });
  }
}

/** --add=pm: the project management data, added to an existing demo company. */
async function addProjectManagement() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set. Run this through "pnpm demo:seed" so it is read from .env, or set it for this terminal.');
  step(`Adding project management data to "${SLUG}"`);
  const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  const [company] = await sql`select id from tenants where slug = ${SLUG}`;
  if (!company) {
    await sql.end();
    throw new Error(`No company with the ID "${SLUG}".`);
  }
  const found = await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${company.id}, true)`;
    const [users, projects, [{ n }]] = await Promise.all([
      // The owner role is not bound by row-level security: filter by company explicitly.
      tx`select id, email, role, full_name from users where tenant_id = ${company.id} and is_active`,
      tx`select id, code from projects where tenant_id = ${company.id}`,
      tx`select count(*)::int as n from pm_tasks where tenant_id = ${company.id}`,
    ]);
    return { users, projects, tasks: n };
  });
  await sql.end();
  if (found.tasks > 0) throw new Error(`"${SLUG}" already has ${found.tasks} project management tasks; nothing was added.`);
  if (!found.users.some((u) => u.email === emailOf('owner'))) return addMiningBoards(company, found);
  for (const k of ['owner', 'finance', 'pm', 'pm2', 'foreman']) {
    const u = found.users.find((x) => x.email === emailOf(k));
    if (!u) throw new Error(`"${SLUG}" does not look like a demo company: ${emailOf(k)} is missing.`);
    MINTED[k] = { id: u.id, tenantId: company.id, role: u.role };
    mint(k);
  }
  const project = (code) => {
    const p = found.projects.find((x) => x.code === code);
    if (!p) throw new Error(`"${SLUG}" has no project ${code}.`);
    return { id: p.id, ref: code };
  };
  await seedProjectManagement({ tp: project('TP-2601'), vr: project('VR-2602'), mp: project('MP-2603'), tenant: company.id });
  console.log(`\n✔ Project management data added to "${SLUG}" (${calls} API calls). Sign in as before.`);
}

/**
 * --add=pm on the older mining demo company (projects DM-101 to DM-104, which this
 * seeder did not create): boards built around its own projects and people.
 * Its projects carry no cost codes, so there is no earned value data here.
 */
async function addMiningBoards(company, found) {
  const person = (u) => !/\(pty\)|ltd/i.test(u.full_name);
  const pm = found.users.find((u) => u.role === 'project_manager') ?? found.users.find((u) => u.role === 'owner' && person(u)) ?? found.users[0];
  const boss = found.users.find((u) => u.role === 'owner' && person(u) && u.id !== pm.id) ?? found.users.find((u) => u.role === 'owner' && u.id !== pm.id) ?? pm;
  MINTED.pm = { id: pm.id, tenantId: company.id, role: pm.role };
  MINTED.boss = { id: boss.id, tenantId: company.id, role: boss.role };
  mint('pm');
  mint('boss');
  const who = (k) => MINTED[k].id;
  const p = (code) => found.projects.find((x) => x.code === code);
  const boards = [
    {
      p: p('DM-101'), lead: 'pm',
      milestones: [['Shaft access and isolation', 55], ['Headgear and conveyance refurbished', -10], ['Commissioning and handback to production', -40]],
      tasks: [
        ['Shaft isolation and lock-out with the mine engineer', 0, 'done', 'pm', 62, 58, 8, 'urgent', ['safety', 'permit'], [], []],
        ['Rope and conveyance inspection by competent person', 0, 'done', 'boss', 58, 50, 16, 'high', ['inspection'], [], [0]],
        ['Strip corroded bunton steel, levels 3 to 7', 1, 'done', 'pm', 50, 30, 220, 'high', ['steelwork'], [], [1]],
        ['Install new buntons and guides, levels 3 to 7', 1, 'in_progress', 'pm', 30, -6, 260, 'urgent', ['steelwork'], ['Level 3', 'Level 4', 'Level 5', 'Levels 6 and 7'], [2]],
        ['Headgear sheave wheel bearing replacement', 1, 'review', 'boss', 25, 4, 48, 'high', ['mechanical'], ['Bearings delivered', 'Alignment check', 'Vibration baseline'], [1]],
        ['Signalling system upgrade with the electrical contractor', 2, 'todo', 'pm', -2, -25, 40, 'medium', ['electrical'], [], [3]],
        ['Test runs and DMR shaft inspection', 2, 'backlog', 'boss', -26, -36, 24, 'high', ['commissioning', 'statutory'], [], [3, 5]],
      ],
      risks: [
        ['risk', 'Falling objects during work in the shaft barrel', 'safety', 3, 5, 'pm', 'mitigating', 'Bratticed working platform with kick plates; tool lanyards mandatory; exclusion below.', -3],
        ['issue', 'Bunton steel for levels 6 and 7 delivered short', 'supply_chain', 5, 3, 'pm', 'open', 'Supplier to deliver the balance this week; crew moved to level 5 meanwhile.', -1],
        ['risk', 'Production delay penalty if handback slips', 'commercial', 2, 5, 'boss', 'open', 'Daily progress against the shutdown plan with the mine; second shift on standby.', 4],
      ],
      meeting: ['Shaft 4 shutdown coordination no. 5', 3, 'client', 'Mine engineer, shaft timberman, Sipho Dlamini, Thandi Mokoena', 'Levels 3 and 4 complete. Short delivery on bunton steel for the lower levels; supplier committed to this week. Sheave bearings fitted, awaiting vibration baseline.', [['Confirm balance of bunton steel delivery', 'pm', -2, 'urgent'], ['Book DMR inspector for the test runs', 'boss', -15, 'high']]],
      comments: [[3, 'pm', 'Level 4 guides aligned and signed off by the mine surveyor.'], [4, 'boss', 'Vibration baseline booked for Thursday.']],
      signOff: [0],
    },
    {
      p: p('DM-102'), lead: 'pm',
      milestones: [['Survey and design approval', 80], ['Wall raise to RL 1 245 m', -20], ['Freeboard certified and as-builts', -60]],
      tasks: [
        ['Topographic survey of the existing wall', 0, 'done', 'pm', 90, 84, 24, 'high', ['survey'], [], []],
        ['Engineer of record approves raise design', 0, 'done', 'boss', 84, 72, 6, 'urgent', ['design', 'statutory'], [], [0]],
        ['Water use licence conditions checklist', 0, 'done', 'boss', 80, 70, 10, 'high', ['environmental'], [], []],
        ['Cyclone sand placement, first lift', 1, 'done', 'pm', 60, 35, 300, 'high', ['earthworks'], [], [1]],
        ['Cyclone sand placement, second lift', 1, 'in_progress', 'pm', 34, -12, 320, 'high', ['earthworks'], ['Western flank', 'Northern flank', 'Compaction tests'], [3]],
        ['Install piezometers and survey beacons', 1, 'todo', 'boss', -5, -18, 40, 'medium', ['monitoring'], [], [3]],
        ['Penstock extension and decant check', 2, 'backlog', 'pm', -20, -45, 60, 'medium', ['mechanical'], [], [4]],
        ['Freeboard survey and engineer certificate', 2, 'backlog', 'boss', -46, -58, 12, 'high', ['statutory'], [], [4, 5]],
      ],
      risks: [
        ['risk', 'Heavy rain softens the wall during placement', 'environmental', 4, 4, 'pm', 'mitigating', 'Stop placement above 25 mm in 24 hours; stormwater cut-off drains maintained daily.', -2],
        ['risk', 'Compaction tests fail on the second lift', 'technical', 2, 4, 'pm', 'open', 'Moisture control at the cyclones; independent lab on site twice a week.', 5],
        ['issue', 'Community access road crosses the haul route', 'client', 4, 2, 'boss', 'open', 'Flagmen and a temporary crossing agreed with the community liaison officer.', -4],
      ],
      meeting: ['Tailings raise progress meeting no. 9', 6, 'progress', 'Engineer of record, mine environmental officer, Sipho Dlamini', 'First lift accepted; second lift 40% placed. Compaction results within spec. Piezometer installation can start once the western flank is up.', [['Issue lab results pack to the engineer', 'pm', -1, 'high'], ['Order piezometers', 'boss', -3, 'medium']]],
      comments: [[4, 'pm', 'Western flank at design level; moving the cyclones to the north side.'], [1, 'boss', 'Design approval letter filed on the project.']],
      signOff: [0],
    },
    {
      p: p('DM-103'), lead: 'pm',
      milestones: [['Long-lead equipment ordered', 45], ['Conveyor CV-07 upgrade installed', -14], ['Load test and handover', -30]],
      tasks: [
        ['Order 1 200 mm belt and idler sets', 0, 'done', 'pm', 50, 46, 6, 'urgent', ['procurement'], [], []],
        ['Order drive pulley and 250 kW motor', 0, 'done', 'boss', 50, 45, 6, 'urgent', ['procurement'], [], []],
        ['Plant shutdown plan agreed with processing', 1, 'done', 'pm', 30, 21, 12, 'high', ['planning'], [], []],
        ['Remove old belt and idlers on CV-07', 1, 'in_progress', 'pm', 8, -2, 120, 'high', ['mechanical'], ['Tail section', 'Carry side', 'Return side'], [2]],
        ['Install new drive, pulley and motor', 1, 'todo', 'pm', -3, -10, 140, 'urgent', ['mechanical', 'lifting'], [], [3]],
        ['Belt splicing and tracking', 1, 'todo', 'boss', -10, -13, 60, 'high', ['mechanical'], [], [4]],
        ['Load test at rated tonnage', 2, 'backlog', 'boss', -15, -18, 16, 'high', ['commissioning'], [], [5]],
      ],
      risks: [
        ['risk', 'Motor delivery slips past the shutdown window', 'supply_chain', 3, 5, 'boss', 'mitigating', 'Weekly expediting with the OEM; existing motor refurbished as a fallback.', -2],
        ['risk', 'Crane lift over the live crusher feed', 'safety', 2, 5, 'pm', 'open', 'Lift plan signed by the appointed lifting supervisor; feed stopped for the lift.', 1],
      ],
      meeting: ['CV-07 shutdown readiness review', 9, 'site', 'Processing plant manager, lifting supervisor, Sipho Dlamini, Thandi Mokoena', 'All long-lead items on site except the motor (ETA next week). Shutdown starts as planned; old belt removal under way.', [['Confirm motor delivery date in writing', 'boss', -1, 'urgent'], ['Submit lift plan for the drive pulley', 'pm', -2, 'high']]],
      comments: [[3, 'pm', 'Tail section stripped; idler frames in good condition and reused.']],
      signOff: [0],
    },
    {
      p: p('DM-104'), lead: 'pm',
      milestones: [['Contract award to site establishment', -14], ['Haul road layer works', -70], ['Final surfacing and handover', -120]],
      tasks: [
        ['Kick-off meeting with the mine roads engineer', 0, 'todo', 'pm', null, -3, 4, 'high', ['client'], [], []],
        ['Baseline programme and method statement', 0, 'todo', 'pm', -1, -8, 24, 'high', ['planning'], [], []],
        ['Appoint crusher-run supplier', 0, 'todo', 'boss', null, -10, 8, 'medium', ['procurement'], [], []],
        ['Site camp and plant yard establishment', 0, 'backlog', 'pm', -9, -14, 60, 'medium', ['establishment'], [], [1]],
        ['Rip and recompact existing layers', 1, 'backlog', 'pm', -15, -45, 400, 'high', ['earthworks'], [], [3]],
      ],
      risks: [['risk', 'Mine traffic shares the road during construction', 'safety', 4, 5, 'pm', 'open', 'Half-width construction with a traffic management plan agreed with mine security.', -7]],
      meeting: ['Award and handover meeting', 1, 'client', 'Mine roads engineer, procurement officer, Sipho Dlamini', 'Contract awarded. Site establishment from week 2. Traffic management plan required before any work on the live road.', [['Draft the traffic management plan', 'pm', -5, 'urgent']]],
      comments: [],
      signOff: [],
    },
  ].filter((b) => b.p);
  if (!boards.length) throw new Error(`"${SLUG}" has neither the demo projects (TP-2601...) nor the mining projects (DM-101...); nothing was added.`);
  step(`Project management boards on ${boards.map((b) => b.p.code).join(', ')}`);
  await buildBoards(boards, who);
  const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${company.id}, true)`;
    await tx`update pm_tasks set completed_at = due_on + time '15:30' where tenant_id = ${company.id} and status = 'done' and due_on is not null`;
  });
  await sql.end();
  console.log(`\n✔ Project management data added to "${SLUG}" (${calls} API calls). Sign in as before.`);
}

/** Project management: milestones, the board, risks, meetings and earned value on the three won projects. */
async function seedProjectManagement({ tp, vr, mp, tenant }) {
  step('Project management: milestones, the Kanban board, risks and meetings');
  const people = await api('pm', 'GET', '/pm/people');
  const who = (k) => people.find((u) => u.fullName === USERS[k].name).id;
  // Days are "days ago": positive is past, negative is future.
  // Task: [title, milestone, status, assignee, start, due, hours, priority, labels, checklist, depends-on]
  const boards = [
    {
      p: tp, lead: 'pm',
      milestones: [['Mobilisation and site establishment', 70], ['Pipe rack insulation complete', -12], ['Cladding, inspection and handover', -45]],
      tasks: [
        ['Site induction and permits for all crews', 0, 'done', 'foreman', 80, 75, 16, 'high', ['safety'], [], []],
        ['Set up laydown area and site store', 0, 'done', 'foreman', 78, 72, 24, 'medium', [], [], []],
        ['Scaffold design approval for pipe rack 2', 1, 'done', 'pm', 60, 50, 12, 'high', ['scaffold'], [], []],
        ['Erect scaffold to pipe rack 2, level 2', 1, 'done', 'foreman', 50, 38, 80, 'high', ['scaffold'], [], [2]],
        ['Strip old lagging on PR2', 1, 'review', 'foreman', 38, 20, 60, 'medium', [], ['Asbestos-free certificate on file', 'Waste skip ordered', 'Area barricaded and signed'], [3]],
        ['Insulate PR2 lines with 50 mm mineral wool', 1, 'in_progress', 'foreman', 20, -5, 120, 'high', ['insulation'], ['Lines 2-101 to 2-118', 'Lines 2-119 to 2-140', 'Valve boxes'], [3]],
        ['Heat-trace check with client E&I before close-up', 1, 'todo', 'pm', null, -8, 6, 'high', ['client'], [], [5]],
        ['Order aluminium cladding sheets', 2, 'todo', 'pm', null, 5, 4, 'urgent', ['procurement'], [], []],
        ['Clad PR2 and seal joints', 2, 'backlog', 'foreman', -10, -40, 90, 'medium', ['cladding'], [], [5]],
        ['QC inspection and test plan sign-off', 2, 'backlog', 'pm', null, -42, 8, 'medium', ['quality'], [], [8]],
      ],
      risks: [
        ['risk', 'Late scaffold handover delays insulation', 'programme', 4, 3, 'pm', 'mitigating', 'Second scaffold crew booked for PR3; daily handover checks with the scaffold supervisor.', -7],
        ['risk', 'Heat tracing damaged while stripping old lagging', 'technical', 2, 4, 'foreman', 'open', 'Client E&I to isolate and mark heat-trace runs before stripping starts.', 3],
        ['issue', 'Aluminium cladding lead time is six weeks', 'supply_chain', 5, 3, 'pm', 'open', 'Order now from Thermal Supplies; ask for part delivery for PR2 first.', -3],
      ],
      meeting: ['Weekly progress meeting no. 6', 7, 'progress', 'Client project engineer, Ayanda Nkosi, Thabo Mahlangu, scaffold supervisor', 'PR2 scaffold handed over late on day 38. Stripping nearly complete; insulation under way on the first run of lines. Cladding lead time is the main programme risk.', [['Confirm heat-trace isolation with client E&I', 'pm', -3, 'high'], ['Expedite the cladding order', 'pm', -2, 'urgent']]],
      comments: [[4, 'foreman', 'Asbestos-free certificate received from the client; stripping can continue on the east side.'], [5, 'pm', 'Please photograph each valve box before closing up for the QC pack.']],
      signOff: [0],
    },
    {
      p: vr, lead: 'pm2',
      milestones: [['Access and scaffolding to tanks T1 to T3', 30], ['Cladding replacement T1 to T3', -20], ['Handover and as-built pack', -60]],
      tasks: [
        ['Scaffold tanks T1 and T2', 0, 'done', 'foreman', 70, 50, 120, 'high', ['scaffold'], [], []],
        ['Scaffold tank T3', 0, 'in_progress', 'foreman', 45, 28, 60, 'high', ['scaffold'], ['Base plates on T3 bund', 'Lifts 1 to 4', 'Scaff-tag inspection'], []],
        ['Remove damaged cladding on T1', 1, 'done', 'foreman', 40, 30, 40, 'medium', ['cladding'], [], [0]],
        ['Install new cladding on T1', 1, 'in_progress', 'foreman', 28, -6, 90, 'high', ['cladding'], ['Shell courses 1 to 3', 'Shell courses 4 to 6', 'Roof flashing'], [2]],
        ['Remove and replace cladding on T2', 1, 'todo', 'foreman', -5, -15, 120, 'medium', ['cladding'], [], [0]],
        ['Weekly hot-work permit renewal', 1, 'todo', 'pm2', null, 2, 2, 'high', ['safety'], [], []],
        ['Price variation VO-02 for extra tank nozzles', 1, 'review', 'pm2', 10, 4, 6, 'medium', ['commercial'], [], []],
        ['Compile as-built drawings', 2, 'backlog', 'pm2', null, -55, 16, 'low', ['handover'], [], []],
      ],
      risks: [
        ['risk', 'Wind stops work at height on tank roofs', 'safety', 4, 4, 'foreman', 'open', 'Stop work above 40 km/h measured at the roof; schedule roof work for mornings.', -2],
        ['risk', 'Client delays hot-work permits', 'client', 3, 3, 'pm2', 'mitigating', 'Permit requests submitted 48 hours ahead; weekly permit meeting with the client SHE officer.', 5],
        ['issue', 'Corroded nozzle flanges found on T1', 'technical', 5, 2, 'pm2', 'open', 'Raised with client; priced as variation VO-02.', -10],
      ],
      meeting: ['Client site meeting: tank T3 access', 10, 'client', 'Client maintenance manager, Priya Naidoo, Thabo Mahlangu', 'T3 bund floor uneven; scaffold design needs revising before lifts 3 and 4. Client to confirm nozzle repair scope by Friday.', [['Submit revised scaffold design for T3', 'pm2', 1, 'high'], ['Confirm nozzle repair scope with client', 'pm2', 3, 'medium']]],
      comments: [[1, 'foreman', 'Lift 3 delayed: waiting on the revised scaffold design for the bund.'], [6, 'pm2', 'Sent to the client QS for review.']],
      signOff: [],
    },
    {
      p: mp, lead: 'pm',
      milestones: [['Outage start: scaffold and access', 20], ['Boiler lagging 50% complete', -5], ['Outage return to service', -30]],
      tasks: [
        ['Outage readiness review with client', 0, 'done', 'pm', 35, 30, 4, 'high', ['client'], [], []],
        ['Scaffold boiler front and side walls', 0, 'done', 'foreman', 30, 22, 160, 'urgent', ['scaffold'], [], [0]],
        ['Night-shift roster for lagging crews', 1, 'done', 'pm', 22, 20, 3, 'medium', [], [], []],
        ['Lag boiler drum and headers', 1, 'in_progress', 'foreman', 20, -3, 200, 'urgent', ['insulation', 'night shift'], ['Drum', 'Front headers', 'Rear headers', 'Downcomers'], [1]],
        ['Inspect lagging thickness at QC hold point', 1, 'todo', 'pm', null, -4, 8, 'high', ['quality'], [], [3]],
        ['Replace burnt-out cladding on economiser', 2, 'todo', 'foreman', -2, -20, 80, 'medium', ['cladding'], [], []],
        ['Crane lift plan for economiser panels', 2, 'todo', 'pm', null, 1, 6, 'urgent', ['lifting'], [], []],
        ['Demobilise scaffold after outage', 2, 'backlog', 'foreman', -25, -28, 60, 'medium', ['scaffold'], [], [3]],
      ],
      risks: [
        ['risk', 'Outage window extended at our cost', 'commercial', 3, 5, 'pm', 'open', 'Daily progress against the outage programme; second crew on standby.', -1],
        ['risk', 'Fatigue on 12-hour night shifts', 'safety', 3, 4, 'foreman', 'mitigating', 'Shift length capped at 12 hours with two breaks; supervisor fitness checks.', 2],
        ['risk', 'Scaffold material shortage', 'supply_chain', 2, 3, 'pm', 'closed', 'Additional tube and fittings delivered from the yard.', null],
      ],
      meeting: ['Daily outage coordination', 1, 'site', 'Client outage manager, Ayanda Nkosi, Thabo Mahlangu, crane contractor', 'Drum lagging about 60% complete. Economiser cladding damage worse than surveyed. Crane needed on day 24.', [['Add a second lagging crew on night shift', 'pm', -2, 'urgent'], ['Book the crane for the economiser lift', 'pm', -1, 'high']]],
      comments: [[3, 'foreman', 'Drum done. Front headers about half way; rear headers start tonight.'], [3, 'pm', 'Good progress. Hold point inspection booked for when the headers are done.']],
      signOff: [0],
    },
  ];
  await buildBoards(boards, who);
  // Earned value: scheduled tasks sit on the project's cost codes, and work in progress
  // is measured on site every couple of weeks. Task budgets are sized from the cost
  // booked to each code so each project tells a story: TP slightly under budget,
  // VR about on budget, the MP outage overrunning.
  const targetCpi = new Map([[tp, 1.06], [vr, 0.98], [mp, 0.87]]);
  const ownerDb = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  for (const b of boards) {
    const codes = (await api(b.lead, 'GET', `/pm/projects/${b.p.id}/cost-codes`)).filter((c) => Number(c.budget) > 0);
    const spent = await ownerDb.begin(async (tx) => {
      await tx`select set_config('app.current_tenant', ${tenant}, true)`;
      return tx`select cost_code_id, sum(amount)::float8 as ac from cost_entries where tenant_id = ${tenant} and project_id = ${b.p.id} group by cost_code_id`;
    });
    const planned = b.tasks.map((t, i) => ({ t, i })).filter(({ t }) => t[4] !== null);
    for (const x of planned) {
      const [, , status, , start, due] = x.t;
      const plannedShare = start <= 0 ? 0 : Math.min(1, (start + 1) / (start - due + 1));
      x.final = status === 'done' ? 100 : status === 'review' ? 95 : status === 'in_progress' ? Math.max(10, Math.min(90, Math.round(plannedShare * 85))) : 0;
    }
    // Tasks are dealt to the codes that carry cost, biggest earned work to the biggest
    // spender first in a snake order, so every code has earned work to set against its spend.
    const acOf = (c) => spent.find((r) => r.cost_code_id === c.id)?.ac ?? 0;
    const costed = codes.filter((c) => acOf(c) > 0).sort((p, q) => acOf(q) - acOf(p));
    const pool = costed.length ? costed : codes;
    const byCode = new Map();
    [...planned].sort((p, q) => q.t[6] * q.final - p.t[6] * p.final).forEach((x, k) => {
      const n = pool.length;
      const pos = k % n;
      const c = pool[Math.floor(k / n) % 2 === 0 ? pos : n - 1 - pos];
      byCode.set(c, [...(byCode.get(c) ?? []), x]);
    });
    for (const [c, xs] of byCode) {
      const hours = xs.reduce((s, x) => s + x.t[6], 0);
      const earnedShare = xs.reduce((s, x) => s + x.t[6] * x.final, 0) / hours / 100;
      const ac = spent.find((r) => r.cost_code_id === c.id)?.ac ?? 0;
      // EV on this code ≈ AC × target CPI, so BAC = AC × CPI / share earned.
      // Kept within 1.5× the code's own budget, so a code with little earned yet stays sensible.
      const bac = Math.min(earnedShare > 0 && ac > 0 ? (ac * targetCpi.get(b.p)) / earnedShare : Number(c.budget) * 0.5, Number(c.budget) * 1.5);
      const total = Math.round(bac * 100);
      let left = total;
      xs.forEach((x, j) => {
        const cents = j === xs.length - 1 ? left : Math.round((total * x.t[6]) / hours);
        left -= cents;
        x.budget = (cents / 100).toFixed(2);
        x.code = c.id;
      });
    }
    for (const x of planned) await api(b.lead, 'PATCH', `/pm/tasks/${b.ids[x.i]}`, { costCodeId: x.code, budget: x.budget });
    // A budgeted task with no start date yet: earned value lists it as not measured.
    const unscheduled = b.tasks.findIndex((t) => t[4] === null && t[2] !== 'done');
    if (unscheduled >= 0) await api(b.lead, 'PATCH', `/pm/tasks/${b.ids[unscheduled]}`, { budget: '15000.00' });
    for (const x of planned) {
      const [, , status, , start] = x.t;
      if ((status !== 'in_progress' && status !== 'review') || start <= 0) continue;
      const final = x.final;
      const dates = [...new Set([Math.round((start * 2) / 3), Math.round(start / 3), 0])].filter((d) => d < start);
      for (const [k, d] of dates.entries()) {
        const percent = Math.round((final * (k + 1)) / dates.length);
        await api(b.lead, 'POST', `/pm/tasks/${b.ids[x.i]}/progress`, { percent, asOf: day(d), note: k === dates.length - 1 ? 'Measured with the client QS' : 'Site measure' });
      }
    }
  }
  await ownerDb.end();

  // The API stamps completion "now"; in the story these tasks were finished on their due dates.
  const owner = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  await owner.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    // Only this company's tasks: the owner role is not bound by row-level security.
    await tx`update pm_tasks set completed_at = due_on + time '15:30' where tenant_id = ${tenant} and status = 'done' and due_on is not null`;
  });
  await owner.end();
}

// ----------------------------------------------------------------- run

(async () => {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(SLUG) || process.argv.slice(2).some((a) => !a.startsWith('--'))) {
    throw new Error(`"${process.argv.slice(2).join(' ')}" is not a valid organisation ID. Use letters, digits and hyphens, e.g. --slug=demo-pm`);
  }
  if (!OWNER_URL) {
    throw new Error(
      [
        'DATABASE_URL_OWNER is not set. Add it to .env, or set it for this terminal. For the local Docker stack:',
        "  PowerShell:  $env:DATABASE_URL_OWNER = 'postgres://constructos_owner:owner_local_dev@localhost:5434/constructos'",
        "  bash:        export DATABASE_URL_OWNER='postgres://constructos_owner:owner_local_dev@localhost:5434/constructos'",
      ].join('\n'),
    );
  }
  const health = await fetch(`${API}/api/v1/health`).catch(() => null);
  if (!health?.ok) throw new Error(`The API is not reachable at ${API}. Start the stack, or set CONSTRUCTOS_API.`);
  if (ADD) {
    if (ADD !== 'pm') throw new Error(`--add=${ADD} is not known. Use --add=pm.`);
    return addProjectManagement();
  }

  // ================================================================ company and users
  step(`Company "${SLUG}" and users`);
  const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  const [exists] = await sql`select id from tenants where slug = ${SLUG}`;
  if (exists) {
    await sql.end();
    throw new Error(`A company with the ID "${SLUG}" already exists. Use --slug=<another id>.`);
  }
  PASSWORD = crypto.randomBytes(12).toString('base64url');
  const passwordHash = await hash(PASSWORD);
  const tenant = crypto.randomUUID();
  const modules = ['mod_commercial', 'mod_payroll', 'mod_crm', 'mod_finance', 'mod_estimating', 'mod_procurement', 'mod_field', 'mod_fleet', 'mod_hse', 'mod_portal', 'mod_ai'];
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, tier, active_modules) values (${tenant}, ${SLUG}, 'Ubuntu Thermal & Access (demo)', 'enterprise', ${modules})`;
    for (const k of Object.keys(USERS)) {
      await tx`insert into users (tenant_id, email, full_name, password_hash, role) values (${tenant}, ${emailOf(k)}, ${USERS[k].name}, ${passwordHash}, ${USERS[k].role})`;
    }
  });
  await sql.end();
  for (const k of Object.keys(USERS)) await login(k);
  const me = await api('owner', 'GET', '/me');

  // ================================================================ books
  step('Chart of accounts, opening balances');
  await api('owner', 'POST', '/finance/setup');
  await api('owner', 'PATCH', '/finance/settings', { vatNumber: '4730261113' });
  let accounts = await api('finance', 'GET', '/finance/accounts');
  const acc = (code) => accounts.find((a) => a.code === code).id;
  await api('finance', 'POST', '/finance/journals', { entryDate: day(220), description: 'Opening balances: share capital and bank', lines: [{ accountId: acc('1000'), debit: '3500000.00' }, { accountId: acc('3000'), credit: '3500000.00' }] });
  await api('finance', 'POST', '/finance/journals', { entryDate: day(220), description: 'Opening balances: plant financed by term loan', lines: [{ accountId: acc('1500'), debit: '4200000.00' }, { accountId: acc('2500'), credit: '4200000.00' }] });

  // ================================================================ clients, tenders, projects
  step('Clients, contacts and the tender pipeline');
  const CLIENTS = [
    { name: 'Thaba Platinum Mining (Pty) Ltd', sector: 'mining', province: 'LP', contact: ['Lerato Molefe', 'Contracts manager'] },
    { name: 'Vaalrand Petrochemicals Ltd', sector: 'petrochemical', province: 'GP', contact: ['Pieter Joubert', 'Maintenance planner'] },
    { name: 'Mopane Power Generation', sector: 'power', province: 'MP', contact: ['Zanele Khoza', 'Outage manager'] },
    { name: 'Lowveld Paper Mill', sector: 'manufacturing', province: 'MP', contact: ['Kevin Pillay', 'Engineering manager'] },
    { name: 'Rand Metro Water Utility', sector: 'government', province: 'GP', contact: ['Sibusiso Zulu', 'Supply chain officer'] },
  ];
  const clients = [];
  for (const c of CLIENTS) {
    const a = await api('pm', 'POST', '/crm/accounts', { name: c.name, sector: c.sector, province: c.province, paymentTermsDays: 30, vatNumber: `4${between(100000000, 999999999)}` });
    await api('pm', 'POST', `/crm/accounts/${a.id}/contacts`, { fullName: c.contact[0], jobTitle: c.contact[1], email: `${c.contact[0].toLowerCase().replace(/ /g, '.')}@client.example`, isPrimary: true });
    clients.push(a);
  }

  /** Lines: [lineNo, description, unit, qty, clientRate, internalRate]. */
  const WON = [
    {
      client: 0, ref: 'TP-2601', title: 'Concentrator plant re-insulation', form: 'NEC4_ECC', labour: '1.2', plant: '1.5',
      lines: [
        ['1.1', 'Strip and dispose of existing lagging', 'm2', '1200', '85.00', '80.00'],
        ['1.2', 'Mineral wool 50 mm, supply and fix', 'm2', '1200', '620.00', '560.00'],
        ['1.3', 'Aluminium cladding 0.8 mm', 'm2', '1200', '480.00', '450.00'],
        ['1.4', 'Scaffolding (access)', 'sum', '1', '650000.00', '690000.00'],
        ['1.5', 'Preliminaries and general', 'sum', '1', '380000.00', '300000.00'],
      ],
    },
    {
      client: 1, ref: 'VR-2602', title: 'Tank farm cladding replacement', form: 'GCC_2015', labour: '2.2', plant: '2.4',
      lines: [
        ['2.1', 'Remove damaged cladding', 'm2', '2400', '45.00', '42.00'],
        ['2.2', 'Mineral wool 75 mm, supply and fix', 'm2', '2400', '710.00', '640.00'],
        ['2.3', 'Cladding (subcontract)', 'm2', '2400', '400.00', '375.00'],
        ['2.4', 'Preliminaries and general', 'sum', '1', '420000.00', '350000.00'],
      ],
    },
    {
      client: 2, ref: 'MP-2603', title: 'Unit 3 boiler lagging (outage)', form: 'FIDIC_RED', labour: '3.1', plant: '3.3',
      lines: [
        ['3.1', 'High-temperature blanket, supply and fix', 'm2', '900', '940.00', '870.00'],
        ['3.2', 'Stainless steel banding and fixings', 'm', '3500', '38.00', '35.00'],
        ['3.3', 'Plant and equipment on site', 'sum', '1', '520000.00', '480000.00'],
        ['3.4', 'Preliminaries and general', 'sum', '1', '310000.00', '260000.00'],
      ],
    },
  ];
  const projects = [];
  for (const w of WON) {
    let o = await api('pm', 'POST', '/crm/opportunities', { customerId: clients[w.client].id, title: w.title, tenderRef: w.ref, source: 'client_rfq', stage: 'qualifying', estimatedValue: '1.00', cidbGradeRequired: '7CE', bbbeeLevelRequired: 2 });
    o = await api('pm', 'POST', `/crm/opportunities/${o.id}/estimate`);
    const est = o.estimate.id;
    for (const [lineNo, description, unit, q, cr, ir] of w.lines) {
      await api('pm', 'POST', `/estimates/${est}/lines`, { lineNo, description, unit, clientQty: q, clientRate: cr, internalQty: q, internalRate: ir });
    }
    const e = await api('pm', 'POST', `/estimates/${est}/transition`, { to: 'technical_review' });
    await api('finance', 'POST', `/estimates/${est}/transition`, { to: 'client_approval' });
    await api('pm', 'PATCH', `/crm/opportunities/${o.id}`, { estimatedValue: e.summary.clientTotal, closingAt: at(150, 12) });
    await api('pm', 'POST', `/crm/opportunities/${o.id}/transition`, { to: 'submitted' });
    const locked = await api('owner', 'POST', `/estimates/${est}/transition`, { to: 'baseline_locked', clientApprovalRef: `PO-${between(4500000, 4599999)}`, acknowledgeVariance: true, note: 'Scaffold under-recovery accepted; recovered on preliminaries' });
    o = await api('pm', 'POST', `/crm/opportunities/${o.id}/transition`, { to: 'won' });
    const pid = locked.projectId;
    await api('pm', 'PATCH', `/projects/${pid}`, { status: 'active', contractForm: w.form, startDate: day(200), plannedCompletion: day(-150), retentionPct: '5.00', retentionLimitPct: '5.00' });
    // The budget is the estimate's internal takeoff, line by line: labour, plant and
    // materials are already priced into those lines, so costs book against them.
    await api('pm', 'POST', `/projects/${pid}/cost-codes/from-baseline`);
    const ctl = await api('pm', 'GET', `/projects/${pid}/controls`);
    projects.push({ id: pid, ref: w.ref, client: clients[w.client], codes: Object.fromEntries(ctl.costCodes.map((c) => [c.code, c.id])), contract: e.summary.clientTotal, labour: w.labour, plant: w.plant });
  }
  console.log(`  projects: ${projects.map((p) => `${p.ref} (R${p.contract})`).join(', ')}`);

  // Open and closed pipeline.
  const open = async (stage, client, title, value, extra = {}) => {
    let o = await api(pick(['pm', 'pm2']), 'POST', '/crm/opportunities', { customerId: clients[client].id, title, estimatedValue: value, stage: stage === 'lead' ? 'lead' : 'qualifying', ...extra });
    const path = { tendering: ['tendering'], submitted: ['tendering', 'submitted'], lost: ['tendering', 'submitted', 'lost'], no_bid: ['no_bid'] }[stage] ?? [];
    for (const to of path) {
      o = await api('pm', 'POST', `/crm/opportunities/${o.id}/transition`, { to, ...(to === 'lost' ? { closeReason: 'Price 6% above the successful tenderer', competitor: 'Coastal Insulation Services' } : {}), ...(to === 'no_bid' ? { closeReason: 'CIDB 8CE required; company is graded 7CE' } : {}) });
    }
    return o;
  };
  await open('submitted', 3, 'Recovery boiler insulation repairs', '3200000.00', { tenderRef: 'LPM-T-0442', closingAt: at(12, 11) });
  await open('tendering', 4, 'Pump station pipework lagging', '1850000.00', { tenderRef: 'RMW-2026-118', briefingOn: at(-3, 10), closingAt: at(-9, 11), cidbGradeRequired: '6CE', bbbeeLevelRequired: 1, source: 'etender_portal' });
  await open('tendering', 0, 'Smelter off-gas duct insulation', '4600000.00', { tenderRef: 'TP-RFQ-7781', closingAt: at(-20, 12) });
  await open('lost', 1, 'Cooling water line cladding', '980000.00');
  await open('no_bid', 4, 'Reservoir roof refurbishment', '12500000.00');
  await open('lead', 2, 'Unit 5 outage: insulation scope', '2700000.00', { source: 'repeat_client' });
  await open('qualifying', 3, 'Digester insulation upgrade', '1450000.00', { source: 'referral' });
  for (const [i, kind, n, summary, next, fu] of [
    [3, 'meeting', 6, 'Site walk-down of the recovery boiler with the engineering manager.', 'Send clarifications on access constraints', 2],
    [4, 'call', 4, 'Confirmed compulsory briefing attendance and CIDB requirements.', 'Register two attendees for the briefing', -2],
    [2, 'site_visit', 15, 'Outage planning session for Unit 5.', 'Prepare budget estimate', -10],
    [1, 'email', 30, 'Debrief received on the cooling water tender.', null, null],
  ]) {
    await api('pm', 'POST', '/crm/activities', { customerId: clients[i].id, kind, occurredOn: day(n), summary, nextStep: next, followUpOn: fu === null ? null : day(fu) });
  }

  // ================================================================ suppliers
  step('Suppliers and subcontractors');
  const SUPPLIERS = [
    ['Thermal Supplies SA', 1, '2027-03-31', null, false],
    ['Rand Scaffolding Services', 2, '2027-01-31', '6CE', true],
    ['Cladmaster Contractors', 1, '2026-12-15', '7CE', true],
    ['Highveld Plant Hire', 3, '2027-06-30', null, false],
    ['SafeWork PPE Distributors', 2, '2027-02-28', null, false],
    ['Steel & Fixings Wholesale', 4, '2026-10-31', null, false],
    ['Karoo Freight', null, null, null, false],
  ];
  const sup = {};
  for (const [name, level, expiry, cidb, sub] of SUPPLIERS) {
    sup[name] = await api('pm', 'POST', '/procurement/suppliers', { name, bbbeeLevel: level, bbbeeExpiry: expiry, cidbGrading: cidb, isSubcontractor: sub, vatNumber: level ? `4${between(100000000, 999999999)}` : null, paymentTermsDays: 30 });
  }
  await api('owner', 'PATCH', '/procurement/settings', { pmApprovalLimit: '75000.00', priceTolerancePct: '2.00' });

  // ================================================================ stores
  step('Stock items, stores and stock orders');
  const ITEMS = [
    ['MW-50', 'Mineral wool slab 50 mm', 'm2', 'material', '400', '1500'],
    ['MW-75', 'Mineral wool slab 75 mm', 'm2', 'material', '300', '1200'],
    ['HTB-25', 'High-temperature blanket 25 mm', 'm2', 'material', '150', '600'],
    ['CL-AL', 'Aluminium cladding sheet 0.8 mm', 'sheet', 'material', '200', '600'],
    ['BAND-SS', 'Stainless steel banding 19 mm', 'roll', 'consumable', '40', '120'],
    ['TEK-12', 'Self-drilling screws (box of 500)', 'box', 'consumable', '70', '80'],
    ['PPE-GLV', 'Cut-resistant gloves', 'pair', 'ppe', '120', '300'],
    ['PPE-HRN', 'Full-body harness with lanyard', 'each', 'ppe', '30', '30'],
  ];
  const items = {};
  for (const [sku, name, unit, category, level, rq] of ITEMS) items[sku] = await api('pm', 'POST', '/inventory/items', { sku, name, unit, category, reorderLevel: level, reorderQty: rq });
  const yard = await api('pm', 'POST', '/inventory/stores', { code: 'YARD', name: 'Central yard, Germiston', kind: 'central' });
  const siteStores = {};
  for (const p of projects) siteStores[p.ref] = await api('pm', 'POST', '/inventory/stores', { code: `${p.ref}-ST`, name: `${p.ref} site store`, kind: 'site', projectId: p.id });

  /** Order → approve → receive → invoice → approve: one complete purchase. */
  const purchase = async ({ supplier, lines, raisedBy = 'pm', receiveDay, storeId, receiveFraction = 1, invoiceNo, overprice = false, override }) => {
    let po = await api(raisedBy, 'POST', '/procurement/purchase-orders', { supplierId: sup[supplier].id, orderDate: day(receiveDay + 5), requiredBy: day(receiveDay), lines });
    await api(raisedBy, 'POST', `/procurement/purchase-orders/${po.id}/transition`, { to: 'submitted' });
    po = await api(raisedBy === 'owner' ? 'finance' : 'owner', 'POST', `/procurement/purchase-orders/${po.id}/transition`, { to: 'approved' });
    if (receiveFraction === 0) return { po };
    po = await api('foreman', 'POST', `/procurement/purchase-orders/${po.id}/receive`, {
      receivedOn: day(receiveDay), deliveryNote: `DN${between(10000, 99999)}`, storeId,
      lines: po.lines.map((l) => ({ poLineId: l.id, quantity: String(Math.floor(Number(l.quantity) * receiveFraction)) })),
    });
    if (!invoiceNo) return { po };
    const inv = await api('finance', 'POST', `/procurement/purchase-orders/${po.id}/invoice`, {
      invoiceNo, invoiceDate: day(receiveDay - 2),
      lines: po.lines.map((l) => ({ poLineId: l.id, quantity: overprice ? String(Number(l.received)) : String(Number(l.received)), unitPrice: overprice ? (Number(l.unitPrice) * 1.06).toFixed(2) : undefined })),
    });
    await api('finance', 'POST', `/finance/supplier-invoices/${inv.invoiceId}/approve`, override ? { matchOverrideReason: override } : {});
    return { po, invoiceId: inv.invoiceId };
  };
  const stockLine = (sku, qty, price) => ({ description: items[sku].name, unit: items[sku].unit, quantity: qty, unitPrice: price, stockItemId: items[sku].id });
  await purchase({ supplier: 'Thermal Supplies SA', receiveDay: 120, storeId: yard.id, invoiceNo: 'TS-24811', lines: [stockLine('MW-50', '1800', '41.50'), stockLine('MW-75', '2600', '58.00'), stockLine('HTB-25', '950', '212.00')] });
  await purchase({ supplier: 'Thermal Supplies SA', receiveDay: 75, storeId: yard.id, invoiceNo: 'TS-25102', lines: [stockLine('MW-50', '800', '43.20'), stockLine('CL-AL', '650', '214.00')] });
  await purchase({ supplier: 'Steel & Fixings Wholesale', receiveDay: 90, storeId: yard.id, invoiceNo: 'SF-7781', lines: [stockLine('BAND-SS', '110', '385.00'), stockLine('TEK-12', '60', '540.00')] });
  await purchase({ supplier: 'SafeWork PPE Distributors', receiveDay: 100, storeId: yard.id, invoiceNo: 'SW-3301', lines: [stockLine('PPE-GLV', '150', '68.00'), stockLine('PPE-HRN', '24', '2450.00')] });
  // A stock order still awaiting delivery (a commitment), and one received but not invoiced.
  await purchase({ supplier: 'Thermal Supplies SA', receiveDay: 3, storeId: yard.id, receiveFraction: 0, lines: [stockLine('HTB-25', '400', '214.00')] });
  await purchase({ supplier: 'SafeWork PPE Distributors', receiveDay: 8, storeId: yard.id, lines: [stockLine('PPE-GLV', '100', '69.50')] });

  step('Stores: transfers, issues to projects, returns, stocktake');
  const transfer = (to, lines, n) => api('foreman', 'POST', '/inventory/transfers', { fromStoreId: yard.id, toStoreId: to, movedOn: day(n), lines });
  await transfer(siteStores['TP-2601'].id, [{ itemId: items['MW-50'].id, quantity: '1500' }, { itemId: items['CL-AL'].id, quantity: '400' }, { itemId: items['BAND-SS'].id, quantity: '30' }], 70);
  await transfer(siteStores['VR-2602'].id, [{ itemId: items['MW-75'].id, quantity: '2200' }, { itemId: items['TEK-12'].id, quantity: '25' }], 110);
  await transfer(siteStores['MP-2603'].id, [{ itemId: items['HTB-25'].id, quantity: '850' }, { itemId: items['BAND-SS'].id, quantity: '60' }], 60);
  const issue = (ref, code, lines, n, to) => api('foreman', 'POST', '/inventory/issues', { storeId: siteStores[ref].id, projectId: projects.find((p) => p.ref === ref).id, costCodeId: projects.find((p) => p.ref === ref).codes[code], movedOn: day(n), issuedTo: to, lines });
  for (const [n, q] of [[65, '320'], [50, '410'], [35, '380'], [20, '260']]) await issue('TP-2601', '1.2', [{ itemId: items['MW-50'].id, quantity: q }], n, 'Lagging crew A');
  for (const [n, q] of [[45, '120'], [25, '160']]) await issue('TP-2601', '1.3', [{ itemId: items['CL-AL'].id, quantity: q }], n, 'Cladding crew');
  for (const [n, q] of [[100, '600'], [80, '700'], [55, '540'], [30, '290']]) await issue('VR-2602', '2.2', [{ itemId: items['MW-75'].id, quantity: q }], n, 'Lagging crew B');
  for (const [n, q] of [[55, '280'], [40, '310'], [18, '170']]) await issue('MP-2603', '3.1', [{ itemId: items['HTB-25'].id, quantity: q }], n, 'Outage crew');
  await issue('MP-2603', '3.2', [{ itemId: items['BAND-SS'].id, quantity: '48' }], 30, 'Outage crew');
  await api('foreman', 'POST', '/inventory/returns', { storeId: siteStores['VR-2602'].id, projectId: projects[1].id, costCodeId: projects[1].codes['2.2'], movedOn: day(12), note: 'Surplus after phase 1', lines: [{ itemId: items['MW-75'].id, quantity: '40' }] });
  await api('pm', 'POST', '/inventory/counts', { storeId: yard.id, countedOn: day(5), reason: 'Month-end stocktake', lines: [{ itemId: items['PPE-GLV'].id, countedQuantity: '231' }, { itemId: items['TEK-12'].id, countedQuantity: '35' }] });

  // ================================================================ project purchasing, RFQ, subcontract
  step('Project purchasing, quotes and a subcontract');
  const projLine = (p, code, description, unit, qty, price, category = 'material') => ({ description, unit, quantity: qty, unitPrice: price, projectId: p.id, costCodeId: p.codes[code], category });
  const [tp, vr, mp] = projects;
  await purchase({ supplier: 'Rand Scaffolding Services', receiveDay: 140, invoiceNo: 'RS-1180', lines: [projLine(tp, '1.4', 'Scaffold erection, concentrator', 'sum', '1', '245000.00', 'subcontract')] });
  await purchase({ supplier: 'Rand Scaffolding Services', receiveDay: 60, invoiceNo: 'RS-1244', lines: [projLine(tp, '1.4', 'Scaffold hire, months 3-4', 'month', '2', '68000.00', 'subcontract')] });
  await purchase({ supplier: 'Highveld Plant Hire', receiveDay: 45, invoiceNo: 'HPH-9902', lines: [projLine(mp, '3.3', '50 t crane hire', 'day', '6', '18500.00', 'plant')] });
  // Price increase on delivery, approved with a recorded reason (three-way match override).
  await purchase({ supplier: 'Steel & Fixings Wholesale', receiveDay: 40, invoiceNo: 'SF-7912', overprice: true, override: 'Steel price increase of 6% agreed by phone with the PM on delivery', lines: [projLine(vr, '2.3', 'Galvanised support brackets', 'each', '400', '62.00')] });
  // Received, awaiting the supplier's invoice.
  await purchase({ supplier: 'Karoo Freight', receiveDay: 10, lines: [projLine(mp, '3.4', 'Transport of materials to site', 'trip', '4', '8500.00', 'other')] });
  // Over the PM's approval limit: waiting for finance.
  let big = await api('pm2', 'POST', '/procurement/purchase-orders', { supplierId: sup['Highveld Plant Hire'].id, orderDate: day(1), lines: [projLine(tp, '1.5', 'Telehandler hire, 3 months', 'month', '3', '42000.00', 'plant')] });
  await api('pm2', 'POST', `/procurement/purchase-orders/${big.id}/transition`, { to: 'submitted' });

  let rfq = await api('pm', 'POST', '/procurement/rfqs', { title: 'Boiler outage: high-temperature blanket top-up', projectId: mp.id, closingDate: day(-4), items: [{ description: 'HT blanket 25 mm', unit: 'm2', quantity: '300' }, { description: 'Ceramic fibre rope 12 mm', unit: 'm', quantity: '500' }] });
  for (const [name, a, b, lead] of [['Thermal Supplies SA', '218.00', '24.00', 5], ['Steel & Fixings Wholesale', '205.00', '27.50', 14], ['SafeWork PPE Distributors', '230.00', '22.00', 7]]) {
    rfq = await api('pm', 'POST', `/procurement/rfqs/${rfq.id}/quotes`, { supplierId: sup[name].id, leadTimeDays: lead, quoteRef: `Q-${between(100, 999)}`, prices: { [rfq.items[0].id]: a, [rfq.items[1].id]: b } });
  }
  const pricier = rfq.quotes.find((q) => q.rank === 2);
  await api('pm', 'POST', `/procurement/rfqs/${rfq.id}/award`, { quoteId: pricier.id, costCodeId: mp.codes['3.1'], category: 'material', note: 'Five-day lead time needed for the outage window; cheapest quote is 14 days.' });

  let sc = await api('pm', 'POST', '/procurement/subcontracts', { projectId: vr.id, supplierId: sup['Cladmaster Contractors'].id, ref: 'SC-01', scope: 'Supply and fix aluminium cladding to tanks T1–T6, including flashings.', costCodeId: vr.codes['2.3'], contractValue: '880000.00', retentionPct: '10.00', retentionLimitPct: '5.00', startDate: day(130) });
  sc = await api('pm', 'POST', `/procurement/subcontracts/${sc.id}/transition`, { to: 'active' });
  const ends = monthEnds(3);
  sc = await api('pm', 'POST', `/procurement/subcontracts/${sc.id}/certificates`, { periodEnd: ends[1], workDoneToDate: '310000.00' });
  const c1 = await api('finance', 'POST', `/procurement/subcontracts/${sc.id}/certificates/${sc.certificates[0].id}/certify`, { invoiceNo: 'CM-0091', invoiceDate: ends[1] });
  await api('finance', 'POST', `/finance/supplier-invoices/${c1.supplierInvoiceId}/approve`, {});
  sc = await api('pm', 'POST', `/procurement/subcontracts/${sc.id}/certificates`, { periodEnd: ends[2], workDoneToDate: '540000.00' });

  // ================================================================ project controls
  step('Variations and valuations');
  const variation = async (p, ref, title, notifiedDaysAgo, claimed, costEst, code, toStage, approved) => {
    const c = await api('pm', 'POST', `/projects/${p.id}/variations`, { ref, title, notifiedOn: day(notifiedDaysAgo), timeBarDays: 56, valueClaimed: claimed, costEstimate: costEst, costCodeId: p.codes[code], instructionRef: `SI-${between(10, 99)}` });
    const v = c.variations.find((x) => x.ref === ref);
    if (toStage === 'draft') return;
    await api('pm', 'POST', `/projects/${p.id}/variations/${v.id}/transition`, { to: 'submitted' });
    if (toStage === 'approved') await api('finance', 'POST', `/projects/${p.id}/variations/${v.id}/transition`, { to: 'approved', valueApproved: approved, note: 'Agreed at the monthly commercial meeting' });
  };
  await variation(tp, 'VO-01', 'Additional pipe rack on level 3', 95, '185000.00', '140000.00', '1.2', 'approved', '172000.00');
  await variation(tp, 'VO-02', 'Re-work of damaged cladding after storm', 30, '96000.00', '71000.00', '1.3', 'submitted');
  await variation(tp, 'VO-03', 'Access delays: client permit system', 40, '64000.00', '0.00', '1.5', 'draft');
  await variation(vr, 'VO-01', 'Extra tank T7 added to scope', 70, '410000.00', '330000.00', '2.2', 'approved', '395000.00');
  await variation(mp, 'VO-01', 'Outage extended by four days', 60, '220000.00', '150000.00', '3.4', 'draft');

  const valuationsFor = async (p, works, certifyCount, payCount) => {
    const invoices = [];
    for (let i = 0; i < works.length; i++) {
      let c = await api('pm', 'POST', `/projects/${p.id}/valuations`, { periodEnd: ends[i + (3 - works.length)], workDoneToDate: works[i], notes: 'Measured with the client QS' });
      const v = c.valuations[0];
      await api('pm', 'POST', `/projects/${p.id}/valuations/${v.id}/transition`, { to: 'submitted' });
      if (i >= certifyCount) continue;
      const certified = i === 1 ? (Number(works[i]) - 35000).toFixed(2) : works[i]; // the certifier knocks one back
      await api('finance', 'POST', `/projects/${p.id}/valuations/${v.id}/transition`, { to: 'certified', certificateRef: `IPC-${String(i + 1).padStart(2, '0')}`, certifiedWorkDone: certified });
      let inv = await api('finance', 'POST', '/finance/customer-invoices/from-valuation', { valuationId: v.id, customerId: p.client.id, invoiceDate: ends[i + (3 - works.length)] });
      inv = await api('finance', 'POST', `/finance/customer-invoices/${inv.id}/issue`);
      invoices.push({ inv, pay: i < payCount });
    }
    return invoices;
  };
  const issued = [
    ...(await valuationsFor(tp, ['520000.00', '1080000.00', '1520000.00'], 3, 2)),
    ...(await valuationsFor(vr, ['760000.00', '1340000.00'], 2, 1)),
    ...(await valuationsFor(mp, ['640000.00'], 1, 0)),
  ];

  step('Receipts, supplier payments and the bank statement');
  accounts = await api('finance', 'GET', '/finance/accounts');
  const bank = acc('1000');
  const statement = [];
  for (const { inv, pay } of issued.filter((x) => x.pay)) {
    const payDate = new Date(Date.parse(`${inv.invoiceDate}T00:00:00Z`) + 28 * 86_400_000).toISOString().slice(0, 10);
    if (payDate > day(0)) continue;
    await api('finance', 'POST', '/finance/payments', { direction: 'in', partyId: inv.customerId, bankAccountId: bank, paymentDate: payDate, reference: inv.number, allocations: [{ invoiceId: inv.id, amount: inv.total }] });
    statement.push({ txnDate: payDate, description: `${inv.customerName.toUpperCase().slice(0, 30)} ${inv.number}`, amount: inv.total });
  }
  const supplierInvoices = await api('finance', 'GET', '/finance/supplier-invoices?status=approved');
  for (const si of supplierInvoices.slice(0, Math.max(1, supplierInvoices.length - 3))) {
    const payDate = new Date(Math.min(Date.parse(`${si.dueDate}T00:00:00Z`), TODAY.getTime() - 86_400_000)).toISOString().slice(0, 10);
    await api('finance', 'POST', '/finance/payments', { direction: 'out', partyId: si.supplierId, bankAccountId: bank, paymentDate: payDate, reference: `EFT ${si.invoiceNo}`, allocations: [{ invoiceId: si.id, amount: si.total }] });
    statement.push({ txnDate: payDate, description: `EFT ${si.supplierName.toUpperCase().slice(0, 24)}`, amount: `-${si.total}` });
  }
  statement.push({ txnDate: day(220), description: 'CAPITAL INTRODUCED', amount: '3500000.00' });
  for (let m = 1; m <= 6; m++) statement.push({ txnDate: day(m * 30 - 2), description: 'MONTHLY SERVICE FEE', amount: `-${(380 + m * 7).toFixed(2)}` });
  await api('finance', 'POST', `/finance/bank/${bank}/import`, { lines: statement });
  const ws = await api('finance', 'POST', `/finance/bank/${bank}/auto-match`);
  for (const line of ws.unmatchedStatement.filter((l) => l.description === 'MONTHLY SERVICE FEE').slice(0, 4)) {
    await api('finance', 'POST', `/finance/bank/lines/${line.id}/post`, { accountId: acc('6800') });
  }
  await api('finance', 'POST', '/finance/journals', { entryDate: day(15), description: 'Office rent', lines: [{ accountId: acc('6100'), debit: '48500.00' }, { accountId: bank, credit: '48500.00' }] });

  // ================================================================ plant
  step('Plant register, site allocation, usage and maintenance');
  const ASSETS = [
    ['EX-01', '20 t excavator', 'earthmoving', 'hours', 'day', '4500.00', { roadworthyExpiry: day(-200) }],
    ['CR-01', '25 t mobile crane', 'lifting', 'hours', 'day', '9800.00', { loadTestExpiry: day(-21), licenceExpiry: day(-150) }],
    ['LDV-01', '1-ton crew LDV', 'vehicle', 'km', 'day', '850.00', { licenceExpiry: day(9), roadworthyExpiry: day(-90) }],
    ['LDV-02', '1-ton crew LDV', 'vehicle', 'km', 'day', '850.00', { licenceExpiry: day(-170) }],
    ['GEN-01', '100 kVA generator', 'generator', 'hours', 'hour', '185.00', {}],
    ['CMP-01', 'Diesel air compressor', 'compressor', 'hours', 'day', '1200.00', { calibrationExpiry: day(-60) }],
  ];
  const assets = {};
  for (const [assetNo, name, category, meterUnit, rateUnit, chargeRate, docs] of ASSETS) {
    assets[assetNo] = await api('pm', 'POST', '/plant/assets', { assetNo, name, category, meterUnit, rateUnit, chargeRate, year: between(2016, 2023), make: pick(['Volvo', 'Komatsu', 'Toyota', 'Atlas Copco', 'Tadano', 'Isuzu']), ...docs });
  }
  const placement = { 'EX-01': tp, 'CR-01': mp, 'LDV-01': tp, 'LDV-02': vr, 'GEN-01': mp, 'CMP-01': vr };
  for (const [no, p] of Object.entries(placement)) await api('foreman', 'POST', `/plant/assets/${assets[no].id}/move`, { projectId: p.id, movedOn: day(45), note: 'Lowbed delivery' });
  let meter = { 'EX-01': 6820, 'CR-01': 11240, 'LDV-01': 84100, 'LDV-02': 121900, 'GEN-01': 3310, 'CMP-01': 2140 };
  for (const [no, p] of Object.entries(placement)) {
    for (const d of weekdaysBetween(day(40), day(1))) {
      if (no === 'GEN-01') {
        await api('foreman', 'POST', `/plant/assets/${assets[no].id}/usage`, { projectId: p.id, costCodeId: p.codes[p.plant], usedOn: d, quantity: String(between(6, 10)), operatorName: 'Night shift' });
      } else if (rand() < 0.85) {
        await api('foreman', 'POST', `/plant/assets/${assets[no].id}/usage`, { projectId: p.id, costCodeId: p.codes[p.plant], usedOn: d, quantity: rand() < 0.15 ? '0.5' : '1', operatorName: pick(['S. Ndlovu', 'J. Mokoena', 'P. Baloyi', 'K. Sithole']) });
      }
    }
    meter[no] += no.startsWith('LDV') ? between(2600, 4100) : between(180, 260);
    await api('foreman', 'POST', `/plant/assets/${assets[no].id}/meter`, { readOn: day(1), reading: `${meter[no]}.0` });
  }
  await api('pm', 'POST', `/plant/assets/${assets['EX-01'].id}/plans`, { description: '250-hour service', intervalMeter: '250.0', lastDoneMeter: '6800.0' });
  await api('pm', 'POST', `/plant/assets/${assets['CR-01'].id}/plans`, { description: '500-hour service', intervalMeter: '500.0', lastDoneMeter: '10760.0' });
  await api('pm', 'POST', `/plant/assets/${assets['GEN-01'].id}/plans`, { description: 'Quarterly service', intervalDays: 90, lastDoneOn: day(85) });
  await api('pm', 'POST', `/plant/assets/${assets['LDV-01'].id}/plans`, { description: '15 000 km service', intervalMeter: '15000.0', lastDoneMeter: '75000.0' });
  let ex = await api('foreman', 'POST', `/plant/assets/${assets['EX-01'].id}/work-orders`, { kind: 'breakdown', description: 'Hydraulic hose burst on the boom cylinder', reportedOn: day(20) });
  await api('foreman', 'POST', `/plant/work-orders/${ex.workOrders[0].id}/start`);
  await api('foreman', 'POST', `/plant/work-orders/${ex.workOrders[0].id}/complete`, { completedOn: day(19), workDone: 'Replaced hose and two fittings; topped up hydraulic oil', labourCost: '2400.00', partsCost: '3860.00', downtimeHours: '14' });
  await api('foreman', 'POST', `/plant/assets/${assets['EX-01'].id}/move`, { projectId: tp.id, movedOn: day(19) });
  await api('foreman', 'POST', `/plant/assets/${assets['CMP-01'].id}/work-orders`, { kind: 'repair', description: 'Air leak at the receiver drain valve', reportedOn: day(2) });

  // ================================================================ site diaries and HSE
  step('Site diaries, toolbox talks, incidents, inspections and NCRs');
  const WEATHER = ['clear', 'clear', 'clear', 'cloudy', 'cloudy', 'rain', 'wind', 'extreme_heat'];
  for (const p of projects) {
    for (const d of weekdaysBetween(day(95), day(1))) {
      const weather = pick(WEATHER);
      await api('foreman', 'POST', `/projects/${p.id}/diary`, {
        id: crypto.randomUUID(),
        entryDate: d,
        weather,
        workforceCount: between(28, 56),
        workCompleted: pick(['Lagging installed on line sections as planned.', 'Cladding fixed and banded; flashings at supports.', 'Stripped existing lagging; waste removed to skip.', 'Scaffold modified for access to elevation +18 m.', 'Inspection hold point signed off by the client QC.']),
        delays: weather === 'rain' ? 'Rain: 3 h lost on exposed areas.' : rand() < 0.1 ? 'Permit to work issued late: 1.5 h lost.' : '',
        safetyNotes: rand() < 0.12 ? pick(['Barricading at hot work area repaired.', 'Toolbox talk on manual handling.', 'Near miss reported: dropped tool from scaffold.']) : '',
      });
    }
  }
  for (const p of projects) {
    for (let w = 0; w < 12; w++) {
      await api('foreman', 'POST', '/hse/toolbox-talks', { projectId: p.id, heldOn: weekdaysBetween(day(w * 7 + 6), day(w * 7))[0] ?? day(w * 7 + 1), topic: pick(['Working at height: scaffold tags', 'Hot surfaces and burns', 'Manual handling of cladding sheets', 'Heat stress and hydration', 'Housekeeping and dropped objects', 'Permit to work']), presenter: 'Thabo Mahlangu', attendees: between(22, 48) });
    }
  }
  const report = (by, p, daysAgo, type, severity, title, description, extra = {}) => api(by, 'POST', '/hse/incidents', { projectId: p.id, occurredAt: at(daysAgo, 10), type, severity, title, description, location: pick(['Level 3 pipe rack', 'Tank T4 roof', 'Boiler front', 'Laydown area']), ...extra });
  for (const [n, title] of [[80, 'Spanner dropped from scaffold, area barricaded'], [52, 'Unsecured cladding sheet lifted by wind'], [33, 'LDV reversed without a banksman'], [9, 'Grating clip missing at walkway']]) await report('foreman', pick(projects), n, 'near_miss', 'none', title, `${title}. No one was hurt.`);
  await report('foreman', tp, 61, 'injury', 'first_aid', 'Laceration to hand from cladding edge', 'Worker cut left hand on a sheet edge; first aid on site.', { injuredPerson: 'M. Shabalala' });
  const lti = await report('foreman', vr, 47, 'injury', 'lost_time', 'Ankle sprain stepping off scaffold ladder', 'Worker missed the last rung and sprained an ankle. Booked off for six days.', { injuredPerson: 'L. Masilela', daysLost: 6 });
  await api('foreman', 'POST', `/hse/incidents/${lti.id}/transition`, { to: 'investigating' });
  await api('pm2', 'PATCH', `/hse/incidents/${lti.id}`, { immediateCause: 'Bottom rung 600 mm above ground level', rootCause: 'Scaffold handed over without a final inspection of the access ladder' });
  const lta = await api('pm2', 'POST', '/hse/actions', { sourceType: 'incident', sourceId: lti.id, action: 'Inspect all scaffold access ladders; add a step to the scaff-tag checklist', ownerName: 'Scaffold supervisor', dueOn: day(40) });
  await api('foreman', 'POST', `/hse/actions/${lta.id}/complete`, { completedOn: day(41), note: 'Checklist revised; 14 ladders re-inspected' });
  await api('pm2', 'POST', `/hse/incidents/${lti.id}/reported`, { authority: 'coida', reportedOn: day(44) });
  await api('pm2', 'POST', `/hse/incidents/${lti.id}/transition`, { to: 'closed' });
  const mti = await report('foreman', mp, 6, 'injury', 'medical_treatment', 'Burn to forearm from uninsulated steam line', 'Worker brushed against a live steam line; treated at the clinic and returned to work.', { injuredPerson: 'S. Khumalo' });
  await api('foreman', 'POST', `/hse/incidents/${mti.id}/transition`, { to: 'investigating' });
  await api('pm', 'POST', '/hse/actions', { sourceType: 'incident', sourceId: mti.id, action: 'Temporary lagging and signage on all live lines in the work area', ownerName: 'Site supervisor', dueOn: day(1) });
  await report('foreman', vr, 3, 'property_damage', 'none', 'Forklift damaged tank ladder cage', 'Forklift mast struck the ladder cage on T2. Cage deformed.');

  const inspect = (by, p, n, kind, title, results) => api(by, 'POST', '/hse/inspections', { projectId: p.id, kind, title, inspectedOn: day(n), items: results.map(([item, result, note]) => ({ item, result, note })) });
  for (const p of projects) {
    for (let w = 1; w <= 8; w++) {
      const fail = rand() < 0.2;
      await inspect('foreman', p, w * 7, 'safety', 'Weekly scaffold inspection', [['Scaff-tags current', fail ? 'fail' : 'pass', fail ? 'Two bays without tags' : undefined], ['Toe boards and guardrails', 'pass'], ['Access ladders secured', 'pass'], ['Base plates and sole boards', 'pass']]);
    }
  }
  const qc = await inspect('foreman', vr, 14, 'quality', 'Cladding QC: tanks T3–T4', [['Overlap minimum 50 mm', 'pass'], ['Joints sealed at bends', 'fail', 'Unsealed joints at four nozzles'], ['Banding spacing 300 mm', 'pass'], ['Drainage holes at low points', 'na']]);
  let ncr = await api('foreman', 'POST', '/hse/ncrs', { projectId: vr.id, inspectionId: qc.id, title: 'Unsealed cladding joints at tank nozzles', description: 'Four nozzle penetrations on T3 and T4 not sealed; water ingress risk.', category: 'workmanship', severity: 'major', responsibleParty: 'Cladmaster Contractors', raisedOn: day(14), dueOn: day(4) });
  ncr = await api('foreman', 'PATCH', `/hse/ncrs/${ncr.id}`, { correctiveAction: 'Seal all penetrations; add a hold point before banding', reworkCost: '6800.00' });
  await api('foreman', 'POST', `/hse/ncrs/${ncr.id}/transition`, { to: 'action_proposed' });
  await api('pm2', 'PATCH', `/hse/ncrs/${ncr.id}`, { rootCause: 'No QC hold point between cladding and banding' });
  await api('pm2', 'POST', `/hse/ncrs/${ncr.id}/transition`, { to: 'closed' });
  await api('foreman', 'POST', '/hse/ncrs', { projectId: tp.id, title: 'Insulation thickness below specification', description: 'Sample cut-outs on line 12 show 40 mm instead of 50 mm.', category: 'material', severity: 'major', raisedOn: day(4), dueOn: day(-5) });

  // ================================================================ people and payroll
  step('Employees, tickets, leave, timesheets and payroll (Jan–Feb and Sep–Oct 2026, with ETI)');
  await api('owner', 'PATCH', '/payroll/settings', { payeReference: '7261113001', uifReference: 'U261113001', sdlLiable: true });
  const PEOPLE = [
    ['E1001', 'Sipho', 'Ndlovu', 'Insulator', 'hourly', '68.00', '1991-03-14', 0],
    ['E1002', 'Lindiwe', 'Masilela', 'Insulator', 'hourly', '68.00', '1996-07-02', 0],
    ['E1003', 'Bongani', 'Shabalala', 'Cladder', 'hourly', '74.00', '1988-11-23', 2],
    ['E1004', 'Kagiso', 'Baloyi', 'Cladder', 'hourly', '74.00', '1999-01-30', 0],
    ['E1005', 'Mpho', 'Sithole', 'Scaffolder', 'hourly', '82.00', '1985-05-09', 3],
    ['E1006', 'Jabulani', 'Mokoena', 'Plant operator', 'hourly', '95.00', '1979-09-17', 2],
    ['E1007', 'Refilwe', 'Khumalo', 'General worker', 'hourly', '42.00', '2001-12-05', 0],
    ['E1008', 'Andile', 'Zwane', 'General worker', 'hourly', '42.00', '2002-04-21', 0],
    ['E1009', 'Thabo', 'Mahlangu', 'Site foreman', 'monthly', '38500.00', '1982-08-11', 3],
    ['E1010', 'Naledi', 'Mthembu', 'Safety officer', 'monthly', '32000.00', '1990-02-27', 1],
    ['E1011', 'Ruan', 'Botha', 'Quantity surveyor', 'monthly', '52000.00', '1987-10-03', 2],
    ['E1012', 'Ayesha', 'Patel', 'Payroll administrator', 'monthly', '28000.00', '1993-06-19', 1],
  ];
  const staff = [];
  for (const [no, first, last, occupation, basis, rate, dob, med] of PEOPLE) {
    const idNumber = `${dob.slice(2, 4)}${dob.slice(5, 7)}${dob.slice(8, 10)}${between(1000000, 9999999)}`;
    const e = await api('finance', 'POST', '/payroll/employees', { employeeNo: no, firstName: first, lastName: last, occupation, employmentType: basis === 'hourly' ? 'fixed_term' : 'permanent', payBasis: basis, rate, medicalAidMembers: med, startDate: `202${between(3, 5)}-0${between(1, 9)}-01`, private: { idNumber, dateOfBirth: dob, taxNumber: `0${between(100000000, 999999999)}` } });
    staff.push(e);
    await api('pm', 'POST', `/payroll/employees/${e.id}/certifications`, { kind: 'Medical fitness', issuedOn: '2025-06-01', expiresOn: no === 'E1007' ? day(30) : day(-200) });
    if (['Insulator', 'Cladder', 'Scaffolder'].includes(occupation)) {
      await api('pm', 'POST', `/payroll/employees/${e.id}/certifications`, { kind: 'Working at heights', certificateNo: `WAH-${between(10000, 99999)}`, issuedOn: '2024-09-01', expiresOn: no === 'E1004' ? day(12) : no === 'E1002' ? day(-20) : day(-300) });
    }
  }
  const crewOf = (e) => (['E1001', 'E1002', 'E1003', 'E1004'].includes(e.employeeNo) ? tp : ['E1005', 'E1007', 'E1008'].includes(e.employeeNo) ? vr : mp);
  for (const month of ['2026-01', '2026-02']) {
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
    for (const d of weekdaysBetween(`${month}-01`, `${month}-${last}`)) {
      const entries = staff
        .filter((e) => e.payBasis === 'hourly' || ['E1009', 'E1010'].includes(e.employeeNo))
        .filter(() => rand() > 0.04)
        // The foreman is on annual leave 5–9 January.
        .filter((e) => !(e.employeeNo === 'E1009' && d >= '2026-01-05' && d <= '2026-01-09'))
        .map((e) => ({ employeeId: e.id, projectId: crewOf(e).id, costCodeId: crewOf(e).codes[crewOf(e).labour], workDate: d, normalHours: '9', overtimeHours: rand() < 0.2 ? String(between(1, 3)) : undefined }));
      await api('foreman', 'POST', '/payroll/timesheets', { entries });
    }
    // One Sunday shift for the outage crew.
    const sunday = `${month}-${month === '2026-01' ? '18' : '15'}`;
    await api('foreman', 'POST', '/payroll/timesheets', { entries: staff.filter((e) => crewOf(e) === mp && e.payBasis === 'hourly').map((e) => ({ employeeId: e.id, projectId: mp.id, costCodeId: mp.codes[mp.labour], workDate: sunday, sundayHours: '8' })) });
    const pending = await api('pm', 'GET', `/payroll/timesheets?from=${month}-01&to=${month}-${last}&status=submitted`);
    for (let i = 0; i < pending.length; i += 900) await api('pm', 'POST', '/payroll/timesheets/approve', { ids: pending.slice(i, i + 900).map((t) => t.id) });
  }
  const leave = async (no, kind, from, to) => {
    const l = await api('foreman', 'POST', '/payroll/leave', { employeeId: staff.find((e) => e.employeeNo === no).id, kind, startsOn: from, endsOn: to });
    await api('pm', 'POST', `/payroll/leave/${l.id}/decide`, { decision: 'approved' });
  };
  await leave('E1009', 'annual', '2026-01-05', '2026-01-09');
  await leave('E1011', 'unpaid', '2026-02-12', '2026-02-13');
  await leave('E1010', 'sick', '2026-02-03', '2026-02-04');
  // Annual leave requested for later this month, waiting for approval.
  await api('foreman', 'POST', '/payroll/leave', { employeeId: staff[2].id, kind: 'annual', startsOn: day(-14), endsOn: day(-18) });
  const payrollBank = [];
  for (const [period, pay, emp201On] of [['2026-01', '2026-01-25', '2026-02-06'], ['2026-02', '2026-02-25', '2026-03-06']]) {
    const run = await api('finance', 'POST', '/payroll/pay-runs', { period, payDate: pay });
    const done = await api('finance', 'POST', `/payroll/pay-runs/${run.id}/finalise`);
    // Pay the wages on pay day and SARS (EMP201) before the 7th, as the bank statement shows.
    const statutory = (Number(done.payeTotal) + Number(done.uifTotal) + Number(done.sdlTotal)).toFixed(2);
    await api('finance', 'POST', '/finance/journals', { entryDate: pay, description: `Net wages ${period}`, lines: [{ accountId: acc('2250'), debit: done.netTotal }, { accountId: bank, credit: done.netTotal }] });
    await api('finance', 'POST', '/finance/journals', { entryDate: emp201On, description: `SARS EMP201 ${period}`, lines: [{ accountId: acc('2200'), debit: statutory }, { accountId: bank, credit: statutory }] });
    payrollBank.push({ txnDate: pay, description: `SALARIES ${period}`, amount: `-${done.netTotal}` }, { txnDate: emp201On, description: `SARS-PAYE EMP201 ${period}`, amount: `-${statutory}` });
  }
  // 2026/27: two learners who qualify for the Employment Tax Incentive join, and the
  // company claims it. September and October run on the 2027 tax tables.
  await api('owner', 'PATCH', '/payroll/settings', { etiEligible: true });
  for (const [no, first, last, occupation, rate, dob, start] of [
    ['E1013', 'Zanele', 'Dube', 'Learner insulator', '28.00', '2005-03-10', '2026-04-01'],
    ['E1014', 'Musa', 'Khoza', 'Learner scaffolder', '30.00', '2004-08-22', '2026-06-01'],
  ]) {
    const idNumber = `${dob.slice(2, 4)}${dob.slice(5, 7)}${dob.slice(8, 10)}${between(1000000, 9999999)}`;
    staff.push(await api('finance', 'POST', '/payroll/employees', { employeeNo: no, firstName: first, lastName: last, occupation, employmentType: 'fixed_term', payBasis: 'hourly', rate, startDate: start, private: { idNumber, dateOfBirth: dob, taxNumber: `0${between(100000000, 999999999)}` } }));
  }
  for (const [period, pay, emp201On] of [['2026-09', '2026-09-25', '2026-10-06'], ['2026-10', '2026-10-23', '2026-11-06']]) {
    const last = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 0)).getUTCDate();
    for (const d of weekdaysBetween(`${period}-01`, `${period}-${last}`)) {
      const entries = staff
        .filter((e) => e.payBasis === 'hourly' || ['E1009', 'E1010'].includes(e.employeeNo))
        .filter(() => rand() > 0.05)
        .map((e) => ({ employeeId: e.id, projectId: crewOf(e).id, costCodeId: crewOf(e).codes[crewOf(e).labour], workDate: d, normalHours: '9', overtimeHours: rand() < 0.15 ? String(between(1, 2)) : undefined }));
      await api('foreman', 'POST', '/payroll/timesheets', { entries });
    }
    const pending = await api('pm', 'GET', `/payroll/timesheets?from=${period}-01&to=${period}-${last}&status=submitted`);
    for (let i = 0; i < pending.length; i += 900) await api('pm', 'POST', '/payroll/timesheets/approve', { ids: pending.slice(i, i + 900).map((t) => t.id) });
    const run = await api('finance', 'POST', '/payroll/pay-runs', { period, payDate: pay });
    const done = await api('finance', 'POST', `/payroll/pay-runs/${run.id}/finalise`);
    // The EMP201 is paid net of the ETI set off against PAYE.
    const emp201 = await api('finance', 'GET', `/payroll/pay-runs/${run.id}/emp201`);
    await api('finance', 'POST', '/finance/journals', { entryDate: pay, description: `Net wages ${period}`, lines: [{ accountId: acc('2250'), debit: done.netTotal }, { accountId: bank, credit: done.netTotal }] });
    await api('finance', 'POST', '/finance/journals', {
      entryDate: emp201On,
      description: `SARS EMP201 ${period}${Number(emp201.eti) ? ` (ETI R${emp201.eti} set off)` : ''}`,
      lines: [
        { accountId: acc('2200'), debit: emp201.total },
        { accountId: bank, credit: emp201.total },
      ],
    });
    payrollBank.push({ txnDate: pay, description: `SALARIES ${period}`, amount: `-${done.netTotal}` }, { txnDate: emp201On, description: `SARS-PAYE EMP201 ${period}`, amount: `-${emp201.total}` });
  }
  await api('finance', 'POST', `/finance/bank/${bank}/import`, { lines: payrollBank });
  await api('finance', 'POST', `/finance/bank/${bank}/auto-match`);

  // ================================================================ a few manual project costs
  step('Site establishment costs and a project-level manual cost');
  await api('pm', 'POST', `/projects/${tp.id}/costs`, { costCodeId: tp.codes['1.5'], entryDate: day(190), category: 'overhead', description: 'Site office and ablution hire (6 months)', amount: '96000.00', reference: 'Contract SO-11' });
  await api('pm', 'POST', `/projects/${vr.id}/costs`, { costCodeId: vr.codes['2.4'], entryDate: day(125), category: 'overhead', description: 'Site induction and medicals', amount: '38500.00' });

  // ================================================================ project management
  await seedProjectManagement({ tp, vr, mp, tenant });

  // ================================================================ RFIs, estimating, client portal
  step('RFIs and site instructions, the rate library and a takeoff, and the client portal');
  const rfi = async (kind, p, subject, party, raised, required, detail, answer) => {
    const q = await api('foreman', 'POST', '/field/queries', { kind, projectId: p.id, subject, party, raisedOn: day(raised), requiredBy: required === null ? null : day(required), detail });
    if (answer) await api('pm', 'POST', `/field/queries/${q.id}/answer`, { response: answer[0], respondedOn: day(answer[1]), costImpact: answer[2], timeImpactDays: answer[3] });
    if (answer?.[4]) await api('pm', 'POST', `/field/queries/${q.id}/close`);
  };
  await rfi('rfi', tp, 'Insulation thickness on lines 2-118 to 2-124 not shown on the isometrics', 'Client project engineer', 30, 23, 'Isometric ISO-2-118 rev B shows no thickness for the 150 NB steam lines. Please confirm 75 mm or 100 mm mineral wool.', ['100 mm mineral wool with aluminium cladding, as per spec section 4.2.', 24, false, 0, true]);
  await rfi('rfi', tp, 'Heat tracing to remain live during stripping?', 'Client E&I supervisor', 12, 5, 'Confirm whether heat tracing on PR2 will be isolated before stripping starts.', null);
  await rfi('si', tp, 'Add removable insulation boxes to 14 control valves on PR2', 'Client project engineer', 9, null, 'Site instruction SI-14: provide removable boxes to all control valves on PR2 for maintenance access.', ['Not in the BOQ: 14 boxes at R3 850 each plus two days of crew time.', 8, true, 2, false]);
  await rfi('rfi', vr, 'Nozzle repair scope on tank T1', 'Client maintenance manager', 14, 7, 'Corroded nozzle flanges found on T1 under the old cladding. Who repairs them before we re-clad?', ['Contractor to replace 6 flanges under a variation; client to supply gaskets.', 9, true, 4, false]);
  await rfi('rfi', mp, 'Hold point for lagging thickness inspection', 'Client QA engineer', 6, 2, 'Request the QA hold point inspection for the drum and headers.', null);

  await api('pm', 'PATCH', '/estimating/settings', { labourRate: '195.00', overheadPct: '12.00', profitPct: '11.00' });
  const RATES = [
    ['INS-MW50', 'Mineral wool pipe section 50 mm, up to 150 NB', 'm', 'insulation', '0.35', '96.00', '5', '6.00', '0'],
    ['INS-MW75', 'Mineral wool pipe section 75 mm, 150–300 NB', 'm', 'insulation', '0.55', '168.00', '5', '8.00', '0'],
    ['INS-MW100', 'Mineral wool slab 100 mm on vessels and ducts', 'm2', 'insulation', '0.80', '210.00', '7', '10.00', '0'],
    ['INS-HTB', 'High-temperature blanket 2 × 50 mm, supply and fix', 'm2', 'insulation', '1.10', '420.00', '8', '12.00', '0'],
    ['INS-BOX', 'Removable valve insulation box', 'no', 'insulation', '4.00', '1450.00', '0', '0', '0'],
    ['CLD-AL08', 'Aluminium cladding 0.8 mm on pipework', 'm2', 'cladding', '0.75', '185.00', '10', '6.00', '0'],
    ['CLD-SS04', 'Stainless steel cladding 0.4 mm', 'm2', 'cladding', '0.95', '410.00', '10', '6.00', '0'],
    ['CLD-BAND', 'Stainless steel banding and seals', 'm', 'cladding', '0.05', '14.00', '5', '0', '0'],
    ['SCF-TUBE', 'Tube-and-fitting scaffold, erect and dismantle', 'm3', 'scaffolding', '0.28', '0', '0', '22.00', '0'],
    ['SCF-HIRE', 'Scaffold hire per week', 'm3/wk', 'scaffolding', '0', '0', '0', '6.50', '0'],
    ['ACC-RA', 'Rope access insulation team per day', 'day', 'access', '0', '0', '0', '0', '14500.00'],
    ['PRE-EST', 'Site establishment and de-establishment', 'sum', 'preliminaries', '24', '18000.00', '0', '9000.00', '0'],
  ];
  const rate = {};
  for (const [code, description, unit, category, labourHours, materialCost, wastePct, plantCost, subcontractCost] of RATES) {
    rate[code] = await api('pm', 'POST', '/estimating/rates', { code, description, unit, category, labourHours, materialCost, wastePct, plantCost, subcontractCost });
  }
  const est = await api('pm', 'POST', '/estimates', { ref: 'JCE-2611', title: 'Smelter off-gas duct re-insulation', clientName: clients[0].name });
  const takeoff = async (title, drawingRef, region, lines, priceIt) => {
    const t = await api('pm', 'POST', '/estimating/takeoffs', { estimateId: est.id, title, drawingRef, region });
    for (const [code, location, quantity] of lines) await api('pm', 'POST', `/estimating/takeoffs/${t.id}/lines`, { rateItemId: rate[code].id, location, quantity });
    if (priceIt) await api('pm', 'POST', `/estimating/takeoffs/${t.id}/price`);
  };
  await takeoff('Off-gas duct, sections A to C', 'DUCT-GA-001 rev D', 'Limpopo', [['INS-MW100', 'Section A', '420'], ['INS-MW100', 'Section B', '380'], ['CLD-AL08', 'Sections A–B', '800'], ['SCF-TUBE', 'Access to A–C', '1250'], ['SCF-HIRE', '10 weeks', '12500'], ['PRE-EST', 'Site', '1']], true);
  await takeoff('Off-gas duct, section D and stack', 'DUCT-GA-002 rev A', 'Limpopo', [['INS-HTB', 'Section D', '240'], ['ACC-RA', 'Stack', '12']], false);

  // The client sees two projects; one milestone accepted, one waiting for their sign-off.
  const clientUser = (await api('owner', 'GET', '/users')).find((u) => u.role === 'client');
  for (const p of [tp, mp]) await api('pm', 'POST', '/portal/access', { userId: clientUser.id, projectId: p.id });
  for (const p of [tp, mp]) {
    const ms = await api('pm', 'GET', `/pm/milestones?projectId=${p.id}`);
    const done = ms.find((m) => m.completedOn);
    if (done) await api('pm', 'POST', `/portal/milestones/${done.id}/request-signoff`);
    if (done && p === mp) await api('client', 'POST', `/portal/milestones/${done.id}/signoff`, { decision: 'accepted', comment: 'Scaffold and access inspected with our outage manager. Accepted.' });
  }

  // ================================================================ done
  const portfolio = await api('finance', 'GET', '/controls/portfolio');
  const tb = await api('finance', 'GET', '/finance/reports/trial-balance');
  console.log(`\n✔ Demo company ready (${calls} API calls).`);
  console.log(`  Revised contract value R${portfolio.totals.revisedContractValue}, cost to date R${portfolio.totals.costToDate}, trial balance ${tb.balanced ? 'balances' : 'DOES NOT BALANCE'}.`);
  console.log('\n  Sign in at the web app with:');
  console.log(`    Organisation ID: ${SLUG}`);
  for (const k of Object.keys(USERS)) console.log(`    ${USERS[k].role.padEnd(16)} ${emailOf(k)}`);
  console.log(`    Password (all users): ${PASSWORD}`);
  console.log('\n  This password is shown only now. Reset it later under Users & access.');
  void me;
})().catch((e) => {
  console.error(`\n✖ ${e.message}`);
  process.exit(1);
});
