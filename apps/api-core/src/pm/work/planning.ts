import { addDays } from './scope-calc';
import { splitCsvLine } from './rules';
import type { WorkSettings } from './settings';

/**
 * Planning: the phases work is planned in, week buckets, the client's work
 * pack (parse, compare with the last pack, findings), readiness for SA/SNA,
 * and crew capacity on the board. Pure; every client convention comes from
 * the organisation's settings.
 */

// ============================================================================ phases

export const PHASES = ['erect', 'remove', 'blast', 'paint', 'replace', 'dismantle', 'modification'] as const;
export type WorkPhase = (typeof PHASES)[number];
export const DISCIPLINE_PHASES: Record<'scaffolding' | 'insulation' | 'coatings' | 'labour', WorkPhase[]> = {
  scaffolding: ['erect', 'dismantle'],
  insulation: ['remove', 'replace'],
  coatings: ['blast', 'paint'],
  labour: ['modification'],
};
/** The order phases happen in on one works order, across disciplines. */
export const SEQUENCE: WorkPhase[] = ['erect', 'remove', 'blast', 'paint', 'replace', 'dismantle'];
export const PHASE_PAIRS: [WorkPhase, WorkPhase][] = [['erect', 'dismantle'], ['blast', 'paint'], ['remove', 'replace']];
export const PHASE_LABEL: Record<WorkPhase, string> = { erect: 'Erect', dismantle: 'Dismantle', remove: 'Remove', replace: 'Replace', blast: 'Blast', paint: 'Paint', modification: 'Modification' };

// ============================================================================ weeks

const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
export const mondayOf = (d: string) => addDays(d, -((dow(d) + 6) % 7));

/** The pack's planning week (T0): the Monday of its week, or the next Monday from the cutover weekday on. */
export function t0For(packDate: string, cutoverWeekday: number | null) {
  const iso = ((dow(packDate) + 6) % 7) + 1;
  const monday = mondayOf(packDate);
  return cutoverWeekday && iso >= cutoverWeekday ? addDays(monday, 7) : monday;
}

export type Bucket = 'none' | 'past' | `t${number}` | 'beyond';

/** Weeks from T0. Work that started before T0 but has not ended is in T0; past means it has ended. */
export function bucketFor(start: string | null, end: string | null, t0: string, windowWeeks: number): Bucket {
  if (!start) return 'none';
  const weeks = (d: string) => Math.floor((Date.parse(`${mondayOf(d)}T00:00:00Z`) - Date.parse(`${t0}T00:00:00Z`)) / (7 * 86_400_000));
  const w = weeks(start);
  if (w < 0) return end && weeks(end) >= 0 ? 't0' : 'past';
  return w < windowWeeks ? `t${w}` : 'beyond';
}
export const bucketIndex = (b: Bucket) => (b === 'past' ? -1 : b.startsWith('t') ? Number(b.slice(1)) : b === 'beyond' ? 99 : null);

// ============================================================================ work pack parsing

export interface PackRow {
  workOrder: string;
  operation: string;
  controlKey: string;
  workCentre: string;
  functionalLocation: string;
  start: string | null;
  end: string | null;
  shortText: string;
  priority: string;
  prNumber: string;
  poNumber: string;
  status: string[];
  raw: Record<string, string>;
  diffKey: string;
}

/** Dates as clients export them: 2026-11-16, 16.11.2026, 16/11/2026. */
export function parseDate(s: string): string | null {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return null;
}

/** Spreadsheet number noise: 8026753077.0 → 8026753077. */
const clean = (s: string) => s.trim().replace(/^;+/, '').replace(/^(\d+)\.0+$/, '$1');

