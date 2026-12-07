// End-to-end smoke test of the CRM sales features through the real API:
// assignment rules, leads, duplicates, import, conversion, contact roles,
// stage history, campaigns, quotas and forecast, reports and saved views.
// Usage: node crm-sales.smoke.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret>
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
    console.log(`FAIL ${who} ${method} ${path} -> ${res.status} (wanted ${expectStatus ?? '2xx'}) ${JSON.stringify(json).slice(0, 400)}`);
  }
  return json;
}
function check(label, cond, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ` ${detail}`}`);
}
const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);

(async () => {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  const tenant = crypto.randomUUID();
  const roles = { admin: 'admin', pm: 'project_manager', pm2: 'project_manager', foreman: 'site_foreman' };
  const users = Object.fromEntries(Object.keys(roles).map((k) => [k, crypto.randomUUID()]));
  const existing = crypto.randomUUID();
  await sql.begin(async (tx) => {
    await tx`select set_config('app.current_tenant', ${tenant}, true)`;
    await tx`insert into tenants (id, slug, name, active_modules) values (${tenant}, ${'cs-' + Date.now().toString(36)}, 'Sales', ${['mod_crm', 'mod_commercial']})`;
    for (const k of Object.keys(users)) await tx`insert into users (id, tenant_id, email, full_name, password_hash, role) values (${users[k]}, ${tenant}, ${k + '@cs.test'}, ${k}, 'x', ${roles[k]})`;
    await tx`insert into customers (id, tenant_id, name, website) values (${existing}, ${tenant}, 'Exxaro Resources Ltd', 'https://www.exxaro.com')`;
  });
  for (const k of Object.keys(users)) tokens[k] = jwt({ sub: users[k], tid: tenant, role: roles[k] });

  // ---- access
  await call('foreman', 'GET', '/crm/leads', undefined, 403);
  await call('pm', 'POST', '/crm/assignment-rules', { name: 'x', assignees: [users.pm] }, 403);
  await call('pm', 'PUT', '/crm/quotas', { quotas: [{ userId: users.pm, period: `${month}-01`, amount: '1.00' }] }, 403);

  // ---- assignment rules: mining in MP round-robins between pm and pm2
  await call('admin', 'POST', '/crm/assignment-rules', { name: 'Foreman', assignees: [users.foreman, crypto.randomUUID()] }, 400);
  await call('admin', 'POST', '/crm/assignment-rules', { name: 'Mining MP', priority: 10, sectors: ['mining'], provinces: ['MP'], assignees: [users.pm, users.pm2] });
  await call('admin', 'POST', '/crm/assignment-rules', { name: 'Everything else', priority: 900, assignees: [users.admin] });
  const l1 = await call('admin', 'POST', '/crm/leads', { fullName: 'Thandi M', company: 'Coal Co (Pty) Ltd', email: 'thandi@coalco.co.za', jobTitle: 'Procurement Manager', sector: 'mining', province: 'MP', source: 'referral', estimatedValue: '2500000.00', rating: 'hot' });
  const l2 = await call('admin', 'POST', '/crm/leads', { fullName: 'Sipho N', company: 'Deep Mine', sector: 'mining', province: 'MP' });
  const l3 = await call('admin', 'POST', '/crm/leads', { fullName: 'Ann P', company: 'Cape Rail', province: 'WC' });
  check('rules route mining MP leads round-robin', l1.ownerId === users.pm && l2.ownerId === users.pm2, JSON.stringify([l1.ownerName, l2.ownerName]));
  check('the catch-all rule takes the rest', l3.ownerId === users.admin);
  check('the lead is numbered and scored with reasons', l1.number === 'LEAD-0001' && l1.score.score >= 60 && l1.score.reasons.length > 3, JSON.stringify(l1.score));

  // ---- duplicates
  const dup = await call('pm', 'POST', '/crm/leads/check-duplicates', { company: 'Exxaro Resources (Pty) Ltd', email: 'jo@exxaro.com' });
  check('duplicate check finds the existing account by name', dup[0]?.id === existing && dup[0]?.why === 'Same company name', JSON.stringify(dup));

  // ---- list filters
  const mine = await call('pm', 'GET', `/crm/leads?filters=${encodeURIComponent(JSON.stringify({ owner: 'me' }))}`);
  check('"my leads" filter', mine.length === 1 && mine[0].id === l1.id, JSON.stringify(mine.map((l) => l.number)));
  await call('pm', 'GET', `/crm/leads?filters=${encodeURIComponent('{"bogus":1}')}`, undefined, 400);
  const view = await call('pm', 'POST', '/crm/views', { object: 'leads', name: 'Hot mining', filters: { sector: ['mining'], rating: ['hot'] }, isShared: true });
  check('a shared view is visible to others', (await call('pm2', 'GET', '/crm/views?object=leads')).some((v) => v.id === view.id && !v.mine));
  await call('pm2', 'PATCH', `/crm/views/${view.id}`, { name: 'Mine now' }, 403);
  const viaView = await call('pm2', 'GET', `/crm/leads?view=${view.id}`);
  check('leads by saved view', viaView.length === 1 && viaView[0].id === l1.id);

  // ---- import (dry run then apply)
  const csv = 'Name,Company,Email,Sector,Province,Source,Value\nJo K,Exxaro Resources,jo@exxaro.com,mining,LP,trade show,"R 900,000"\nBad,Row,not-email,,,,\n';
  const dry = await call('pm', 'POST', '/crm/leads/import', { csv, dryRun: true });
  check('import dry run reports bad lines', !dry.applied && dry.errors.length === 1 && /Line 3/.test(dry.errors[0]), JSON.stringify(dry));
  const imp = await call('pm', 'POST', '/crm/leads/import', { csv: csv.split('\n').slice(0, 2).join('\n') });
  check('import adds and flags likely duplicates', imp.applied && imp.added === 1 && imp.likelyDuplicates.length === 1, JSON.stringify(imp));

  // ---- activities on a lead, and tasks
  await call('pm', 'POST', '/crm/activities', { leadId: l1.id, kind: 'call', occurredOn: today, summary: 'Intro call', followUpOn: today, assignedTo: users.pm2 });
  await call('pm', 'POST', '/crm/activities', { kind: 'call', occurredOn: today, summary: 'Orphan' }, 400);
  const tasks = await call('pm2', 'GET', '/crm/tasks');
  check('a follow-up assigned to someone shows in their tasks', tasks.length === 1 && tasks[0].leadLabel === 'Thandi M (Coal Co (Pty) Ltd)', JSON.stringify(tasks));

  // ---- unqualify needs a reason; mass update skips closed leads
  await call('pm', 'POST', `/crm/leads/${l3.id}/status`, { status: 'unqualified' }, 400);
  await call('pm', 'POST', `/crm/leads/${l3.id}/status`, { status: 'unqualified', reason: 'Outside our regions' });
  const mass = await call('admin', 'POST', '/crm/leads/mass-update', { ids: [l2.id, l3.id], ownerId: users.pm });
  check('mass update skips unqualified leads', mass.updated === 1 && mass.skipped === 1, JSON.stringify(mass));

  // ---- campaign
  const camp = await call('pm', 'POST', '/crm/campaigns', { name: 'Mining Indaba', kind: 'trade_show', status: 'active', startsOn: today, actualCost: '50000.00' });
  await call('pm', 'PATCH', `/crm/leads/${l1.id}`, { campaignId: camp.id });
  const optOut = await call('pm', 'POST', '/crm/leads', { fullName: 'No Mail', company: 'Quiet Co', marketingOptOut: true });
  const added = await call('pm', 'POST', `/crm/campaigns/${camp.id}/members`, { leadIds: [l1.id, l2.id, optOut.id] });
  check('members added, opted-out skipped', added.added === 2 && added.optedOut === 1, JSON.stringify(added));
  let campDetail = await call('pm', 'GET', `/crm/campaigns/${camp.id}`);
  const m1 = campDetail.members.find((m) => m.leadId === l1.id);
  await call('pm', 'PATCH', `/crm/campaign-members/${m1.id}`, { status: 'attended' });

  // ---- convert l1 into the existing account? no: new account, contact and opportunity
  const conv = await call('pm', 'POST', `/crm/leads/${l1.id}/convert`, { opportunity: { title: 'Plant lagging 2027', expectedAwardOn: `${month}-20` } });
  check('conversion creates account, contact and opportunity', conv.accountId && conv.contactId && conv.opportunityId, JSON.stringify(conv));
  await call('pm', 'PATCH', `/crm/leads/${l1.id}`, { company: 'Changed' }, 409);
  await call('pm', 'POST', `/crm/leads/${l1.id}/convert`, {}, 400);
  const acct = await call('pm', 'GET', `/crm/accounts/${conv.accountId}`);
  check('the account starts as a prospect and carries the activity', acct.accountType === 'prospect' && acct.activities.length === 1 && acct.contacts[0].isPrimary, JSON.stringify([acct.accountType, acct.activities.length]));
  campDetail = await call('pm', 'GET', `/crm/campaigns/${camp.id}`);
  check('campaign membership moved to the contact', campDetail.members.some((m) => m.contactId === conv.contactId && m.status === 'attended'), JSON.stringify(campDetail.members));
  check('campaign results count the sourced opportunity', campDetail.results.opportunities === 1 && campDetail.results.convertedLeads === 1 && campDetail.results.responded === 1, JSON.stringify(campDetail.results));

  // convert l2 into the existing Exxaro account (picked as a duplicate)
  const conv2 = await call('pm', 'POST', `/crm/leads/${l2.id}/convert`, { accountId: existing });
  check('converting into an existing account adds a contact there', conv2.accountId === existing && conv2.opportunityId === null);

  // ---- account hierarchy
  await call('pm', 'PATCH', `/crm/accounts/${conv.accountId}`, { parentId: existing, accountType: 'customer' });
  await call('pm', 'PATCH', `/crm/accounts/${existing}`, { parentId: conv.accountId }, 400);
  const parent = await call('pm', 'GET', `/crm/accounts/${existing}`);
  check('the parent lists its subsidiary', parent.children.length === 1 && parent.children[0].id === conv.accountId, JSON.stringify(parent.children));

  // ---- opportunity: contact roles, next step, forecast category, history
  const oppId = conv.opportunityId;
  let ins = await call('pm', 'GET', `/crm/opportunities/${oppId}/insights`);
  check('the converted contact is the primary decision maker', ins.contactRoles.length === 1 && ins.contactRoles[0].role === 'decision_maker' && ins.contactRoles[0].isPrimary);
  const exxContact = (await call('pm', 'GET', `/crm/accounts/${existing}`)).contacts[0];
  await call('pm', 'POST', `/crm/opportunities/${oppId}/contact-roles`, { contactId: exxContact.id, role: 'economic_buyer' }); // parent account contact allowed
  await call('pm', 'POST', `/crm/opportunities/${oppId}/contact-roles`, { contactId: exxContact.id, role: 'influencer' }, 409);
  await call('pm', 'PATCH', `/crm/opportunities/${oppId}`, { estimatedValue: '2500000.00', nextStep: 'Site walk Tuesday', forecastCategory: 'commit' });
  await call('pm', 'POST', `/crm/opportunities/${oppId}/transition`, { to: 'tendering' });
  ins = await call('pm', 'GET', `/crm/opportunities/${oppId}/insights`);
  check('stage history records each stage with who moved it', ins.history.length === 2 && ins.history[1].toStage === 'tendering' && ins.history[1].by === 'pm', JSON.stringify(ins.history));
  check('forecast category override applies while open', ins.forecastCategory === 'commit' && ins.nextStep === 'Site walk Tuesday');
  const commits = await call('pm', 'GET', `/crm/opportunities?filters=${encodeURIComponent(JSON.stringify({ forecastCategory: ['commit'] }))}`);
  check('opportunity list filters by forecast category', commits.length === 1 && commits[0].id === oppId, JSON.stringify(commits.map((o) => o.number)));

  // ---- quotas and forecast
  await call('admin', 'PUT', '/crm/quotas', { quotas: [{ userId: users.pm, period: `${month}-01`, amount: '1000000.00' }, { userId: users.pm, period: `${month}-15`, amount: '1.00' }] }, 400);
  await call('admin', 'PUT', '/crm/quotas', { quotas: [{ userId: users.pm, period: `${month}-01`, amount: '1000000.00' }] });
  await call('pm', 'POST', `/crm/opportunities/${oppId}/transition`, { to: 'submitted' });
  await call('pm', 'POST', `/crm/opportunities/${oppId}/transition`, { to: 'won', awardedValue: '2400000.00' });
  const fc = await call('pm', 'GET', `/crm/forecast?from=${month}&months=2`);
  const pmRow = fc.owners.find((o) => o.ownerId === users.pm);
  check('forecast counts the won deal as closed against quota', pmRow && pmRow.months[0].closed === '2400000.00' && pmRow.months[0].quota === '1000000.00' && pmRow.months[0].attainment === '240.0', JSON.stringify(pmRow?.months[0]));
  check('forecast lists the person by name', pmRow?.ownerName === 'pm');

  // ---- reports
  const rep = await call('pm', 'GET', '/crm/reports');
  check('reports: funnel, velocity, win/loss, lead sources', rep.funnel[0].stage === 'lead' && rep.funnel.find((s) => s.stage === 'won').reached === 1 && rep.winLoss.source.length >= 1 && rep.leadSources.length >= 2, JSON.stringify(rep.funnel));

  const [{ n }] = await sql`select count(*)::int as n from audit_events where tenant_id = ${tenant} and action like 'lead.%'`;
  check('lead changes are audited', n >= 6, `n=${n}`);

  await sql.end();
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL OK');
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
