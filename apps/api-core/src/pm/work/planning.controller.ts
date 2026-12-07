import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type Tx } from '@constructos/db';
import { DatabaseService } from '../../database/database.module';
import { CurrentUser, Permission, RequiresModule } from '../../auth/decorators';
import { ZodBodyPipe } from '../../common/zod-body.pipe';
import type { Principal } from '../../auth/auth.types';
import { ledgerError } from '../../ledger/ledger.service';
import { JobsService } from './jobs.service';
import { PlanningService } from './planning.service';
import { PHASES } from './planning';
import { assertSiteVisible, visibleSiteIds } from './scope';
import { splitCsvLine } from './rules';
import { saIdProblem } from './workforce';

const AG = schema.pmActivityGroups;
const A = schema.pmActivities;
const SA = schema.pmServiceAgreements;
const PR = schema.pmProgress;
const HI = schema.pmHindrances;
const UP = schema.pmPackUploads;
const PE = schema.pmPeople;
const CR = schema.pmCrews;
const CM = schema.pmCrewMembers;
const U = schema.users;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const hours = z.string().regex(/^\d{1,5}(\.\d{1,2})?$/, 'hours as a decimal string');
const Card = z.object({
  version: z.string().min(10),
  start: isoDate.nullable().optional(),
  end: isoDate.nullable().optional(),
  crewId: z.string().uuid().nullable().optional(),
  planStatus: z.enum(['', 'planned', 'active', 'hold', 'done', 'cancelled']).optional(),
  plannedHours: hours.nullable().optional(),
  permitRequired: z.boolean().optional(),
  planNote: z.string().trim().max(200).optional(),
});
const PersonBody = z.object({
  siteId: z.string().uuid(),
  employeeNo: z.string().trim().max(50).optional(),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  nationalId: z.string().trim().max(30).nullable().optional(),
  badgeNo: z.string().trim().max(30).nullable().optional(),
  trade: z.string().trim().max(80).optional(),
  isActive: z.boolean().optional(),
});
const CrewBody = z.object({ siteId: z.string().uuid(), unitId: z.string().uuid().nullable().optional(), name: z.string().trim().min(1).max(100), leadPersonId: z.string().uuid().nullable().optional(), workType: z.enum(['maintenance', 'shutdown', 'project']).optional() });

/** Planning: activities and SA/SNA, progress, the PPM board, work packs, reports, people and crews. */
@Controller('pm')
@RequiresModule('mod_commercial')
export class PlanningController {
  constructor(
    private readonly db: DatabaseService,
    private readonly jobs: JobsService,
    private readonly planning: PlanningService,
  ) {}

  // ================================================================ activities, SA/SNA, progress

