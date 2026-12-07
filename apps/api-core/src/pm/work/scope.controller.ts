import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type PmJob, type Tx } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import { DatabaseService } from '../../database/database.module';
import { CurrentUser, Permission, RequiresModule } from '../../auth/decorators';
import { ZodBodyPipe } from '../../common/zod-body.pipe';
import type { Principal } from '../../auth/auth.types';
import { can } from '../../auth/permissions';
import { ledgerError } from '../../ledger/ledger.service';
import { BEFORE_APPROVAL, JobsService, SCOPE_EDITABLE } from './jobs.service';
import { PRICING_LOCKED, type JobStatus } from './lifecycle';
import { addDays, applyRateCeiling, coatingArea, coatingManhours, daysBetween, groupType, insulationArea, insulationManhours, measureScaffold, resolveHireDates, scaffoldManhours, scaffoldType } from './scope-calc';
import type { WorkSettings } from './settings';

const SC = schema.pmScaffolds;
const LB = schema.pmLabourBlocks;
const LS = schema.pmLabourSlots;
const LD = schema.pmLabourDays;
const IH = schema.pmInsulationHeaders;
const II = schema.pmInsulationItems;
const CH = schema.pmCoatingHeaders;
const CI = schema.pmCoatingItems;
const UN = schema.pmUnits;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const dec = (max = 9999) => z.union([z.number(), z.string()]).transform((v) => String(v)).refine((v) => /^\d+(\.\d{1,4})?$/.test(v) && Number(v) <= max, 'a positive number');
const today = () => new Date().toISOString().slice(0, 10);

const ScaffoldFields = z.object({
  description: z.string().trim().max(300).optional(),
  length: dec(500),
  width: dec(500),
  height: dec(500),
  agl: dec(500).optional(),
  pfNumber: z.number().int().min(0).max(50).optional(),
  platformLength: dec(500).nullable().optional(),
  platformWidth: dec(500).nullable().optional(),
  erectDate: isoDate.nullable().optional(),
  dismantleDate: isoDate.nullable().optional(),
  greenTagDate: isoDate.nullable().optional(),
  cleaning: z.boolean().optional(),
  confinedSpace: z.boolean().optional(),
  corrosionProtection: z.boolean().optional(),
  dryRate: z.boolean().optional(),
  bonusDryRate: z.boolean().optional(),
  invoiceType: z.enum(['bhd', 'bh', 'hd', 'h']).optional(),
  dismantlePriority: z.number().int().min(1).max(3).nullable().optional(),
  handoverNo: z.string().trim().max(50).optional(),
});
const LabourBody = z.object({
  startDate: isoDate,
  endDate: isoDate,
  slots: z
    .array(
      z.object({
        trade: z.string().trim().min(1).max(80),
        shift: z.enum(['day', 'night']),
        qty: z.number().int().min(0).max(500),
        /** Same hours every weekday of the block (Mon–Fri). */
        hoursPerDay: z.number().min(0).max(24).optional(),
        days: z.array(z.object({ date: isoDate, hours: z.number().min(0).max(24), nt: z.number().min(0).max(24).optional(), ot: z.number().min(0).max(24).optional(), dt: z.number().min(0).max(24).optional() })).max(400).optional(),
      }),
    )
    .min(1)
    .max(60),
});
const InsulationItem = z.object({
  kind: z.enum(['piping', 'equipment']),
  description: z.string().trim().max(300).optional(),
  sectionType: z.string().trim().min(1).max(40).default('straight'),
  nominalSize: z.string().trim().max(20).optional(),
  shape: z.string().trim().max(40).nullable().optional(),
  qty: dec(100000),
  lengthM: dec(100000).nullable().optional(),
  areaPerUnit: dec(10000).nullable().optional(),
  boxLengthM: dec(1000).nullable().optional(),
  boxCircM: dec(1000).nullable().optional(),
  dims: z.record(z.string(), dec(10000)).optional(),
});
const InsulationBody = z.object({
  insulationSpec: z.string().trim().min(1).max(80),
  claddingSpec: z.string().trim().max(80).nullable().optional(),
  wrappingSpec: z.string().trim().max(80).nullable().optional(),
  wrapQty: z.number().int().min(0).max(10).optional(),
  thicknessMm: z.number().int().min(0).max(500),
  service: z.enum(['hot', 'cold']).optional(),
  scopeAction: z.enum(['install_only', 'remove_only', 'remove_and_install']).optional(),
  isConfined: z.boolean().optional(),
  reuse: z.boolean().optional(),
  doubleTime: z.boolean().optional(),
  items: z.array(InsulationItem).max(500),
});
const CoatingItem = z.object({
  kind: z.enum(['piping', 'structural', 'vessel']),
  section: z.string().trim().min(1).max(40),
  description: z.string().trim().max(300).optional(),
  qty: dec(100000),
  lengthM: dec(100000).nullable().optional(),
  diameterInch: dec(200).nullable().optional(),
  areaPerMetre: dec(1000).nullable().optional(),
  heightM: dec(100).nullable().optional(),
  widthM: dec(100).nullable().optional(),
  manualArea: dec(1000000).nullable().optional(),
  dims: z.record(z.string(), dec(10000)).optional(),
});
const CoatingBody = z.object({
  cleaningSite: z.enum(['yard', 'site']).optional(),
  cleaningTypes: z.array(z.string().trim().min(1).max(30)).max(12),
  pricingType: z.enum(['blast_only', 'blast_and_paint']).optional(),
  application: z.enum(['brush', 'roller', 'spray']).nullable().optional(),
  paintSystem: z.string().trim().max(120).nullable().optional(),
  coats: z.number().int().min(0).max(20).optional(),
  qtyBlast: z.number().int().min(0).max(10).optional(),
  qtyPaint: z.number().int().min(0).max(10).optional(),
  clientAir: z.boolean().optional(),
  isConfined: z.boolean().optional(),
  isInsulated: z.boolean().optional(),
  isFacility: z.boolean().optional(),
  items: z.array(CoatingItem).max(500),
});

