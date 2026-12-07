import { createHash } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { appendAudit, schema, type PmJob, type Tx } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import type { Principal } from '../../auth/auth.types';
import { can } from '../../auth/permissions';
import { LedgerService } from '../../ledger/ledger.service';
import { ESTIMATING_STATUSES, INVOICING_STATUSES, PRICING_LOCKED, ROLLUP_STATUSES, headerStatus, phaseLevel, resolveTransition, rollupStatus, statusLabel, type JobAction, type JobStatus, type Level, type ReturnClass } from './lifecycle';
import { syncActivities } from './activities';
import { priceJob, type PricingInput } from './pricing';
import { actingFor, approvalTier, pinMatches, type ApprovalTier } from './rules';
import { visibleSiteIds } from './scope';
import { missingForPricing, missingForScoping } from './scope-calc';
import { effectiveSettings, type WorkSettings } from './settings';

const J = schema.pmJobs;
const UN = schema.pmUnits;
const S = schema.pmSites;
const SC = schema.pmScaffolds;
const LB = schema.pmLabourBlocks;
const LS = schema.pmLabourSlots;
const LD = schema.pmLabourDays;
const IH = schema.pmInsulationHeaders;
const II = schema.pmInsulationItems;
const CH = schema.pmCoatingHeaders;
const CI = schema.pmCoatingItems;
const PV = schema.pmPricingVersions;
const PL = schema.pmPricingLines;
const AR = schema.pmApprovalRequests;
const AS = schema.pmApprovalSteps;
const PO = schema.pmClientPos;
const CAT = schema.pmRateCatalogues;
const RI = schema.pmRateItems;
const today = () => new Date().toISOString().slice(0, 10);

/** Statuses in which scope may be changed: scoping and estimating, and the as-built steps of invoicing. */
export const SCOPE_EDITABLE: JobStatus[] = ['draft', 'created', 'scoping_in_progress', 'estimate_in_progress', 'estimate_ready', 'validate_actual_scope', 'invoice_in_progress'];
/** Before the estimate is approved (copying scope after this needs a further permission). */
export const BEFORE_APPROVAL: JobStatus[] = ['draft', 'created', 'scoping_in_progress', 'estimate_in_progress', 'financial_approval_pending'];

export interface ActionOpts {
  reason?: string | null;
  returnClass?: ReturnClass;
  /** Fired by the system (approvals, POs, rollup) rather than a person. */
  system?: boolean;
}

/**
 * The job workflow. The only code that changes a job's status: it checks the
 * transition, runs the guards, writes the status (the database logs who and
 * why), runs what happens on entering the new status, and advances through
 * pass-through statuses.
 */
@Injectable()
export class JobsService {
  constructor(private readonly ledger: LedgerService) {}

  async settings(tx: Tx): Promise<WorkSettings> {
    const [row] = await tx.select({ s: schema.pmWorkSettings.settings }).from(schema.pmWorkSettings);
    return effectiveSettings(row?.s);
  }

  /** A job this person may see (site scope); "lost" jobs without a unit only for people who see every site. */
  async job(tx: Tx, p: Principal, id: string) {
    const [row] = await tx.select({ j: J, siteId: UN.siteId }).from(J).leftJoin(UN, eq(UN.id, J.unitId)).where(eq(J.id, id));
    if (!row) throw new NotFoundException('Job not found');
    const ids = await visibleSiteIds(tx, p);
    if (ids && (!row.siteId || !ids.includes(row.siteId))) throw new ForbiddenException('That job is on a site you are not allocated to');
    return row.j;
  }

