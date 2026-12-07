import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { schema, type PmJob, type Tx } from '@constructos/db';
import type { Principal } from '../../auth/auth.types';
import { placeOnWindowStart, syncActivities } from './activities';
import { JobsService } from './jobs.service';
import { ROLLUP_STATUSES, resolveTransition, type JobStatus } from './lifecycle';
import {
  bucketFor,
  crewOverload,
  defaultSpanDays,
  diffPack,
  disciplineOf,
  endAfterWorkingDays,
  findingsFor,
  gaps,
  isPlannable,
  mondayOf,
  parsePack,
  phaseOf,
  propagatePos,
  t0For,
  type RuleRow,
  type WorkPhase,
} from './planning';
import { visibleSiteIds } from './scope';
import { addDays } from './scope-calc';

const J = schema.pmJobs;
const AG = schema.pmActivityGroups;
const A = schema.pmActivities;
const SA = schema.pmServiceAgreements;
const PR = schema.pmProgress;
const HI = schema.pmHindrances;
const CR = schema.pmCrews;
const CM = schema.pmCrewMembers;
const PE = schema.pmPeople;
const UP = schema.pmPackUploads;
const ROW = schema.pmPackRows;
const LN = schema.pmPackLines;
const FD = schema.pmPackFindings;
const UN = schema.pmUnits;
const PO = schema.pmClientPos;
const today = () => new Date().toISOString().slice(0, 10);
const DONE_PHASES = ['execution_complete', 'actuals_received', 'actuals_approval_pending', 'validate_actual_scope', 'invoice_in_progress', 'invoice_approval_pending', 'invoice_approved', 'jcc_created', 'ready_for_transmission', 'transmitted', 'service_entry_pending', 'service_entry_complete', 'service_entry_approved', 'paid', 'closed'];
const STARTED = ['partially_in_execution', 'execution_in_progress', 'partially_complete'];

export interface CardPatch {
  version: string;
  start?: string | null;
  end?: string | null;
  crewId?: string | null;
  planStatus?: '' | 'planned' | 'active' | 'hold' | 'done' | 'cancelled';
  plannedHours?: string | null;
  permitRequired?: boolean;
  planNote?: string;
}

@Injectable()
export class PlanningService {
  constructor(private readonly jobs: JobsService) {}

  // ==================================================================== SA/SNA and progress

  /** Agree (SA) or not agree (SNA) a phase of a job; the job's status follows. */
  async agree(tx: Tx, p: Principal, groupId: string, status: 'sa' | 'sna', note: string, source: 'reported' | 'pack' = 'reported') {
    const [g] = await tx.select().from(AG).where(eq(AG.id, groupId));
    if (!g) throw new NotFoundException('Phase not found');
    let job = await this.jobs.job(tx, p, g.jobId);
    if (!ROLLUP_STATUSES.includes(job.status as JobStatus)) {
      const r = resolveTransition(job.status as JobStatus, 'start_service_agreement', {}, true);
      if (!r.ok) throw new BadRequestException(`SA/SNA is decided once the job has a PO: it is ${this.jobs.statusLabel(job.status).toLowerCase()}`);
      job = await this.jobs.apply(tx, p, job, 'start_service_agreement', { system: true, reason: `${status.toUpperCase()} on ${g.phase}` });
    }
    await tx.insert(SA).values({ tenantId: p.tenantId, groupId, status, note, source, createdBy: p.userId });
    await this.jobs.audit(tx, p, 'pm_plan.agreement', job.id, { job: this.jobs.ref(job), phase: g.phase, status, source });
    return this.jobs.applyRollup(tx, p, job);
  }

  /** Record progress on a card: percent complete and hours spent since the last update. */
  async progress(tx: Tx, p: Principal, activityId: string, b: { percent: number; hours?: string; note?: string; onDate?: string }) {
    const [a] = await tx.select().from(A).where(eq(A.id, activityId));
    if (!a) throw new NotFoundException('Activity not found');
    const job = await this.jobs.job(tx, p, a.jobId);
    const onDate = b.onDate ?? today();
    if (onDate > today()) throw new BadRequestException('Progress cannot be recorded for a future date');
    const [last] = await tx.select().from(PR).where(eq(PR.activityId, activityId)).orderBy(desc(PR.onDate), desc(PR.createdAt)).limit(1);
    if (last && last.onDate > onDate) throw new BadRequestException(`Progress is already recorded as of ${last.onDate}`);
    if (last && b.percent < last.percent && !b.note?.trim()) throw new BadRequestException(`Progress is going down from ${last.percent}%: add a note saying why`);
    await tx.insert(PR).values({ tenantId: p.tenantId, activityId, percent: b.percent, hours: b.hours ?? '0', note: b.note ?? '', onDate, createdBy: p.userId });
    await this.jobs.audit(tx, p, 'pm_plan.progress', job.id, { job: this.jobs.ref(job), activity: a.label, percent: b.percent, hours: b.hours ?? '0' });
    // Recording progress on a phase that was never agreed starts the execution band if the job has a PO.
    let j = job;
    if (!ROLLUP_STATUSES.includes(j.status as JobStatus) && resolveTransition(j.status as JobStatus, 'start_service_agreement', {}, false).ok && ['po_received', 'po_updated'].includes(j.status)) {
      j = await this.jobs.apply(tx, p, j, 'start_service_agreement', { system: true, reason: 'Progress recorded' });
    }
    return this.jobs.applyRollup(tx, p, j);
  }

  // ==================================================================== the PPM board