/** Read a work pack CSV using the organisation's column mapping. */
export function parsePack(text: string, s: WorkSettings['planning']): { rows: PackRow[]; warnings: string[] } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { rows: [], warnings: ['The file is empty'] };
  const sep = (lines[0]!.match(/;/g)?.length ?? 0) > (lines[0]!.match(/,/g)?.length ?? 0) ? ';' : ',';
  const head = splitCsvLine(lines[0]!, sep);
  const lower = head.map((h) => h.toLowerCase());
  const at = (name: string) => (name ? lower.indexOf(name.toLowerCase()) : -1);
  const col = Object.fromEntries(Object.entries(s.packColumns).map(([k, v]) => [k, at(v)])) as Record<keyof WorkSettings['planning']['packColumns'], number>;
  const missing = s.keyFields.filter((k) => col[k] < 0).map((k) => s.packColumns[k] || k);
  if (missing.length) return { rows: [], warnings: [`The file has no ${missing.join(', ')} column (check the work pack columns in Factors & rules)`] };
  const warnings: string[] = [];
  const rows: PackRow[] = [];
  lines.slice(1).forEach((line, i) => {
    const c = splitCsvLine(line, sep);
    const get = (k: keyof typeof col) => (col[k] >= 0 ? clean(c[col[k]] ?? '') : '');
    const workOrder = get('workOrder');
    if (!workOrder) return warnings.push(`Line ${i + 2}: no work order, skipped`);
    const raw = Object.fromEntries(head.map((h, j) => [h, c[j] ?? '']));
    const op = get('operation');
    const row: Omit<PackRow, 'diffKey'> = {
      workOrder,
      operation: /^\d+$/.test(op) ? op.padStart(4, '0') : op,
      controlKey: get('controlKey'),
      workCentre: get('workCentre'),
      functionalLocation: get('functionalLocation'),
      start: col.start >= 0 ? parseDate(c[col.start] ?? '') : null,
      end: col.end >= 0 ? parseDate(c[col.end] ?? '') : null,
      shortText: get('shortText'),
      priority: get('priority'),
      prNumber: get('prNumber'),
      poNumber: get('poNumber'),
      status: get('status').split(/\s+/).filter(Boolean).sort(),
      raw,
    };
    if (col.start >= 0 && (c[col.start] ?? '').trim() && !row.start) warnings.push(`Line ${i + 2}: start date "${c[col.start]}" not understood`);
    rows.push({ ...row, diffKey: s.keyFields.map((k) => row[k]).join('|') });
  });
  return { rows, warnings };
}

/**
 * Copy the PO and PR from donor lines onto their siblings on the same works
 * order, where exactly one donor carries one.
 */
export function propagatePos(rows: PackRow[], s: WorkSettings['planning']) {
  if (!s.donorControlKeys.length) return rows;
  const donors = new Map<string, Set<string>>();
  for (const r of rows) if (s.donorControlKeys.includes(r.controlKey) && r.poNumber) donors.set(r.workOrder, (donors.get(r.workOrder) ?? new Set()).add(`${r.poNumber}|${r.prNumber}`));
  return rows.map((r) => {
    if (r.poNumber || s.donorControlKeys.includes(r.controlKey)) return r;
    const d = donors.get(r.workOrder);
    if (!d || d.size !== 1) return r;
    const [po, pr] = [...d][0]!.split('|');
    return { ...r, poNumber: po!, prNumber: r.prNumber || pr! };
  });
}

export const isPlannable = (r: Pick<PackRow, 'controlKey'>, s: WorkSettings['planning']) => !s.plannableControlKeys.length || s.plannableControlKeys.includes(r.controlKey);

export function disciplineOf(workCentre: string, s: WorkSettings['planning']) {
  const hit = [...s.workCentreDisciplines].sort((a, b) => b.prefix.length - a.prefix.length).find((m) => workCentre.toUpperCase().startsWith(m.prefix.toUpperCase()));
  return hit?.discipline ?? null;
}