  /** A job's phases and cards, with each phase's agreement and each card's progress. */
  @Get('jobs/:id/activities')
  @Permission('jobs.view')
  activities(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await this.jobs.job(tx, p, id);
      return this.activityView(tx, id);
    });
  }

  @Post('jobs/:id/activities/sync')
  @Permission('planning.edit')
  sync(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.jobs.job(tx, p, id);
      const r = await this.planning.ensureActivities(tx, p, job);
      return { ...r, ...(await this.activityView(tx, id)) };
    });
  }

  @Post('planning/groups/:id/agreement')
  @Permission('planning.edit')
  async agree(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ status: z.enum(['sa', 'sna']), note: z.string().trim().max(500).optional() }))) body: { status: 'sa' | 'sna'; note?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.planning.agree(tx, p, id, body.status, body.note ?? '');
        return { status: job.status, ...(await this.activityView(tx, job.id)) };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Post('planning/activities/:id/progress')
  @Permission('progress.record')
  async progress(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ percent: z.number().int().min(0).max(100), hours: hours.optional(), note: z.string().trim().max(500).optional(), onDate: isoDate.optional() }))) body: { percent: number; hours?: string; note?: string; onDate?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.planning.progress(tx, p, id, body);
        return { status: job.status, ...(await this.activityView(tx, job.id)) };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** A card's progress history and hindrances. */
  @Get('planning/activities/:id/history')
  @Permission('planning.view')
  history(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [a] = await tx.select().from(A).where(eq(A.id, id));
      if (!a) throw new NotFoundException('Card not found');
      await this.jobs.job(tx, p, a.jobId);
      const [progress, hindrances] = await Promise.all([
        tx.select({ p: PR, by: U.fullName }).from(PR).leftJoin(U, eq(U.id, PR.createdBy)).where(eq(PR.activityId, id)).orderBy(desc(PR.onDate), desc(PR.createdAt)),
        tx.select().from(HI).where(and(eq(HI.activityId, id), eq(HI.isActive, true))).orderBy(desc(HI.startDate)),
      ]);
      return { activity: a, progress: progress.map((x) => ({ ...x.p, by: x.by })), hindrances: hindrances.map((h) => ({ ...h, days: Math.round((Date.parse(h.endDate) - Date.parse(h.startDate)) / 86_400_000) + 1 })) };
    });
  }

  // ================================================================ the PPM board

  @Get('planning/board')
  @Permission('planning.view')
  board(@CurrentUser() p: Principal, @Query('week') week?: string, @Query('weeks') weeks?: string, @Query('siteId') siteId?: string) {
    const start = week && isoDate.safeParse(week).success ? week : new Date().toISOString().slice(0, 10);
    const n = Math.min(Math.max(Number(weeks ?? 1) || 1, 1), 6);
    return this.db.forTenant(p.tenantId, (tx) => this.planning.board(tx, p, { weekStart: start, weeks: n, siteId }));
  }

  @Patch('planning/cards/:id')
  @Permission('planning.edit')
  async card(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Card)) body: z.infer<typeof Card>) {
    try {
      return await this.db.forTenant(p.tenantId, (tx) => this.planning.updateCard(tx, p, id, body));
    } catch (err) {
      ledgerError(err);
    }
  }

  @Post('planning/cards/:id/hindrances')
  @Permission('planning.edit')
  async addHindrance(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ startDate: isoDate, endDate: isoDate, startTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(), endTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(), reason: z.string().trim().min(1).max(20), note: z.string().trim().max(300).optional() }))) body: { startDate: string; endDate: string; startTime?: string | null; endTime?: string | null; reason: string; note?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [a] = await tx.select().from(A).where(eq(A.id, id));
        if (!a) throw new NotFoundException('Card not found');
        await this.jobs.job(tx, p, a.jobId);
        const settings = await this.jobs.settings(tx);
        if (!settings.hindranceReasons.some((r) => r.code === body.reason)) throw new BadRequestException(`Reason must be one of ${settings.hindranceReasons.map((r) => r.code).join(', ')}`);
        const [h] = await tx.insert(HI).values({ ...body, tenantId: p.tenantId, activityId: id, note: body.note ?? '', createdBy: p.userId }).returning();
        await this.jobs.audit(tx, p, 'pm_plan.hindrance', a.jobId, { activity: a.label, reason: body.reason, from: body.startDate, to: body.endDate });
        return h;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('planning/hindrances/:id')
  @Permission('planning.edit')
  removeHindrance(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [h] = await tx.update(HI).set({ isActive: false }).where(eq(HI.id, id)).returning();
      if (!h) throw new NotFoundException('Hindrance not found');
      return { removed: true };
    });
  }

  // ================================================================ work packs

  @Get('planning/packs')
  @Permission('planning.view')
  packs(@CurrentUser() p: Principal, @Query('siteId') siteId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      const sites = siteId ? [siteId] : ids;
      if (sites && !sites.length) return [];
      return tx.select({ u: UP, siteName: schema.pmSites.name }).from(UP).innerJoin(schema.pmSites, eq(schema.pmSites.id, UP.siteId)).where(sites ? inArray(UP.siteId, sites) : undefined).orderBy(desc(UP.packDate), desc(UP.createdAt)).limit(100).then((r) => r.map((x) => ({ ...x.u, siteName: x.siteName })));
    });
  }

  @Post('planning/packs')
  @Permission('planning.packs')
  async upload(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ siteId: z.string().uuid(), filename: z.string().trim().min(1).max(200), csv: z.string().min(1).max(20_000_000), packDate: isoDate }))) body: { siteId: string; filename: string; csv: string; packDate: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await assertSiteVisible(tx, p, body.siteId);
        return this.planning.analyse(tx, p, body.siteId, body.filename, body.csv, body.packDate);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Get('planning/packs/:id/review')
  @Permission('planning.view')
  review(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query('kind') kind?: string, @Query('bucket') bucket?: string, @Query('missing') missing?: string, @Query('decision') decision?: string) {
    return this.db.forTenant(p.tenantId, (tx) => this.planning.review(tx, p, id, { kind, bucket, missing, decision }));
  }

  @Post('planning/packs/:id/commit')
  @Permission('planning.packs')
  async commit(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, (tx) => this.planning.commit(tx, p, id));
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch('planning/lines/:id')
  @Permission('planning.edit')
  async answer(
    @CurrentUser() p: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodBodyPipe(z.object({ jobId: z.string().uuid().nullable().optional(), noJob: z.boolean().optional(), discipline: z.enum(['scaffolding', 'insulation', 'coatings']).nullable().optional(), phase: z.enum(PHASES).nullable().optional(), poNumber: z.string().trim().max(30).optional(), planHours: hours.nullable().optional(), decision: z.enum(['sa', 'sna', 'undecided']).optional() })))
    body: Parameters<PlanningService['answer']>[3],
  ) {
    try {
      return await this.db.forTenant(p.tenantId, (tx) => this.planning.answer(tx, p, id, body));
    } catch (err) {
      ledgerError(err);
    }
  }

  /** SA or SNA on many lines at once. */
  @Post('planning/lines/decide')
  @Permission('planning.edit')
  async decideMany(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ lineIds: z.array(z.string().uuid()).min(1).max(500), decision: z.enum(['sa', 'sna', 'undecided']) }))) body: { lineIds: string[]; decision: 'sa' | 'sna' | 'undecided' }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const out = { done: 0, skipped: [] as string[] };
      for (const id of body.lineIds) {
        try {
          await tx.transaction(async (inner) => {
            await this.planning.answer(inner, p, id, { decision: body.decision });
          });
          out.done++;
        } catch (e) {
          out.skipped.push((e as Error).message);
        }
      }
      return out;
    });
  }

  @Post('planning/lines/:id/complete')
  @Permission('planning.edit')
  async complete(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ note: z.string().trim().max(500).optional() }))) body: { note?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, (tx) => this.planning.confirmComplete(tx, p, id, body.note ?? ''));
    } catch (err) {
      ledgerError(err);
    }
  }

  @Get('planning/report')
  @Permission('planning.view')
  report(@CurrentUser() p: Principal, @Query('from') from?: string, @Query('weeks') weeks?: string, @Query('siteId') siteId?: string) {
    const start = from && isoDate.safeParse(from).success ? from : new Date().toISOString().slice(0, 10);
    return this.db.forTenant(p.tenantId, (tx) => this.planning.report(tx, p, { from: start, weeks: Math.min(Math.max(Number(weeks ?? 6) || 6, 1), 12), siteId }));
  }

  // ================================================================ people and crews

  @Get('workforce/people')
  @Permission('workforce.view')
  people(@CurrentUser() p: Principal, @Query('siteId') siteId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      const sites = siteId ? [siteId] : ids;
      if (sites && !sites.length) return [];
      const rows = await tx.select({ p: PE, crewId: CM.crewId, crewRole: CM.role, crewName: CR.name }).from(PE).leftJoin(CM, eq(CM.personId, PE.id)).leftJoin(CR, eq(CR.id, CM.crewId)).where(sites ? inArray(PE.siteId, sites) : undefined).orderBy(asc(PE.lastName), asc(PE.firstName));
      return rows.map((r) => ({ ...r.p, crewId: r.crewId, crewRole: r.crewRole, crewName: r.crewName }));
    });
  }

  @Post('workforce/people')
  @Permission('workforce.manage')
  async addPerson(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(PersonBody)) body: z.infer<typeof PersonBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await assertSiteVisible(tx, p, body.siteId);
        const problem = body.nationalId ? saIdProblem(body.nationalId) : null;
        if (problem) throw new BadRequestException(problem);
        const [row] = await tx.insert(PE).values({ ...body, tenantId: p.tenantId }).returning();
        await this.jobs.audit(tx, p, 'pm_person.created', row!.id, { name: `${body.firstName} ${body.lastName}`, siteId: body.siteId });
        return row;
      });
    } catch (err) {
      ledgerError(err, 'Someone on this site already has that ID number');
    }
  }

  @Patch('workforce/people/:id')
  @Permission('workforce.manage')
  async updatePerson(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(PersonBody.omit({ siteId: true }).partial())) body: Partial<z.infer<typeof PersonBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const problem = body.nationalId ? saIdProblem(body.nationalId) : null;
        if (problem) throw new BadRequestException(problem);
        const [row] = await tx.update(PE).set(body).where(eq(PE.id, id)).returning();
        if (!row) throw new NotFoundException('Person not found');
        if (body.isActive === false) await tx.delete(CM).where(eq(CM.personId, id));
        return row;
      });
    } catch (err) {
      ledgerError(err, 'Someone on this site already has that ID number');
    }
  }

  /** Bulk people from CSV: employee no, first name, last name, ID number, badge, trade. Adds and updates by ID number (or employee no); never removes. */
  @Post('workforce/people/import')
  @Permission('workforce.manage')
  importPeople(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ siteId: z.string().uuid(), csv: z.string().min(1).max(5_000_000), dryRun: z.boolean().optional() }))) body: { siteId: string; csv: string; dryRun?: boolean }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await assertSiteVisible(tx, p, body.siteId);
      const lines = body.csv.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
      const head = splitCsvLine(lines[0] ?? '').map((h) => h.toLowerCase().replace(/[_-]/g, ' '));
      const at = (...n: string[]) => head.findIndex((h) => n.includes(h));
      const col = { emp: at('employee no', 'employee id', 'employee number'), first: at('first name', 'first names', 'name'), last: at('last name', 'surname'), id: at('id number', 'national id', 'identity number'), badge: at('badge', 'badge no', 'company number', 'gate number'), trade: at('trade', 'occupation') };
      if (col.first < 0 || col.last < 0) throw new BadRequestException('The file needs first name and last name columns');
      const existing = await tx.select().from(PE).where(eq(PE.siteId, body.siteId));
      const errors: string[] = [];
      const seen = new Set<string>();
      const ops: { id?: string; v: Omit<typeof PE.$inferInsert, 'tenantId' | 'siteId'> }[] = [];
      lines.slice(1).forEach((line, i) => {
        const c = splitCsvLine(line);
        const g = (k: keyof typeof col) => (col[k] >= 0 ? (c[col[k]] ?? '').trim().replace(/^(\d+)\.0+$/, '$1') : '');
        const v = { employeeNo: g('emp'), firstName: g('first'), lastName: g('last'), nationalId: g('id') || null, badgeNo: g('badge') || null, trade: g('trade') };
        if (!v.firstName || !v.lastName) return errors.push(`Line ${i + 2}: first and last name are required`);
        const idProblem = v.nationalId ? saIdProblem(v.nationalId) : null;
        if (idProblem) return errors.push(`Line ${i + 2}: ${idProblem}`);
        const key = v.nationalId ?? (v.employeeNo ? `emp:${v.employeeNo}` : null);
        if (key && seen.has(key)) return errors.push(`Line ${i + 2}: appears twice in the file`);
        if (key) seen.add(key);
        const match = existing.find((e) => (v.nationalId && e.nationalId === v.nationalId) || (!v.nationalId && v.employeeNo && e.employeeNo === v.employeeNo));
        ops.push({ id: match?.id, v });
      });
      const summary = { added: ops.filter((o) => !o.id).length, updated: ops.filter((o) => o.id).length, errors };
      if (errors.length || body.dryRun) return { ...summary, applied: false };
      for (const o of ops) {
        if (o.id) await tx.update(PE).set(o.v).where(eq(PE.id, o.id));
        else await tx.insert(PE).values({ ...o.v, tenantId: p.tenantId, siteId: body.siteId });
      }
      await this.jobs.audit(tx, p, 'pm_person.imported', body.siteId, { added: summary.added, updated: summary.updated });
      return { ...summary, applied: true };
    });
  }

  @Get('workforce/crews')
  @Permission('workforce.view')
  crews(@CurrentUser() p: Principal, @Query('siteId') siteId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      const sites = siteId ? [siteId] : ids;
      if (sites && !sites.length) return [];
      const crews = await tx.select({ c: CR, unitNumber: schema.pmUnits.number }).from(CR).leftJoin(schema.pmUnits, eq(schema.pmUnits.id, CR.unitId)).where(and(eq(CR.isActive, true), sites ? inArray(CR.siteId, sites) : undefined)).orderBy(asc(CR.name));
      const members = crews.length ? await tx.select({ m: CM, p: PE }).from(CM).innerJoin(PE, eq(PE.id, CM.personId)).where(inArray(CM.crewId, crews.map((c) => c.c.id))) : [];
      const jobs = crews.length ? await tx.select({ crewId: A.crewId, n: sql<number>`count(*)::int` }).from(A).where(and(inArray(A.crewId, crews.map((c) => c.c.id)), eq(A.isActive, true))).groupBy(A.crewId) : [];
      return crews.map(({ c, unitNumber }) => ({ ...c, unitNumber, members: members.filter((m) => m.m.crewId === c.id).map((m) => ({ ...m.p, role: m.m.role })), cards: jobs.find((j) => j.crewId === c.id)?.n ?? 0 }));
    });
  }

  @Post('workforce/crews')
  @Permission('workforce.manage')
  async addCrew(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(CrewBody)) body: z.infer<typeof CrewBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await assertSiteVisible(tx, p, body.siteId);
        const [c] = await tx.insert(CR).values({ ...body, tenantId: p.tenantId }).returning();
        // The lead is the crew's first member (and leaves any other crew).
        if (body.leadPersonId) await this.setMember(tx, p, c!.id, body.leadPersonId, 'lead');
        await this.jobs.audit(tx, p, 'pm_crew.created', c!.id, { name: body.name });
        return c;
      });
    } catch (err) {
      ledgerError(err, 'A crew with that name exists on this site, or that person already leads a crew');
    }
  }

  @Patch('workforce/crews/:id')
  @Permission('workforce.manage')
  async updateCrew(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(CrewBody.omit({ siteId: true }).partial())) body: Partial<z.infer<typeof CrewBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [c] = await tx.update(CR).set(body).where(eq(CR.id, id)).returning();
        if (!c) throw new NotFoundException('Crew not found');
        if (body.leadPersonId) await this.setMember(tx, p, id, body.leadPersonId, 'lead');
        return c;
      });
    } catch (err) {
      ledgerError(err, 'A crew with that name exists on this site, or that person already leads a crew');
    }
  }

  /** Remove a crew: its people become unassigned and its cards lose their crew. */
  @Delete('workforce/crews/:id')
  @Permission('workforce.manage')
  removeCrew(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [members, cards] = await Promise.all([tx.select({ n: sql<number>`count(*)::int` }).from(CM).where(eq(CM.crewId, id)), tx.update(A).set({ crewId: null }).where(eq(A.crewId, id)).returning({ id: A.id })]);
      const [c] = await tx.delete(CR).where(eq(CR.id, id)).returning();
      if (!c) throw new NotFoundException('Crew not found');
      await this.jobs.audit(tx, p, 'pm_crew.removed', id, { name: c.name, released: members[0]?.n ?? 0, cards: cards.length });
      return { removed: true, releasedPeople: members[0]?.n ?? 0, releasedCards: cards.length };
    });
  }

  /** Put a person in a crew (leaving any other), or take them out (crewId null). */
  @Put('workforce/people/:id/crew')
  @Permission('workforce.manage')
  async move(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ crewId: z.string().uuid().nullable(), role: z.string().trim().min(1).max(40).optional() }))) body: { crewId: string | null; role?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        if (!body.crewId) {
          const led = await tx.select({ id: CR.id }).from(CR).where(eq(CR.leadPersonId, id));
          if (led.length) throw new BadRequestException('This person leads a crew: give the crew another lead first');
          await tx.delete(CM).where(eq(CM.personId, id));
          return { crewId: null };
        }
        await this.setMember(tx, p, body.crewId, id, body.role ?? 'member');
        return { crewId: body.crewId };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Maintenance: bring every priced job's activities in line with its scope. */
  @Post('work/maintenance/rebuild-activities')
  @Permission('pm.setup')
  rebuild(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const jobs = await tx.select().from(schema.pmJobs).where(sql`${schema.pmJobs.status} not in ('draft', 'created', 'scoping_in_progress', 'closed')`);
      const out = { jobs: 0, created: 0, deactivated: 0 };
      for (const job of jobs) {
        const r = await this.planning.ensureActivities(tx, p, job);
        out.jobs++;
        out.created += r.created;
        out.deactivated += r.deactivated;
      }
      await this.jobs.audit(tx, p, 'pm_maintenance.activities', p.tenantId, out);
      return out;
    });
  }

  // ================================================================ helpers

  private async setMember(tx: Tx, p: Principal, crewId: string, personId: string, role: string) {
    const led = await tx.select({ id: CR.id }).from(CR).where(and(eq(CR.leadPersonId, personId), sql`${CR.id} <> ${crewId}`));
    if (led.length) throw new BadRequestException('That person leads another crew');
    await tx.delete(CM).where(eq(CM.personId, personId));
    await tx.insert(CM).values({ tenantId: p.tenantId, crewId, personId, role });
  }

  private async activityView(tx: Tx, jobId: string) {
    const groups = await tx.select().from(AG).where(eq(AG.jobId, jobId)).orderBy(asc(AG.sequence));
    const acts = await tx.select().from(A).where(eq(A.jobId, jobId)).orderBy(asc(A.label));
    const ids = acts.map((a) => a.id);
    const gids = groups.map((g) => g.id);
    const [agreements, progress] = await Promise.all([
      gids.length ? tx.select({ s: SA, by: U.fullName }).from(SA).leftJoin(U, eq(U.id, SA.createdBy)).where(inArray(SA.groupId, gids)).orderBy(desc(SA.onDate), desc(SA.createdAt), desc(SA.id)) : Promise.resolve([]),
      ids.length ? tx.execute<{ activity_id: string; percent: number; spent: string; last: string }>(sql`select activity_id, (array_agg(percent order by on_date desc, created_at desc, id desc))[1] as percent, sum(hours)::text as spent, max(on_date)::text as last from pm_progress where activity_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) group by activity_id`) : Promise.resolve([]),
    ]);
    const prog = new Map([...progress].map((r) => [r.activity_id, r]));
    return {
      groups: groups.map((g) => {
        const mine = acts.filter((a) => a.groupId === g.id && a.isActive);
        const latest = agreements.find((x) => x.s.groupId === g.id);
        const budget = mine.reduce((s, a) => s + Number(a.budgetHours), 0);
        const earned = mine.reduce((s, a) => s + Number(a.budgetHours) * (Number(prog.get(a.id)?.percent ?? 0) / 100), 0);
        return {
          ...g,
          agreement: latest ? { status: latest.s.status, onDate: latest.s.onDate, by: latest.by, source: latest.s.source, note: latest.s.note } : null,
          agreementHistory: agreements.filter((x) => x.s.groupId === g.id).map((x) => ({ status: x.s.status, onDate: x.s.onDate, by: x.by, source: x.s.source, note: x.s.note })),
          budgetHours: Math.round(budget * 10) / 10,
          // Weighted by each card's manhour budget (an unweighted mean when there are no budgets).
          percent: budget > 0 ? Math.round((earned / budget) * 100) : mine.length ? Math.round(mine.reduce((s, a) => s + Number(prog.get(a.id)?.percent ?? 0), 0) / mine.length) : 0,
          spentHours: mine.reduce((s, a) => s + Number(prog.get(a.id)?.spent ?? 0), 0),
          activities: mine.map((a) => ({ ...a, percent: Number(prog.get(a.id)?.percent ?? 0), spentHours: Number(prog.get(a.id)?.spent ?? 0), lastProgress: prog.get(a.id)?.last ?? null, version: a.updatedAt.toISOString() })),
        };
      }),
    };
  }
}
