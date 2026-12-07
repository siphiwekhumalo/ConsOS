import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type PmJob, type Tx } from '@constructos/db';
import { DatabaseService } from '../../database/database.module';
import { CurrentUser, Permission, RequiresModule } from '../../auth/decorators';
import { ZodBodyPipe } from '../../common/zod-body.pipe';
import type { Principal } from '../../auth/auth.types';
import { can } from '../../auth/permissions';
import { LedgerService, ledgerError } from '../../ledger/ledger.service';
import { JobsService } from './jobs.service';
import { ACTIONS, ALL_STATUSES, STATUSES, availableActions, phaseOf, type JobAction, type JobStatus } from './lifecycle';
import { documentRows } from './pricing';
import { visibleSiteIds } from './scope';
import { headerProblems, missingForPricing, missingForScoping } from './scope-calc';

const J = schema.pmJobs;
const UN = schema.pmUnits;
const S = schema.pmSites;
const CU = schema.customers;
const U = schema.users;
const H = schema.pmJobStatusHistory;
const PV = schema.pmPricingVersions;
const PL = schema.pmPricingLines;
const AR = schema.pmApprovalRequests;
const AS = schema.pmApprovalSteps;
const PO = schema.pmClientPos;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const money = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'an amount as a decimal string');
const code = (max: number) => z.string().trim().max(max);

const JobFields = z.object({
  number: z.string().trim().min(1).max(30).nullable().optional(),
  workOrder: code(30).optional(),
  operation: code(30).optional(),
  prNumber: code(30).optional(),
  unitId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  workType: z.enum(['maintenance', 'shutdown', 'project']).nullable().optional(),
  priority: z.number().int().min(0).max(3).optional(),
  scopeType: z.enum(['scaffolding', 'insulation', 'coatings']).nullable().optional(),
  scopeOfWork: z.string().max(4000).optional(),
  functionalLocation: code(120).optional(),
  locationDescription: z.string().max(1000).optional(),
  smop: z.boolean().optional(),
  overtime: z.boolean().optional(),
  standby: z.boolean().optional(),
  designCost: money.optional(),
});
const ActionBody = z.object({ action: z.string().min(1).max(60), reason: z.string().trim().max(500).optional(), returnClass: z.enum(['service_entry', 'deviation', 'original_card', 'scope_change_completed']).optional() });
const PoFields = z.object({
  poNumber: z.string().trim().min(1).max(30),
  prNumber: code(30).optional(),
  workOrder: code(30).optional(),
  operation: code(30).optional(),
  functionalLocation: code(120).optional(),
  scopeOfWork: z.string().max(4000).optional(),
  scopeType: z.enum(['scaffolding', 'insulation', 'coatings']).nullable().optional(),
  unitId: z.string().uuid().nullable().optional(),
  total: money.optional(),
  poVersion: z.number().int().min(1).max(999).optional(),
  poType: z.enum(['new', 'changed', 'cancelled']).optional(),
  priority: z.number().int().min(0).max(3).nullable().optional(),
  plannedStart: isoDate.nullable().optional(),
  plannedEnd: isoDate.nullable().optional(),
});
const Decide = z.object({ notes: z.string().trim().max(2000).optional(), pin: z.string().regex(/^\d{5}$/).optional(), overrideReason: z.string().trim().max(500).optional() });

/**
 * Jobs: the register and each job's header, its workflow, pricing versions,
 * approvals, and the client's purchase orders. Scope capture is in
 * ScopeController.
 */