  async board(tx: Tx, p: Principal, q: { weekStart: string; weeks: number; siteId?: string }) {
    const from = mondayOf(q.weekStart);
    const to = addDays(from, q.weeks * 7 - 1);
    const ids = await visibleSiteIds(tx, p);
    const siteFilter = q.siteId ? [q.siteId] : ids;
    if (siteFilter && !siteFilter.length) return { from, to, cards: [], unplanned: [], crews: [], dayLimit: 8 };
    const settings = await this.jobs.settings(tx);
    const inWeek = or(and(lte(A.plannedStart, to), gte(sql`coalesce(${A.plannedEnd}, ${A.plannedStart})`, from)));
    const base = and(eq(A.isActive, true), siteFilter ? inArray(UN.siteId, siteFilter) : undefined);
    const select = {
      a: A,
      phase: AG.phase,
      windowStart: AG.windowStart,
      windowEnd: AG.windowEnd,
      groupId: AG.id,
      jobNo: J.jobNo,
      number: J.number,
      workOrder: J.workOrder,
      operation: J.operation,
      priority: J.priority,
      jobStatus: J.status,
      scopeType: J.scopeType,
      unitNumber: UN.number,
      siteId: UN.siteId,
      location: J.functionalLocation,
    };
    const [placed, unplanned] = await Promise.all([
      tx.select(select).from(A).innerJoin(AG, eq(AG.id, A.groupId)).innerJoin(J, eq(J.id, A.jobId)).leftJoin(UN, eq(UN.id, J.unitId)).where(and(base, inWeek)).limit(1500),
      tx
        .select(select)
        .from(A)
        .innerJoin(AG, eq(AG.id, A.groupId))
        .innerJoin(J, eq(J.id, A.jobId))
        .leftJoin(UN, eq(UN.id, J.unitId))
        .where(and(base, isNull(A.plannedStart), sql`${A.planStatus} <> 'cancelled'`, or(isNull(AG.windowStart), and(lte(AG.windowStart, to), gte(sql`coalesce(${AG.windowEnd}, ${AG.windowStart})`, from)))))
        .orderBy(asc(J.priority))
        .limit(200),
    ]);
    const all = [...placed, ...unplanned];
    const actIds = all.map((x) => x.a.id);
    const groupIds = [...new Set(all.map((x) => x.groupId))];
    const [progress, agreements, crews, members] = await Promise.all([
      actIds.length ? tx.execute<{ activity_id: string; percent: number; spent: string }>(sql`select activity_id, (array_agg(percent order by on_date desc, created_at desc, id desc))[1] as percent, sum(hours)::text as spent from pm_progress where activity_id in (${sql.join(actIds.map((i) => sql`${i}::uuid`), sql`, `)}) group by activity_id`) : Promise.resolve([]),
      groupIds.length ? tx.execute<{ group_id: string; status: string }>(sql`select distinct on (group_id) group_id, status from pm_service_agreements where group_id in (${sql.join(groupIds.map((i) => sql`${i}::uuid`), sql`, `)}) order by group_id, on_date desc, created_at desc, id desc`) : Promise.resolve([]),
      tx.select({ c: CR, leadFirst: PE.firstName, leadLast: PE.lastName }).from(CR).leftJoin(PE, eq(PE.id, CR.leadPersonId)).where(and(eq(CR.isActive, true), siteFilter ? inArray(CR.siteId, siteFilter) : undefined)).orderBy(asc(CR.name)),
      tx.select({ crewId: CM.crewId, n: sql<number>`count(*)::int` }).from(CM).groupBy(CM.crewId),
    ]);
    const prog = new Map([...progress].map((r) => [r.activity_id, r]));
    const agr = new Map([...agreements].map((r) => [r.group_id, r.status]));
    const card = (x: (typeof all)[number]) => {
      const pr = prog.get(x.a.id);
      const percent = Number(pr?.percent ?? 0);
      const state = percent >= 100 ? 'complete' : percent > 0 ? 'in_execution' : agr.get(x.groupId) === 'sa' ? 'agreed' : 'not_agreed';
      return {
        ...x.a,
        phase: x.phase,
        ref: this.jobs.ref({ jobNo: x.jobNo, number: x.number }),
        workOrder: x.workOrder,
        operation: x.operation,
        priority: x.priority,
        jobStatus: x.jobStatus,
        scopeType: x.scopeType,
        unitNumber: x.unitNumber,
        location: x.location,
        windowStart: x.windowStart,
        windowEnd: x.windowEnd,
        percent,
        spentHours: Number(pr?.spent ?? 0),
        state,
        status: x.a.planStatus || (percent >= 100 ? 'done' : x.a.plannedStart && x.a.plannedStart <= today() ? 'active' : 'planned'),
        version: x.a.updatedAt.toISOString(),
      };
    };
    const cards = placed.map(card);
    const crewLoads = crews.map(({ c, leadFirst, leadLast }) => {
      const load: Record<string, number> = {};
      for (const k of cards.filter((x) => x.crewId === c.id && x.plannedStart)) {
        for (const [d, h] of this.spreadCard(k)) if (d >= from && d <= to) load[d] = Math.round(((load[d] ?? 0) + h) * 10) / 10;
      }
      return { ...c, leadName: leadFirst ? `${leadFirst} ${leadLast}` : null, members: members.find((m) => m.crewId === c.id)?.n ?? 0, load };
    });
    return { from, to, cards, unplanned: unplanned.map(card), crews: crewLoads, dayLimit: settings.planning.crewDayHours };
  }

