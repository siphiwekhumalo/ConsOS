import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx, type UserRole } from '@constructos/db';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, RequiresModule, Permission } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import type { Principal } from '../auth/auth.types';
import { ledgerError } from '../ledger/ledger.service';
import { buildUp, priceLines, type RateSettings } from './calc';

const RI = schema.rateItems;
const ES = schema.estimatingSettings;
const TO = schema.takeoffs;
const TL = schema.takeoffLines;
const EST = schema.estimates;

const COMMERCIAL: UserRole[] = ['owner', 'admin', 'project_manager', 'finance'];
const MANAGERS: UserRole[] = ['owner', 'admin', 'project_manager'];
const money = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'amount as a decimal string');
const pct = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).refine((v) => Number(v) <= 100, 'at most 100');
const DEFAULT_LOADINGS: Record<string, number> = { Gauteng: 0, Mpumalanga: 4, Limpopo: 6, 'North West': 5, 'Free State': 5, 'KwaZulu-Natal': 3, 'Eastern Cape': 6, 'Western Cape': 4, 'Northern Cape': 9 };

const RateBody = z.object({
  code: z.string().trim().min(1).max(30),
  description: z.string().trim().min(1).max(300),
  unit: z.string().trim().min(1).max(20),
  category: z.enum(['insulation', 'cladding', 'scaffolding', 'access', 'refractory', 'preliminaries', 'other']),
  labourHours: z.string().regex(/^\d{1,7}(\.\d{1,3})?$/),
  materialCost: money,
  wastePct: pct,
  plantCost: money,
  subcontractCost: money,
  notes: z.string().max(2000).optional(),
  isActive: z.boolean().optional(),
});
const SettingsBody = z.object({
  labourRate: money,
  overheadPct: pct,
  profitPct: pct,
  regionLoadings: z.record(z.string().min(1).max(50), z.number().min(0).max(100)).refine((r) => Object.keys(r).length > 0 && Object.keys(r).length <= 30),
}).partial();
const TakeoffBody = z.object({ estimateId: z.string().uuid(), title: z.string().trim().min(1).max(200), drawingRef: z.string().trim().max(100).optional(), region: z.string().trim().min(1).max(50) });
const TakeoffLine = z.object({ rateItemId: z.string().uuid(), location: z.string().trim().max(200).optional(), quantity: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/).refine((v) => Number(v) > 0, 'quantity must be more than zero') });

/**
 * Estimating: the unit-rate library with build-ups, and takeoff sheets that
 * measure quantities against it and price them into an estimate's lines.
 */
@Controller('estimating')
@RequiresModule('mod_estimating')
export class EstimatingController {
  constructor(private readonly db: DatabaseService) {}