/** The phase a line names, within its discipline; "combined" when it names both of a pair. */
export function phaseOf(text: string, discipline: 'scaffolding' | 'insulation' | 'coatings' | null, s: WorkSettings['planning']): { phase: WorkPhase | null; status: 'resolved' | 'combined' | 'no_word' | 'ambiguous' } {
  const t = ` ${text.toLowerCase()} `;
  const legal = discipline ? DISCIPLINE_PHASES[discipline] : PHASES.filter((p) => p !== 'modification');
  const hits = legal.filter((p) => (s.phaseWords[p] ?? []).some((w) => t.includes(` ${w.toLowerCase()}`)));
  if (hits.length === 1) return { phase: hits[0]!, status: 'resolved' };
  if (hits.length === 2 && discipline) return { phase: hits[0]!, status: 'combined' };
  return { phase: null, status: hits.length ? 'ambiguous' : 'no_word' };
}

// ============================================================================ compare with the last pack

export interface OpenLine {
  diffKey: string;
  state: 'open' | 'deleted';
  start: string | null;
  end: string | null;
  priority: string;
  functionalLocation: string;
  shortText: string;
  status: string[];
}
export type DiffKind = 'new' | 'changed' | 'unchanged' | 'reopened' | 'ambiguous';

export function diffPack(rows: PackRow[], open: OpenLine[]) {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.diffKey, (counts.get(r.diffKey) ?? 0) + 1);
  const byKey = new Map(open.map((o) => [o.diffKey, o]));
  const kinds = new Map<string, { kind: DiffKind; changes: string[] }>();
  for (const r of rows) {
    if ((counts.get(r.diffKey) ?? 0) > 1) {
      kinds.set(r.diffKey, { kind: 'ambiguous', changes: [] });
      continue;
    }
    const o = byKey.get(r.diffKey);
    if (!o) {
      kinds.set(r.diffKey, { kind: 'new', changes: [] });
      continue;
    }
    const changes = [
      o.start !== r.start && 'start',
      o.end !== r.end && 'end',
      o.priority !== r.priority && 'priority',
      o.functionalLocation !== r.functionalLocation && 'location',
      o.shortText !== r.shortText && 'text',
      o.status.join(' ') !== r.status.join(' ') && 'status',
    ].filter((x): x is string => Boolean(x));
    kinds.set(r.diffKey, { kind: o.state === 'deleted' ? 'reopened' : changes.length ? 'changed' : 'unchanged', changes });
  }
  const present = new Set(rows.map((r) => r.diffKey));
  const deleted = open.filter((o) => o.state === 'open' && !present.has(o.diffKey)).map((o) => o.diffKey);
  return { kinds, deleted };
}

// ============================================================================ findings

export type Severity = 'block' | 'review' | 'info';
export interface Finding {
  code: string;
  severity: Severity;
  lifetime: 'event' | 'condition';
  summary: string;
  dedup: string;
}

export interface RuleRow {
  diffKey: string;
  kind: DiffKind | 'deleted';
  previousStart: string | null;
  start: string | null;
  bucket: Bucket;
  hasJob: boolean;
  hasScope: boolean;
  hasPo: boolean;
  poCancelled: boolean;
  jobStarted: boolean;
  jobComplete: boolean;
  jobPriority: number;
  feedPriority: number | null;
  phase: WorkPhase | null;
  workOrder: string;
  scopeMismatch: { picked: string; job: string } | null;
}

const near = (b: Bucket, s: WorkSettings['planning']) => {
  const i = bucketIndex(b);
  return i !== null && i <= s.nearBucket;
};

