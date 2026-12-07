import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, RequiresModule, Permission } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import type { Principal } from '../auth/auth.types';
import { can } from '../auth/permissions';
import { ledgerError } from '../ledger/ledger.service';
import { canApproveOrder } from './calc';
import { changeRef, commitmentStory, priceOrderChange, type OrderLineNow } from './change-orders';
import { poLabel } from './orders.service';

const CC = schema.commitmentChanges;
const CCL = schema.commitmentChangeLines;
const SC = schema.subcontracts;
const PO = schema.purchaseOrders;
const POL = schema.purchaseOrderLines;
const GRL = schema.goodsReceiptLines;
const V = schema.variations;
const S = schema.suppliers;
const CODES = schema.costCodes;

const qty = z.string().regex(/^\d{1,15}(\.\d{1,3})?$/, 'quantity as a decimal string');
const price = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, 'price as a decimal string');
const signedAmount = z.string().regex(/^-?\d{1,16}(\.\d{1,2})?$/, 'amount as a decimal string, e.g. "-1250.00"');

const Line = z.object({
  /** An existing order line to change; leave out for a new line. */
  poLineId: z.string().uuid().nullable().optional(),
  description: z.string().trim().min(1).max(300).nullable().optional(),
  unit: z.string().trim().min(1).max(20).nullable().optional(),
  quantity: qty.refine((v) => !/^0+(\.0+)?$/.test(v), 'quantity must be more than zero'),
  unitPrice: price,
  vatRate: z.enum(['0', '15']).nullable().optional(),
  costCodeId: z.string().uuid().nullable().optional(),
  category: z.enum(['labour', 'material', 'plant', 'subcontract', 'overhead', 'other']).nullable().optional(),
});
const ChangeBody = z
  .object({
    subcontractId: z.string().uuid().optional(),
    poId: z.string().uuid().optional(),
    variationId: z.string().uuid().nullable().optional(),
    description: z.string().trim().min(1).max(2000),
    /** Subcontracts: the change in value excl. VAT (negative for an omission). */
    amount: signedAmount.optional(),
    /** Orders: changed and new lines. */
    lines: z.array(Line).max(50).optional(),
  })
  .refine((b) => Boolean(b.subcontractId) !== Boolean(b.poId), 'choose a subcontract or a purchase order');
const ChangePatch = z.object({
  variationId: z.string().uuid().nullable().optional(),
  description: z.string().trim().min(1).max(2000).optional(),
  amount: signedAmount.optional(),
  lines: z.array(Line).max(50).optional(),
});
const Transition = z.object({
  to: z.enum(['draft', 'submitted', 'approved', 'rejected']),
  note: z.string().trim().max(2000).optional(),
});
const ListQuery = z.object({
  projectId: z.string().uuid().optional(),
  subcontractId: z.string().uuid().optional(),
  poId: z.string().uuid().optional(),
});

type Change = typeof CC.$inferSelect;
type LineInput = z.infer<typeof Line>;

/**
 * Change orders on commitments: the only way to change an active subcontract's
 * value or an approved order's lines. Approval (within the same limits as
 * approving an order) applies the change in the database.
 */
@Controller('procurement/change-orders')
@RequiresModule('mod_procurement')
export class ChangeOrdersController {
  constructor(private readonly db: DatabaseService) {}

  @Get()
  @Permission('procurement.view')
  list(@CurrentUser() p: Principal, @Query() q: Record<string, string>) {
    const f = ListQuery.safeParse(q);
    if (!f.success) throw new BadRequestException('Filter by projectId, subcontractId or poId');
    return this.db.forTenant(p.tenantId, (tx) => this.load(tx, f.data));
  }

