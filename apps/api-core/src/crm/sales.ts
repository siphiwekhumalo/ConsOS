import { Decimal } from '@constructos/dsl-parser';
import type { OpportunityStage } from '@constructos/db';
import { OPEN_STAGES } from './calc';

/**
 * CRM sales arithmetic: lead scoring, assignment, duplicate matching,
 * forecasting, funnel, velocity, win/loss and campaign ROI. Pure; money as
 * fixed-2 strings; dates as YYYY-MM-DD.
 */

const d = (v: string | number | null | undefined) => new Decimal(v ?? 0);
const money = (v: InstanceType<typeof Decimal>) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const ymd = (v: Date | string | null | undefined) => (v == null ? null : typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));
const pct = (n: number, of: number) => (of > 0 ? ((n / of) * 100).toFixed(1) : null);

// ============================================================== lead scoring

export interface ScoreLead {
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  sector: string | null;
  province: string | null;
  estimatedValue: string | null;
  rating: 'hot' | 'warm' | 'cold' | null;
  source: string;
}
export interface ScoreEngagement {
  /** Activities logged in the last 30 days. */
  recentActivities: number;
  /** Responded to or attended a campaign. */
  campaignResponses: number;
}

const SENIOR = /\b(director|head|chief|ceo|cfo|coo|gm|general manager|manager|owner|principal|executive|procurement|buyer)\b/i;
const CORE_SECTORS = new Set(['mining', 'petrochemical', 'power', 'manufacturing']);

/**
 * A 0–100 lead score: fit (who they are) up to 60, engagement (what they did)
 * up to 40. Each point comes with a reason so the score can be explained.
 */
export function leadScore(lead: ScoreLead, eng: ScoreEngagement) {
  const reasons: { points: number; why: string }[] = [];
  const add = (points: number, why: string) => points && reasons.push({ points, why });

  if (lead.email) add(5, 'Has an email address');
  if (lead.phone) add(5, 'Has a phone number');
  if (lead.jobTitle && SENIOR.test(lead.jobTitle)) add(10, 'Senior or buying role');
  if (lead.sector) add(CORE_SECTORS.has(lead.sector) ? 10 : 5, CORE_SECTORS.has(lead.sector) ? 'Core industrial sector' : 'Sector known');
  if (lead.province) add(3, 'Province known');
  const v = d(lead.estimatedValue);
  if (v.greaterThanOrEqualTo(10_000_000)) add(17, 'Estimated value R10m or more');
  else if (v.greaterThanOrEqualTo(1_000_000)) add(12, 'Estimated value R1m or more');
  else if (v.greaterThan(0)) add(6, 'Estimated value given');
  if (['client_rfq', 'referral', 'repeat_client'].includes(lead.source)) add(10, 'Strong source (RFQ, referral or repeat client)');

  add(Math.min(eng.recentActivities, 4) * 5, `${eng.recentActivities} recent activit${eng.recentActivities === 1 ? 'y' : 'ies'}`);
  add(Math.min(eng.campaignResponses, 2) * 5, 'Responded to a campaign');
  if (lead.rating === 'hot') add(10, 'Rated hot');
  else if (lead.rating === 'warm') add(5, 'Rated warm');
  else if (lead.rating === 'cold') add(-10, 'Rated cold');

  const score = Math.max(0, Math.min(100, reasons.reduce((s, r) => s + r.points, 0)));
  const grade = score >= 70 ? 'A' : score >= 50 ? 'B' : score >= 30 ? 'C' : 'D';
  return { score, grade, reasons };
}

// ============================================================== assignment rules

export interface Rule {
  id: string;
  name: string;
  priority: number;
  sectors: string[];
  provinces: string[];
  sources: string[];
  assignees: string[];
  nextIndex: number;
  isActive: boolean;
}