/** What each pack says about a line of work: warnings for the planner, never blocks by themselves. */
export function findingsFor(r: RuleRow, all: RuleRow[], s: WorkSettings['planning']): Finding[] {
  const out: Finding[] = [];
  const f = (code: string, severity: Severity, lifetime: Finding['lifetime'], summary: string, suffix: string) => out.push({ code, severity, lifetime, summary, dedup: `${r.diffKey}|${code}|${suffix}` });
  const moved = r.previousStart && r.start && r.previousStart !== r.start;
  if ((r.kind === 'changed' || r.kind === 'reopened') && moved) {
    if (r.start! > r.previousStart!) f('DATE_PUSHED', 'info', 'event', `Start moved later, ${r.previousStart} → ${r.start}`, `${r.previousStart}>${r.start}`);
    else if (near(r.bucket, s)) {
      if (!r.hasJob || !r.hasScope) f('DATE_PULLED_NO_SCOPE', 'block', 'condition', `Start pulled into ${r.bucket.toUpperCase()} and the work is not scoped`, `${r.previousStart}>${r.start}`);
      else if (!r.hasPo) f('DATE_PULLED_NO_PO', 'block', 'condition', `Start pulled into ${r.bucket.toUpperCase()} and there is no PO`, `${r.previousStart}>${r.start}`);
      else if (r.jobPriority === 3 || r.feedPriority === 3) f('DATE_PULLED_P3', 'review', 'event', 'Planned (priority 3) work pulled earlier', `${r.previousStart}>${r.start}`);
      else f('DATE_PULLED_SA_RECOMMENDED', 'info', 'event', 'Pulled earlier; scope and PO are in place', `${r.previousStart}>${r.start}`);
    } else f('DATE_PULLED', 'review', 'event', `Start moved earlier, ${r.previousStart} → ${r.start}`, `${r.previousStart}>${r.start}`);
  }
  if ((r.kind === 'new' || r.kind === 'changed') && !r.previousStart && r.start && near(r.bucket, s)) {
    if (!r.hasJob || !r.hasScope) f('DATE_FIRST_NO_SCOPE', 'block', 'condition', `First dated into ${r.bucket.toUpperCase()} and not scoped`, r.start);
    else if (!r.hasPo) f('DATE_FIRST_NO_PO', 'block', 'condition', `First dated into ${r.bucket.toUpperCase()} with no PO`, r.start);
    else f('DATE_FIRST_IN_NEAR_TERM', 'info', 'event', `First dated into ${r.bucket.toUpperCase()}`, r.start);
  }
  if (r.kind === 'deleted' && !r.jobComplete) {
    if (r.jobStarted && r.poCancelled) f('DELETE_IN_PROGRESS_PO_CANCELLED', 'block', 'condition', 'Removed from the pack while in progress, and its PO is cancelled', '');
    else if (r.jobStarted) f('DELETE_IN_PROGRESS', 'block', 'condition', 'Removed from the pack while in progress', '');
    else if (r.hasJob) f('DELETE_NOT_STARTED', 'review', 'condition', 'Removed from the pack before it started: cancel the job and PO?', '');
    else f('DELETE_UNKNOWN_STATE', 'review', 'condition', 'Removed from the pack; no job to check', '');
  }
  if ((r.kind === 'new' || r.kind === 'reopened') && (!r.hasJob || !r.hasScope)) f('NEW_NOT_SCOPED', 'review', 'event', 'New work with no scoped job', '');
  if (r.kind === 'new' && r.jobComplete) f('NEW_ALREADY_COMPLETE', 'review', 'event', 'New line for a job that is already complete', '');
  if (r.kind === 'new' && r.poCancelled) f('NEW_PO_CANCELLED', 'review', 'event', 'New line for a job whose PO is cancelled', '');
  if (r.kind === 'ambiguous') f('KEY_AMBIGUOUS', 'review', 'condition', 'Two lines in the pack have the same identity', '');
  if (r.kind !== 'deleted' && r.phase && r.start) {
    for (const [a, b] of PHASE_PAIRS) {
      if (r.phase !== b) continue;
      const before = all.filter((x) => x.workOrder === r.workOrder && x.phase === a && x.start && x.kind !== 'deleted').map((x) => x.start!).sort()[0];
      if (before && r.start < before) f('PHASE_PAIR_REVERSED', 'review', 'condition', `${PHASE_LABEL[b]} starts before ${PHASE_LABEL[a]} on the same works order`, `${before}>${r.start}`);
    }
    const order = SEQUENCE.indexOf(r.phase);
    if (order >= 0) {
      const later = all.find((x) => x.workOrder === r.workOrder && x.phase && SEQUENCE.indexOf(x.phase) > order && x.start && x.start < r.start! && x.kind !== 'deleted' && !PHASE_PAIRS.some(([a, b]) => a === r.phase && b === x.phase));
      if (later) f('WORKS_ORDER_OUT_OF_SEQUENCE', 'review', 'condition', `${PHASE_LABEL[later.phase!]} is planned before ${PHASE_LABEL[r.phase]}`, `${r.phase}>${later.phase}`);
    }
  }
  if (r.scopeMismatch) f('SCOPE_MISMATCH', 'review', 'condition', `The line is ${r.scopeMismatch.picked} work but the job is ${r.scopeMismatch.job}`, `${r.scopeMismatch.picked}>${r.scopeMismatch.job}`);
  if (r.feedPriority && r.jobPriority && r.feedPriority !== r.jobPriority && r.kind !== 'deleted') f('PRIORITY_MISMATCH', 'info', 'condition', `Pack priority ${r.feedPriority}, job priority ${r.jobPriority}`, `${r.feedPriority}>${r.jobPriority}`);
  return out;
}