/** Scope capture: scaffolds, labour, insulation and coatings, with the measures each implies. */
@Controller('pm')
@RequiresModule('mod_commercial')
export class ScopeController {
  constructor(
    private readonly db: DatabaseService,
    private readonly jobs: JobsService,
  ) {}

  @Get('jobs/:id/scope')
  @Permission('jobs.view')
  scope(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await this.jobs.job(tx, p, id);
      return this.summary(tx, id);
    });
  }

  // ================================================================ scaffolds

  /** Add a scaffold (or up to 50 identical ones). Missing dates default from the lead time and default hire. */
  @Post('jobs/:id/scaffolds')
  @Permission('jobs.edit')
  async addScaffold(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ScaffoldFields.extend({ copies: z.number().int().min(1).max(50).optional() }))) body: z.infer<typeof ScaffoldFields> & { copies?: number }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.editable(tx, p, id);
        const ctx = await this.context(tx, job);
        const { copies = 1, ...fields } = body;
        const [last] = await tx.select({ n: sql<number>`coalesce(max(${SC.idx}), 0)` }).from(SC).where(eq(SC.jobId, id));
        for (let i = 0; i < copies; i++) await tx.insert(SC).values({ ...this.scaffoldRow(fields, job, ctx), tenantId: p.tenantId, jobId: id, idx: (last?.n ?? 0) + i + 1 });
        await this.jobs.scopeCaptured(tx, p, job);
        await this.jobs.audit(tx, p, 'pm_scope.scaffold_added', id, { job: this.jobs.ref(job), copies });
        return this.summary(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch('scaffolds/:id')
  @Permission('jobs.edit')
  async updateScaffold(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ScaffoldFields.partial())) body: Partial<z.infer<typeof ScaffoldFields>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [s] = await tx.select().from(SC).where(eq(SC.id, id));
        if (!s) throw new NotFoundException('Scaffold not found');
        const job = await this.editable(tx, p, s.jobId);
        if (body.dismantlePriority !== undefined && body.dismantlePriority !== s.dismantlePriority && !['validate_actual_scope', 'invoice_in_progress'].includes(job.status)) throw new BadRequestException('The dismantle priority can only be overridden while invoicing');
        const ctx = await this.context(tx, job);
        const merged = { ...s, ...body };
        await tx.update(SC).set(this.scaffoldRow(merged, job, ctx)).where(eq(SC.id, id));
        if (s.linkedGroup) await this.retypeGroup(tx, s.linkedGroup, job, ctx);
        await this.jobs.audit(tx, p, 'pm_scope.scaffold_changed', s.jobId, { job: this.jobs.ref(job), scaffold: s.idx, changes: Object.keys(body) });
        return this.summary(tx, s.jobId);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('scaffolds/:id')
  @Permission('jobs.edit')
  async removeScaffold(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [s] = await tx.select().from(SC).where(eq(SC.id, id));
      if (!s) throw new NotFoundException('Scaffold not found');
      const job = await this.editable(tx, p, s.jobId);
      await tx.delete(SC).where(eq(SC.id, id));
      if (s.linkedGroup) await this.retypeGroup(tx, s.linkedGroup, job, await this.context(tx, job));
      await this.jobs.audit(tx, p, 'pm_scope.scaffold_removed', s.jobId, { job: this.jobs.ref(job), scaffold: s.idx });
      return this.summary(tx, s.jobId);
    });
  }

  /** Link scaffolds into one priced structure (two or more), or unlink them (one or more, link=false). */
  @Post('jobs/:id/scaffolds/link')
  @Permission('jobs.edit')
  async link(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ ids: z.array(z.string().uuid()).min(1).max(100), link: z.boolean() }))) body: { ids: string[]; link: boolean }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.editable(tx, p, id);
      const rows = await tx.select().from(SC).where(and(eq(SC.jobId, id), inArray(SC.id, body.ids)));
      if (rows.length !== new Set(body.ids).size) throw new BadRequestException('Those scaffolds are not all on this job');
      const ctx = await this.context(tx, job);
      const groups = new Set(rows.map((r) => r.linkedGroup).filter((g): g is string => Boolean(g)));
      if (body.link) {
        if (rows.length < 2) throw new BadRequestException('Choose two or more scaffolds to link');
        const group = [...groups][0] ?? randomUUID();
        await tx.update(SC).set({ linkedGroup: group }).where(inArray(SC.id, body.ids));
        // Anything already linked to these joins the group too.
        if (groups.size > 1) await tx.update(SC).set({ linkedGroup: group }).where(and(eq(SC.jobId, id), inArray(SC.linkedGroup, [...groups])));
        await this.retypeGroup(tx, group, job, ctx);
      } else {
        await tx.update(SC).set({ linkedGroup: null }).where(inArray(SC.id, body.ids));
        for (const g of groups) await this.retypeGroup(tx, g, job, ctx);
        for (const r of rows) await tx.update(SC).set(this.scaffoldRow({ ...r, linkedGroup: null }, job, ctx)).where(eq(SC.id, r.id));
      }
      await this.jobs.audit(tx, p, body.link ? 'pm_scope.scaffolds_linked' : 'pm_scope.scaffolds_unlinked', id, { job: this.jobs.ref(job), scaffolds: rows.map((r) => r.idx) });
      return this.summary(tx, id);
    });
  }

  // ================================================================ labour

  @Post('jobs/:id/labour')
  @Permission('jobs.edit')
  async addLabour(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(LabourBody)) body: z.infer<typeof LabourBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.editable(tx, p, id);
        const [last] = await tx.select({ n: sql<number>`coalesce(max(${LB.idx}), 0)` }).from(LB).where(eq(LB.jobId, id));
        const [b] = await tx.insert(LB).values({ tenantId: p.tenantId, jobId: id, idx: (last?.n ?? 0) + 1, startDate: body.startDate, endDate: body.endDate }).returning();
        await this.writeSlots(tx, p, b!.id, body, await this.jobs.settings(tx));
        await this.jobs.scopeCaptured(tx, p, job);
        await this.jobs.audit(tx, p, 'pm_scope.labour_added', id, { job: this.jobs.ref(job), from: body.startDate, to: body.endDate, slots: body.slots.length });
        return this.summary(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Put('labour/:id')
  @Permission('jobs.edit')
  async replaceLabour(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(LabourBody)) body: z.infer<typeof LabourBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [b] = await tx.select().from(LB).where(eq(LB.id, id));
        if (!b) throw new NotFoundException('Labour block not found');
        const job = await this.editable(tx, p, b.jobId);
        await tx.update(LB).set({ startDate: body.startDate, endDate: body.endDate }).where(eq(LB.id, id));
        await tx.delete(LS).where(eq(LS.blockId, id));
        await this.writeSlots(tx, p, id, body, await this.jobs.settings(tx));
        await this.jobs.audit(tx, p, 'pm_scope.labour_changed', b.jobId, { job: this.jobs.ref(job), block: b.idx });
        return this.summary(tx, b.jobId);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('labour/:id')
  @Permission('jobs.edit')
  async removeLabour(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [b] = await tx.select().from(LB).where(eq(LB.id, id));
      if (!b) throw new NotFoundException('Labour block not found');
      const job = await this.editable(tx, p, b.jobId);
      await tx.delete(LB).where(eq(LB.id, id));
      await this.jobs.audit(tx, p, 'pm_scope.labour_removed', b.jobId, { job: this.jobs.ref(job), block: b.idx });
      return this.summary(tx, b.jobId);
    });
  }

  // ================================================================ insulation

  @Post('jobs/:id/insulation')
  @Permission('jobs.edit')
  async addInsulation(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(InsulationBody)) body: z.infer<typeof InsulationBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.editable(tx, p, id);
        const { items, ...header } = body;
        // An identical header receives the items instead of a duplicate header.
        const same = (await tx.select().from(IH).where(eq(IH.jobId, id))).find((h) => h.insulationSpec === header.insulationSpec && (h.claddingSpec ?? null) === (header.claddingSpec ?? null) && (h.wrappingSpec ?? null) === (header.wrappingSpec ?? null) && h.thicknessMm === header.thicknessMm && h.scopeAction === (header.scopeAction ?? 'remove_and_install') && h.isConfined === (header.isConfined ?? false));
        const h = same ?? (await tx.insert(IH).values({ ...header, tenantId: p.tenantId, jobId: id }).returning())[0]!;
        await this.writeInsulationItems(tx, p, h, items, job, false);
        await this.jobs.scopeCaptured(tx, p, job);
        await this.jobs.audit(tx, p, 'pm_scope.insulation_added', id, { job: this.jobs.ref(job), spec: header.insulationSpec, items: items.length, merged: Boolean(same) });
        return this.summary(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Put('insulation/:id')
  @Permission('jobs.edit')
  async replaceInsulation(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(InsulationBody)) body: z.infer<typeof InsulationBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [h] = await tx.select().from(IH).where(eq(IH.id, id));
        if (!h) throw new NotFoundException('Insulation header not found');
        const job = await this.editable(tx, p, h.jobId);
        const { items, ...header } = body;
        const [updated] = await tx.update(IH).set(header).where(eq(IH.id, id)).returning();
        await this.writeInsulationItems(tx, p, updated!, items, job, true);
        await this.jobs.audit(tx, p, 'pm_scope.insulation_changed', h.jobId, { job: this.jobs.ref(job), items: items.length });
        return this.summary(tx, h.jobId);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('insulation/:id')
  @Permission('jobs.edit')
  async removeInsulation(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [h] = await tx.select().from(IH).where(eq(IH.id, id));
      if (!h) throw new NotFoundException('Insulation header not found');
      const job = await this.editable(tx, p, h.jobId);
      await tx.delete(IH).where(eq(IH.id, id));
      await this.jobs.audit(tx, p, 'pm_scope.insulation_removed', h.jobId, { job: this.jobs.ref(job) });
      return this.summary(tx, h.jobId);
    });
  }

  // ================================================================ coatings

  @Post('jobs/:id/coatings')
  @Permission('jobs.edit')
  async addCoating(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(CoatingBody)) body: z.infer<typeof CoatingBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.editable(tx, p, id);
        const { items, ...header } = body;
        const [h] = await tx.insert(CH).values({ ...header, tenantId: p.tenantId, jobId: id }).returning();
        await this.writeCoatingItems(tx, p, h!, items, job, false);
        await this.jobs.scopeCaptured(tx, p, job);
        await this.jobs.audit(tx, p, 'pm_scope.coating_added', id, { job: this.jobs.ref(job), items: items.length });
        return this.summary(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Put('coatings/:id')
  @Permission('jobs.edit')
  async replaceCoating(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(CoatingBody)) body: z.infer<typeof CoatingBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [h] = await tx.select().from(CH).where(eq(CH.id, id));
        if (!h) throw new NotFoundException('Coating header not found');
        const job = await this.editable(tx, p, h.jobId);
        const { items, ...header } = body;
        const [updated] = await tx.update(CH).set(header).where(eq(CH.id, id)).returning();
        await this.writeCoatingItems(tx, p, updated!, items, job, true);
        await this.jobs.audit(tx, p, 'pm_scope.coating_changed', h.jobId, { job: this.jobs.ref(job), items: items.length });
        return this.summary(tx, h.jobId);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('coatings/:id')
  @Permission('jobs.edit')
  async removeCoating(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [h] = await tx.select().from(CH).where(eq(CH.id, id));
      if (!h) throw new NotFoundException('Coating header not found');
      const job = await this.editable(tx, p, h.jobId);
      await tx.delete(CH).where(eq(CH.id, id));
      await this.jobs.audit(tx, p, 'pm_scope.coating_removed', h.jobId, { job: this.jobs.ref(job) });
      return this.summary(tx, h.jobId);
    });
  }

  // ================================================================ copy scope

  /**
   * Copy all scope from another job on the same site, alongside (add) or
   * instead of (replace) this job's. Measures are recomputed for this job;
   * scaffold dates restart and links are dropped; labour keeps trades, shifts
   * and headcount over the dates given.
   */
  @Post('jobs/:id/copy-scope')
  @Permission('jobs.copy_scope')
  async copy(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ fromJobId: z.string().uuid(), mode: z.enum(['add', 'replace']), startDate: isoDate.optional(), endDate: isoDate.optional() }))) body: { fromJobId: string; mode: 'add' | 'replace'; startDate?: string; endDate?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        if (body.fromJobId === id) throw new BadRequestException('Choose another job to copy from');
        const job = await this.editable(tx, p, id);
        if (!BEFORE_APPROVAL.includes(job.status as JobStatus) && !can(p, 'jobs.copy_after_approval')) throw new ForbiddenException('Copying scope onto an approved job needs the further permission');
        const src = await this.jobs.job(tx, p, body.fromJobId);
        const [a, b] = await Promise.all([this.jobs.siteOf(tx, job), this.jobs.siteOf(tx, src)]);
        if (!a || a !== b) throw new BadRequestException('Scope can only be copied between jobs on the same site');
        const scope = await this.jobs.loadScope(tx, src.id);
        if (body.mode === 'replace') await this.clear(tx, id);
        const ctx = await this.context(tx, job);
        const settings = ctx.settings;
        const [last] = await tx.select({ n: sql<number>`coalesce(max(${SC.idx}), 0)` }).from(SC).where(eq(SC.jobId, id));
        let idx = last?.n ?? 0;
        for (const s of scope.scaffolds) {
          await tx.insert(SC).values({ ...this.scaffoldRow({ ...s, erectDate: null, dismantleDate: null, linkedGroup: null, dismantlePriority: null, handoverNo: '' }, job, ctx), tenantId: p.tenantId, jobId: id, idx: ++idx });
        }
        for (const bl of scope.labour) {
          const start = body.startDate ?? bl.startDate;
          const end = body.endDate ?? addDays(start, daysBetween(bl.startDate, bl.endDate));
          const [lastB] = await tx.select({ n: sql<number>`coalesce(max(${LB.idx}), 0)` }).from(LB).where(eq(LB.jobId, id));
          const [nb] = await tx.insert(LB).values({ tenantId: p.tenantId, jobId: id, idx: (lastB?.n ?? 0) + 1, startDate: start, endDate: end }).returning();
          await this.writeSlots(tx, p, nb!.id, { startDate: start, endDate: end, slots: bl.slots.map((s) => ({ trade: s.trade, shift: s.shift, qty: s.qty })) }, settings);
        }
        for (const h of scope.insulation) {
          const { id: _i, jobId: _j, tenantId: _t, items, ...header } = h;
          const [nh] = await tx.insert(IH).values({ ...header, tenantId: p.tenantId, jobId: id }).returning();
          await this.writeInsulationItems(tx, p, nh!, items.map((i) => ({ ...i, description: i.description, dims: i.dims })), job, false);
        }
        for (const h of scope.coatings) {
          const { id: _i, jobId: _j, tenantId: _t, items, ...header } = h;
          const [nh] = await tx.insert(CH).values({ ...header, tenantId: p.tenantId, jobId: id }).returning();
          await this.writeCoatingItems(tx, p, nh!, items, job, false);
        }
        await this.jobs.scopeCaptured(tx, p, job);
        await this.jobs.audit(tx, p, 'pm_scope.copied', id, { job: this.jobs.ref(job), from: this.jobs.ref(src), mode: body.mode });
        return this.summary(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Empty the scope; a job past scoping goes back to scoping. */
  @Post('jobs/:id/clear-scope')
  @Permission('jobs.edit')
  async clearScope(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const job = await this.editable(tx, p, id);
      await this.clear(tx, id);
      await this.jobs.audit(tx, p, 'pm_scope.cleared', id, { job: this.jobs.ref(job) });
      return this.summary(tx, id);
    });
  }

  /**
   * Maintenance: work the measures and manhour allowances out again with the
   * current settings, for every job whose scope can still change (after a
   * change to factors or complexity classes).
   */
  @Post('work/maintenance/remeasure-scope')
  @Permission('pm.setup')
  remeasure(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const jobs = await tx.select().from(schema.pmJobs).where(inArray(schema.pmJobs.status, SCOPE_EDITABLE));
      const out = { jobs: 0, scaffolds: 0, insulation: 0, coatings: 0 };
      for (const job of jobs) {
        const ctx = await this.context(tx, job);
        const scaffolds = await tx.select().from(SC).where(eq(SC.jobId, job.id));
        const groups = new Set<string>();
        for (const s of scaffolds) {
          if (s.linkedGroup) groups.add(s.linkedGroup);
          else await tx.update(SC).set(this.scaffoldRow(s, job, ctx)).where(eq(SC.id, s.id));
        }
        for (const g of groups) await this.retypeGroup(tx, g, job, ctx);
        for (const h of await tx.select().from(IH).where(eq(IH.jobId, job.id))) {
          const items = await tx.select().from(II).where(eq(II.headerId, h.id));
          await this.writeInsulationItems(tx, p, h, items, job, true);
          out.insulation += items.length;
        }
        for (const h of await tx.select().from(CH).where(eq(CH.jobId, job.id))) {
          const items = await tx.select().from(CI).where(eq(CI.headerId, h.id));
          await this.writeCoatingItems(tx, p, h, items, job, true);
          out.coatings += items.length;
        }
        out.scaffolds += scaffolds.length;
        out.jobs++;
      }
      await this.jobs.audit(tx, p, 'pm_maintenance.remeasured', p.tenantId, out);
      return out;
    });
  }

  // ================================================================ helpers

  private async editable(tx: Tx, p: Principal, jobId: string) {
    const job = await this.jobs.job(tx, p, jobId);
    if (PRICING_LOCKED.includes(job.status as JobStatus)) throw new BadRequestException('The scope is locked while an approval is open');
    if (!SCOPE_EDITABLE.includes(job.status as JobStatus)) throw new BadRequestException(`The scope cannot change while the job is ${this.jobs.statusLabel(job.status).toLowerCase()}: reopen the scope first`);
    return job;
  }

  private async context(tx: Tx, job: PmJob) {
    const settings = await this.jobs.settings(tx);
    const [u] = job.unitId ? await tx.select({ complexity: UN.complexityClass }).from(UN).where(eq(UN.id, job.unitId)) : [];
    return { settings, complexity: u?.complexity ?? '' };
  }

  /** Fill dates, measure, and set the allowance; type follows the linked group when there is one. */
  private scaffoldRow(f: Partial<z.infer<typeof ScaffoldFields>> & { linkedGroup?: string | null; scaffoldType?: string }, job: PmJob, ctx: { settings: WorkSettings; complexity: string }, groupTypeOverride?: string) {
    const settings = ctx.settings;
    const dates = resolveHireDates({ erectDate: f.erectDate ?? null, dismantleDate: f.dismantleDate ?? null }, today(), settings);
    if (f.greenTagDate && f.greenTagDate < dates.erectDate) throw new BadRequestException('The green tag date cannot be before the erect date');
    const input = { length: f.length ?? 0, width: f.width ?? 0, height: f.height ?? 0, agl: f.agl ?? 0, pfNumber: f.pfNumber ?? 1, platformLength: f.platformLength ?? null, platformWidth: f.platformWidth ?? null, ...dates };
    const own = scaffoldType(input, settings.scaffold.towerMaxSide);
    const m = measureScaffold(input, settings, (groupTypeOverride as typeof own | undefined) ?? (f.linkedGroup ? ((f.scaffoldType as typeof own | undefined) ?? own) : own));
    return {
      description: f.description ?? '',
      length: String(input.length),
      width: String(input.width),
      height: String(input.height),
      agl: String(input.agl),
      pfNumber: input.pfNumber,
      platformLength: f.platformLength ?? null,
      platformWidth: f.platformWidth ?? null,
      erectDate: dates.erectDate,
      dismantleDate: dates.dismantleDate,
      greenTagDate: f.greenTagDate ?? null,
      cleaning: f.cleaning ?? false,
      confinedSpace: f.confinedSpace ?? false,
      corrosionProtection: f.corrosionProtection ?? false,
      dryRate: f.dryRate ?? false,
      bonusDryRate: f.bonusDryRate ?? false,
      invoiceType: f.invoiceType ?? 'bhd',
      dismantlePriority: f.dismantlePriority ?? null,
      handoverNo: f.handoverNo ?? '',
      linkedGroup: f.linkedGroup ?? null,
      ...m,
      budgetedManhours: scaffoldManhours(m, { priority: job.priority, confined: f.confinedSpace ?? false, complexityClass: ctx.complexity }, settings),
    };
  }

  private async retypeGroup(tx: Tx, group: string, job: PmJob, ctx: { settings: WorkSettings; complexity: string }) {
    const members = await tx.select().from(SC).where(eq(SC.linkedGroup, group));
    if (members.length === 1) {
      await tx.update(SC).set(this.scaffoldRow({ ...members[0]!, linkedGroup: null }, job, ctx)).where(eq(SC.id, members[0]!.id));
      return;
    }
    const own = members.map((m) => scaffoldType(m, ctx.settings.scaffold.towerMaxSide));
    const map = groupType(own);
    for (let i = 0; i < members.length; i++) await tx.update(SC).set(this.scaffoldRow(members[i]!, job, ctx, map(own[i]!))).where(eq(SC.id, members[i]!.id));
  }

  private async writeSlots(tx: Tx, p: Principal, blockId: string, body: z.infer<typeof LabourBody>, settings: WorkSettings) {
    if (body.endDate < body.startDate) throw new BadRequestException('The labour block ends before it starts');
    const holidays = new Set((await tx.select({ day: schema.pmPublicHolidays.day }).from(schema.pmPublicHolidays)).map((h) => h.day));
    for (const s of body.slots) {
      const [slot] = await tx.insert(LS).values({ tenantId: p.tenantId, blockId, trade: s.trade, shift: s.shift, qty: s.qty }).returning();
      const days: { date: string; hours: number; nt?: number; ot?: number; dt?: number }[] = s.days ?? [];
      if (!s.days && s.hoursPerDay) {
        for (let d = body.startDate; d <= body.endDate; d = addDays(d, 1)) {
          const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
          if (dow >= 1 && dow <= 5) days.push({ date: d, hours: s.hoursPerDay });
        }
      }
      const rows = days
        .filter((d) => d.date >= body.startDate && d.date <= body.endDate && (d.hours > 0 || (d.nt ?? 0) + (d.ot ?? 0) + (d.dt ?? 0) > 0))
        .map((d) => {
          const typed = (d.nt ?? 0) + (d.ot ?? 0) + (d.dt ?? 0);
          const split = typed > 0 ? applyRateCeiling(d.date, { nt: String(d.nt ?? 0), ot: String(d.ot ?? 0), dt: String(d.dt ?? 0) }, holidays, settings) : { nt: '0', ot: '0', dt: '0' };
          if (typed > 24) throw new BadRequestException(`${d.date}: more than 24 hours in a day`);
          return { tenantId: p.tenantId, slotId: slot!.id, workDate: d.date, hours: String(typed > 0 ? typed : d.hours), ...split };
        });
      if (rows.length) await tx.insert(LD).values(rows);
    }
  }

  private async writeInsulationItems(tx: Tx, p: Principal, h: typeof IH.$inferSelect, items: z.infer<typeof InsulationItem>[] | (typeof II.$inferSelect)[], job: PmJob, replace: boolean) {
    const settings = await this.jobs.settings(tx);
    if (replace) await tx.delete(II).where(eq(II.headerId, h.id));
    if (!items.length) return;
    await tx.insert(II).values(
      items.map((raw) => {
        const it = raw as z.infer<typeof InsulationItem>;
        const area = insulationArea({ kind: it.kind, sectionType: it.sectionType ?? 'straight', qty: it.qty, lengthM: it.lengthM ?? null, areaPerUnit: it.areaPerUnit ?? null, boxLengthM: it.boxLengthM ?? null, boxCircM: it.boxCircM ?? null, shape: it.shape ?? null, dims: it.dims ?? {} }, settings);
        return {
          tenantId: p.tenantId,
          headerId: h.id,
          kind: it.kind,
          description: it.description ?? '',
          sectionType: it.sectionType ?? 'straight',
          nominalSize: it.nominalSize ?? '',
          shape: it.shape ?? null,
          qty: String(it.qty),
          lengthM: it.lengthM ?? null,
          areaPerUnit: it.areaPerUnit ?? null,
          boxLengthM: it.boxLengthM ?? null,
          boxCircM: it.boxCircM ?? null,
          dims: (it.dims ?? {}) as Record<string, string>,
          areaM2: area.toFixed(3),
          volumeM3: area.times(h.thicknessMm).div(1000).toFixed(4),
          budgetedManhours: insulationManhours(area, { action: h.scopeAction, hasCladding: Boolean(h.claddingSpec), wrapQty: h.wrapQty, confined: h.isConfined, priority: job.priority }, settings),
        };
      }),
    );
  }

  private async writeCoatingItems(tx: Tx, p: Principal, h: typeof CH.$inferSelect, items: z.infer<typeof CoatingItem>[] | (typeof CI.$inferSelect)[], job: PmJob, replace: boolean) {
    const settings = await this.jobs.settings(tx);
    if (replace) await tx.delete(CI).where(eq(CI.headerId, h.id));
    if (!items.length) return;
    await tx.insert(CI).values(
      items.map((raw) => {
        const it = raw as z.infer<typeof CoatingItem>;
        const area = coatingArea({ kind: it.kind, section: it.section, qty: it.qty, lengthM: it.lengthM ?? null, diameterInch: it.diameterInch ?? null, areaPerMetre: it.areaPerMetre ?? null, heightM: it.heightM ?? null, widthM: it.widthM ?? null, manualArea: it.manualArea ?? null, dims: it.dims ?? {} }, settings);
        const mh = coatingManhours(area, { cleaningTypes: h.cleaningTypes, application: h.application, coats: h.coats, pricingType: h.pricingType, confined: h.isConfined, priority: job.priority }, settings);
        return {
          tenantId: p.tenantId,
          headerId: h.id,
          kind: it.kind,
          section: it.section,
          description: it.description ?? '',
          qty: String(it.qty),
          lengthM: it.lengthM ?? null,
          diameterInch: it.diameterInch ?? null,
          areaPerMetre: it.areaPerMetre ?? null,
          heightM: it.heightM ?? null,
          widthM: it.widthM ?? null,
          manualArea: it.manualArea ?? null,
          dims: (it.dims ?? {}) as Record<string, string>,
          areaM2: area.toFixed(3),
          ...mh,
        };
      }),
    );
  }

  private async clear(tx: Tx, jobId: string) {
    await tx.delete(SC).where(eq(SC.jobId, jobId));
    await tx.delete(LB).where(eq(LB.jobId, jobId));
    await tx.delete(IH).where(eq(IH.jobId, jobId));
    await tx.delete(CH).where(eq(CH.jobId, jobId));
  }

  /** Everything captured, with totals the scope screens and reports show. */
  private async summary(tx: Tx, jobId: string) {
    const scope = await this.jobs.loadScope(tx, jobId);
    const sum = (xs: string[]) => xs.reduce((a, b) => a.plus(b), new Decimal(0)).toFixed(3);
    const settings = await this.jobs.settings(tx);
    const scaffoldMh = sum(scope.scaffolds.map((s) => s.budgetedManhours));
    return {
      ...scope,
      totals: {
        scaffolds: scope.scaffolds.length,
        volumeM3: sum(scope.scaffolds.map((s) => s.volumeM3)),
        areaM2: sum(scope.scaffolds.map((s) => s.areaM2)),
        tons: sum(scope.scaffolds.map((s) => s.tons)),
        erectManhours: new Decimal(scaffoldMh).times(settings.scaffold.erectShare).toFixed(3),
        dismantleManhours: new Decimal(scaffoldMh).times(1 - settings.scaffold.erectShare).toFixed(3),
        insulationAreaM2: sum(scope.insulation.flatMap((h) => h.items.map((i) => i.areaM2))),
        insulationManhours: sum(scope.insulation.flatMap((h) => h.items.map((i) => i.budgetedManhours))),
        coatingAreaM2: sum(scope.coatings.flatMap((h) => h.items.map((i) => i.areaM2))),
        cleanManhours: sum(scope.coatings.flatMap((h) => h.items.map((i) => i.cleanManhours))),
        coatManhours: sum(scope.coatings.flatMap((h) => h.items.map((i) => i.coatManhours))),
        labourHours: scope.labour.flatMap((b) => b.slots.flatMap((s) => s.days.map((d) => new Decimal(d.hours).times(s.qty)))).reduce((a, b) => a.plus(b), new Decimal(0)).toFixed(2),
      },
    };
  }
}