/** First active rule (lowest priority number, then name) whose criteria all match; round-robin among its assignees. */
export function assign(rules: Rule[], lead: { sector: string | null; province: string | null; source: string }) {
  const ordered = rules.filter((r) => r.isActive && r.assignees.length).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  const fits = (list: string[], v: string | null) => list.length === 0 || (v != null && list.includes(v));
  const rule = ordered.find((r) => fits(r.sectors, lead.sector) && fits(r.provinces, lead.province) && fits(r.sources, lead.source));
  if (!rule) return null;
  const i = rule.nextIndex % rule.assignees.length;
  return { ruleId: rule.id, ruleName: rule.name, ownerId: rule.assignees[i]!, nextIndex: (i + 1) % rule.assignees.length };
}

// ============================================================== duplicates

const LEGAL = /\b(pty|ltd|limited|proprietary|inc|cc|soc|npc|holdings|group|sa|south africa|the)\b/g;
/** Company name reduced for matching: "The Coal Co (Pty) Ltd" -> "coal co". */
export function normaliseCompany(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').replace(LEGAL, ' ').replace(/\s+/g, ' ').trim();
}
const FREE_MAIL = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'live.com', 'mweb.co.za', 'telkomsa.net', 'webmail.co.za']);
export const emailDomain = (email: string | null | undefined) => {
  const dom = email?.split('@')[1]?.toLowerCase().trim();
  return dom && !FREE_MAIL.has(dom) ? dom : null;
};
function tokens(s: string) {
  return new Set(s.split(' ').filter((t) => t.length > 1));
}
function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface DupInput {
  company: string;
  email: string | null;
  fullName?: string | null;
}
export interface DupCandidate {
  kind: 'account' | 'contact' | 'lead';
  id: string;
  name: string;
  company?: string | null;
  email?: string | null;
  website?: string | null;
}

/** Likely duplicates of a lead among accounts, contacts and other leads, strongest first. */
export function duplicates(input: DupInput, candidates: DupCandidate[]) {
  const name = normaliseCompany(input.company);
  const nameTokens = tokens(name);
  const email = input.email?.toLowerCase().trim() || null;
  const domain = emailDomain(email);
  const out: (DupCandidate & { match: number; why: string })[] = [];
  for (const c of candidates) {
    const cEmail = c.email?.toLowerCase().trim() || null;
    const cCompany = normaliseCompany(c.kind === 'account' ? c.name : c.company ?? '');
    const cDomain = emailDomain(cEmail) ?? (c.website ? c.website.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]! : null);
    let match = 0;
    let why = '';
    if (email && cEmail === email) [match, why] = [100, 'Same email address'];
    else if (name && cCompany === name) [match, why] = [90, 'Same company name'];
    else if (domain && cDomain === domain) [match, why] = [80, 'Same email domain'];
    else {
      const j = jaccard(nameTokens, tokens(cCompany));
      if (j >= 0.6) [match, why] = [Math.round(j * 75), 'Similar company name'];
    }
    if (match) out.push({ ...c, match, why });
  }
  return out.sort((a, b) => b.match - a.match).slice(0, 10);
}

// ============================================================== forecasting

export type ForecastCategory = 'pipeline' | 'best_case' | 'commit' | 'omitted' | 'closed';

const STAGE_CATEGORY: Record<OpportunityStage, ForecastCategory> = {
  lead: 'pipeline',
  qualifying: 'pipeline',
  tendering: 'best_case',
  submitted: 'commit',
  won: 'closed',
  lost: 'omitted',
  no_bid: 'omitted',
};

/** The category an opportunity forecasts in: closed and lost are fixed by stage; open ones may be overridden. */
export function forecastCategory(stage: OpportunityStage, override: string | null | undefined): ForecastCategory {
  if (!OPEN_STAGES.includes(stage)) return STAGE_CATEGORY[stage];
  return (override as ForecastCategory | null) ?? STAGE_CATEGORY[stage];
}

export interface ForecastOpp {
  id: string;
  ownerId: string;
  stage: OpportunityStage;
  forecastCategory: string | null;
  estimatedValue: string | null;
  awardedValue: string | null;
  expectedAwardOn: string | null;
  closingAt: Date | string | null;
  closedAt: Date | string | null;
}