@Controller('pm')
@RequiresModule('mod_commercial')
export class JobsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly jobs: JobsService,
    private readonly ledger: LedgerService,
  ) {}

  // ================================================================ register and dashboard

  /** Jobs on the sites this person works on. `lost=true`: jobs with no unit (triage, all-site people only). */
  @Get('jobs')
  @Permission('jobs.view')
  list(@CurrentUser() p: Principal, @Query('status') status?: string, @Query('phase') phase?: string, @Query('q') q?: string, @Query('siteId') siteId?: string, @Query('lost') lost?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const scope = await this.siteScope(tx, p, lost === 'true');
      if (scope === false) return [];
      const phases = phase?.split(',');
      const statuses = phases ? ALL_STATUSES.filter((s) => phases.includes(phaseOf(s))) : status ? status.split(',') : null;
      const term = q?.trim() ? `%${q.trim()}%` : null;
      const rows = await this.rows(tx, and(scope, statuses ? inArray(J.status, statuses) : undefined, siteId ? eq(UN.siteId, siteId) : undefined, term ? or(ilike(J.number, term), ilike(J.workOrder, term), ilike(J.functionalLocation, term), ilike(J.scopeOfWork, term), sql`exists (select 1 from pm_client_pos po where po.job_id = ${J.id} and po.po_number ilike ${term})`) : undefined), 500);
      return rows;
    });
  }

  /** The scoping dashboard: a card per status with its count and five oldest, aged against the targets. */
  @Get('jobs/dashboard')
  @Permission('jobs.view')
  dashboard(@CurrentUser() p: Principal, @Query('phase') phase?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const scope = await this.siteScope(tx, p, false);
      if (scope === false) return { cards: [], lost: 0, openApprovals: 0 };
      const settings = await this.jobs.settings(tx);
      const phases = phase?.split(',');
      const statuses = ALL_STATUSES.filter((s) => (phases ? phases.includes(phaseOf(s)) : true) && STATUSES[s].kind !== 'terminal');
      const rows = await this.rows(tx, and(scope, inArray(J.status, statuses)), 2000);
      const now = Date.now();
      const cards = statuses.map((s) => {
        const mine = rows.filter((r) => r.status === s).sort((a, b) => +new Date(a.statusChangedAt) - +new Date(b.statusChangedAt));
        const overdue = mine.filter((r) => {
          if (phaseOf(s) !== 'scoping' && phaseOf(s) !== 'estimation') return false;
          const target = settings.scopingTargetDays[String(r.priority)] ?? 6;
          return (now - +new Date(r.createdAt)) / 86_400_000 > target;
        });
        return { status: s, label: STATUSES[s].label, phase: phaseOf(s), count: mine.length, overdue: overdue.length, oldest: mine.slice(0, 5) };
      });
      const lostCount = can(p, 'pm.all_sites') ? ((await tx.select({ n: sql<number>`count(*)::int` }).from(J).where(isNull(J.unitId)))[0]?.n ?? 0) : 0;
      const [open] = await tx.select({ n: sql<number>`count(*)::int` }).from(AS).innerJoin(AR, eq(AR.id, AS.requestId)).where(and(eq(AS.approverId, p.userId), eq(AS.status, 'pending'), inArray(AR.status, ['pending', 'in_progress'])));
      return { cards: cards.filter((c) => c.count || !phase || ['scoping', 'estimation'].includes(c.phase)), lost: lostCount, openApprovals: open?.n ?? 0 };
    });
  }

  @Post('jobs')
  @Permission('jobs.edit')
  async create(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(JobFields)) body: z.infer<typeof JobFields>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await this.checkHeader(tx, p, body, null);
        const jobNo = await this.ledger.nextNo(tx, 'pm_job');
        const draft = { ...body, priority: body.priority ?? 0 };
        const status = missingForScoping({ workType: draft.workType ?? null, priority: draft.priority, smop: false, overtime: false, unitId: draft.unitId ?? null, scopeType: draft.scopeType ?? null, number: null }).length ? 'draft' : 'created';
        const [j] = await tx.insert(J).values({ ...draft, tenantId: p.tenantId, jobNo, status, statusChangedBy: p.userId, createdBy: p.userId }).returning();
        await this.jobs.audit(tx, p, 'pm_job.created', j!.id, { job: this.jobs.ref(j!), workOrder: j!.workOrder });
        return this.detail(tx, p, j!.id);
      });
    } catch (err) {
      ledgerError(err, 'Another job already has that number');
    }
  }

  @Get('jobs/:id')
  @Permission('jobs.view')
  get(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) => this.detail(tx, p, id));
  }

  @Patch('jobs/:id')
  @Permission('jobs.edit')
  async update(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(JobFields.partial())) body: Partial<z.infer<typeof JobFields>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        let job = await this.jobs.job(tx, p, id);
        await this.checkHeader(tx, p, body, job);
        const [updated] = await tx.update(J).set(body).where(eq(J.id, id)).returning();
        job = await this.jobs.refreshHeaderStatus(tx, p, updated!);
        // Pricing inputs on the header changed while an approval was open: it no longer stands.
        if (['priority', 'workType', 'smop', 'overtime', 'standby', 'designCost', 'unitId'].some((k) => k in body)) await this.jobs.revokeApprovals(tx, p, job);
        await this.jobs.audit(tx, p, 'pm_job.updated', id, { job: this.jobs.ref(job), changes: body });
        return this.detail(tx, p, id);
      });
    } catch (err) {
      ledgerError(err, 'Another job already has that number');
    }
  }

  /** Delete a job nothing depends on; otherwise say what is in the way. */
  @Delete('jobs/:id')
  @Permission('jobs.delete')
  remove(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.jobs.job(tx, p, id);
      const [pos, approvals] = await Promise.all([
        tx.select({ n: PO.poNumber }).from(PO).where(eq(PO.jobId, id)),
        tx.select({ id: AR.id }).from(AR).where(and(eq(AR.jobId, id), inArray(AR.status, ['pending', 'in_progress', 'approved']))),
      ]);
      const blockers = [
        ...(pos.length ? [`linked PO${pos.length === 1 ? '' : 's'} ${pos.map((x) => x.n).join(', ')}`] : []),
        ...(approvals.length ? ['approvals on record'] : []),
        ...(['scoping', 'estimation'].includes(phaseOf(job.status as JobStatus)) ? [] : [`it is ${STATUSES[job.status as JobStatus].label.toLowerCase()}`]),
      ];
      if (blockers.length) throw new BadRequestException(`This job cannot be deleted: ${blockers.join('; ')}`);
      await tx.delete(J).where(eq(J.id, id));
      await this.jobs.audit(tx, p, 'pm_job.deleted', id, { job: this.jobs.ref(job) });
      return { deleted: true };
    });
  }

  // ================================================================ workflow

  @Post('jobs/:id/actions')
  @Permission('jobs.workflow')
  async act(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ActionBody)) body: z.infer<typeof ActionBody>) {
    if (!(body.action in ACTIONS)) throw new BadRequestException(`Unknown action ${body.action}`);
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.jobs.job(tx, p, id);
        await this.jobs.apply(tx, p, job, body.action as JobAction, { reason: body.reason, returnClass: body.returnClass });
        return this.detail(tx, p, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** On hold is a condition with a reason, not a status: it survives every step and blocks moves. */
  @Post('jobs/:id/hold')
  @Permission('jobs.workflow')
  hold(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ onHold: z.boolean(), reason: z.string().trim().max(500).optional() }))) body: { onHold: boolean; reason?: string }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.jobs.job(tx, p, id);
      if (body.onHold && !body.reason) throw new BadRequestException('Say why the job is on hold');
      await tx.update(J).set({ onHold: body.onHold, onHoldReason: body.onHold ? body.reason! : '' }).where(eq(J.id, id));
      await this.jobs.audit(tx, p, body.onHold ? 'pm_job.held' : 'pm_job.released', id, { job: this.jobs.ref(job), reason: body.reason ?? null });
      return this.detail(tx, p, id);
    });
  }

  // ================================================================ pricing

  @Post('jobs/:id/price')
  @Permission('jobs.price')
  async price(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ reason: z.string().trim().max(500).optional() }))) body: { reason?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.jobs.job(tx, p, id);
        if (missingForPricing(job).length) throw new BadRequestException(`Before pricing the job needs: ${missingForPricing(job).join(', ')}`);
        const status = job.status as JobStatus;
        const kind = ['invoice_in_progress', 'validate_actual_scope'].includes(status) ? 'invoice' : 'estimate';
        const v = await this.jobs.price(tx, p, job, kind, body.reason ?? 'Recalculated');
        return this.pricing(tx, p, job, v.version);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** A version (default the latest): its lines, the document rows, the list of versions, and what changed from the one before. */
  @Get('jobs/:id/pricing')
  @Permission('jobs.view')
  pricingView(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Query('version') version?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => this.pricing(tx, p, await this.jobs.job(tx, p, id), version ? Number(version) : undefined));
  }

  // ================================================================ approvals

  /** Approval steps waiting on this person (as the approver or a stand-in), and their recent decisions. */
  @Get('approvals')
  @Permission('jobs.view')
  approvals(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const covering = await tx.select({ from: schema.pmApprovalDelegations.fromUserId }).from(schema.pmApprovalDelegations).where(and(eq(schema.pmApprovalDelegations.toUserId, p.userId), sql`${schema.pmApprovalDelegations.startsOn} <= current_date and ${schema.pmApprovalDelegations.endsOn} >= current_date`));
      const forWhom = [p.userId, ...covering.map((c) => c.from)];
      const rows = await tx
        .select({ s: AS, r: AR, jobNo: J.jobNo, number: J.number, workOrder: J.workOrder, approverName: U.fullName })
        .from(AS)
        .innerJoin(AR, eq(AR.id, AS.requestId))
        .innerJoin(J, eq(J.id, AR.jobId))
        .leftJoin(U, eq(U.id, AS.approverId))
        .where(and(inArray(AS.approverId, forWhom), or(eq(AS.status, 'pending'), sql`${AS.actedAt} > now() - interval '30 days'`)))
        .orderBy(desc(AR.submittedAt))
        .limit(200);
      return rows.map(({ s, r, jobNo, number, workOrder, approverName }) => ({ step: s, request: r, job: { id: r.jobId, ref: this.jobs.ref({ jobNo, number }), workOrder }, approverName, standingIn: s.approverId !== p.userId }));
    });
  }

  @Get('approvals/:id')
  @Permission('jobs.view')
  approval(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [req] = await tx.select().from(AR).where(eq(AR.id, id));
      if (!req) throw new NotFoundException('Approval not found');
      const job = await this.jobs.job(tx, p, req.jobId);
      const steps = await tx.select({ s: AS, approverName: U.fullName }).from(AS).leftJoin(U, eq(U.id, AS.approverId)).where(eq(AS.requestId, id)).orderBy(asc(AS.sequence));
      const actors = await this.names(tx, steps.map((x) => x.s.actedBy).filter((x): x is string => Boolean(x)));
      const withRights = await Promise.all(steps.map(async ({ s, approverName }) => ({ ...s, approverName, actedByName: s.actedBy ? actors.get(s.actedBy) ?? '' : null, canAct: s.status === 'pending' && ['pending', 'in_progress'].includes(req.status) ? (await this.jobs.eligibility(tx, p, s, req)) : { ok: false, why: '' } })));
      const pricing = req.pricingVersionId ? await this.pricing(tx, p, job, (await tx.select({ v: PV.version }).from(PV).where(eq(PV.id, req.pricingVersionId)))[0]?.v) : null;
      return { request: req, job: { id: job.id, ref: this.jobs.ref(job), status: job.status }, steps: withRights, pricing };
    });
  }

  @Post('approvals/steps/:id/sign')
  @Permission('jobs.view')
  async sign(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Decide)) body: z.infer<typeof Decide>) {
    try {
      return await this.db.forTenant(p.tenantId, (tx) => this.jobs.decide(tx, p, id, { decision: 'sign', ...body }));
    } catch (err) {
      ledgerError(err);
    }
  }

  @Post('approvals/steps/:id/reject')
  @Permission('jobs.view')
  async reject(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Decide)) body: z.infer<typeof Decide>) {
    try {
      return await this.db.forTenant(p.tenantId, (tx) => this.jobs.decide(tx, p, id, { decision: 'reject', ...body }));
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Ask the unit's accountable people to approve the scope (optional; never blocks the workflow). */
  @Post('jobs/:id/scope-approval')
  @Permission('jobs.workflow')
  async scopeApproval(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => this.jobs.openScopeApproval(tx, p, await this.jobs.job(tx, p, id)));
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ client purchase orders

  @Get('client-pos')
  @Permission('pos.view')
  pos(@CurrentUser() p: Principal, @Query('unmatched') unmatched?: string, @Query('q') q?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      const term = q?.trim() ? `%${q.trim()}%` : null;
      const rows = await tx
        .select({ po: PO, unitNumber: UN.number, siteId: UN.siteId, siteName: S.name, jobNo: J.jobNo, jobNumber: J.number, jobStatus: J.status })
        .from(PO)
        .leftJoin(UN, eq(UN.id, PO.unitId))
        .leftJoin(S, eq(S.id, UN.siteId))
        .leftJoin(J, eq(J.id, PO.jobId))
        .where(and(unmatched === 'true' ? isNull(PO.jobId) : undefined, ids ? or(inArray(UN.siteId, ids.length ? ids : ['00000000-0000-0000-0000-000000000000']), isNull(PO.unitId)) : undefined, term ? or(ilike(PO.poNumber, term), ilike(PO.workOrder, term), ilike(PO.prNumber, term)) : undefined))
        .orderBy(desc(PO.createdAt))
        .limit(1000);
      return rows.map((r) => ({ ...r.po, unitNumber: r.unitNumber, siteName: r.siteName, job: r.po.jobId ? { id: r.po.jobId, ref: this.jobs.ref({ jobNo: r.jobNo!, number: r.jobNumber }), status: r.jobStatus } : null }));
    });
  }

  /** Capture a PO; an unlinked PO is matched to its job automatically. */
  @Post('client-pos')
  @Permission('pos.edit')
  async addPo(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(PoFields.extend({ jobId: z.string().uuid().nullable().optional() }))) body: z.infer<typeof PoFields> & { jobId?: string | null }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const { jobId, ...fields } = body;
        const [po] = await tx.insert(PO).values({ ...fields, tenantId: p.tenantId, createdBy: p.userId }).returning();
        await this.jobs.audit(tx, p, 'pm_client_po.created', po!.id, { po: po!.poNumber, total: po!.total, type: po!.poType });
        return this.matchAndLink(tx, p, po!, jobId ?? null);
      });
    } catch (err) {
      ledgerError(err, 'That PO number is already captured');
    }
  }

  @Patch('client-pos/:id')
  @Permission('pos.edit')
  async updatePo(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(PoFields.partial())) body: Partial<z.infer<typeof PoFields>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [before] = await tx.select().from(PO).where(eq(PO.id, id));
        if (!before) throw new NotFoundException('PO not found');
        const [po] = await tx.update(PO).set(body).where(eq(PO.id, id)).returning();
        await this.jobs.audit(tx, p, 'pm_client_po.updated', id, { po: po!.poNumber, changes: body });
        if (po!.jobId) {
          const changedState = before.poType !== po!.poType || before.total !== po!.total || before.poVersion !== po!.poVersion;
          if (changedState) {
            const [job] = await tx.select().from(J).where(eq(J.id, po!.jobId));
            if (job) await this.jobs.poEvent(tx, p, job, po!);
          }
          return this.poOut(tx, po!.id, null);
        }
        return this.matchAndLink(tx, p, po!, null);
      });
    } catch (err) {
      ledgerError(err, 'That PO number is already captured');
    }
  }

  /** Link a PO to a job by hand, or unlink it (null). */
  @Post('client-pos/:id/link')
  @Permission('pos.edit')
  async link(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ jobId: z.string().uuid().nullable() }))) body: { jobId: string | null }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [po] = await tx.select().from(PO).where(eq(PO.id, id));
        if (!po) throw new NotFoundException('PO not found');
        if (body.jobId === null) {
          await tx.update(PO).set({ jobId: null }).where(eq(PO.id, id));
          await this.jobs.audit(tx, p, 'pm_client_po.unlinked', id, { po: po.poNumber });
          return this.poOut(tx, id, null);
        }
        if (po.jobId && po.jobId !== body.jobId) throw new BadRequestException('This PO is linked to another job: unlink it first');
        await this.jobs.job(tx, p, body.jobId);
        await this.jobs.linkPo(tx, p, po, body.jobId);
        return this.poOut(tx, id, 'manual');
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Try to match every unlinked PO. */
  @Post('client-pos/automatch')
  @Permission('pos.edit')
  automatch(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const open = await tx.select().from(PO).where(isNull(PO.jobId));
      const out = { matched: 0, unmatched: 0, reasons: {} as Record<string, number> };
      for (const po of open) {
        const m = await this.jobs.autoMatch(tx, po);
        if (m.jobId) {
          await this.jobs.linkPo(tx, p, po, m.jobId);
          out.matched++;
        } else {
          out.unmatched++;
          out.reasons[m.by] = (out.reasons[m.by] ?? 0) + 1;
        }
      }
      return out;
    });
  }

  @Delete('client-pos/:id')
  @Permission('pos.delete')
  removePo(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [po] = await tx.delete(PO).where(eq(PO.id, id)).returning();
      if (!po) throw new NotFoundException('PO not found');
      await this.jobs.audit(tx, p, 'pm_client_po.deleted', id, { po: po.poNumber });
      return { deleted: true };
    });
  }

  // ================================================================ public holidays

  @Get('work/holidays')
  @Permission('jobs.view')
  holidays(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) => tx.select().from(schema.pmPublicHolidays).orderBy(asc(schema.pmPublicHolidays.day)));
  }

  @Put('work/holidays')
  @Permission('pm.rates')
  setHolidays(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ days: z.array(z.object({ day: isoDate, name: z.string().trim().max(80).optional() })).max(400) }))) body: { days: { day: string; name?: string }[] }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await tx.delete(schema.pmPublicHolidays);
      const unique = [...new Map(body.days.map((d) => [d.day, d])).values()];
      if (unique.length) await tx.insert(schema.pmPublicHolidays).values(unique.map((d) => ({ tenantId: p.tenantId, day: d.day, name: d.name ?? '' })));
      await this.jobs.audit(tx, p, 'pm_holidays.set', p.tenantId, { days: unique.length });
      return tx.select().from(schema.pmPublicHolidays).orderBy(asc(schema.pmPublicHolidays.day));
    });
  }

  // ================================================================ helpers

  /** Row filter for the person's sites; false = nothing to show. */
  private async siteScope(tx: Tx, p: Principal, lost: boolean): Promise<SQL | undefined | false> {
    if (lost) return can(p, 'pm.all_sites') ? isNull(J.unitId) : false;
    const ids = await visibleSiteIds(tx, p);
    if (!ids) return undefined;
    return ids.length ? inArray(UN.siteId, ids) : false;
  }

  private async rows(tx: Tx, where: SQL | undefined, limit: number) {
    const rows = await tx
      .select({ j: J, unitNumber: UN.number, siteId: UN.siteId, siteName: S.name, customerName: CU.name, po: sql<string | null>`(select string_agg(po.po_number, ', ') from pm_client_pos po where po.job_id = ${J.id})`, total: sql<string | null>`(select v.total from pm_pricing_versions v where v.job_id = ${J.id} order by v.version desc limit 1)` })
      .from(J)
      .leftJoin(UN, eq(UN.id, J.unitId))
      .leftJoin(S, eq(S.id, UN.siteId))
      .leftJoin(CU, eq(CU.id, S.customerId))
      .where(where)
      .orderBy(desc(J.statusChangedAt))
      .limit(limit);
    return rows.map((r) => ({ ...r.j, ref: this.jobs.ref(r.j), unitNumber: r.unitNumber, siteId: r.siteId, siteName: r.siteName, customerName: r.customerName, poNumbers: r.po, latestTotal: r.total, statusLabel: STATUSES[r.j.status as JobStatus]?.label ?? r.j.status, phase: phaseOf(r.j.status as JobStatus), next: availableActions(r.j.status as JobStatus)[0]?.label ?? null }));
  }

  private async checkHeader(tx: Tx, p: Principal, body: Partial<z.infer<typeof JobFields>>, job: PmJob | null) {
    const merged = { workType: body.workType !== undefined ? body.workType : (job?.workType ?? null), priority: body.priority ?? job?.priority ?? 0, smop: body.smop ?? job?.smop ?? false, overtime: body.overtime ?? job?.overtime ?? false };
    const problems = headerProblems(merged);
    if (problems.length) throw new BadRequestException(problems.join('. '));
    if (body.unitId) {
      const [u] = await tx.select({ siteId: UN.siteId }).from(UN).where(eq(UN.id, body.unitId));
      if (!u) throw new BadRequestException('Unit not found');
      const ids = await visibleSiteIds(tx, p);
      if (ids && !ids.includes(u.siteId)) throw new BadRequestException('That unit is on a site you are not allocated to');
    }
  }

  async detail(tx: Tx, p: Principal, id: string) {
    const job = await this.jobs.job(tx, p, id);
    const [[place], history, versions, pos, approvals, hasScope] = await Promise.all([
      job.unitId ? tx.select({ unitNumber: UN.number, unitName: UN.name, complexity: UN.complexityClass, siteId: S.id, siteName: S.name, customerName: CU.name }).from(UN).innerJoin(S, eq(S.id, UN.siteId)).innerJoin(CU, eq(CU.id, S.customerId)).where(eq(UN.id, job.unitId)) : Promise.resolve([]),
      tx.select({ h: H, actorName: U.fullName }).from(H).leftJoin(U, eq(U.id, H.actorId)).where(eq(H.jobId, id)).orderBy(desc(H.at)).limit(100),
      tx.select({ id: PV.id, version: PV.version, kind: PV.kind, total: PV.total, errors: PV.errors, createdAt: PV.createdAt, scopeHash: PV.scopeHash }).from(PV).where(eq(PV.jobId, id)).orderBy(desc(PV.version)),
      tx.select().from(PO).where(eq(PO.jobId, id)),
      tx.select().from(AR).where(eq(AR.jobId, id)).orderBy(desc(AR.submittedAt)).limit(20),
      this.jobs.hasScope(tx, id),
    ]);
    const latest = versions[0] ?? null;
    const status = job.status as JobStatus;
    return {
      ...job,
      ref: this.jobs.ref(job),
      place: place ?? null,
      statusLabel: STATUSES[status]?.label ?? status,
      phase: phaseOf(status),
      actions: job.onHold ? [] : availableActions(status),
      missing: { scoping: missingForScoping(job), pricing: missingForPricing(job) },
      hasScope,
      history: history.map(({ h, actorName }) => ({ ...h, actorName, fromLabel: h.fromStatus ? STATUSES[h.fromStatus as JobStatus]?.label ?? h.fromStatus : null, toLabel: STATUSES[h.toStatus as JobStatus]?.label ?? h.toStatus })),
      versions: versions.map(({ scopeHash: _h, ...v }) => v),
      latest: latest ? { ...latest, scopeChanged: await this.jobs.scopeChangedSince(tx, job, latest.scopeHash), scopeHash: undefined } : null,
      pos,
      approvals,
    };
  }

  private async pricing(tx: Tx, _p: Principal, job: PmJob, version?: number) {
    const versions = await tx.select({ id: PV.id, version: PV.version, kind: PV.kind, total: PV.total, grossTotal: PV.grossTotal, errors: PV.errors, reason: PV.reason, createdAt: PV.createdAt, createdBy: PV.createdBy, catalogueId: PV.catalogueId }).from(PV).where(eq(PV.jobId, job.id)).orderBy(desc(PV.version));
    const v = version ? versions.find((x) => x.version === version) : versions[0];
    if (!v) return { versions: [], version: null, lines: [], rows: [], diff: [] };
    const lines = await tx.select().from(PL).where(eq(PL.versionId, v.id)).orderBy(asc(PL.lineNo));
    const prev = versions.find((x) => x.version < v.version);
    const prevLines = prev ? await tx.select().from(PL).where(eq(PL.versionId, prev.id)) : [];
    const key = (l: { rateKey: string; category: string; scopeItemId: string | null }) => `${l.rateKey}|${l.category}|${l.scopeItemId ?? ''}`;
    const before = new Map(prevLines.map((l) => [key(l), l]));
    const after = new Map(lines.map((l) => [key(l), l]));
    const diff = [...new Set([...before.keys(), ...after.keys()])]
      .map((k) => ({ key: k, description: (after.get(k) ?? before.get(k))!.description, before: before.get(k)?.total ?? null, after: after.get(k)?.total ?? null }))
      .filter((d) => d.before !== d.after);
    const names = await this.names(tx, [v.createdBy]);
    return { versions, version: { ...v, createdByName: names.get(v.createdBy) ?? '' }, lines, rows: documentRows(lines.map((l) => ({ ...l, qty: l.qty, total: l.total }))), diff, previous: prev?.version ?? null };
  }

  private async matchAndLink(tx: Tx, p: Principal, po: typeof PO.$inferSelect, jobId: string | null) {
    if (jobId) {
      await this.jobs.job(tx, p, jobId);
      await this.jobs.linkPo(tx, p, po, jobId);
      return this.poOut(tx, po.id, 'manual');
    }
    const m = await this.jobs.autoMatch(tx, po);
    if (m.jobId) await this.jobs.linkPo(tx, p, po, m.jobId);
    return this.poOut(tx, po.id, m.by);
  }

  private async poOut(tx: Tx, id: string, matchedBy: string | null) {
    const [po] = await tx.select().from(PO).where(eq(PO.id, id));
    return { ...po!, matchedBy };
  }

  private async names(tx: Tx, ids: string[]) {
    const unique = [...new Set(ids)];
    const rows = unique.length ? await tx.select({ id: U.id, fullName: U.fullName }).from(U).where(inArray(U.id, unique)) : [];
    return new Map(rows.map((r) => [r.id, r.fullName]));
  }
}