  private spreadCard(k: { id: string; crewId: string | null; plannedStart: string | null; plannedEnd: string | null; plannedHours: string | null; budgetHours: string; spentHours: number }) {
    const out = new Map<string, number>();
    if (!k.plannedStart) return out;
    const days: string[] = [];
    for (let d = k.plannedStart; d <= (k.plannedEnd ?? k.plannedStart) && days.length < 400; d = addDays(d, 1)) {
      const w = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (w >= 1 && w <= 5) days.push(d);
    }
    if (!days.length) days.push(k.plannedStart);
    const hours = Math.max(Number(k.plannedHours ?? k.budgetHours), k.spentHours);
    for (const d of days) out.set(d, hours / days.length);
    return out;
  }

  /** Change a card. Refused if someone else changed it first, or if it would overload a crew day. */
  async updateCard(tx: Tx, p: Principal, id: string, b: CardPatch) {
    const [a] = await tx.select().from(A).where(eq(A.id, id)).for('update');
    if (!a) throw new NotFoundException('Card not found');
    await this.jobs.job(tx, p, a.jobId);
    if (a.updatedAt.toISOString() !== b.version) throw new ConflictException({ message: 'Someone changed this card a moment ago: reload and try again', code: 'stale' });
    const settings = await this.jobs.settings(tx);
    const [g] = await tx.select().from(AG).where(eq(AG.id, a.groupId));
    let start = b.start !== undefined ? b.start : a.plannedStart;
    let end = b.end !== undefined ? b.end : a.plannedEnd;
    const hours = Number(b.plannedHours !== undefined ? (b.plannedHours ?? a.budgetHours) : (a.plannedHours ?? a.budgetHours));
    // A first placement gets a sensible length; a move keeps the span.
    if (b.start && b.end === undefined) {
      if (a.plannedStart && a.plannedEnd) end = addDays(b.start, Math.round((Date.parse(a.plannedEnd) - Date.parse(a.plannedStart)) / 86_400_000));
      else if (!a.plannedStart) end = endAfterWorkingDays(b.start, defaultSpanDays(hours, settings.planning.crewDayHours));
    }
    if (start === null) end = null;
    if (start && end && end < start) throw new BadRequestException('The end is before the start');
    const crewId = b.crewId !== undefined ? b.crewId : a.crewId;
    if (crewId && (b.crewId !== undefined || b.start !== undefined || b.end !== undefined || b.plannedHours !== undefined)) {
      const members = await tx.select({ n: sql<number>`count(*)::int` }).from(CM).where(eq(CM.crewId, crewId));
      if (!members[0]?.n) throw new BadRequestException('That crew has nobody in it');
      const spentRows = await tx.execute<{ activity_id: string; spent: string }>(sql`select activity_id, sum(hours)::text as spent from pm_progress p join pm_activities a on a.id = p.activity_id where a.crew_id = ${crewId} group by activity_id`);
      const spent = new Map([...spentRows].map((r) => [r.activity_id, Number(r.spent)]));
      const others = await tx.select({ id: A.id, crewId: A.crewId, start: A.plannedStart, end: A.plannedEnd, ph: A.plannedHours, bh: A.budgetHours }).from(A).where(and(eq(A.crewId, crewId), eq(A.isActive, true), sql`${A.planStatus} not in ('done', 'cancelled')`));
      start = start ?? null;
      const over = crewOverload(
        { id, crewId, start, end, plannedHours: hours, usedHours: spent.get(id) ?? 0 },
        others.map((o) => ({ id: o.id, crewId: o.crewId, start: o.start, end: o.end, plannedHours: Number(o.ph ?? o.bh), usedHours: spent.get(o.id) ?? 0 })),
        settings.planning.crewDayHours,
      );
      if (over) throw new BadRequestException({ message: `That would give the crew ${over.load} h on ${over.day} (limit ${settings.planning.crewDayHours} h); the job needs about ${over.daysNeeded} day${over.daysNeeded === 1 ? '' : 's'}`, code: 'crew_over' });
    }
    const outside = Boolean(start && g && ((g.windowStart && start < g.windowStart) || (g.windowEnd && (end ?? start) > g.windowEnd)));
    const [updated] = await tx
      .update(A)
      .set({
        plannedStart: start,
        plannedEnd: end,
        crewId,
        outsideWindow: outside,
        ...(b.planStatus !== undefined ? { planStatus: b.planStatus } : {}),
        ...(b.plannedHours !== undefined ? { plannedHours: b.plannedHours } : {}),
        ...(b.permitRequired !== undefined ? { permitRequired: b.permitRequired } : {}),
        ...(b.planNote !== undefined ? { planNote: b.planNote } : {}),
      })
      .where(eq(A.id, id))
      .returning();
    await this.jobs.audit(tx, p, 'pm_plan.card', a.jobId, { activity: a.label, changes: Object.keys(b).filter((k) => k !== 'version') });
    return updated!;
  }

  // ==================================================================== work packs