/** The month an opportunity is expected to close (won: when it closed). */
export function closeMonth(o: ForecastOpp) {
  const when = o.stage === 'won' || o.stage === 'lost' || o.stage === 'no_bid' ? ymd(o.closedAt) : o.expectedAwardOn ?? ymd(o.closingAt);
  return when ? `${when.slice(0, 7)}-01` : null;
}

/** Months from `from` (YYYY-MM-01), `count` long. */
export function months(from: string, count: number) {
  const [y, m] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const mm = m - 1 + i;
    return `${y + Math.floor(mm / 12)}-${String((mm % 12) + 1).padStart(2, '0')}-01`;
  });
}

/**
 * Forecast by month and owner: closed (won, by close date), commit, best case
 * (which includes commit) and pipeline (all open), against quota.
 * Like most forecasting tools, best case rolls up commit, and "open" excludes omitted.
 */
export function forecast(opps: ForecastOpp[], quotas: { userId: string; period: string; amount: string }[], periods: string[], ownerIds: string[]) {
  const quota = (owner: string | null, p: string) =>
    quotas.filter((q) => q.period.slice(0, 10) === p && (owner === null || q.userId === owner)).reduce((s, q) => s.plus(d(q.amount)), d(0));
  const cell = (owner: string | null, p: string) => {
    const here = opps.filter((o) => (owner === null || o.ownerId === owner) && closeMonth(o) === p);
    const sum = (cats: ForecastCategory[]) =>
      here.filter((o) => cats.includes(forecastCategory(o.stage, o.forecastCategory))).reduce((s, o) => s.plus(d(o.stage === 'won' ? o.awardedValue : o.estimatedValue)), d(0));
    const closed = sum(['closed']);
    const q = quota(owner, p);
    return {
      period: p,
      closed: money(closed),
      commit: money(sum(['commit'])),
      bestCase: money(sum(['commit', 'best_case'])),
      pipeline: money(sum(['commit', 'best_case', 'pipeline'])),
      quota: money(q),
      attainment: q.greaterThan(0) ? closed.dividedBy(q).times(100).toDecimalPlaces(1).toFixed(1) : null,
      gap: money(Decimal.max(q.minus(closed), 0)),
      count: here.length,
    };
  };
  const total = (rows: ReturnType<typeof cell>[]) => {
    const s = (k: 'closed' | 'commit' | 'bestCase' | 'pipeline' | 'quota') => rows.reduce((a, r) => a.plus(d(r[k])), d(0));
    const q = s('quota');
    return {
      closed: money(s('closed')),
      commit: money(s('commit')),
      bestCase: money(s('bestCase')),
      pipeline: money(s('pipeline')),
      quota: money(q),
      attainment: q.greaterThan(0) ? s('closed').dividedBy(q).times(100).toDecimalPlaces(1).toFixed(1) : null,
      gap: money(Decimal.max(q.minus(s('closed')), 0)),
    };
  };
  const team = periods.map((p) => cell(null, p));
  return {
    periods,
    team: { months: team, total: total(team) },
    owners: ownerIds.map((ownerId) => {
      const rows = periods.map((p) => cell(ownerId, p));
      return { ownerId, months: rows, total: total(rows) };
    }),
    /** Open opportunities with no expected award or closing date: they cannot be forecast. */
    undated: opps.filter((o) => OPEN_STAGES.includes(o.stage) && !closeMonth(o)).map((o) => o.id),
  };
}

// ============================================================== funnel and velocity

const FUNNEL: OpportunityStage[] = ['lead', 'qualifying', 'tendering', 'submitted', 'won'];

/** How many opportunities reached each stage, and the conversion from one stage to the next. */
export function funnel(history: { opportunityId: string; toStage: OpportunityStage }[]) {
  const reached = new Map<OpportunityStage, Set<string>>(FUNNEL.map((s) => [s, new Set()]));
  for (const h of history) {
    const i = FUNNEL.indexOf(h.toStage);
    // Reaching a stage implies having passed the ones before it (opportunities may start in qualifying).
    for (let k = 0; k <= i; k++) reached.get(FUNNEL[k]!)!.add(h.opportunityId);
  }
  return FUNNEL.map((stage, i) => {
    const n = reached.get(stage)!.size;
    const next = FUNNEL[i + 1] ? reached.get(FUNNEL[i + 1]!)!.size : null;
    return { stage, reached: n, toNext: next === null ? null : pct(next, n) };
  });
}