// ============================================================================ readiness (SA/SNA)

export type Gap = 'NO_JOB' | 'JOB_UNCONFIRMED' | 'NO_SCOPE' | 'NO_PO';
export const GAP_LABEL: Record<Gap, string> = { NO_JOB: 'No job', JOB_UNCONFIRMED: 'Job match not confirmed', NO_SCOPE: 'No scope for this discipline', NO_PO: 'No PO' };

/** What is missing before a line can run: shown to the planner; her SA/SNA decision is her own. */
export function gaps(r: { hasJob: boolean; matchConfirmed: boolean; hasScope: boolean; hasPo: boolean }): Gap[] {
  const out: Gap[] = [];
  if (!r.hasJob) return ['NO_JOB'];
  if (!r.matchConfirmed) out.push('JOB_UNCONFIRMED');
  if (!r.hasScope) out.push('NO_SCOPE');
  if (!r.hasPo) out.push('NO_PO');
  return out;
}

// ============================================================================ the board: crew capacity

const isWeekday = (d: string) => dow(d) >= 1 && dow(d) <= 5;
export function workingDays(start: string, end: string | null) {
  const out: string[] = [];
  const last = end ?? start;
  for (let d = start; d <= last && out.length < 400; d = addDays(d, 1)) if (isWeekday(d)) out.push(d);
  return out.length ? out : [start];
}

export interface CardLoad {
  id: string;
  crewId: string | null;
  start: string | null;
  end: string | null;
  plannedHours: number;
  usedHours: number;
}

/** Each job's hours (the larger of planned and used) spread evenly over its working days. */
export function spread(c: CardLoad): Map<string, number> {
  const out = new Map<string, number>();
  if (!c.start) return out;
  const days = workingDays(c.start, c.end);
  const per = Math.max(c.plannedHours, c.usedHours) / days.length;
  for (const d of days) out.set(d, per);
  return out;
}

/** Would this card push its crew over the day limit? Returns the first overloaded day and the days the work needs. */
export function crewOverload(card: CardLoad, others: CardLoad[], dayLimit: number): { day: string; load: number; daysNeeded: number } | null {
  if (!card.crewId || !card.start) return null;
  const load = new Map<string, number>();
  for (const o of others.filter((x) => x.crewId === card.crewId && x.id !== card.id)) for (const [d, h] of spread(o)) load.set(d, (load.get(d) ?? 0) + h);
  for (const [d, h] of spread(card)) {
    const total = (load.get(d) ?? 0) + h;
    if (total > dayLimit + 1e-9) return { day: d, load: Math.round(total * 10) / 10, daysNeeded: Math.ceil(Math.max(card.plannedHours, card.usedHours) / dayLimit) };
  }
  return null;
}

/** Default length of a first placement: hours over a crew day, up to 30 working days. */
export const defaultSpanDays = (hours: number, crewDay: number) => Math.min(Math.max(Math.ceil(hours / crewDay), 1), 30);

/** End date for a span of working days from a start. */
export function endAfterWorkingDays(start: string, days: number) {
  let d = start;
  let n = isWeekday(d) ? 1 : 0;
  while (n < days) {
    d = addDays(d, 1);
    if (isWeekday(d)) n++;
  }
  return d;
}
