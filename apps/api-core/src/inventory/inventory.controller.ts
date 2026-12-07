import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx, type UserRole } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, RequiresModule, Permission } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import type { Principal } from '../auth/auth.types';
import { LedgerService, ledgerError } from '../ledger/ledger.service';
import { ensureSystemAccounts } from '../ledger/chart';
import { countVariances, reorderSuggestions } from './calc';
import { bookableTasks, bookingResolver } from '../pm/bookings';

const IT = schema.stockItems;
const ST = schema.stores;
const BAL = schema.stockBalances;
const MV = schema.stockMovements;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const qty = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/, 'quantity as a decimal string');
const cost = z.string().regex(/^\d{1,14}(\.\d{1,4})?$/, 'unit cost as a decimal string');

const ItemBody = z.object({
  sku: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  unit: z.string().trim().min(1).max(20),
  category: z.enum(['material', 'consumable', 'ppe', 'spares', 'tools']),
  reorderLevel: qty.optional(),
  reorderQty: qty.optional(),
  isActive: z.boolean().optional(),
});
const StoreBody = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(200),
  kind: z.enum(['central', 'site']),
  projectId: z.string().uuid().nullable().optional(),
});
const Lines = z.array(z.object({ itemId: z.string().uuid(), quantity: qty.refine((v) => Number(v) > 0, 'quantity must be more than zero') })).min(1).max(200);
const IssueBody = z.object({
  storeId: z.string().uuid(),
  projectId: z.string().uuid(),
  costCodeId: z.string().uuid().optional(),
  taskId: z.string().uuid().nullable().optional(),
  movedOn: isoDate,
  issuedTo: z.string().trim().max(100).optional(),
  note: z.string().trim().max(500).optional(),
  lines: Lines,
});
const TransferBody = z.object({ fromStoreId: z.string().uuid(), toStoreId: z.string().uuid(), movedOn: isoDate, note: z.string().trim().max(500).optional(), lines: Lines });
const OpeningBody = z.object({
  storeId: z.string().uuid(),
  movedOn: isoDate,
  reference: z.string().trim().min(1).max(100),
  lines: z.array(z.object({ itemId: z.string().uuid(), quantity: qty.refine((v) => Number(v) > 0), unitCost: cost })).min(1).max(500),
});
const CountBody = z.object({
  storeId: z.string().uuid(),
  countedOn: isoDate,
  reason: z.string().trim().min(1).max(300),
  lines: z.array(z.object({ itemId: z.string().uuid(), countedQuantity: qty })).min(1).max(1000),
});

/** Storemen are usually site foremen; managing items and counts is for managers and finance. */
const STORES: UserRole[] = ['owner', 'admin', 'project_manager', 'finance', 'site_foreman'];
const MANAGERS: UserRole[] = ['owner', 'admin', 'project_manager', 'finance'];
const today = () => new Date().toISOString().slice(0, 10);
const docLabel = (n: number) => `ST-${String(n).padStart(5, '0')}`;