const days = (a: Date | string, b: Date | string) => Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86_400_000));

/**
 * Sales velocity: how much value the pipeline turns into revenue per day
 * = open opportunities × win rate × average won value ÷ average days to win.
 */
export function velocity(opps: (ForecastOpp & { createdAt: Date | string })[]) {
  const open = opps.filter((o) => OPEN_STAGES.includes(o.stage));
  const won = opps.filter((o) => o.stage === 'won' && o.closedAt);
  const lost = opps.filter((o) => o.stage === 'lost');
  const decided = won.length + lost.length;
  if (!won.length || !decided) return { openCount: open.length, winRate: null, avgWonValue: null, avgCycleDays: null, perDay: null, perMonth: null };
  const winRate = won.length / decided;
  const avgWon = won.reduce((s, o) => s.plus(d(o.awardedValue)), d(0)).dividedBy(won.length);
  const cycle = Math.max(1, won.reduce((s, o) => s + days(o.createdAt, o.closedAt!), 0) / won.length);
  const perDay = avgWon.times(open.length).times(winRate).dividedBy(cycle);
  return {
    openCount: open.length,
    winRate: (winRate * 100).toFixed(1),
    avgWonValue: money(avgWon),
    avgCycleDays: Math.round(cycle),
    perDay: money(perDay),
    perMonth: money(perDay.times(30)),
  };
}

// ============================================================== win/loss

export interface WinLossOpp {
  stage: OpportunityStage;
  source: string;
  sector: string | null;
  competitor: string | null;
  closeReason: string | null;
  ownerId: string;
  estimatedValue: string | null;
  awardedValue: string | null;
  createdAt: Date | string;
  closedAt: Date | string | null;
}

