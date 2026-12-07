import { createHash } from 'node:crypto';
import { BadRequestException, Body, Controller, Delete, Get, Header, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type PmJob, type Tx } from '@constructos/db';
import { DatabaseService } from '../../database/database.module';
import { CurrentUser, Permission, RequiresModule } from '../../auth/decorators';
import { ZodBodyPipe } from '../../common/zod-body.pipe';
import type { Principal } from '../../auth/auth.types';
import { ledgerError } from '../../ledger/ledger.service';
import { JobsService } from './jobs.service';
import { resolveTransition, type JobStatus } from './lifecycle';
import { doubleCounted, gateWorkedHours, pairGate, parseGateCsv, parseHoursCsv, reconcile } from './labour';
import { applyRateCeiling, defaultSplit } from './scope-calc';

const LB = schema.pmLabourBlocks;
const LS = schema.pmLabourSlots;
const LD = schema.pmLabourDays;
const LA = schema.pmLabourActuals;
const PE = schema.pmPeople;
const GE = schema.pmGateEvents;
const GU = schema.pmGateUploads;
const HI = schema.pmHoursImports;
const EQ = schema.pmEquipment;
const UN = schema.pmUnits;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const hrs = z.number().min(0).max(24);
const Row = z.object({
  slotId: z.string().uuid(),
  date: isoDate,
  seat: z.number().int().min(1).max(500),
  personId: z.string().uuid().nullable(),
  nt: hrs.optional(),
  ot: hrs.optional(),
  dt: hrs.optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  finishTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  diaryNo: z.string().trim().max(50).optional(),
  isCover: z.boolean().optional(),
});
const fix2 = (n: number) => n.toFixed(2);

/** Execution: labour actuals against the labour estimate, gate times, time-and-attendance, equipment. */
@Controller('pm')
@RequiresModule('mod_commercial')
export class ExecutionController {
  constructor(
    private readonly db: DatabaseService,
    private readonly jobs: JobsService,
  ) {}

  // ================================================================ labour actuals