@Controller('inventory')
@RequiresModule('mod_procurement')
export class InventoryController {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: LedgerService,
  ) {}

  // ================================================================ items & stores

  @Get('items')
  @Permission('inventory.view')
  items(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [items, totals] = await Promise.all([
        tx.select().from(IT).orderBy(asc(IT.sku)),
        tx.select({ itemId: BAL.itemId, quantity: sql<string>`sum(${BAL.quantity})::text`, value: sql<string>`sum(${BAL.value})::numeric(18,2)::text` }).from(BAL).groupBy(BAL.itemId),
      ]);
      return items.map((i) => {
        const t = totals.find((x) => x.itemId === i.id);
        return { ...i, onHand: t?.quantity ?? '0', value: t?.value ?? '0.00' };
      });
    });
  }

  @Post('items')
  @Permission('inventory.manage')
  async addItem(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(ItemBody)) body: z.infer<typeof ItemBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [i] = await tx.insert(IT).values({ ...body, tenantId: p.tenantId }).returning();
        await this.audit(tx, p, 'stock_item.created', 'stock_item', i!.id, { sku: body.sku });
        return i;
      });
    } catch (err) {
      ledgerError(err, `SKU ${body.sku} is already used`);
    }
  }

  @Patch('items/:id')
  @Permission('inventory.manage')
  async updateItem(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ItemBody.omit({ sku: true }).partial())) body: Partial<z.infer<typeof ItemBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [i] = await tx.update(IT).set(body).where(eq(IT.id, id)).returning();
        if (!i) throw new NotFoundException('Stock item not found');
        await this.audit(tx, p, 'stock_item.updated', 'stock_item', id, { sku: i.sku, changes: body });
        return i;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Get('stores')
  @Permission('inventory.view')
  stores(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [stores, totals] = await Promise.all([
        tx.select({ s: ST, projectCode: schema.projects.code }).from(ST).leftJoin(schema.projects, eq(schema.projects.id, ST.projectId)).orderBy(asc(ST.code)),
        tx.select({ storeId: BAL.storeId, value: sql<string>`sum(${BAL.value})::numeric(18,2)::text`, lines: sql<number>`count(*) filter (where ${BAL.quantity} > 0)::int` }).from(BAL).groupBy(BAL.storeId),
      ]);
      return stores.map(({ s, projectCode }) => ({ ...s, projectCode, value: totals.find((t) => t.storeId === s.id)?.value ?? '0.00', itemsInStock: totals.find((t) => t.storeId === s.id)?.lines ?? 0 }));
    });
  }

  @Post('stores')
  @Permission('inventory.manage')
  async addStore(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(StoreBody)) body: z.infer<typeof StoreBody>) {
    if (body.kind === 'site' && !body.projectId) throw new BadRequestException('A site store belongs to a project');
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [s] = await tx.insert(ST).values({ ...body, projectId: body.kind === 'site' ? body.projectId! : null, tenantId: p.tenantId }).returning();
        await this.audit(tx, p, 'store.created', 'store', s!.id, { code: body.code, kind: body.kind });
        return s;
      });
    } catch (err) {
      ledgerError(err, `Store code ${body.code} is already used`);
    }
  }

  @Post('stores/:id/close')
  @Permission('inventory.manage')
  async closeStore(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(BAL).where(and(eq(BAL.storeId, id), sql`${BAL.quantity} > 0`));
      if (left!.n > 0) throw new BadRequestException('Transfer or issue the remaining stock before closing the store');
      const [s] = await tx.update(ST).set({ isActive: false }).where(eq(ST.id, id)).returning();
      if (!s) throw new NotFoundException('Store not found');
      await this.audit(tx, p, 'store.closed', 'store', id, { code: s.code });
      return s;
    });
  }

  // ================================================================ balances & movements

  @Get('balances')
  @Permission('inventory.view')
  balances(@CurrentUser() p: Principal, @Query('storeId') storeId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) =>
      (
        await tx
          .select({ b: BAL, sku: IT.sku, name: IT.name, unit: IT.unit, category: IT.category, reorderLevel: IT.reorderLevel, storeCode: ST.code })
          .from(BAL)
          .innerJoin(IT, eq(IT.id, BAL.itemId))
          .innerJoin(ST, eq(ST.id, BAL.storeId))
          .where(and(storeId ? eq(BAL.storeId, storeId) : undefined, sql`${BAL.quantity} > 0`))
          .orderBy(asc(ST.code), asc(IT.sku))
      ).map((r) => ({ ...r.b, sku: r.sku, name: r.name, unit: r.unit, category: r.category, reorderLevel: r.reorderLevel, storeCode: r.storeCode })),
    );
  }

  /** Tasks to issue stock to. */
  @Get('projects/:projectId/tasks')
  @Permission('inventory.view')
  tasks(@CurrentUser() p: Principal, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.db.forTenant(p.tenantId, (tx) => bookableTasks(tx, projectId));
  }

  @Get('movements')
  @Permission('inventory.view')
  movements(@CurrentUser() p: Principal, @Query('itemId') itemId?: string, @Query('storeId') storeId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) =>
      (
        await tx
          .select({ m: MV, sku: IT.sku, name: IT.name, unit: IT.unit, storeCode: ST.code, projectCode: schema.projects.code })
          .from(MV)
          .innerJoin(IT, eq(IT.id, MV.itemId))
          .innerJoin(ST, eq(ST.id, MV.storeId))
          .leftJoin(schema.projects, eq(schema.projects.id, MV.projectId))
          .where(and(itemId ? eq(MV.itemId, itemId) : undefined, storeId ? eq(MV.storeId, storeId) : undefined))
          .orderBy(desc(MV.movedOn), desc(MV.createdAt))
          .limit(500)
      ).map((r) => ({ ...r.m, document: docLabel(r.m.docNo), sku: r.sku, name: r.name, unit: r.unit, storeCode: r.storeCode, projectCode: r.projectCode })),
    );
  }

  // ================================================================ issue, return, transfer, count

  /** Issue to a project cost code: costs the project at average cost, Dr materials / Cr inventory. */
  @Post('issues')
  @Permission('inventory.move')
  issue(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(IssueBody)) body: z.infer<typeof IssueBody>) {
    return this.projectMovement(p, body, 'issue');
  }

  /** Unused stock back from site into a store, at the store's current average cost. */
  @Post('returns')
  @Permission('inventory.move')
  returnStock(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(IssueBody)) body: z.infer<typeof IssueBody>) {
    return this.projectMovement(p, body, 'return');
  }

  @Post('transfers')
  @Permission('inventory.move')
  async transfer(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(TransferBody)) body: z.infer<typeof TransferBody>) {
    if (body.fromStoreId === body.toStoreId) throw new BadRequestException('Choose two different stores');
    if (body.movedOn > today()) throw new BadRequestException('Stock movements cannot be dated in the future');
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const docNo = await this.ledger.nextNo(tx, 'stock_doc');
        for (const l of body.lines) {
          const [out] = await tx
            .insert(MV)
            .values({ tenantId: p.tenantId, docNo, itemId: l.itemId, storeId: body.fromStoreId, kind: 'transfer_out', quantity: `-${l.quantity}`, movedOn: body.movedOn, otherStoreId: body.toStoreId, note: body.note ?? null, createdBy: p.userId })
            .returning();
          // The receiving store takes the stock at exactly the value that left the sending store.
          const unitCost = new Decimal(out!.value!).negated().dividedBy(l.quantity).toDecimalPlaces(4).toFixed(4);
          await tx.insert(MV).values({ tenantId: p.tenantId, docNo, itemId: l.itemId, storeId: body.toStoreId, kind: 'transfer_in', quantity: l.quantity, unitCost, movedOn: body.movedOn, otherStoreId: body.fromStoreId, note: body.note ?? null, createdBy: p.userId });
        }
        await this.audit(tx, p, 'stock.transferred', 'store', body.fromStoreId, { document: docLabel(docNo), to: body.toStoreId, lines: body.lines.length });
        return { document: docLabel(docNo) };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /**
   * Opening balances or stock found on site, at a stated unit cost. No ledger
   * entry: opening stock is brought into the books with a manual journal.
   */
  @Post('opening')
  @Permission('inventory.opening')
  async opening(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(OpeningBody)) body: z.infer<typeof OpeningBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const docNo = await this.ledger.nextNo(tx, 'stock_doc');
        await tx.insert(MV).values(body.lines.map((l) => ({ tenantId: p.tenantId, docNo, itemId: l.itemId, storeId: body.storeId, kind: 'receipt' as const, quantity: l.quantity, unitCost: l.unitCost, movedOn: body.movedOn, reference: body.reference, createdBy: p.userId })));
        await this.audit(tx, p, 'stock.opening', 'store', body.storeId, { document: docLabel(docNo), reference: body.reference, lines: body.lines.length });
        return { document: docLabel(docNo) };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Stocktake: record what was counted; the differences post as adjustments (Dr/Cr stock losses). */
  @Post('counts')
  @Permission('inventory.manage')
  async count(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(CountBody)) body: z.infer<typeof CountBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const bal = await tx.select().from(BAL).where(eq(BAL.storeId, body.storeId));
        const variances = countVariances(body.lines, bal.map((b) => ({ itemId: b.itemId, quantity: b.quantity, avgCost: b.avgCost })));
        if (!variances.length) return { document: null, adjustments: 0, value: '0.00' };
        const docNo = await this.ledger.nextNo(tx, 'stock_doc');
        let total = new Decimal(0);
        for (const v of variances) {
          const [m] = await tx
            .insert(MV)
            .values({ tenantId: p.tenantId, docNo, itemId: v.itemId, storeId: body.storeId, kind: 'adjustment', quantity: v.difference, unitCost: v.difference.startsWith('-') ? null : v.unitCost, movedOn: body.countedOn, reference: 'Stocktake', note: body.reason, createdBy: p.userId })
            .returning();
          total = total.plus(m!.value!);
        }
        if (!total.isZero() && (await ensureSystemAccounts(tx, p.tenantId, ['inventory', 'stock_adjustments']))) {
          const keys = await this.ledger.systemAccounts(tx, ['inventory', 'stock_adjustments']);
          await this.ledger.post(tx, p, { entryDate: body.countedOn, description: `Stocktake ${docLabel(docNo)}: ${body.reason}`.slice(0, 300), source: 'stores' }, [
            { accountId: keys.inventory, amount: total.toFixed(2), description: 'Stock count variance' },
            { accountId: keys.stock_adjustments, amount: total.negated().toFixed(2), description: 'Stock count variance' },
          ]);
        }
        await this.audit(tx, p, 'stock.counted', 'store', body.storeId, { document: docLabel(docNo), adjustments: variances.length, value: total.toFixed(2), reason: body.reason });
        return { document: docLabel(docNo), adjustments: variances.length, value: total.toFixed(2) };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ reports

  @Get('reports/reorder')
  @Permission('inventory.view')
  reorder(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [items, totals] = await Promise.all([
        tx.select().from(IT).where(eq(IT.isActive, true)),
        tx.select({ itemId: BAL.itemId, quantity: sql<string>`sum(${BAL.quantity})::text` }).from(BAL).groupBy(BAL.itemId),
      ]);
      return reorderSuggestions(items, totals);
    });
  }

  @Get('reports/valuation')
  @Permission('inventory.view')
  valuation(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx
        .select({ storeId: ST.id, code: ST.code, name: ST.name, category: IT.category, value: sql<string>`sum(${BAL.value})::numeric(18,2)::text` })
        .from(BAL)
        .innerJoin(ST, eq(ST.id, BAL.storeId))
        .innerJoin(IT, eq(IT.id, BAL.itemId))
        .groupBy(ST.id, ST.code, ST.name, IT.category)
        .orderBy(asc(ST.code));
      const total = rows.reduce((s, r) => s.plus(r.value), new Decimal(0));
      return { rows, total: total.toFixed(2) };
    });
  }

  // ================================================================ helpers

  private audit(tx: Tx, p: Principal, action: string, entityType: string, entityId: string, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType, entityId, payload });
  }

  private async projectMovement(p: Principal, body: z.infer<typeof IssueBody>, kind: 'issue' | 'return') {
    if (body.movedOn > today()) throw new BadRequestException('Stock movements cannot be dated in the future');
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const docNo = await this.ledger.nextNo(tx, 'stock_doc');
        const [project] = await tx.select({ code: schema.projects.code }).from(schema.projects).where(eq(schema.projects.id, body.projectId));
        if (!project) throw new BadRequestException('Unknown project');
        const { costCodeId, taskId } = await bookingResolver(tx)(body);
        let total = new Decimal(0);
        const lines: { sku: string; quantity: string; value: string }[] = [];
        for (const l of body.lines) {
          // Returns come back at the store's current average cost (or zero cost if the store has none).
          let unitCost: string | null = null;
          if (kind === 'return') {
            const [b] = await tx.select({ avgCost: BAL.avgCost }).from(BAL).where(and(eq(BAL.itemId, l.itemId), eq(BAL.storeId, body.storeId)));
            unitCost = b?.avgCost ?? '0';
          }
          const [m] = await tx
            .insert(MV)
            .values({
              tenantId: p.tenantId,
              docNo,
              itemId: l.itemId,
              storeId: body.storeId,
              kind,
              quantity: kind === 'issue' ? `-${l.quantity}` : l.quantity,
              unitCost,
              movedOn: body.movedOn,
              projectId: body.projectId,
              costCodeId,
              taskId,
              reference: body.issuedTo ?? null,
              note: body.note ?? null,
              createdBy: p.userId,
            })
            .returning();
          const [item] = await tx.select({ sku: IT.sku, name: IT.name }).from(IT).where(eq(IT.id, l.itemId));
          // Cost to the project: positive for an issue, negative for a return.
          const projectCost = new Decimal(m!.value!).negated();
          total = total.plus(projectCost);
          lines.push({ sku: item!.sku, quantity: l.quantity, value: projectCost.toFixed(2) });
          if (!projectCost.isZero()) {
            await tx.insert(schema.costEntries).values({
              tenantId: p.tenantId,
              projectId: body.projectId,
              costCodeId,
              taskId,
              entryDate: body.movedOn,
              category: 'material',
              description: `${kind === 'issue' ? 'Issued from stores' : 'Returned to stores'}: ${l.quantity} × ${item!.name}`.slice(0, 300),
              amount: projectCost.toFixed(2),
              reference: docLabel(docNo),
              source: 'stores',
              sourceId: m!.id,
              createdBy: p.userId,
            });
          }
        }
        if (!total.isZero() && (await ensureSystemAccounts(tx, p.tenantId, ['inventory', 'cost_material']))) {
          const keys = await this.ledger.systemAccounts(tx, ['inventory', 'cost_material']);
          await this.ledger.post(tx, p, { entryDate: body.movedOn, description: `${kind === 'issue' ? 'Stores issue' : 'Stores return'} ${docLabel(docNo)} to ${project.code}`, source: 'stores' }, [
            { accountId: keys.cost_material, amount: total.toFixed(2), projectId: body.projectId, description: 'Materials from stores' },
            { accountId: keys.inventory, amount: total.negated().toFixed(2), description: 'Inventory' },
          ]);
        }
        await this.audit(tx, p, `stock.${kind === 'issue' ? 'issued' : 'returned'}`, 'project', body.projectId, { document: docLabel(docNo), storeId: body.storeId, costCodeId, taskId, issuedTo: body.issuedTo ?? null, lines, total: total.toFixed(2) });
        return { document: docLabel(docNo), total: total.toFixed(2), lines };
      });
    } catch (err) {
      ledgerError(err);
    }
  }
}