  audit(tx: Tx, p: Principal, action: string, entityId: string, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType: action.split('.')[0]!, entityId, payload });
  }

  /** In-app notifications (the bell); never for the person who caused them. */
  async notify(tx: Tx, p: Principal, userIds: (string | null | undefined)[], n: { kind: string; title: string; body?: string; link?: string }) {
    const to = [...new Set(userIds.filter((u): u is string => Boolean(u) && u !== p.userId))];
    if (to.length) await tx.insert(schema.pmNotifications).values(to.map((userId) => ({ tenantId: p.tenantId, userId, kind: n.kind, title: n.title.slice(0, 200), body: (n.body ?? '').slice(0, 1000), link: (n.link ?? '').slice(0, 300) })));
  }

  ref(j: Pick<PmJob, 'jobNo' | 'number'>) {
    return j.number ?? `JOB-${String(j.jobNo).padStart(5, '0')}`;
  }

  // ==================================================================== status

  private async writeStatus(tx: Tx, p: Principal, job: PmJob, to: JobStatus, action: string, reason: string) {
    await tx.execute(sql`select set_config('app.job_action', ${action}, true), set_config('app.job_reason', ${reason}, true)`);
    await tx.update(J).set({ status: to, statusChangedBy: p.userId }).where(eq(J.id, job.id));
    await tx.execute(sql`select set_config('app.job_action', '', true), set_config('app.job_reason', '', true)`);
    return { ...job, status: to };
  }

  /** Draft ↔ Created follows the header; nothing moves once scoping has started. */
  async refreshHeaderStatus(tx: Tx, p: Principal, job: PmJob) {
    if (job.status !== 'draft' && job.status !== 'created') return job;
    const want = headerStatus(missingForScoping(job).length === 0);
    return want === job.status ? job : this.writeStatus(tx, p, job, want, 'header', '');
  }

  /** The first scope captured starts scoping. */
  async scopeCaptured(tx: Tx, p: Principal, job: PmJob) {
    if (job.status === 'created') await this.apply(tx, p, job, 'start_scoping', { system: true });
  }

  async apply(tx: Tx, p: Principal, jobIn: PmJob, action: JobAction, opts: ActionOpts = {}): Promise<PmJob> {
    let job = jobIn;
    if (job.onHold && !opts.system) throw new BadRequestException(`This job is on hold: ${job.onHoldReason}`);
    const ctx: { needsApproval?: boolean; returnClass?: ReturnClass; reason?: string | null } = { reason: opts.reason, returnClass: opts.returnClass };
    let approval: { tier: ApprovalTier; trigger: string; detail: Record<string, unknown>; versionId: string; total: string } | null = null;

    // Guards that need the database.
    if (action === 'complete_scope') {
      const missing = missingForPricing(job);
      if (missing.length) throw new BadRequestException(`Before pricing the job needs: ${missing.join(', ')}`);
      if (!(await this.hasScope(tx, job.id))) throw new BadRequestException('Capture some scope first');
    }
    if (action === 'approve_actuals' || action === 'confirm_actuals' || action === 'mark_ready_for_invoicing') {
      if (!(await this.hasScope(tx, job.id))) throw new BadRequestException('The job has no scope to invoice');
    }
    if (action === 'submit_invoice' || action === 'create_jcc' || action === 'mark_ready_for_transmittal') {
      const v = await this.latestVersion(tx, job.id);
      if (!v) throw new BadRequestException('Price the job first');
      if (v.errors.length) throw new BadRequestException('The latest pricing has missing rates: price again once they are in the catalogue');
      if (await this.scopeChangedSince(tx, job, v.scopeHash)) throw new BadRequestException('The as-built scope has changed since the last pricing: price again first');
      if (action === 'submit_invoice') {
        approval = await this.financialCheck(tx, job, v, 'invoice');
        ctx.needsApproval = approval.tier !== 'none';
      }
      if (action === 'create_jcc') {
        const [jcc] = await tx.select({ id: schema.pmJccs.id }).from(schema.pmJccs).where(and(eq(schema.pmJccs.jobId, job.id), inArray(schema.pmJccs.status, ['issued', 'accepted'])));
        if (!jcc) throw new BadRequestException('Fill and issue the JCC first');
      }
      if (action === 'mark_ready_for_transmittal') {
        if (!job.outgoingCategory) throw new BadRequestException('Choose what the job goes out as (its outgoing category)');
        await tx.update(J).set({ transmittalAmount: v.total }).where(eq(J.id, job.id));
      }
    }
    if (action === 'complete_estimate' || action === 'submit_to_client') {
      const v = await this.latestVersion(tx, job.id);
      if (!v) throw new BadRequestException('Price the job first');
      if (v.errors.length) throw new BadRequestException(`The latest pricing has ${v.errors.length} missing rate${v.errors.length === 1 ? '' : 's'}: add them to the rate catalogue and price again`);
      if (action === 'complete_estimate') {
        approval = await this.financialCheck(tx, job, v, 'financial');
        ctx.needsApproval = approval.tier !== 'none';
      }
    }

    const r = resolveTransition(job.status as JobStatus, action, ctx, !opts.system);
    if (!r.ok) throw new BadRequestException(r.error);
    const from = job.status;
    job = await this.writeStatus(tx, p, job, r.to, action, opts.reason ?? '');
    await this.audit(tx, p, 'pm_job.status', job.id, { job: this.ref(job), from, to: r.to, action, reason: opts.reason ?? null });

    // What happens on entering the new status.
    if (r.to === 'estimate_in_progress' && (action === 'complete_scope' || action === 'retry_estimate')) {
      await this.price(tx, p, job, 'estimate', action === 'retry_estimate' ? 'Priced again' : 'Scope complete');
      await tx.update(J).set({ estimatorId: p.userId }).where(eq(J.id, job.id));
    }
    if (r.to === 'estimate_in_progress' || r.to === 'service_agreement_in_progress') await syncActivities(tx, p.tenantId, job, await this.settings(tx));
    if (ROLLUP_STATUSES.includes(r.to)) job = await this.applyRollup(tx, p, job);
    if (r.to === 'invoice_in_progress' && action === 'confirm_actuals') await this.price(tx, p, job, 'invoice', 'Actuals confirmed');
    if (r.to === 'invoice_approval_pending' && approval) await this.openRequest(tx, p, job, 'invoice', approval.tier, approval.trigger, approval.detail, approval.versionId, approval.total);
    if (r.to === 'financial_approval_pending' && approval) await this.openRequest(tx, p, job, 'financial', approval.tier, approval.trigger, approval.detail, approval.versionId, approval.total);
    if (r.to === 'po_cancellation_pending') {
      const v = await this.latestVersion(tx, job.id);
      await this.openRequest(tx, p, job, 'po_cancellation', 'both', 'po_cancellation', { reason: opts.reason ?? '' }, v?.id ?? null, v?.total ?? null);
    }
    if (r.auto) job = await this.apply(tx, p, job, r.auto, { system: true });
    return job;
  }

  /**
   * In the execution band the status follows the work: each phase's level
   * (not agreed, agreed, in execution, complete; progress beats agreement),
   * the highest level wins, "partially" when phases differ.
   */
  async applyRollup(tx: Tx, p: Principal, job: PmJob): Promise<PmJob> {
    if (!ROLLUP_STATUSES.includes(job.status as JobStatus)) return job;
    const groups = await tx.select({ id: schema.pmActivityGroups.id }).from(schema.pmActivityGroups).where(eq(schema.pmActivityGroups.jobId, job.id));
    if (!groups.length) return job;
    const ids = groups.map((g) => g.id);
    const [agreements, acts] = await Promise.all([
      tx.execute<{ group_id: string; status: string }>(sql`select distinct on (group_id) group_id, status from pm_service_agreements where group_id in ${sql`(${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`} order by group_id, on_date desc, created_at desc, id desc`),
      tx.execute<{ group_id: string; percent: number | null }>(sql`
        select a.group_id, (select p.percent from pm_progress p where p.activity_id = a.id order by p.on_date desc, p.created_at desc, p.id desc limit 1) as percent
        from pm_activities a where a.job_id = ${job.id} and a.is_active and a.plan_status <> 'cancelled'`),
    ]);
    const levels = ids
      .map((g) => {
        const percents = [...acts].filter((a) => a.group_id === g).map((a) => Number(a.percent ?? 0));
        if (!percents.length) return null;
        return phaseLevel([...agreements].find((a) => a.group_id === g)?.status === 'sa', percents);
      })
      .filter((l): l is Level => l !== null);
    const to = rollupStatus(levels);
    if (!to || to === job.status) return job;
    const from = job.status;
    const next = await this.writeStatus(tx, p, job, to, 'rollup', '');
    await this.audit(tx, p, 'pm_job.status', job.id, { job: this.ref(job), from, to, action: 'rollup' });
    return next;
  }

  // ==================================================================== scope and pricing

  async hasScope(tx: Tx, jobId: string) {
    const [x] = await tx.execute<{ n: number }>(sql`
      select (select count(*) from pm_scaffolds where job_id = ${jobId} and is_active)
           + (select count(*) from pm_labour_blocks where job_id = ${jobId})
           + (select count(*) from pm_insulation_headers h where h.job_id = ${jobId} and exists (select 1 from pm_insulation_items i where i.header_id = h.id))
           + (select count(*) from pm_coating_headers h where h.job_id = ${jobId} and exists (select 1 from pm_coating_items i where i.header_id = h.id)) as n`);
    return Number(x?.n ?? 0) > 0;
  }

  async loadScope(tx: Tx, jobId: string) {
    const [scaffolds, blocks, ins, coats] = await Promise.all([
      tx.select().from(SC).where(and(eq(SC.jobId, jobId), eq(SC.isActive, true))).orderBy(asc(SC.idx)),
      tx.select().from(LB).where(eq(LB.jobId, jobId)).orderBy(asc(LB.idx)),
      tx.select().from(IH).where(eq(IH.jobId, jobId)),
      tx.select().from(CH).where(eq(CH.jobId, jobId)),
    ]);
    const [slots, insItems, coatItems] = await Promise.all([
      blocks.length ? tx.select().from(LS).where(inArray(LS.blockId, blocks.map((b) => b.id))) : Promise.resolve([]),
      ins.length ? tx.select().from(II).where(inArray(II.headerId, ins.map((h) => h.id))) : Promise.resolve([]),
      coats.length ? tx.select().from(CI).where(inArray(CI.headerId, coats.map((h) => h.id))) : Promise.resolve([]),
    ]);
    const days = slots.length ? await tx.select().from(LD).where(inArray(LD.slotId, slots.map((s) => s.id))).orderBy(asc(LD.workDate)) : [];
    return {
      scaffolds,
      labour: blocks.map((b) => ({ ...b, slots: slots.filter((s) => s.blockId === b.id).map((s) => ({ ...s, days: days.filter((d) => d.slotId === s.id) })) })),
      insulation: ins.map((h) => ({ ...h, items: insItems.filter((i) => i.headerId === h.id) })),
      coatings: coats.map((h) => ({ ...h, items: coatItems.filter((i) => i.headerId === h.id) })),
    };
  }

  async latestVersion(tx: Tx, jobId: string) {
    const [v] = await tx.select().from(PV).where(eq(PV.jobId, jobId)).orderBy(desc(PV.version)).limit(1);
    return v ?? null;
  }

  /** The live catalogue for the job's client, else our standard live catalogue. */
  async catalogueFor(tx: Tx, job: PmJob) {
    const [site] = job.unitId ? await tx.select({ customerId: S.customerId, code: S.code, unitNumber: UN.number, complexity: UN.complexityClass }).from(UN).innerJoin(S, eq(S.id, UN.siteId)).where(eq(UN.id, job.unitId)) : [];
    const cats = await tx.select().from(CAT).where(and(eq(CAT.status, 'active'), site ? or(eq(CAT.customerId, site.customerId), isNull(CAT.customerId)) : isNull(CAT.customerId)));
    const cat = cats.find((c) => c.customerId) ?? cats[0] ?? null;
    return { cat, site: site ?? null };
  }

  /** Price the job as it stands: a new, permanent version. */
  async price(tx: Tx, p: Principal, job: PmJob, kind: 'estimate' | 'invoice' | 'admin', reason: string) {
    if (PRICING_LOCKED.includes(job.status as JobStatus)) throw new BadRequestException('Pricing is locked while an approval is open');
    const [scope, settings, { cat, site }, holidays] = await Promise.all([
      this.loadScope(tx, job.id),
      this.settings(tx),
      this.catalogueFor(tx, job),
      tx.select({ day: schema.pmPublicHolidays.day }).from(schema.pmPublicHolidays),
    ]);
    if (!cat) throw new BadRequestException('There is no live rate catalogue for this client: put one live under Sites, rates & approvals');
    const rates = await tx.select().from(RI).where(eq(RI.catalogueId, cat.id));
    const status = job.status as JobStatus;
    // Invoicing prices labour from what was actually worked, where it was booked.
    const slotIds = scope.labour.flatMap((b) => b.slots.map((s) => s.id));
    const booked = INVOICING_STATUSES.includes(status) && slotIds.length
      ? await tx
          .select({ slotId: schema.pmLabourActuals.slotId, date: schema.pmLabourActuals.workDate, nt: sql<string>`sum(${schema.pmLabourActuals.nt})::text`, ot: sql<string>`sum(${schema.pmLabourActuals.ot})::text`, dt: sql<string>`sum(${schema.pmLabourActuals.dt})::text` })
          .from(schema.pmLabourActuals)
          .where(inArray(schema.pmLabourActuals.slotId, slotIds))
          .groupBy(schema.pmLabourActuals.slotId, schema.pmLabourActuals.workDate)
      : [];
    const input: PricingInput = {
      job: {
        workType: job.workType ?? 'maintenance',
        priority: job.priority,
        smop: job.smop,
        overtime: job.overtime,
        standby: job.standby,
        scopeType: job.scopeType,
        stage: ESTIMATING_STATUSES.includes(status) ? 'estimating' : INVOICING_STATUSES.includes(status) ? 'invoicing' : 'other',
        unitNumber: site?.unitNumber ?? '',
        complexityClass: site?.complexity ?? '',
        siteCode: site?.code ?? '',
        designCost: job.designCost,
      },
      scaffolds: scope.scaffolds.map((s) => ({
        id: s.id, index: s.idx, linkedGroup: s.linkedGroup, scaffoldType: s.scaffoldType, volumeM3: s.volumeM3, areaM2: s.areaM2, tons: s.tons, height: s.height, totalHeight: s.totalHeight,
        hireDays: s.hireDays, erectDate: s.erectDate, dismantleDate: s.dismantleDate, greenTagDate: s.greenTagDate, invoiceType: s.invoiceType, dismantlePriority: s.dismantlePriority,
        cleaning: s.cleaning, confined: s.confinedSpace, corrosionProtection: s.corrosionProtection, dryRate: s.dryRate, bonusDryRate: s.bonusDryRate,
      })),
      labour: scope.labour.flatMap((b) =>
        b.slots.map((s) => {
          const mine = booked.filter((x) => x.slotId === s.id);
          return mine.length
            ? { id: s.id, trade: s.trade, shift: s.shift, qty: 1, days: mine.map((d) => ({ date: d.date, nt: d.nt, ot: d.ot, dt: d.dt, hours: new Decimal(d.nt).plus(d.ot).plus(d.dt).toFixed(2) })) }
            : { id: s.id, trade: s.trade, shift: s.shift, qty: s.qty, days: s.days.map((d) => ({ date: d.workDate, nt: d.nt, ot: d.ot, dt: d.dt, hours: d.hours })) };
        }),
      ),
      insulation: scope.insulation.map((h) => ({ id: h.id, insulationSpec: h.insulationSpec, claddingSpec: h.claddingSpec, wrappingSpec: h.wrappingSpec, thicknessMm: h.thicknessMm, action: h.scopeAction, confined: h.isConfined, doubleTime: h.doubleTime, items: h.items.map((i) => ({ id: i.id, areaM2: i.areaM2, volumeM3: i.volumeM3, sectionType: i.sectionType })) })),
      coatings: scope.coatings.map((h) => ({ id: h.id, cleaningTypes: h.cleaningTypes, paintSystem: h.paintSystem, coats: h.coats, pricingType: h.pricingType, qtyBlast: h.qtyBlast, qtyPaint: h.qtyPaint, clientAir: h.clientAir, confined: h.isConfined, facility: h.isFacility, items: h.items.map((i) => ({ id: i.id, areaM2: i.areaM2 })) })),
      rates,
      settings,
      holidays: new Set(holidays.map((h) => h.day)),
    };
    const result = priceJob(input);
    const snapshot = { header: { workType: job.workType, priority: job.priority, smop: job.smop, overtime: job.overtime, standby: job.standby, designCost: job.designCost }, ...scope };
    const hash = createHash('sha256').update(JSON.stringify(snapshot, (_k, v: unknown) => (v instanceof Date ? undefined : v))).digest('hex');
    const last = await this.latestVersion(tx, job.id);
    const [v] = await tx
      .insert(PV)
      .values({ tenantId: p.tenantId, jobId: job.id, version: (last?.version ?? 0) + 1, kind, catalogueId: cat.id, total: result.total, grossTotal: result.grossTotal, errors: result.errors, scopeSnapshot: snapshot, scopeHash: hash, reason, createdBy: p.userId })
      .returning();
    if (result.lines.length) await tx.insert(PL).values(result.lines.map((l, i) => ({ ...l, tenantId: p.tenantId, versionId: v!.id, lineNo: i + 1 })));
    await this.audit(tx, p, 'pm_job.priced', job.id, { job: this.ref(job), version: v!.version, kind, total: result.total, errors: result.errors.length, catalogue: cat.name });
    return v!;
  }

  /** Has the scope changed since this version was priced? */
  async scopeChangedSince(tx: Tx, job: PmJob, versionHash: string) {
    const scope = await this.loadScope(tx, job.id);
    const snapshot = { header: { workType: job.workType, priority: job.priority, smop: job.smop, overtime: job.overtime, standby: job.standby, designCost: job.designCost }, ...scope };
    return createHash('sha256').update(JSON.stringify(snapshot, (_k, v: unknown) => (v instanceof Date ? undefined : v))).digest('hex') !== versionHash;
  }

  // ==================================================================== approvals

  async siteOf(tx: Tx, job: PmJob) {
    if (!job.unitId) return null;
    const [u] = await tx.select({ siteId: UN.siteId }).from(UN).where(eq(UN.id, job.unitId));
    return u?.siteId ?? null;
  }

  /**
   * Who must approve a priced version: the strictest of the site's value tiers
   * and a material drop from the previous version. A site without limits
   * cannot have work approved (never silently skipped).
   */
  async financialCheck(tx: Tx, job: PmJob, v: typeof PV.$inferSelect, kind: 'financial' | 'invoice') {
    const siteId = await this.siteOf(tx, job);
    const [limits] = siteId ? await tx.select().from(schema.pmSiteApprovalLimits).where(eq(schema.pmSiteApprovalLimits.siteId, siteId)) : [];
    const tier = approvalTier(v.total, limits ?? null);
    if (tier === null) throw new BadRequestException('This job’s site has no approval limits: set them under Sites, rates & approvals before the estimate can be completed');
    const settings = await this.settings(tx);
    let out = { tier, trigger: tier === 'none' ? '' : 'threshold', detail: { total: v.total, tier1Limit: limits!.tier1Limit, tier2Limit: limits!.tier2Limit } as Record<string, unknown>, versionId: v.id, total: v.total };
    const [prev] = await tx.select().from(PV).where(and(eq(PV.jobId, job.id), sql`${PV.version} < ${v.version}`)).orderBy(desc(PV.version)).limit(1);
    if (prev) {
      const drop = new Decimal(prev.total).minus(v.total);
      if (drop.greaterThan(settings.approvals.decreaseThreshold) && out.tier === 'none') out = { ...out, tier: 'tier1', trigger: 'decrease', detail: { ...out.detail, previous: prev.total, drop: drop.toFixed(2) } };
    }
    if (kind === 'invoice') {
      const [po] = await tx.select({ total: sql<string>`coalesce(sum(${PO.total}), 0)` }).from(PO).where(eq(PO.jobId, job.id));
      const short = new Decimal(po?.total ?? 0).minus(v.total);
      if (short.greaterThan(settings.approvals.invoiceShortfallThreshold) && out.tier === 'none') out = { ...out, tier: 'tier1', trigger: 'po_shortfall', detail: { ...out.detail, poTotal: po?.total, shortfall: short.toFixed(2) } };
    }
    return out;
  }

  async openRequest(tx: Tx, p: Principal, job: PmJob, kind: 'financial' | 'invoice' | 'po_cancellation', tier: ApprovalTier, trigger: string, detail: Record<string, unknown>, versionId: string | null, total: string | null) {
    const siteId = await this.siteOf(tx, job);
    const [limits] = siteId ? await tx.select().from(schema.pmSiteApprovalLimits).where(eq(schema.pmSiteApprovalLimits.siteId, siteId)) : [];
    if (!limits) throw new BadRequestException('This job’s site has no approval limits');
    await tx.update(AR).set({ status: 'cancelled', decidedAt: new Date() }).where(and(eq(AR.jobId, job.id), eq(AR.kind, kind), inArray(AR.status, ['pending', 'in_progress'])));
    const [req] = await tx.insert(AR).values({ tenantId: p.tenantId, jobId: job.id, kind, triggerReason: trigger, triggerDetail: { ...detail, tier }, pricingVersionId: versionId, total, submittedBy: p.userId }).returning();
    const pricer = versionId ? (await tx.select({ by: PV.createdBy }).from(PV).where(eq(PV.id, versionId)))[0]?.by : null;
    const steps: { role: 'tier1' | 'tier2'; approverId: string }[] = [{ role: 'tier1', approverId: limits.tier1UserId }];
    if (tier === 'both') steps.push({ role: 'tier2', approverId: limits.tier2UserId });
    await tx.insert(AS).values(
      steps.map((s, i) => ({
        tenantId: p.tenantId,
        requestId: req!.id,
        sequence: i + 1,
        role: s.role,
        approverId: s.approverId,
        conflictReason: kind !== 'po_cancellation' && pricer === s.approverId ? 'Priced this version, so cannot approve it: a stand-in must sign' : '',
      })),
    );
    await this.audit(tx, p, 'pm_approval.requested', req!.id, { job: this.ref(job), kind, tier, trigger, total });
    const standIns = await tx.select({ to: schema.pmApprovalDelegations.toUserId }).from(schema.pmApprovalDelegations).where(and(inArray(schema.pmApprovalDelegations.fromUserId, steps.map((s) => s.approverId)), sql`${schema.pmApprovalDelegations.startsOn} <= current_date and ${schema.pmApprovalDelegations.endsOn} >= current_date`));
    await this.notify(tx, p, [...steps.map((s) => s.approverId), ...standIns.map((s) => s.to)], { kind: 'approval_required', title: `${this.ref(job)}: ${kind.replace('_', ' ')} approval needed`, body: total ? `Value R ${total}` : '', link: `/pm/approvals` });
    return req!;
  }

  /** Optional four-step scope approval by the unit's accountable people. */
  async openScopeApproval(tx: Tx, p: Principal, job: PmJob) {
    if (!job.unitId) throw new BadRequestException('The job needs a unit first');
    const roles = await tx.select().from(schema.pmUnitRoles).where(eq(schema.pmUnitRoles.unitId, job.unitId));
    const order = ['supervisor', 'requestor', 'planner', 'budget_owner'] as const;
    const steps = order.map((role) => ({ role, approverId: roles.find((r) => r.role === role)?.userId ?? null })).filter((s) => s.approverId);
    if (!steps.length) throw new BadRequestException('Nobody holds a unit role on this unit: assign them under Sites, rates & approvals');
    await tx.update(AR).set({ status: 'cancelled', decidedAt: new Date() }).where(and(eq(AR.jobId, job.id), eq(AR.kind, 'scope'), inArray(AR.status, ['pending', 'in_progress'])));
    const v = await this.latestVersion(tx, job.id);
    const [req] = await tx.insert(AR).values({ tenantId: p.tenantId, jobId: job.id, kind: 'scope', triggerReason: 'requested', pricingVersionId: v?.id ?? null, total: v?.total ?? null, submittedBy: p.userId }).returning();
    await tx.insert(AS).values(steps.map((s, i) => ({ tenantId: p.tenantId, requestId: req!.id, sequence: i + 1, role: s.role, approverId: s.approverId, verification: s.role === 'supervisor' ? ('none' as const) : ('pin' as const) })));
    await this.audit(tx, p, 'pm_approval.requested', req!.id, { job: this.ref(job), kind: 'scope', steps: steps.length });
    return req!;
  }

  /** Can this person act on the step (as the approver or their stand-in), and is anything stopping them? */
  async eligibility(tx: Tx, p: Principal, step: typeof AS.$inferSelect, req: typeof AR.$inferSelect) {
    if (!step.approverId) return { ok: false as const, why: 'Nobody is named for this step' };
    const delegations = await tx.select().from(schema.pmApprovalDelegations).where(eq(schema.pmApprovalDelegations.fromUserId, step.approverId));
    const actors = actingFor(step.approverId, delegations, today());
    if (!actors.includes(p.userId)) return { ok: false as const, why: 'This step is for someone else' };
    if (req.kind !== 'scope' && !can(p, 'jobs.approve')) return { ok: false as const, why: 'You do not hold the financial approver permission' };
    if (req.kind !== 'po_cancellation' && req.pricingVersionId && req.kind !== 'scope') {
      const [v] = await tx.select({ by: PV.createdBy }).from(PV).where(eq(PV.id, req.pricingVersionId));
      if (v?.by === p.userId) return { ok: false as const, why: 'You priced this version, so someone else must approve it' };
    }
    const mine = await tx.select({ id: AS.id }).from(AS).where(and(eq(AS.requestId, req.id), eq(AS.actedBy, p.userId), eq(AS.status, 'signed')));
    if (mine.length) return { ok: false as const, why: 'You have already signed another step of this approval' };
    return { ok: true as const, viaDelegation: p.userId !== step.approverId };
  }

  async decide(tx: Tx, p: Principal, stepId: string, d: { decision: 'sign' | 'reject'; notes?: string; pin?: string; overrideReason?: string }) {
    const [step] = await tx.select().from(AS).where(eq(AS.id, stepId)).for('update');
    if (!step) throw new NotFoundException('Approval step not found');
    const [req] = await tx.select().from(AR).where(eq(AR.id, step.requestId)).for('update');
    if (!req || !['pending', 'in_progress'].includes(req.status)) throw new BadRequestException('This approval is closed');
    if (step.status !== 'pending') throw new BadRequestException('This step has been decided');
    const job = await this.job(tx, p, req.jobId);
    const e = await this.eligibility(tx, p, step, req);
    if (!e.ok) throw new ForbiddenException(e.why);
    if (d.decision === 'reject' && !d.notes?.trim()) throw new BadRequestException('Say why you are rejecting it');

    let verificationOk: boolean | null = null;
    let overrideReason = '';
    if (step.verification === 'pin') {
      const settings = await this.settings(tx);
      const [pin] = await tx.select().from(schema.pmSigningPins).where(eq(schema.pmSigningPins.userId, p.userId));
      if (!pin) throw new BadRequestException('You have no signing PIN: ask an administrator to set one');
      if (d.pin && pinMatches(d.pin, pin.salt, pin.pinHash)) verificationOk = true;
      else if (step.pinAttempts + (d.pin ? 1 : 0) >= settings.approvals.pinAttempts && d.overrideReason?.trim()) {
        verificationOk = false;
        overrideReason = d.overrideReason.trim();
      } else {
        if (d.pin) await tx.update(AS).set({ pinAttempts: step.pinAttempts + 1 }).where(eq(AS.id, step.id));
        const left = settings.approvals.pinAttempts - step.pinAttempts - (d.pin ? 1 : 0);
        throw new BadRequestException(left > 0 ? `That PIN is not right (${left} ${left === 1 ? 'try' : 'tries'} left)` : 'Too many wrong PINs: give a reason to sign without it');
      }
    }

    await tx
      .update(AS)
      .set({ status: d.decision === 'sign' ? 'signed' : 'rejected', actedBy: p.userId, actedAt: new Date(), viaDelegation: e.viaDelegation, notes: d.notes?.trim() ?? '', verificationOk, overrideReason })
      .where(eq(AS.id, step.id));
    await this.audit(tx, p, d.decision === 'sign' ? 'pm_approval.signed' : 'pm_approval.rejected', req.id, { job: this.ref(job), kind: req.kind, role: step.role, viaDelegation: e.viaDelegation, pinOverride: Boolean(overrideReason) });

    if (d.decision === 'reject') {
      await tx.update(AS).set({ status: 'cancelled' }).where(and(eq(AS.requestId, req.id), eq(AS.status, 'pending')));
      await tx.update(AR).set({ status: 'rejected', decidedAt: new Date() }).where(eq(AR.id, req.id));
      const action = ({ financial: 'reject', invoice: 'reject_invoice', po_cancellation: 'po_cancellation_rejected', scope: null } as const)[req.kind];
      if (action) await this.apply(tx, p, job, action, { system: true, reason: d.notes });
      await this.notify(tx, p, [req.submittedBy], { kind: 'approval_decided', title: `${this.ref(job)}: ${req.kind.replace('_', ' ')} approval rejected`, body: d.notes ?? '', link: `/pm/jobs?job=${job.id}` });
      return { status: 'rejected' as const };
    }
    const pending = await tx.select({ id: AS.id }).from(AS).where(and(eq(AS.requestId, req.id), eq(AS.status, 'pending')));
    if (pending.length) {
      await tx.update(AR).set({ status: 'in_progress' }).where(eq(AR.id, req.id));
      return { status: 'in_progress' as const };
    }
    await tx.update(AR).set({ status: 'approved', decidedAt: new Date() }).where(eq(AR.id, req.id));
    const action = ({ financial: 'approve', invoice: 'approve_invoice', po_cancellation: 'po_cancellation_approved', scope: null } as const)[req.kind];
    if (action) await this.apply(tx, p, job, action, { system: true });
    await this.notify(tx, p, [req.submittedBy], { kind: 'approval_decided', title: `${this.ref(job)}: ${req.kind.replace('_', ' ')} approval approved`, link: `/pm/jobs?job=${job.id}` });
    return { status: 'approved' as const };
  }

  /** Withdraw open financial/invoice approvals because the pricing changed. */
  async revokeApprovals(tx: Tx, p: Principal, job: PmJob) {
    const action = job.status === 'financial_approval_pending' ? 'revoke_financial_approval' : job.status === 'invoice_approval_pending' ? 'revoke_invoice_approval' : null;
    if (!action) return job;
    await tx.update(AR).set({ status: 'cancelled', decidedAt: new Date() }).where(and(eq(AR.jobId, job.id), inArray(AR.kind, ['financial', 'invoice']), inArray(AR.status, ['pending', 'in_progress'])));
    return this.apply(tx, p, job, action, { system: true, reason: 'Pricing edited' });
  }

  // ==================================================================== client POs

  /** Match an unlinked PO to exactly one job: by PR number, then work order + operation + unit + location, then work order + operation. */
  async autoMatch(tx: Tx, po: typeof PO.$inferSelect) {
    const pr = po.prNumber.trim();
    if (pr) {
      const forms = [...new Set([pr, pr.replace(/^0+/, ''), pr.replace(/^0+/, '').padStart(10, '0')])].filter(Boolean);
      const hits = await tx.select({ id: J.id }).from(J).where(inArray(J.prNumber, forms));
      if (hits.length === 1) return { jobId: hits[0]!.id, by: 'pr' };
      if (hits.length > 1) return { jobId: null, by: 'ambiguous_pr' };
    }
    if (!po.workOrder || !po.operation) return { jobId: null, by: po.workOrder ? 'missing_operation' : 'missing_work_order' };
    if (po.unitId && po.functionalLocation) {
      const hits = await tx.select({ id: J.id }).from(J).where(and(eq(J.workOrder, po.workOrder), eq(J.operation, po.operation), eq(J.unitId, po.unitId), eq(J.functionalLocation, po.functionalLocation), po.scopeType ? eq(J.scopeType, po.scopeType) : undefined));
      if (hits.length === 1) return { jobId: hits[0]!.id, by: 'location' };
      if (hits.length > 1) return { jobId: null, by: 'ambiguous_location' };
    }
    const hits = await tx.select({ id: J.id }).from(J).where(and(eq(J.workOrder, po.workOrder), eq(J.operation, po.operation)));
    if (hits.length === 1) return { jobId: hits[0]!.id, by: 'work_order' };
    return { jobId: null, by: hits.length ? 'ambiguous_work_order' : 'no_job' };
  }

  /** Link a PO to a job: the two share one unit (the job's wins), and the job hears about it. */
  async linkPo(tx: Tx, p: Principal, poIn: typeof PO.$inferSelect, jobId: string) {
    const [job] = await tx.select().from(J).where(eq(J.id, jobId));
    if (!job) throw new NotFoundException('Job not found');
    let po = poIn;
    if (job.unitId && po.unitId !== job.unitId) [po] = (await tx.update(PO).set({ unitId: job.unitId, jobId }).where(eq(PO.id, po.id)).returning()) as [typeof po];
    else [po] = (await tx.update(PO).set({ jobId }).where(eq(PO.id, po.id)).returning()) as [typeof po];
    if (!job.unitId && po.unitId) await tx.update(J).set({ unitId: po.unitId }).where(eq(J.id, job.id));
    await this.audit(tx, p, 'pm_client_po.linked', po.id, { po: po.poNumber, job: this.ref(job) });
    await this.poEvent(tx, p, { ...job, unitId: job.unitId ?? po.unitId }, po);
    return po;
  }

  /** A PO arrived, changed or was cancelled: move the job when that is a legal step from where it is. */
  async poEvent(tx: Tx, p: Principal, job: PmJob, po: typeof PO.$inferSelect) {
    const status = job.status as JobStatus;
    const cancelled = po.poType === 'cancelled' || new Decimal(po.total).isZero();
    const tryAction = async (action: JobAction, reason?: string) => {
      const r = resolveTransition(status, action, { reason: reason ?? 'PO event' }, false);
      if (r.ok) await this.apply(tx, p, job, action, { system: true, reason });
    };
    if (cancelled) {
      const open = await tx.select({ id: AR.id }).from(AR).where(and(eq(AR.jobId, job.id), eq(AR.kind, 'po_cancellation'), inArray(AR.status, ['pending', 'in_progress'])));
      if (!open.length) await tryAction('po_cancellation_required', `PO ${po.poNumber} cancelled`);
    } else if (po.poType === 'changed') await tryAction('po_updated', `PO ${po.poNumber} changed`);
    else await tryAction('po_received', `PO ${po.poNumber} received`);
  }

  statusLabel = statusLabel;
}