  async analyse(tx: Tx, p: Principal, siteId: string, filename: string, csv: string, packDate: string) {
    const settings = await this.jobs.settings(tx);
    const ps = settings.planning;
    const hash = createHash('sha256').update(csv).digest('hex');
    const [newer] = await tx.select({ packDate: UP.packDate }).from(UP).where(and(eq(UP.siteId, siteId), sql`${UP.packDate} > ${packDate}`)).limit(1);
    if (newer) throw new BadRequestException(`A newer pack (${newer.packDate}) is already loaded for this site: packs go in date order`);
    const open = await tx.select({ id: UP.id }).from(UP).where(and(eq(UP.siteId, siteId), eq(UP.status, 'analysed')));
    if (open.length) throw new BadRequestException('The last pack for this site is analysed but not committed: commit or delete it first');
    const { rows: parsed, warnings } = parsePack(csv, ps);
    if (!parsed.length) throw new BadRequestException({ message: 'No rows could be read from the file', errors: warnings });
    const rows = propagatePos(parsed, ps);
    const t0 = t0For(packDate, ps.packCutoverWeekday);
    const [dupe] = await tx.select({ packDate: UP.packDate }).from(UP).where(and(eq(UP.siteId, siteId), eq(UP.fileHash, hash))).limit(1);
    if (dupe) warnings.unshift(`This file was already loaded for the pack of ${dupe.packDate}`);

    // Jobs on this site, for matching by work order + operation, then PR number.
    const jobs = await tx.select({ id: J.id, workOrder: J.workOrder, operation: J.operation, prNumber: J.prNumber, scopeType: J.scopeType, status: J.status, priority: J.priority }).from(J).innerJoin(UN, eq(UN.id, J.unitId)).where(eq(UN.siteId, siteId));
    const lines = await tx.select().from(LN).where(and(eq(LN.siteId, siteId), sql`${LN.state} <> 'retired'`));
    const lineBy = new Map(lines.map((l) => [l.diffKey, l]));
    const { kinds, deleted } = diffPack(rows, lines.filter((l) => l.state !== 'retired').map((l) => ({ diffKey: l.diffKey, state: l.state as 'open' | 'deleted', start: l.earliestStart, end: l.earliestEnd, priority: l.priority, functionalLocation: l.functionalLocation, shortText: l.shortText, status: l.status })));

    const [upload] = await tx.insert(UP).values({ tenantId: p.tenantId, siteId, filename, fileHash: hash, packDate, t0Monday: t0, rowsTotal: rows.length, rowsPlannable: rows.filter((r) => isPlannable(r, ps)).length, warnings, createdBy: p.userId }).returning();
    const staged = rows.map((r) => {
      const line = lineBy.get(r.diffKey);
      const discipline = line?.disciplinePick ?? disciplineOf(r.workCentre, ps);
      const ph = line?.phasePick ? { phase: line.phasePick as WorkPhase, status: 'resolved' as const } : phaseOf(r.shortText, discipline, ps);
      let jobId: string | null = null;
      let match: 'none' | 'linked' | 'suggested' | 'ambiguous' | 'manual' | 'no_job_ok' = 'none';
      if (line?.jobPick) [jobId, match] = [line.jobPick, 'manual'];
      else if (line?.jobPickNone) match = 'no_job_ok';
      else {
        const byWo = jobs.filter((j) => j.workOrder === r.workOrder && (!r.operation || j.operation === r.operation || !j.operation) && (!discipline || !j.scopeType || j.scopeType === discipline));
        const byPr = r.prNumber ? jobs.filter((j) => j.prNumber && j.prNumber.replace(/^0+/, '') === r.prNumber.replace(/^0+/, '')) : [];
        if (byWo.length === 1) [jobId, match] = [byWo[0]!.id, 'linked'];
        else if (byPr.length === 1) [jobId, match] = [byPr[0]!.id, 'linked'];
        else if (byWo.length > 1) match = 'ambiguous';
        else {
          const loose = jobs.filter((j) => j.workOrder === r.workOrder);
          if (loose.length === 1) [jobId, match] = [loose[0]!.id, 'suggested'];
        }
      }
      return { r, kind: kinds.get(r.diffKey)!, discipline, ph, jobId, match, bucket: bucketFor(r.start, r.end, t0, ps.windowWeeks) };
    });
    for (let i = 0; i < staged.length; i += 400) {
      await tx.insert(ROW).values(
        staged.slice(i, i + 400).map((s) => ({
          tenantId: p.tenantId, uploadId: upload!.id, diffKey: s.r.diffKey, workOrder: s.r.workOrder, operation: s.r.operation, controlKey: s.r.controlKey, workCentre: s.r.workCentre, functionalLocation: s.r.functionalLocation,
          earliestStart: s.r.start, earliestEnd: s.r.end, shortText: s.r.shortText, priority: s.r.priority, prNumber: s.r.prNumber, poNumber: s.r.poNumber, status: s.r.status, raw: s.r.raw, plannable: isPlannable(s.r, ps),
          bucket: s.bucket, diffKind: s.kind.kind, changes: s.kind.changes, jobId: s.jobId, match: s.match, discipline: s.discipline, phase: s.ph.phase, phaseStatus: s.ph.status,
        })),
      );
    }

    // Track the open set and raise findings.
    const jobInfo = await this.jobFacts(tx, [...new Set(staged.map((s) => s.jobId).concat(deleted.map((k) => lineBy.get(k)?.jobId ?? null)).filter((x): x is string => Boolean(x)))]);
    const ruleRows: (RuleRow & { lineKey: string })[] = [];
    for (const s of staged.filter((x) => x.r && isPlannable(x.r, ps))) {
      const prev = lineBy.get(s.r.diffKey);
      const f = s.jobId ? jobInfo.get(s.jobId) : null;
      ruleRows.push({
        lineKey: s.r.diffKey, diffKey: s.r.diffKey, kind: s.kind.kind, previousStart: prev?.earliestStart ?? null, start: s.r.start, bucket: s.bucket, hasJob: Boolean(s.jobId), hasScope: Boolean(f?.hasScope), hasPo: Boolean(s.r.poNumber || f?.hasPo),
        poCancelled: Boolean(f?.poCancelled), jobStarted: Boolean(f && STARTED.includes(f.status)), jobComplete: Boolean(f && DONE_PHASES.includes(f.status)), jobPriority: f?.priority ?? 0, feedPriority: /^\d$/.test(s.r.priority) ? Number(s.r.priority) : null,
        phase: s.ph.phase, workOrder: s.r.workOrder, scopeMismatch: f?.scopeType && s.discipline && f.scopeType !== s.discipline ? { picked: s.discipline, job: f.scopeType } : null,
      });
    }
    for (const k of deleted) {
      const l = lineBy.get(k)!;
      const f = l.jobId ? jobInfo.get(l.jobId) : null;
      ruleRows.push({ lineKey: k, diffKey: k, kind: 'deleted', previousStart: l.earliestStart, start: l.earliestStart, bucket: l.bucket as RuleRow['bucket'], hasJob: Boolean(l.jobId), hasScope: Boolean(f?.hasScope), hasPo: Boolean(f?.hasPo), poCancelled: Boolean(f?.poCancelled), jobStarted: Boolean(f && STARTED.includes(f.status)), jobComplete: Boolean(f && DONE_PHASES.includes(f.status)) || Boolean(l.completionValidatedAt), jobPriority: f?.priority ?? 0, feedPriority: null, phase: (l.phase as WorkPhase) ?? null, workOrder: l.workOrder, scopeMismatch: null });
    }
    for (const s of staged) {
      const prev = lineBy.get(s.r.diffKey);
      const values = { workOrder: s.r.workOrder, operation: s.r.operation, earliestStart: s.r.start, earliestEnd: s.r.end, priority: s.r.priority, functionalLocation: s.r.functionalLocation, shortText: s.r.shortText, status: s.r.status, bucket: s.bucket, jobId: s.jobId, phase: s.ph.phase, lastSeen: packDate, state: 'open' as const };
      if (prev) await tx.update(LN).set(values).where(eq(LN.id, prev.id));
      else {
        const [l] = await tx.insert(LN).values({ ...values, tenantId: p.tenantId, siteId, diffKey: s.r.diffKey, firstSeen: packDate }).returning();
        lineBy.set(s.r.diffKey, l!);
      }
    }
    if (deleted.length) await tx.update(LN).set({ state: 'deleted' }).where(and(eq(LN.siteId, siteId), inArray(LN.diffKey, deleted)));
    // Long-gone deleted work that has been confirmed complete retires.
    await tx.update(LN).set({ state: 'retired' }).where(and(eq(LN.siteId, siteId), eq(LN.state, 'deleted'), sql`${LN.completionValidatedAt} is not null`, sql`${LN.lastSeen} < ${addDays(packDate, -ps.deletedRetentionDays)}`));

    let raised = 0;
    const seen = new Set<string>();
    for (const rr of ruleRows) {
      const line = lineBy.get(rr.lineKey)!;
      for (const f of findingsFor(rr, ruleRows, ps)) {
        seen.add(f.dedup);
        const [existing] = await tx.select().from(FD).where(eq(FD.dedupKey, f.dedup));
        if (!existing) {
          await tx.insert(FD).values({ tenantId: p.tenantId, lineId: line.id, code: f.code, severity: f.severity, lifetime: f.lifetime, dedupKey: f.dedup, summary: f.summary, firstRaised: packDate, lastSeen: packDate });
          raised++;
        } else if (existing.state === 'stale' || existing.state === 'resolved') await tx.update(FD).set({ state: 'open', lastSeen: packDate }).where(eq(FD.id, existing.id));
        else if (existing.state === 'open') await tx.update(FD).set({ lastSeen: packDate }).where(eq(FD.id, existing.id));
      }
    }
    // Events not raised again go stale; conditions resolve when their line was checked and they no longer hold.
    const checked = new Set(ruleRows.map((r) => lineBy.get(r.lineKey)!.id));
    const openFindings = await tx.select().from(FD).innerJoin(LN, eq(LN.id, FD.lineId)).where(and(eq(LN.siteId, siteId), eq(FD.state, 'open')));
    for (const { pm_pack_findings: f } of openFindings) {
      if (seen.has(f.dedupKey)) continue;
      if (f.lifetime === 'event') await tx.update(FD).set({ state: 'stale' }).where(eq(FD.id, f.id));
      else if (checked.has(f.lineId)) await tx.update(FD).set({ state: 'resolved' }).where(eq(FD.id, f.id));
    }
    await this.jobs.audit(tx, p, 'pm_pack.analysed', upload!.id, { siteId, packDate, rows: rows.length, findings: raised, deleted: deleted.length });
    return { upload: upload!, summary: this.counts(staged.map((s) => s.kind.kind), deleted.length), findings: raised, warnings };
  }