  @Get('settings')
  @Permission('estimating.view')
  settings(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) => this.loadSettings(tx));
  }

  @Patch('settings')
  @Permission('estimating.settings')
  async updateSettings(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(SettingsBody)) body: z.infer<typeof SettingsBody>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await tx.insert(ES).values({ tenantId: p.tenantId, regionLoadings: DEFAULT_LOADINGS, ...body }).onConflictDoUpdate({ target: ES.tenantId, set: { ...body, updatedAt: new Date() } });
      await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'estimating.settings_updated', entityType: 'tenant', entityId: p.tenantId, payload: body });
      return this.loadSettings(tx);
    });
  }

  /** The library with each rate built up for a region. */
  @Get('rates')
  @Permission('estimating.view')
  rates(@CurrentUser() p: Principal, @Query('region') region?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [settings, items, used] = await Promise.all([
        this.loadSettings(tx),
        tx.select().from(RI).orderBy(asc(RI.category), asc(RI.code)),
        tx.select({ id: TL.rateItemId, n: sql<number>`count(*)::int` }).from(TL).groupBy(TL.rateItemId),
      ]);
      const r = region ?? 'Gauteng';
      return { region: r, settings, items: items.map((i) => ({ ...i, buildUp: buildUp(i, settings, r), usedIn: used.find((u) => u.id === i.id)?.n ?? 0 })) };
    });
  }

  @Post('rates')
  @Permission('estimating.edit')
  async addRate(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(RateBody)) body: z.infer<typeof RateBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [i] = await tx.insert(RI).values({ ...body, notes: body.notes ?? '', tenantId: p.tenantId }).returning();
        await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'rate_item.created', entityType: 'rate_item', entityId: i!.id, payload: { code: body.code } });
        return i;
      });
    } catch (err) {
      ledgerError(err, `Rate code ${body.code} is already in the library`);
    }
  }

  @Patch('rates/:id')
  @Permission('estimating.edit')
  async updateRate(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(RateBody.partial())) body: Partial<z.infer<typeof RateBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [i] = await tx.update(RI).set(body).where(eq(RI.id, id)).returning();
        if (!i) throw new NotFoundException('Rate not found');
        await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'rate_item.updated', entityType: 'rate_item', entityId: id, payload: { code: i.code, changes: body } });
        return i;
      });
    } catch (err) {
      ledgerError(err, `Rate code ${body.code} is already in the library`);
    }
  }

  @Delete('rates/:id')
  @Permission('estimating.edit')
  async deleteRate(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [used] = await tx.select({ n: sql<number>`count(*)::int` }).from(TL).where(eq(TL.rateItemId, id));
      if (used!.n > 0) throw new ConflictException('This rate is used in a takeoff; make it inactive instead');
      const [i] = await tx.delete(RI).where(eq(RI.id, id)).returning();
      if (!i) throw new NotFoundException('Rate not found');
      await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'rate_item.deleted', entityType: 'rate_item', entityId: id, payload: { code: i.code } });
      return { deleted: true };
    });
  }

  // ================================================================ takeoffs

  @Get('takeoffs')
  @Permission('estimating.view')
  takeoffs(@CurrentUser() p: Principal, @Query('estimateId') estimateId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx
        .select({ t: TO, estimateRef: EST.ref, estimateTitle: EST.title, stage: EST.stage })
        .from(TO)
        .innerJoin(EST, eq(EST.id, TO.estimateId))
        .where(estimateId ? eq(TO.estimateId, estimateId) : undefined)
        .orderBy(desc(TO.createdAt));
      const settings = await this.loadSettings(tx);
      const lines = rows.length ? await tx.select({ l: TL, r: RI }).from(TL).innerJoin(RI, eq(RI.id, TL.rateItemId)).where(inArray(TL.takeoffId, rows.map((r) => r.t.id))) : [];
      return rows.map(({ t, ...e }) => {
        const mine = lines.filter((x) => x.l.takeoffId === t.id).map((x) => ({ quantity: x.l.quantity, ...buildUp(x.r, settings, t.region) }));
        return { ...t, ...e, lines: mine.length, ...priceLines(mine) };
      });
    });
  }

  @Get('takeoffs/:id')
  @Permission('estimating.view')
  takeoff(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) => this.loadTakeoff(tx, id));
  }

  @Post('takeoffs')
  @Permission('estimating.edit')
  async addTakeoff(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(TakeoffBody)) body: z.infer<typeof TakeoffBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [t] = await tx.insert(TO).values({ ...body, drawingRef: body.drawingRef ?? null, tenantId: p.tenantId, createdBy: p.userId }).returning();
        await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'takeoff.created', entityType: 'estimate', entityId: body.estimateId, payload: { title: body.title, drawingRef: body.drawingRef ?? null } });
        return this.loadTakeoff(tx, t!.id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Post('takeoffs/:id/lines')
  @Permission('estimating.edit')
  async addLine(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(TakeoffLine)) body: z.infer<typeof TakeoffLine>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await tx.insert(TL).values({ ...body, location: body.location ?? '', tenantId: p.tenantId, takeoffId: id });
        return this.loadTakeoff(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('takeoffs/:id/lines/:lineId')
  @Permission('estimating.edit')
  async removeLine(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await tx.delete(TL).where(and(eq(TL.id, lineId), eq(TL.takeoffId, id)));
        return this.loadTakeoff(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /**
   * Price the takeoff into its estimate: one estimate line per measured item, at
   * the library's sell rate (our tender price) and cost rate (internal). The
   * takeoff is then frozen. Only while the estimate is still being worked on.
   */
  @Post('takeoffs/:id/price')
  @Permission('estimating.edit')
  async price(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const t = await this.loadTakeoff(tx, id);
        if (t.status === 'priced') throw new ConflictException('This takeoff is already priced into the estimate');
        if (!t.items.length) throw new BadRequestException('Measure at least one item first');
        const [e] = await tx.select({ stage: EST.stage }).from(EST).where(eq(EST.id, t.estimateId));
        if (e!.stage !== 'intake' && e!.stage !== 'technical_review') throw new ConflictException('The estimate is with the client or locked; its lines can no longer change');
        const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(TO).where(and(eq(TO.estimateId, t.estimateId), eq(TO.status, 'priced')))) as [{ n: number }];
        const prefix = `T${n + 1}`;
        await tx.insert(schema.estimateLines).values(
          t.items.map((l, i) => ({
            tenantId: p.tenantId,
            estimateId: t.estimateId,
            lineNo: `${prefix}.${i + 1}`,
            description: `${l.description}${l.location ? ` (${l.location})` : ''}`.slice(0, 500),
            unit: l.unit,
            clientQty: l.quantity,
            clientRate: l.sellRate,
            internalQty: l.quantity,
            internalRate: l.costRate,
            source: 'takeoff',
          })),
        );
        await tx.update(TO).set({ status: 'priced', pricedAt: new Date() }).where(eq(TO.id, id));
        await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'takeoff.priced', entityType: 'estimate', entityId: t.estimateId, payload: { takeoff: t.title, lines: t.items.length, sell: t.totals.sell, cost: t.totals.cost } });
        return this.loadTakeoff(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ helpers

  private async loadSettings(tx: Tx): Promise<RateSettings & { updatedAt: Date | null }> {
    const [s] = await tx.select().from(ES);
    return { labourRate: s?.labourRate ?? '185.00', overheadPct: s?.overheadPct ?? '12.00', profitPct: s?.profitPct ?? '10.00', regionLoadings: s?.regionLoadings ?? DEFAULT_LOADINGS, updatedAt: s?.updatedAt ?? null };
  }

  private async loadTakeoff(tx: Tx, id: string) {
    const [row] = await tx.select({ t: TO, estimateRef: EST.ref, estimateTitle: EST.title, stage: EST.stage }).from(TO).innerJoin(EST, eq(EST.id, TO.estimateId)).where(eq(TO.id, id));
    if (!row) throw new NotFoundException('Takeoff not found');
    const settings = await this.loadSettings(tx);
    const lines = await tx.select({ l: TL, r: RI }).from(TL).innerJoin(RI, eq(RI.id, TL.rateItemId)).where(eq(TL.takeoffId, id)).orderBy(asc(RI.code));
    const items = lines.map(({ l, r }) => {
      const b = buildUp(r, settings, row.t.region);
      return { id: l.id, rateItemId: r.id, code: r.code, description: r.description, unit: r.unit, location: l.location, quantity: l.quantity, costRate: b.costRate, sellRate: b.sellRate, cost: (Number(l.quantity) * Number(b.costRate)).toFixed(2), sell: (Number(l.quantity) * Number(b.sellRate)).toFixed(2) };
    });
    return { ...row.t, estimateRef: row.estimateRef, estimateTitle: row.estimateTitle, stage: row.stage, items, totals: priceLines(items) };
  }
}