  /** The capture grid: each slot's seats per day, who sat in them, billed hours, and the gate and import clocks beside them. */
  @Get('jobs/:id/labour-actuals')
  @Permission('actuals.view')
  grid(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => this.gridFor(tx, p, await this.jobs.job(tx, p, id), from, to));
  }

  /** Save typed rows. Typed hours are kept (only the rate moves to what the day allows) and are never overwritten by gate or import. */
  @Put('jobs/:id/labour-actuals')
  @Permission('actuals.edit')
  async save(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ rows: z.array(Row).min(1).max(2000) }))) body: { rows: z.infer<typeof Row>[] }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.jobs.job(tx, p, id);
        const slots = await this.slotsOf(tx, job.id);
        const settings = await this.jobs.settings(tx);
        const holidays = new Set((await tx.select({ d: schema.pmPublicHolidays.day }).from(schema.pmPublicHolidays)).map((h) => h.d));
        let hoursChanged = false;
        for (const r of body.rows) {
          const slot = slots.find((s) => s.id === r.slotId);
          if (!slot) throw new BadRequestException('That labour slot is not on this job');
          const typed = (r.nt ?? 0) + (r.ot ?? 0) + (r.dt ?? 0);
          if (typed > 24) throw new BadRequestException(`${r.date}: more than 24 hours in a day`);
          const split = applyRateCeiling(r.date, { nt: String(r.nt ?? 0), ot: String(r.ot ?? 0), dt: String(r.dt ?? 0) }, holidays, settings);
          const [before] = await tx.select().from(LA).where(and(eq(LA.slotId, r.slotId), eq(LA.workDate, r.date), eq(LA.seat, r.seat)));
          const values = {
            personId: r.personId,
            ...(r.nt !== undefined || r.ot !== undefined || r.dt !== undefined ? { ...split, source: 'manual' as const, overridden: true } : {}),
            ...(r.startTime !== undefined ? { startTime: r.startTime } : {}),
            ...(r.finishTime !== undefined ? { finishTime: r.finishTime } : {}),
            ...(r.diaryNo !== undefined ? { diaryNo: r.diaryNo } : {}),
            ...(r.isCover !== undefined ? { isCover: r.isCover } : {}),
            updatedBy: p.userId,
          };
          if (before) {
            if (!r.personId && typed === 0 && r.nt !== undefined) {
              await tx.delete(LA).where(eq(LA.id, before.id));
              hoursChanged ||= Number(before.total ?? 0) > 0;
              continue;
            }
            await tx.update(LA).set(values).where(eq(LA.id, before.id));
            hoursChanged ||= 'nt' in values && (before.nt !== split.nt || before.ot !== split.ot || before.dt !== split.dt);
          } else if (r.personId || typed > 0) {
            await tx.insert(LA).values({ tenantId: p.tenantId, slotId: r.slotId, workDate: r.date, seat: r.seat, ...values });
            hoursChanged ||= typed > 0;
          }
        }
        // People booked on two slots the same day are flagged by the grid; hours arriving moves the job to actuals approval.
        if (hoursChanged) await this.actualsArrived(tx, p, job);
        await this.jobs.audit(tx, p, 'pm_actuals.saved', job.id, { job: this.jobs.ref(job), rows: body.rows.length, hoursChanged });
        return this.gridFor(tx, p, await this.jobs.job(tx, p, id));
      });
    } catch (err) {
      ledgerError(err, 'That person is already in another seat on this slot that day');
    }
  }

  /** Fill billed hours from gate times or the time-and-attendance import for assigned seats. Typed rows are left alone unless forced. */
  @Post('jobs/:id/labour-actuals/populate')
  @Permission('actuals.edit')
  async populate(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ source: z.enum(['gate', 'import']), force: z.boolean().optional(), from: isoDate.optional(), to: isoDate.optional() }))) body: { source: 'gate' | 'import'; force?: boolean; from?: string; to?: string }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.jobs.job(tx, p, id);
      const settings = await this.jobs.settings(tx);
      const holidays = new Set((await tx.select({ d: schema.pmPublicHolidays.day }).from(schema.pmPublicHolidays)).map((h) => h.d));
      const slots = await this.slotsOf(tx, job.id);
      if (!slots.length) throw new BadRequestException('This job has no labour slots');
      const rows = await tx.select({ a: LA, badge: PE.badgeNo }).from(LA).leftJoin(PE, eq(PE.id, LA.personId)).where(and(inArray(LA.slotId, slots.map((s) => s.id)), body.from ? gte(LA.workDate, body.from) : undefined, body.to ? lte(LA.workDate, body.to) : undefined));
      const out = { filled: 0, skippedTyped: 0, missing: [] as string[], noKey: 0, publicHoliday: [] as string[] };
      if (body.source === 'gate') {
        const badges = [...new Set(rows.map((r) => r.badge).filter((b): b is string => Boolean(b)))];
        const dates = rows.map((r) => r.a.workDate).sort();
        const events = badges.length ? await tx.select().from(GE).where(and(inArray(GE.badge, badges), gte(GE.transitDate, dates[0]!), lte(GE.transitDate, addDay(dates[dates.length - 1]!)))) : [];
        const paired = pairGate(events.map((e) => ({ badge: e.badge, date: e.transitDate, time: e.transitTime, direction: e.direction })));
        for (const { a, badge } of rows) {
          if (!a.personId) continue;
          if (!badge) {
            out.noKey++;
            continue;
          }
          if (a.overridden && !body.force) {
            out.skippedTyped++;
            continue;
          }
          const g = paired.get(`${badge}|${a.workDate}`);
          if (!g) {
            out.missing.push(a.workDate);
            continue;
          }
          const split = defaultSplit(a.workDate, gateWorkedHours(g.hours, settings.gate), holidays, settings);
          await tx.update(LA).set({ ...split, source: 'gate', overridden: false, gateHours: fix2(g.hours), startTime: g.firstIn.slice(0, 5), finishTime: g.lastOut?.slice(0, 5) ?? null }).where(eq(LA.id, a.id));
          out.filled++;
        }
      } else {
        const people = rows.map((r) => r.a.personId).filter((x): x is string => Boolean(x));
        const imports = people.length ? await tx.select().from(HI).where(inArray(HI.personId, people)) : [];
        for (const { a } of rows) {
          if (!a.personId) continue;
          if (a.overridden && !body.force) {
            out.skippedTyped++;
            continue;
          }
          const h = imports.find((x) => x.personId === a.personId && x.workDate === a.workDate);
          if (!h) {
            out.missing.push(a.workDate);
            continue;
          }
          // The import's approved split is billed as it is; public holiday hours are left for hand entry.
          if (Number(h.publicHoliday) > 0) out.publicHoliday.push(a.workDate);
          await tx.update(LA).set({ nt: h.nt, ot: h.ot, dt: h.dt, source: 'import', overridden: false, importNt: h.nt, importOt: h.ot, importDt: h.dt, importTotal: h.total, clockIn: h.clockIn || null, clockOut: h.clockOut || null }).where(eq(LA.id, a.id));
          out.filled++;
        }
      }
      if (out.filled) await this.actualsArrived(tx, p, job);
      await this.jobs.audit(tx, p, 'pm_actuals.populated', job.id, { job: this.jobs.ref(job), source: body.source, ...out, missing: out.missing.length });
      return { ...out, missing: [...new Set(out.missing)].sort() };
    });
  }

  /** Estimate against actual per slot and day, plus anyone booked twice on a day. */
  @Get('jobs/:id/labour-reconciliation')
  @Permission('actuals.view')
  recon(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.jobs.job(tx, p, id);
      const slots = await this.slotsOf(tx, job.id);
      const ids = slots.map((s) => s.id);
      const [days, actuals] = ids.length ? await Promise.all([tx.select().from(LD).where(inArray(LD.slotId, ids)), tx.select().from(LA).where(inArray(LA.slotId, ids))]) : [[], []];
      const rows = reconcile(
        slots.map((s) => ({ id: s.id, qty: s.qty, days: days.filter((d) => d.slotId === s.id).map((d) => ({ date: d.workDate, hours: Number(d.hours) })) })),
        actuals.map((a) => ({ slotId: a.slotId, personId: a.personId, workDate: a.workDate, total: Number(a.total ?? 0) })),
      );
      const doubles = doubleCounted(actuals.map((a) => ({ slotId: a.slotId, personId: a.personId, workDate: a.workDate, total: Number(a.total ?? 0) })));
      const totals = rows.reduce((t, r) => ({ estimated: t.estimated + r.estimated, actual: t.actual + r.actual }), { estimated: 0, actual: 0 });
      return { slots: slots.map((s) => ({ id: s.id, trade: s.trade, shift: s.shift, qty: s.qty })), rows, doubles, totals: { estimated: Math.round(totals.estimated * 100) / 100, actual: Math.round(totals.actual * 100) / 100 } };
    });
  }

  /** The timesheet as CSV: one line per person per day. */
  @Get('jobs/:id/timesheet.csv')
  @Permission('actuals.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  timesheet(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.jobs.job(tx, p, id);
      const slots = await this.slotsOf(tx, job.id);
      const rows = slots.length ? await tx.select({ a: LA, first: PE.firstName, last: PE.lastName, emp: PE.employeeNo }).from(LA).leftJoin(PE, eq(PE.id, LA.personId)).where(inArray(LA.slotId, slots.map((s) => s.id))).orderBy(asc(LA.workDate), asc(LA.seat)) : [];
      const q = (s: string | number | null | undefined) => `"${String(s ?? '').replace(/"/g, '""')}"`;
      const lines = [['Job', 'Date', 'Trade', 'Shift', 'Employee no', 'Name', 'Start', 'Finish', 'NT', 'OT', 'DT', 'Total', 'Source', 'Diary no'].map(q).join(',')];
      for (const r of rows) {
        const s = slots.find((x) => x.id === r.a.slotId)!;
        lines.push([this.jobs.ref(job), r.a.workDate, s.trade, s.shift, r.emp, r.first ? `${r.first} ${r.last}` : '', r.a.startTime, r.a.finishTime, r.a.nt, r.a.ot, r.a.dt, r.a.total, r.a.source, r.a.diaryNo].map(q).join(','));
      }
      return `﻿${lines.join('\r\n')}\r\n`;
    });
  }

  // ================================================================ gate times

  @Get('execution/gate-uploads')
  @Permission('actuals.view')
  gateUploads(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) => tx.select().from(GU).orderBy(desc(GU.createdAt)).limit(50));
  }

  /** Upload a gate access export. Check first (dryRun), then commit: duplicates are skipped, people matched by badge. */
  @Post('execution/gate-uploads')
  @Permission('actuals.import')
  gateUpload(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ filename: z.string().trim().min(1).max(200), csv: z.string().min(1).max(20_000_000), dryRun: z.boolean().optional() }))) body: { filename: string; csv: string; dryRun?: boolean }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const settings = await this.jobs.settings(tx);
      const { events, errors } = parseGateCsv(body.csv, settings.gate);
      if (!events.length) throw new BadRequestException({ message: 'No gate events could be read', errors: errors.slice(0, 50) });
      const hash = createHash('sha256').update(body.csv).digest('hex');
      const [again] = await tx.select({ at: GU.createdAt }).from(GU).where(eq(GU.fileHash, hash)).limit(1);
      const badges = [...new Set(events.map((e) => e.badge))];
      const people = await tx.select({ id: PE.id, badge: PE.badgeNo }).from(PE).where(and(inArray(PE.badgeNo, badges), eq(PE.isActive, true)));
      const match = (b: string) => {
        const m = people.filter((x) => x.badge === b);
        return m.length === 1 ? { personId: m[0]!.id, matchStatus: 'matched' as const } : { personId: null, matchStatus: m.length ? ('ambiguous' as const) : ('no_person' as const) };
      };
      const key = (e: { badge: string; date: string; time: string; direction: string }) => `${e.badge}|${e.date}|${e.time}|${e.direction}`;
      const existing = new Set(
        (await tx.select({ badge: GE.badge, date: GE.transitDate, time: GE.transitTime, direction: GE.direction }).from(GE).where(inArray(GE.badge, badges))).map((e) => key({ ...e, time: e.time.length === 5 ? `${e.time}:00` : e.time })),
      );
      const fresh = new Map<string, (typeof events)[number]>();
      for (const e of events) if (!existing.has(key(e))) fresh.set(key(e), e);
      const preview = {
        rows: events.length,
        new: fresh.size,
        duplicate: events.length - fresh.size,
        noPerson: [...fresh.values()].filter((e) => match(e.badge).matchStatus === 'no_person').length,
        ambiguous: [...fresh.values()].filter((e) => match(e.badge).matchStatus === 'ambiguous').length,
        errors,
        warning: again ? `This file was already uploaded on ${again.at.toISOString().slice(0, 10)}` : null,
      };
      if (body.dryRun) return { ...preview, applied: false };
      const [u] = await tx.insert(GU).values({ tenantId: p.tenantId, filename: body.filename, fileHash: hash, rowsTotal: events.length, rowsCreated: fresh.size, rowsDuplicate: preview.duplicate, rowsNoPerson: preview.noPerson, rowsError: errors.length, warnings: errors.slice(0, 100), createdBy: p.userId }).returning();
      const list = [...fresh.values()];
      for (let i = 0; i < list.length; i += 500) {
        await tx.insert(GE).values(list.slice(i, i + 500).map((e) => ({ tenantId: p.tenantId, uploadId: u!.id, badge: e.badge, firstName: e.firstName, lastName: e.lastName, transitDate: e.date, transitTime: e.time, direction: e.direction, terminal: e.terminal, ...match(e.badge) }))).onConflictDoNothing();
      }
      await this.jobs.audit(tx, p, 'pm_gate.uploaded', u!.id, { filename: body.filename, created: fresh.size, duplicate: preview.duplicate });
      return { ...preview, applied: true, uploadId: u!.id };
    });
  }

  /** Match unmatched gate events again, after adding people or badges. */
  @Post('execution/gate-events/relink')
  @Permission('actuals.import')
  relink(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const r = await tx.execute<{ n: number }>(sql`
        with m as (select g.id, (select array_agg(p.id) from pm_people p where p.badge_no = g.badge and p.is_active) as ids from pm_gate_events g where g.match_status <> 'matched')
        update pm_gate_events g set person_id = m.ids[1], match_status = 'matched' from m where g.id = m.id and cardinality(m.ids) = 1 returning g.id`);
      return { relinked: [...r].length };
    });
  }

  // ================================================================ time and attendance

  /** Upload a time-and-attendance export. Rows find their person by the configured key (ID, badge or employee number). */
  @Post('execution/hours-imports')
  @Permission('actuals.import')
  hoursImport(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ csv: z.string().min(1).max(20_000_000), dryRun: z.boolean().optional() }))) body: { csv: string; dryRun?: boolean }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const settings = await this.jobs.settings(tx);
      const { rows, errors } = parseHoursCsv(body.csv, settings.hoursImport);
      if (!rows.length) throw new BadRequestException({ message: 'No rows could be read', errors: errors.slice(0, 50) });
      const keyCol = { nationalId: PE.nationalId, badgeNo: PE.badgeNo, employeeNo: PE.employeeNo }[settings.hoursImport.personKey];
      const people = await tx.select({ id: PE.id, key: keyCol }).from(PE).where(inArray(keyCol, [...new Set(rows.map((r) => r.person))]));
      const byKey = new Map<string, string[]>();
      for (const x of people) if (x.key) byKey.set(x.key, [...(byKey.get(x.key) ?? []), x.id]);
      const unknown = new Set<string>();
      const ambiguous = new Set<string>();
      const good = rows.filter((r) => {
        const ids = byKey.get(r.person) ?? [];
        if (ids.length === 0) unknown.add(r.person);
        if (ids.length > 1) ambiguous.add(r.person);
        return ids.length === 1;
      });
      const preview = { rows: rows.length, matched: good.length, unknownPeople: [...unknown].slice(0, 50), ambiguousPeople: [...ambiguous].slice(0, 50), errors };
      if (body.dryRun) return { ...preview, applied: false };
      for (const r of good) {
        const personId = byKey.get(r.person)![0]!;
        const v = { nt: fix2(r.nt), ot: fix2(r.ot), dt: fix2(r.dt), publicHoliday: fix2(r.publicHoliday), total: fix2(r.total), clockIn: r.clockIn, clockOut: r.clockOut, absence: r.absence, importedBy: p.userId, importedAt: new Date() };
        await tx.insert(HI).values({ tenantId: p.tenantId, personId, workDate: r.date, ...v }).onConflictDoUpdate({ target: [HI.tenantId, HI.personId, HI.workDate], set: v });
      }
      // Refresh the cross-check columns on rows already captured (never the billed split).
      await tx.execute(sql`update pm_labour_actuals a set import_nt = h.nt, import_ot = h.ot, import_dt = h.dt, import_total = h.total, clock_in = nullif(h.clock_in, ''), clock_out = nullif(h.clock_out, '') from pm_hours_imports h where h.person_id = a.person_id and h.work_date = a.work_date`);
      await this.jobs.audit(tx, p, 'pm_hours.imported', p.tenantId, { rows: rows.length, matched: good.length });
      return { ...preview, applied: true };
    });
  }

  // ================================================================ equipment

  @Get('execution/equipment')
  @Permission('workforce.view')
  equipment(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) => tx.select().from(EQ).orderBy(asc(EQ.code)));
  }

  @Post('execution/equipment')
  @Permission('equipment.manage')
  async addEquipment(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(120), kind: z.enum(['scaffolding', 'vehicle', 'tool', 'machinery', 'safety', 'other']).optional(), status: z.enum(['available', 'in_use', 'maintenance', 'retired']).optional(), siteId: z.string().uuid().nullable().optional(), notes: z.string().max(1000).optional() }))) body: { code: string; name: string; kind?: 'other'; status?: 'available'; siteId?: string | null; notes?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => (await tx.insert(EQ).values({ ...body, tenantId: p.tenantId }).returning())[0]);
    } catch (err) {
      ledgerError(err, 'That equipment code is already used');
    }
  }

  @Patch('execution/equipment/:id')
  @Permission('equipment.manage')
  async updateEquipment(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ name: z.string().trim().min(1).max(120).optional(), kind: z.enum(['scaffolding', 'vehicle', 'tool', 'machinery', 'safety', 'other']).optional(), status: z.enum(['available', 'in_use', 'maintenance', 'retired']).optional(), siteId: z.string().uuid().nullable().optional(), notes: z.string().max(1000).optional() }))) body: Record<string, unknown>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [e] = await tx.update(EQ).set(body).where(eq(EQ.id, id)).returning();
      if (!e) throw new NotFoundException('Equipment not found');
      return e;
    });
  }

  @Delete('execution/equipment/:id')
  @Permission('equipment.manage')
  removeEquipment(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await tx.delete(EQ).where(eq(EQ.id, id));
      return { removed: true };
    });
  }

  // ================================================================ helpers

  private async slotsOf(tx: Tx, jobId: string) {
    return tx.select({ id: LS.id, trade: LS.trade, shift: LS.shift, qty: LS.qty, blockId: LS.blockId, start: LB.startDate, end: LB.endDate }).from(LS).innerJoin(LB, eq(LB.id, LS.blockId)).where(eq(LB.jobId, jobId)).orderBy(asc(LB.idx), asc(LS.trade));
  }

  /** Hours arriving means the actuals are in: the job moves to actuals approval (when that is a legal step). */
  private async actualsArrived(tx: Tx, p: Principal, job: PmJob) {
    const status = job.status as JobStatus;
    if (resolveTransition(status, 'handover_received', {}, false).ok) await this.jobs.apply(tx, p, job, 'handover_received', { system: true, reason: 'Labour actuals captured' });
  }

  private async gridFor(tx: Tx, p: Principal, job: PmJob, from?: string, to?: string) {
    const slots = await this.slotsOf(tx, job.id);
    const ids = slots.map((s) => s.id);
    const [days, actuals] = ids.length
      ? await Promise.all([
          tx.select().from(LD).where(and(inArray(LD.slotId, ids), from ? gte(LD.workDate, from) : undefined, to ? lte(LD.workDate, to) : undefined)),
          tx.select({ a: LA, first: PE.firstName, last: PE.lastName, badge: PE.badgeNo }).from(LA).leftJoin(PE, eq(PE.id, LA.personId)).where(and(inArray(LA.slotId, ids), from ? gte(LA.workDate, from) : undefined, to ? lte(LA.workDate, to) : undefined)),
        ])
      : [[], []];
    // Gate clocks for the people on the grid, for the cross-check beside billed hours.
    const badges = [...new Set(actuals.map((a) => a.badge).filter((b): b is string => Boolean(b)))];
    const dates = actuals.map((a) => a.a.workDate).sort();
    const events = badges.length && dates.length ? await tx.select().from(GE).where(and(inArray(GE.badge, badges), gte(GE.transitDate, dates[0]!), lte(GE.transitDate, addDay(dates[dates.length - 1]!)))) : [];
    const gate = pairGate(events.map((e) => ({ badge: e.badge, date: e.transitDate, time: e.transitTime, direction: e.direction })));
    const settings = await this.jobs.settings(tx);
    const [u] = job.unitId ? await tx.select({ siteId: UN.siteId }).from(UN).where(eq(UN.id, job.unitId)) : [];
    const people = u ? await tx.select({ id: PE.id, firstName: PE.firstName, lastName: PE.lastName, trade: PE.trade, badgeNo: PE.badgeNo }).from(PE).where(and(eq(PE.siteId, u.siteId), eq(PE.isActive, true))).orderBy(asc(PE.lastName)) : [];
    const doubles = doubleCounted(actuals.map((a) => ({ slotId: a.a.slotId, personId: a.a.personId, workDate: a.a.workDate, total: Number(a.a.total ?? 0) })));
    return {
      job: { id: job.id, ref: this.jobs.ref(job), status: job.status },
      slots: slots.map((s) => ({
        ...s,
        days: days.filter((d) => d.slotId === s.id).map((d) => ({ date: d.workDate, plannedHours: d.hours })),
        actuals: actuals
          .filter((a) => a.a.slotId === s.id)
          .map((a) => {
            const g = a.badge ? gate.get(`${a.badge}|${a.a.workDate}`) : undefined;
            return { ...a.a, personName: a.first ? `${a.first} ${a.last}` : null, gate: g ? { in: g.firstIn.slice(0, 5), out: g.lastOut?.slice(0, 5) ?? null, hours: g.hours, worked: gateWorkedHours(g.hours, settings.gate) } : null, doubleCounted: doubles.some((d) => d.personId === a.a.personId && d.workDate === a.a.workDate) };
          }),
      })),
      people,
    };
  }
}

function addDay(d: string) {
  return new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}