  private counts(kinds: string[], deleted: number) {
    const c: Record<string, number> = { new: 0, changed: 0, unchanged: 0, reopened: 0, ambiguous: 0, deleted };
    for (const k of kinds) c[k] = (c[k] ?? 0) + 1;
    return c;
  }

  private async jobFacts(tx: Tx, ids: string[]) {
    const out = new Map<string, { status: string; priority: number; scopeType: string | null; hasScope: boolean; hasPo: boolean; poCancelled: boolean }>();
    if (!ids.length) return out;
    const rows = await tx.execute<{ id: string; status: string; priority: number; scope_type: string | null; has_scope: boolean; has_po: boolean; po_cancelled: boolean }>(sql`
      select j.id, j.status, j.priority, j.scope_type,
        (exists (select 1 from pm_scaffolds s where s.job_id = j.id and s.is_active) or exists (select 1 from pm_insulation_headers h where h.job_id = j.id) or exists (select 1 from pm_coating_headers h where h.job_id = j.id) or exists (select 1 from pm_labour_blocks b where b.job_id = j.id)) as has_scope,
        exists (select 1 from pm_client_pos po where po.job_id = j.id and po.po_type <> 'cancelled' and po.total > 0) as has_po,
        (exists (select 1 from pm_client_pos po where po.job_id = j.id) and not exists (select 1 from pm_client_pos po where po.job_id = j.id and po.po_type <> 'cancelled' and po.total > 0)) as po_cancelled
      from pm_jobs j where j.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    for (const r of rows) out.set(r.id, { status: r.status, priority: r.priority, scopeType: r.scope_type, hasScope: r.has_scope, hasPo: r.has_po, poCancelled: r.po_cancelled });
    return out;
  }

  /** Make an analysed pack the baseline: write the client's date windows onto the jobs' phases. */
  async commit(tx: Tx, p: Principal, uploadId: string) {
    const [u] = await tx.select().from(UP).where(eq(UP.id, uploadId)).for('update');
    if (!u) throw new NotFoundException('Pack not found');
    if (u.status === 'committed') throw new BadRequestException('This pack is already committed');
    const lines = await tx.select().from(LN).where(and(eq(LN.siteId, u.siteId), eq(LN.state, 'open'), sql`${LN.jobId} is not null and ${LN.phase} is not null`));
    const windows = new Map<string, { start: string | null; end: string | null }>();
    for (const l of lines) {
      const k = `${l.jobId}|${l.phase}`;
      const w = windows.get(k) ?? { start: null, end: null };
      if (l.earliestStart && (!w.start || l.earliestStart < w.start)) w.start = l.earliestStart;
      const e = l.earliestEnd ?? l.earliestStart;
      if (e && (!w.end || e > w.end)) w.end = e;
      windows.set(k, w);
    }
    const changed: string[] = [];
    let missing = 0;
    for (const [k, w] of windows) {
      const [jobId, phase] = k.split('|') as [string, WorkPhase];
      const [g] = await tx.select().from(AG).where(and(eq(AG.jobId, jobId), eq(AG.phase, phase)));
      if (!g) {
        missing++;
        continue;
      }
      if (g.windowStart !== w.start || g.windowEnd !== w.end) {
        await tx.update(AG).set({ windowStart: w.start, windowEnd: w.end, windowPackDate: u.packDate }).where(eq(AG.id, g.id));
        changed.push(g.id);
      }
    }
    const placed = await placeOnWindowStart(tx, changed);
    await tx.update(UP).set({ status: 'committed', committedAt: new Date() }).where(eq(UP.id, uploadId));
    await this.jobs.audit(tx, p, 'pm_pack.committed', uploadId, { windows: changed.length, placed, phasesWithoutActivities: missing });
    return { windows: changed.length, placed, phasesWithoutActivities: missing };
  }

  /** Rows of a pack with what they need, and the planner's SA/SNA per line. */
  async review(tx: Tx, p: Principal, uploadId: string, q: { kind?: string; bucket?: string; missing?: string; decision?: string }) {
    const [u] = await tx.select().from(UP).where(eq(UP.id, uploadId));
    if (!u) throw new NotFoundException('Pack not found');
    const ids = await visibleSiteIds(tx, p);
    if (ids && !ids.includes(u.siteId)) throw new NotFoundException('Pack not found');
    const rows = await tx.select({ r: ROW, line: LN }).from(ROW).leftJoin(LN, and(eq(LN.siteId, u.siteId), eq(LN.diffKey, ROW.diffKey))).where(and(eq(ROW.uploadId, uploadId), q.kind ? eq(ROW.diffKind, q.kind as 'new') : undefined, q.bucket ? eq(ROW.bucket, q.bucket) : undefined)).orderBy(asc(ROW.workOrder), asc(ROW.operation)).limit(3000);
    const deleted = !q.kind || q.kind === 'deleted' ? await tx.select().from(LN).where(and(eq(LN.siteId, u.siteId), eq(LN.state, 'deleted'))) : [];
    const lineIds = [...rows.map((x) => x.line?.id), ...deleted.map((d) => d.id)].filter((x): x is string => Boolean(x));
    const findings = lineIds.length ? await tx.select().from(FD).where(and(inArray(FD.lineId, lineIds), eq(FD.state, 'open'))) : [];
    const facts = await this.jobFacts(tx, [...new Set([...rows.map((x) => x.r.jobId), ...deleted.map((d) => d.jobId)].filter((x): x is string => Boolean(x)))]);
    const jobRefs = new Map((await (lineIds.length ? tx.select({ id: J.id, jobNo: J.jobNo, number: J.number }).from(J).where(inArray(J.id, [...facts.keys()].length ? [...facts.keys()] : ['00000000-0000-0000-0000-000000000000'])) : Promise.resolve([]))).map((j) => [j.id, this.jobs.ref(j)]));
    const out = [
      ...(q.kind === 'deleted' ? [] : rows.map(({ r, line }) => ({ kind: r.diffKind as string, row: r, line }))),
      ...deleted.map((d) => ({ kind: 'deleted', row: null, line: d })),
    ].map(({ kind, row, line }) => {
      const jobId = row?.jobId ?? line?.jobId ?? null;
      const f = jobId ? facts.get(jobId) : null;
      const g = gaps({ hasJob: Boolean(jobId), matchConfirmed: ['linked', 'manual'].includes(row?.match ?? (line?.jobPick ? 'manual' : 'linked')), hasScope: Boolean(f?.hasScope), hasPo: Boolean(row?.poNumber || line?.poPick || f?.hasPo) });
      return {
        kind,
        lineId: line?.id ?? null,
        diffKey: row?.diffKey ?? line!.diffKey,
        workOrder: row?.workOrder ?? line!.workOrder,
        operation: row?.operation ?? line!.operation,
        shortText: row?.shortText ?? line!.shortText,
        workCentre: row?.workCentre ?? '',
        start: row?.earliestStart ?? line?.earliestStart ?? null,
        end: row?.earliestEnd ?? line?.earliestEnd ?? null,
        bucket: row?.bucket ?? line?.bucket ?? 'none',
        priority: row?.priority ?? line?.priority ?? '',
        poNumber: row?.poNumber || line?.poPick || '',
        prNumber: row?.prNumber ?? '',
        discipline: row?.discipline ?? line?.disciplinePick ?? null,
        phase: row?.phase ?? line?.phase ?? null,
        phaseStatus: row?.phaseStatus ?? 'resolved',
        changes: row?.changes ?? [],
        job: jobId ? { id: jobId, ref: jobRefs.get(jobId) ?? '', status: f?.status ?? '' } : null,
        match: row?.match ?? (line?.jobPick ? 'manual' : 'none'),
        gaps: g,
        decision: line?.decision ?? 'undecided',
        verdict: line?.decision === 'sa' ? 'SA' : 'SNA',
        planHours: line?.planHours ?? null,
        findings: findings.filter((x) => x.lineId === line?.id).map((x) => ({ code: x.code, severity: x.severity, summary: x.summary })),
        completionValidatedAt: line?.completionValidatedAt ?? null,
      };
    });
    // Tab counts are for the whole pack, whichever tab is open.
    const kinds = await tx.select({ kind: ROW.diffKind, n: sql<number>`count(*)::int` }).from(ROW).where(eq(ROW.uploadId, uploadId)).groupBy(ROW.diffKind);
    const [del] = await tx.select({ n: sql<number>`count(*)::int` }).from(LN).where(and(eq(LN.siteId, u.siteId), eq(LN.state, 'deleted')));
    const counts: Record<string, number> = { new: 0, changed: 0, unchanged: 0, reopened: 0, ambiguous: 0, deleted: del?.n ?? 0 };
    for (const k of kinds) counts[k.kind] = k.n;
    counts.new = (counts.new ?? 0) + (counts.reopened ?? 0);
    return {
      upload: u,
      rows: out.filter((r) => (!q.missing || r.gaps.includes(q.missing as never)) && (!q.decision || r.decision === q.decision)),
      counts,
    };
  }

  /** The planner's answers on a line: job, discipline, phase, PO, hours, and SA/SNA (which also agrees the job's phase). */
  async answer(tx: Tx, p: Principal, lineId: string, b: { jobId?: string | null; noJob?: boolean; discipline?: 'scaffolding' | 'insulation' | 'coatings' | null; phase?: WorkPhase | null; poNumber?: string; planHours?: string | null; decision?: 'sa' | 'sna' | 'undecided' }) {
    const [l] = await tx.select().from(LN).where(eq(LN.id, lineId));
    if (!l) throw new NotFoundException('Line not found');
    const ids = await visibleSiteIds(tx, p);
    if (ids && !ids.includes(l.siteId)) throw new NotFoundException('Line not found');
    const set: Partial<typeof LN.$inferInsert> = {};
    if (b.jobId !== undefined) {
      if (b.jobId) await this.jobs.job(tx, p, b.jobId);
      Object.assign(set, { jobPick: b.jobId, jobId: b.jobId, jobPickNone: false });
    }
    if (b.noJob) Object.assign(set, { jobPick: null, jobId: null, jobPickNone: true });
    if (b.discipline !== undefined) set.disciplinePick = b.discipline;
    if (b.phase !== undefined) Object.assign(set, { phasePick: b.phase, phase: b.phase });
    if (b.poNumber !== undefined) set.poPick = b.poNumber;
    if (b.planHours !== undefined) set.planHours = b.planHours;
    const line = { ...l, ...set };
    if (b.decision && b.decision !== 'undecided') {
      if (!line.jobId || !line.phase) throw new BadRequestException('Give the line a job and a phase first');
      Object.assign(set, { decision: b.decision, decidedBy: p.userId, decidedAt: new Date() });
    } else if (b.decision === 'undecided') Object.assign(set, { decision: 'undecided', decidedBy: p.userId, decidedAt: new Date() });
    if (Object.keys(set).length) await tx.update(LN).set(set).where(eq(LN.id, lineId));
    // The line's decision is the job phase's agreement: one truth, shown on the board.
    if (b.decision === 'sa' || b.decision === 'sna') {
      const job = await this.jobs.job(tx, p, line.jobId!);
      await syncActivities(tx, p.tenantId, job, await this.jobs.settings(tx));
      const [g] = await tx.select().from(AG).where(and(eq(AG.jobId, job.id), eq(AG.phase, line.phase as WorkPhase)));
      if (g) await this.agree(tx, p, g.id, b.decision, `Work pack line ${l.workOrder}/${l.operation}`, 'pack');
    }
    await this.jobs.audit(tx, p, 'pm_pack.answered', lineId, { diffKey: l.diffKey, changes: Object.keys(b) });
    const [after] = await tx.select().from(LN).where(eq(LN.id, lineId));
    return after;
  }

  async confirmComplete(tx: Tx, p: Principal, lineId: string, note: string) {
    const [l] = await tx.update(LN).set({ completionValidatedAt: new Date(), completionValidatedBy: p.userId, completionNote: note }).where(and(eq(LN.id, lineId), eq(LN.state, 'deleted'))).returning();
    if (!l) throw new BadRequestException('Only work removed from the pack can be confirmed complete');
    await tx.update(FD).set({ state: 'resolved' }).where(and(eq(FD.lineId, lineId), eq(FD.state, 'open')));
    await this.jobs.audit(tx, p, 'pm_pack.completion_confirmed', lineId, { diffKey: l.diffKey, note });
    return l;
  }

  // ==================================================================== reports

  /** Hours and crews per week by discipline, and the material each week needs (by the phase that uses it). */
  async report(tx: Tx, p: Principal, q: { from: string; weeks: number; siteId?: string }) {
    const settings = await this.jobs.settings(tx);
    const from = mondayOf(q.from);
    const to = addDays(from, q.weeks * 7 - 1);
    const ids = await visibleSiteIds(tx, p);
    const sites = q.siteId ? [q.siteId] : ids;
    if (sites && !sites.length) return { weeks: [], hours: [], materials: [] };
    const rows = await tx
      .select({ phase: AG.phase, start: A.plannedStart, planned: A.plannedHours, budget: A.budgetHours, type: A.scopeItemType, itemId: A.scopeItemId, scopeType: J.scopeType })
      .from(A)
      .innerJoin(AG, eq(AG.id, A.groupId))
      .innerJoin(J, eq(J.id, A.jobId))
      .leftJoin(UN, eq(UN.id, J.unitId))
      .where(and(eq(A.isActive, true), sql`${A.planStatus} <> 'cancelled'`, gte(A.plannedStart, from), lte(A.plannedStart, to), sites ? inArray(UN.siteId, sites) : undefined));
    const weeks = Array.from({ length: q.weeks }, (_, i) => addDays(from, i * 7));
    const weekOf = (d: string) => mondayOf(d);
    const hours = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const k = r.scopeType ?? 'labour';
      const w = hours.get(k) ?? {};
      w[weekOf(r.start!)] = Math.round(((w[weekOf(r.start!)] ?? 0) + Number(r.planned ?? r.budget)) * 10) / 10;
      hours.set(k, w);
    }
    const [scaffolds, ins, coats] = await Promise.all([
      tx.select({ id: schema.pmScaffolds.id, tons: schema.pmScaffolds.tons }).from(schema.pmScaffolds).where(inArray(schema.pmScaffolds.id, rows.filter((r) => r.type === 'scaffold' && r.phase === 'erect').map((r) => r.itemId!).concat(['00000000-0000-0000-0000-000000000000']))),
      tx.select({ id: schema.pmInsulationItems.id, area: schema.pmInsulationItems.areaM2, volume: schema.pmInsulationItems.volumeM3 }).from(schema.pmInsulationItems).where(inArray(schema.pmInsulationItems.id, rows.filter((r) => r.type === 'insulation_item' && r.phase === 'replace').map((r) => r.itemId!).concat(['00000000-0000-0000-0000-000000000000']))),
      tx.select({ id: schema.pmCoatingItems.id, area: schema.pmCoatingItems.areaM2 }).from(schema.pmCoatingItems).where(inArray(schema.pmCoatingItems.id, rows.filter((r) => r.type === 'coating_item' && r.phase === 'paint').map((r) => r.itemId!).concat(['00000000-0000-0000-0000-000000000000']))),
    ]);
    const mat = (label: string, unit: string, list: { id: string; v: number }[], phase: string, type: string) => {
      const w: Record<string, number> = {};
      for (const r of rows.filter((x) => x.phase === phase && x.type === type)) {
        const v = list.find((x) => x.id === r.itemId)?.v ?? 0;
        w[weekOf(r.start!)] = Math.round(((w[weekOf(r.start!)] ?? 0) + v) * 1000) / 1000;
      }
      return { label, unit, weeks: w };
    };
    const personWeek = settings.planning.personDayHours * 5;
    return {
      weeks,
      hours: [...hours].map(([discipline, w]) => ({ discipline, weeks: w, people: Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Math.round((v / personWeek) * 10) / 10])) })),
      materials: [
        mat('Scaffold (erect week)', 't', scaffolds.map((s) => ({ id: s.id, v: Number(s.tons) })), 'erect', 'scaffold'),
        mat('Insulation (replace week)', 'm²', ins.map((s) => ({ id: s.id, v: Number(s.area) })), 'replace', 'insulation_item'),
        mat('Insulation volume (replace week)', 'm³', ins.map((s) => ({ id: s.id, v: Number(s.volume) })), 'replace', 'insulation_item'),
        mat('Coatings (paint week)', 'm²', coats.map((s) => ({ id: s.id, v: Number(s.area) })), 'paint', 'coating_item'),
      ],
    };
  }

  /** Make sure a job has its activities (the board's "generate" button). */
  async ensureActivities(tx: Tx, p: Principal, job: PmJob) {
    return syncActivities(tx, p.tenantId, job, await this.jobs.settings(tx));
  }

  poOf = (tx: Tx, jobId: string) => tx.select().from(PO).where(eq(PO.jobId, jobId));
}