/** Won, lost and no-bid by a dimension, with win rate by count and value. */
export function winLoss(opps: WinLossOpp[], by: 'source' | 'sector' | 'competitor' | 'ownerId') {
  const closed = opps.filter((o) => o.stage === 'won' || o.stage === 'lost' || o.stage === 'no_bid');
  const groups = new Map<string, WinLossOpp[]>();
  for (const o of closed) {
    const key = (by === 'competitor' ? (o.stage === 'lost' ? o.competitor : null) : o[by]) ?? '(none)';
    if (by === 'competitor' && o.stage !== 'lost') continue;
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  return [...groups.entries()]
    .map(([key, list]) => {
      const won = list.filter((o) => o.stage === 'won');
      const lost = list.filter((o) => o.stage === 'lost');
      const wonValue = won.reduce((s, o) => s.plus(d(o.awardedValue)), d(0));
      const lostValue = lost.reduce((s, o) => s.plus(d(o.estimatedValue)), d(0));
      return {
        key,
        won: won.length,
        lost: lost.length,
        noBid: list.length - won.length - lost.length,
        wonValue: money(wonValue),
        lostValue: money(lostValue),
        winRate: pct(won.length, won.length + lost.length),
        avgDaysToWin: won.length ? Math.round(won.reduce((s, o) => s + days(o.createdAt, o.closedAt!), 0) / won.length) : null,
      };
    })
    .sort((a, b) => b.won + b.lost - (a.won + a.lost) || a.key.localeCompare(b.key));
}

/** The most common reasons for losing or not bidding, normalised to lower case. */
export function lossReasons(opps: WinLossOpp[], top = 8) {
  const counts = new Map<string, number>();
  for (const o of opps) {
    if ((o.stage !== 'lost' && o.stage !== 'no_bid') || !o.closeReason) continue;
    const key = o.closeReason.trim().toLowerCase().replace(/[.!]+$/, '');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top).map(([reason, count]) => ({ reason, count }));
}

// ============================================================== campaigns

/** A campaign's results: members, responses, leads converted, pipeline and won value it sourced, and ROI on actual cost. */
export function campaignResults(
  c: { actualCost: string | null; budgetedCost: string | null; expectedRevenue: string | null },
  members: { status: string; leadId: string | null }[],
  leads: { status: string }[],
  opps: { stage: OpportunityStage; estimatedValue: string | null; awardedValue: string | null }[],
) {
  const responded = members.filter((m) => m.status === 'responded' || m.status === 'attended').length;
  const open = opps.filter((o) => OPEN_STAGES.includes(o.stage));
  const won = opps.filter((o) => o.stage === 'won');
  const wonValue = won.reduce((s, o) => s.plus(d(o.awardedValue)), d(0));
  const cost = d(c.actualCost ?? c.budgetedCost);
  return {
    members: members.length,
    responded,
    responseRate: pct(responded, members.length),
    leads: leads.length,
    convertedLeads: leads.filter((l) => l.status === 'converted').length,
    opportunities: opps.length,
    pipelineValue: money(open.reduce((s, o) => s.plus(d(o.estimatedValue)), d(0))),
    won: won.length,
    wonValue: money(wonValue),
    cost: money(cost),
    roi: cost.greaterThan(0) ? wonValue.minus(cost).dividedBy(cost).times(100).toDecimalPlaces(1).toFixed(1) : null,
    costPerLead: leads.length && cost.greaterThan(0) ? money(cost.dividedBy(leads.length)) : null,
  };
}

// ============================================================== list views

export interface ViewFilters {
  search?: string;
  status?: string[];
  stage?: string[];
  owner?: 'me' | string;
  sector?: string[];
  province?: string[];
  source?: string[];
  rating?: string[];
  accountType?: string[];
  minValue?: string;
  maxValue?: string;
  /** Opportunities whose closing date is within this many days (or already past while open). */
  closingWithinDays?: number;
  /** Leads or accounts with no activity for this many days. */
  idleDays?: number;
  forecastCategory?: string[];
}

export interface FilterRow {
  search: string;
  status?: string | null;
  stage?: string | null;
  ownerId?: string | null;
  sector?: string | null;
  province?: string | null;
  source?: string | null;
  rating?: string | null;
  accountType?: string | null;
  value?: string | null;
  closingAt?: Date | string | null;
  lastActivity?: string | null;
  forecastCategory?: string | null;
}

/** Applies a saved view's filters. Unknown keys are ignored so old views keep working. */
export function applyFilters<T extends FilterRow>(rows: T[], f: ViewFilters, me: string, now = new Date()) {
  const inList = (list: string[] | undefined, v: string | null | undefined) => !list?.length || (v != null && list.includes(v));
  const q = f.search?.trim().toLowerCase();
  const idleBefore = f.idleDays ? new Date(now.getTime() - f.idleDays * 86_400_000).toISOString().slice(0, 10) : null;
  const closingBy = f.closingWithinDays != null ? now.getTime() + f.closingWithinDays * 86_400_000 : null;
  return rows.filter((r) => {
    if (q && !r.search.toLowerCase().includes(q)) return false;
    if (!inList(f.status, r.status) || !inList(f.stage, r.stage) || !inList(f.sector, r.sector) || !inList(f.province, r.province)) return false;
    if (!inList(f.source, r.source) || !inList(f.rating, r.rating) || !inList(f.accountType, r.accountType) || !inList(f.forecastCategory, r.forecastCategory)) return false;
    if (f.owner && r.ownerId !== (f.owner === 'me' ? me : f.owner)) return false;
    if (f.minValue && d(r.value).lessThan(d(f.minValue))) return false;
    if (f.maxValue && d(r.value).greaterThan(d(f.maxValue))) return false;
    if (closingBy !== null && (!r.closingAt || new Date(r.closingAt).getTime() > closingBy)) return false;
    if (idleBefore && r.lastActivity && r.lastActivity >= idleBefore) return false;
    return true;
  });
}

// ============================================================== lead import

export interface LeadCsvRow {
  line: number;
  fullName: string;
  company: string;
  email: string | null;
  phone: string | null;
  jobTitle: string | null;
  sector: string | null;
  province: string | null;
  source: string;
  estimatedValue: string | null;
}

const LEAD_HEADERS: Record<keyof Omit<LeadCsvRow, 'line'>, string[]> = {
  fullName: ['name', 'full name', 'contact', 'contact name'],
  company: ['company', 'organisation', 'organization', 'account'],
  email: ['email', 'e-mail', 'email address'],
  phone: ['phone', 'mobile', 'cell', 'telephone'],
  jobTitle: ['title', 'job title', 'position', 'role'],
  sector: ['sector', 'industry'],
  province: ['province', 'region'],
  source: ['source', 'lead source'],
  estimatedValue: ['value', 'estimated value', 'amount'],
};
const SECTOR_SET = new Set(['mining', 'petrochemical', 'power', 'manufacturing', 'infrastructure', 'government', 'commercial', 'other']);
const PROVINCE_SET = new Set(['EC', 'FS', 'GP', 'KZN', 'LP', 'MP', 'NC', 'NW', 'WC']);
const SOURCE_SET = new Set(['client_rfq', 'tender_bulletin', 'etender_portal', 'referral', 'repeat_client', 'website', 'trade_show', 'cold_call', 'campaign', 'other']);
const BOM = String.fromCharCode(0xfeff);

/** Leads from a CSV with a header row. Every line is checked; nothing is half-imported. */
export function parseLeadsCsv(text: string, split: (line: string) => string[]) {
  const lines = (text.startsWith(BOM) ? text.slice(1) : text).split(/\r?\n/);
  const header = split(lines[0] ?? '').map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(LEAD_HEADERS).map(([k, names]) => [k, header.findIndex((h) => names.includes(h))])) as Record<keyof typeof LEAD_HEADERS, number>;
  const errors: string[] = [];
  if (col.fullName < 0 || col.company < 0) return { rows: [] as LeadCsvRow[], errors: ['The first line must be a header with at least Name and Company columns'] };
  const rows: LeadCsvRow[] = [];
  lines.slice(1).forEach((raw, i) => {
    const line = i + 2;
    if (!raw.trim()) return;
    const cells = split(raw);
    const get = (k: keyof typeof LEAD_HEADERS) => (col[k] >= 0 ? (cells[col[k]] ?? '').trim() : '') || null;
    const fullName = get('fullName');
    const company = get('company');
    if (!fullName || !company) return void errors.push(`Line ${line}: name and company are required`);
    const email = get('email')?.toLowerCase() ?? null;
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return void errors.push(`Line ${line}: "${email}" is not an email address`);
    const sector = get('sector')?.toLowerCase() ?? null;
    if (sector && !SECTOR_SET.has(sector)) return void errors.push(`Line ${line}: unknown sector "${sector}"`);
    const province = get('province')?.toUpperCase() ?? null;
    if (province && !PROVINCE_SET.has(province)) return void errors.push(`Line ${line}: unknown province "${province}" (use EC, FS, GP, KZN, LP, MP, NC, NW or WC)`);
    const source = get('source')?.toLowerCase().replace(/[\s-]+/g, '_') ?? 'other';
    if (!SOURCE_SET.has(source)) return void errors.push(`Line ${line}: unknown source "${source}"`);
    const rawValue = get('estimatedValue')?.replace(/[R\s,]/g, '') ?? null;
    if (rawValue && !/^\d{1,16}(\.\d{1,2})?$/.test(rawValue)) return void errors.push(`Line ${line}: value "${rawValue}" is not an amount`);
    rows.push({
      line,
      fullName: fullName.slice(0, 200),
      company: company.slice(0, 200),
      email,
      phone: get('phone')?.slice(0, 40) ?? null,
      jobTitle: get('jobTitle')?.slice(0, 100) ?? null,
      sector,
      province,
      source,
      estimatedValue: rawValue,
    });
  });
  if (rows.length + errors.length > 5000) return { rows: [], errors: ['Import at most 5 000 leads at a time'] };
  return { rows, errors };
}