  @Post()
  @Permission('procurement.order')
  async create(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(ChangeBody)) body: z.infer<typeof ChangeBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const target = await this.target(tx, p, { subcontractId: body.subcontractId ?? null, poId: body.poId ?? null });
        const priced = await this.price(tx, target, body.amount, body.lines);
        const [last] = await tx.select({ no: CC.changeNo }).from(CC).where(eq(CC.projectId, target.projectId)).orderBy(desc(CC.changeNo)).limit(1);
        const changeNo = (last?.no ?? 0) + 1;
        const [c] = await tx
          .insert(CC)
          .values({
            tenantId: p.tenantId,
            projectId: target.projectId,
            changeNo,
            subcontractId: body.subcontractId ?? null,
            poId: body.poId ?? null,
            variationId: body.variationId ?? null,
            description: body.description,
            amount: priced.amount,
            createdBy: p.userId,
          })
          .returning();
        await this.writeLines(tx, p, c!.id, body.lines);
        await this.audit(tx, p, 'change_order.created', c!.id, { ref: changeRef(changeNo), target: target.label, amount: priced.amount });
        return { ...(await this.load(tx, this.filterFor(c!))), created: { id: c!.id, ref: changeRef(changeNo) } };
      });
    } catch (err) {
      ledgerError(err, 'That change order number is taken; try again');
    }
  }

  @Patch(':id')
  @Permission('procurement.order')
  async update(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ChangePatch)) body: z.infer<typeof ChangePatch>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const c = await this.change(tx, id);
        if (c.status !== 'draft') throw new ConflictException(`${changeRef(c.changeNo)} is ${c.status}; return it to draft first`);
        const target = await this.target(tx, p, c);
        const set: Partial<typeof CC.$inferInsert> = {};
        if (body.description !== undefined) set.description = body.description;
        if (body.variationId !== undefined) set.variationId = body.variationId;
        if (body.amount !== undefined || body.lines !== undefined) {
          set.amount = (await this.price(tx, target, body.amount ?? c.amount, body.lines)).amount;
        }
        if (Object.keys(set).length) await tx.update(CC).set(set).where(eq(CC.id, id));
        if (body.lines) {
          await tx.delete(CCL).where(eq(CCL.changeId, id));
          await this.writeLines(tx, p, id, body.lines);
        }
        await this.audit(tx, p, 'change_order.updated', id, { ref: changeRef(c.changeNo), changes: body });
        return this.load(tx, this.filterFor(c));
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete(':id')
  @Permission('procurement.order')
  async remove(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const c = await this.change(tx, id);
        await this.target(tx, p, c);
        await tx.delete(CC).where(eq(CC.id, id));
        await this.audit(tx, p, 'change_order.deleted', id, { ref: changeRef(c.changeNo) });
        return this.load(tx, this.filterFor(c));
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** draft → submitted → approved (applied) or rejected; submitted → draft to edit. */
  @Post(':id/transition')
  @HttpCode(200)
  @Permission('procurement.order')
  async transition(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Transition)) body: z.infer<typeof Transition>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const c = await this.change(tx, id);
        const ref = changeRef(c.changeNo);
        const target = await this.target(tx, p, c);
        const key = `${c.status}>${body.to}`;
        if (!['draft>submitted', 'submitted>draft', 'submitted>approved', 'submitted>rejected'].includes(key)) {
          throw new ConflictException(`Cannot move ${ref} from ${c.status} to ${body.to}`);
        }
        const set: Partial<typeof CC.$inferInsert> = { status: body.to };
        if (body.to === 'submitted') {
          if (c.poId) {
            const lines = await tx.select().from(CCL).where(eq(CCL.changeId, id));
            const priced = await this.price(tx, target, undefined, lines.map(fromRow));
            set.amount = priced.amount; // deliveries since drafting can change nothing but the check
          } else if (new Decimal(c.amount).isZero()) {
            throw new BadRequestException('Enter the change in value before submitting');
          }
          set.submittedAt = new Date();
        }
        if (body.to === 'approved' || body.to === 'rejected') {
          const [s] = await tx.select().from(schema.procurementSettings);
          const check = canApproveOrder(p.role, new Decimal(c.amount).abs().toFixed(2), s?.pmApprovalLimit ?? '50000.00', c.createdBy === p.userId);
          if (!check.ok) throw new ForbiddenException(check.reason?.replace('approve an order you raised', 'decide a change order you raised').replace('Orders over', 'Changes over'));
          if (body.to === 'rejected' && !body.note) throw new BadRequestException('Give the reason for rejecting it');
          set.decidedAt = sql`now()` as unknown as Date; // the database applies only a change approved in this transaction
          set.decidedBy = p.userId;
          set.decisionNote = body.note ?? null;
        }
        await tx.update(CC).set(set).where(eq(CC.id, id));
        await this.audit(tx, p, `change_order.${body.to}`, id, { ref, target: target.label, from: c.status, to: body.to, amount: set.amount ?? c.amount, note: body.note ?? null });
        return this.load(tx, this.filterFor(c));
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ helpers

  private filterFor(c: Pick<Change, 'subcontractId' | 'poId'>) {
    return c.subcontractId ? { subcontractId: c.subcontractId } : { poId: c.poId! };
  }

  /** The subcontract or order, checked for the caller's rights over it. */
  private async target(tx: Tx, p: Principal, c: { subcontractId: string | null; poId: string | null }) {
    if (c.subcontractId) {
      if (!can(p, 'subcontracts.edit')) throw new ForbiddenException('Your role cannot change subcontracts');
      const [sc] = await tx.select().from(SC).where(eq(SC.id, c.subcontractId));
      if (!sc) throw new NotFoundException('Subcontract not found');
      return { kind: 'subcontract' as const, id: sc.id, projectId: sc.projectId, label: sc.ref, status: sc.status, value: sc.contractValue };
    }
    const [po] = await tx.select().from(PO).where(eq(PO.id, c.poId!));
    if (!po) throw new NotFoundException('Purchase order not found');
    if (!po.projectId) throw new BadRequestException('Change orders are for project orders; this order has no project');
    return { kind: 'po' as const, id: po.id, projectId: po.projectId, label: poLabel(po.poNo), status: po.status, value: po.subtotal };
  }

  private async price(tx: Tx, target: Awaited<ReturnType<ChangeOrdersController['target']>>, amount: string | undefined, lines: LineInput[] | undefined) {
    if (target.kind === 'subcontract') {
      if (lines?.length) throw new BadRequestException('A subcontract change is a change in value, not order lines');
      if (amount === undefined) throw new BadRequestException('Enter the change in value');
      return { amount: new Decimal(amount).toFixed(2) };
    }
    for (const l of lines ?? []) {
      if (!l.poLineId && !(l.description && l.unit && l.vatRate && l.costCodeId && l.category)) {
        throw new BadRequestException('A new line needs a description, unit, VAT rate, cost code and category');
      }
    }
    const current = await this.orderLines(tx, target.id);
    const r = priceOrderChange(current, (lines ?? []).map((l) => ({ poLineId: l.poLineId ?? null, description: l.description ?? null, quantity: l.quantity, unitPrice: l.unitPrice })));
    if (r.problems.length) throw new BadRequestException(r.problems.join('. '));
    return r;
  }

  private async orderLines(tx: Tx, poId: string): Promise<OrderLineNow[]> {
    const lines = await tx.select().from(POL).where(eq(POL.poId, poId)).orderBy(asc(POL.lineNo));
    const received = lines.length
      ? await tx
          .select({ poLineId: GRL.poLineId, q: sql<string>`coalesce(sum(${GRL.quantity}), 0)::text` })
          .from(GRL)
          .where(inArray(GRL.poLineId, lines.map((l) => l.id)))
          .groupBy(GRL.poLineId)
      : [];
    const r = new Map(received.map((x) => [x.poLineId, x.q]));
    return lines.map((l) => ({ id: l.id, lineNo: l.lineNo, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, received: r.get(l.id) ?? '0' }));
  }

  private async writeLines(tx: Tx, p: Principal, changeId: string, lines: LineInput[] | undefined) {
    if (!lines?.length) return;
    await tx.insert(CCL).values(
      lines.map((l) => ({
        tenantId: p.tenantId,
        changeId,
        poLineId: l.poLineId ?? null,
        description: l.description ?? null,
        unit: l.unit ?? null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        vatRate: l.poLineId ? null : (l.vatRate ?? null),
        costCodeId: l.poLineId ? null : (l.costCodeId ?? null),
        category: l.poLineId ? null : (l.category ?? null),
      })),
    );
  }

  private async change(tx: Tx, id: string) {
    const [c] = await tx.select().from(CC).where(eq(CC.id, id));
    if (!c) throw new NotFoundException('Change order not found');
    return c;
  }

  private audit(tx: Tx, p: Principal, action: string, id: string, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType: 'change_order', entityId: id, payload });
  }

  /** Change orders (newest first) with their target, lines and variation; plus the value story when filtered to one commitment. */
  private async load(tx: Tx, f: z.infer<typeof ListQuery>) {
    const rows = await tx
      .select()
      .from(CC)
      .where(
        and(
          f.projectId ? eq(CC.projectId, f.projectId) : undefined,
          f.subcontractId ? eq(CC.subcontractId, f.subcontractId) : undefined,
          f.poId ? eq(CC.poId, f.poId) : undefined,
        ),
      )
      .orderBy(desc(CC.changeNo))
      .limit(500);
    const ids = rows.map((r) => r.id);
    const scIds = [...new Set(rows.map((r) => r.subcontractId).filter((x): x is string => Boolean(x)))];
    const poIds = [...new Set(rows.map((r) => r.poId).filter((x): x is string => Boolean(x)))];
    const varIds = [...new Set(rows.map((r) => r.variationId).filter((x): x is string => Boolean(x)))];
    const [lines, subs, orders, vars] = await Promise.all([
      ids.length ? tx.select().from(CCL).where(inArray(CCL.changeId, ids)) : [],
      scIds.length ? tx.select({ id: SC.id, ref: SC.ref, supplier: S.name, value: SC.contractValue }).from(SC).innerJoin(S, eq(S.id, SC.supplierId)).where(inArray(SC.id, scIds)) : [],
      poIds.length ? tx.select({ id: PO.id, no: PO.poNo, supplier: S.name, value: PO.subtotal }).from(PO).innerJoin(S, eq(S.id, PO.supplierId)).where(inArray(PO.id, poIds)) : [],
      varIds.length ? tx.select({ id: V.id, ref: V.ref, status: V.status }).from(V).where(inArray(V.id, varIds)) : [],
    ]);
    const poLineIds = lines.map((l) => l.poLineId).filter((x): x is string => Boolean(x));
    const codeIds = lines.map((l) => l.costCodeId).filter((x): x is string => Boolean(x));
    const [poLines, codes] = await Promise.all([
      poLineIds.length ? tx.select({ id: POL.id, lineNo: POL.lineNo, description: POL.description }).from(POL).where(inArray(POL.id, poLineIds)) : [],
      codeIds.length ? tx.select({ id: CODES.id, code: CODES.code }).from(CODES).where(inArray(CODES.id, codeIds)) : [],
    ]);
    const changes = rows.map((c) => {
      const sc = subs.find((s) => s.id === c.subcontractId);
      const po = orders.find((o) => o.id === c.poId);
      const v = vars.find((x) => x.id === c.variationId);
      return {
        ...c,
        ref: changeRef(c.changeNo),
        target: sc
          ? { kind: 'subcontract' as const, id: sc.id, label: sc.ref, supplier: sc.supplier }
          : { kind: 'po' as const, id: po?.id ?? c.poId!, label: po ? poLabel(po.no) : '', supplier: po?.supplier ?? '' },
        variation: v ? { id: v.id, ref: v.ref, status: v.status } : null,
        lines: lines
          .filter((l) => l.changeId === c.id)
          .map((l) => {
            const cur = poLines.find((x) => x.id === l.poLineId);
            return {
              ...l,
              lineNo: cur?.lineNo ?? null,
              description: l.description ?? cur?.description ?? '',
              costCode: codes.find((x) => x.id === l.costCodeId)?.code ?? null,
            };
          })
          .sort((a, b) => (a.lineNo ?? 1e9) - (b.lineNo ?? 1e9)),
      };
    });
    let story: ReturnType<typeof commitmentStory> | null = null;
    if (f.subcontractId || f.poId) {
      const [cur] = f.subcontractId
        ? await tx.select({ value: SC.contractValue }).from(SC).where(eq(SC.id, f.subcontractId))
        : await tx.select({ value: PO.subtotal }).from(PO).where(eq(PO.id, f.poId!));
      if (cur) story = commitmentStory(cur.value, rows);
    }
    return { changes, story };
  }
}

function fromRow(l: typeof CCL.$inferSelect): LineInput {
  return { poLineId: l.poLineId, description: l.description, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice, vatRate: (l.vatRate === null ? null : String(Number(l.vatRate))) as '0' | '15' | null, costCodeId: l.costCodeId, category: l.category };
}
