import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx, type UserRole } from '@constructos/db';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, RequiresModule, Permission } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import type { Principal } from '../auth/auth.types';
import { LedgerService, ledgerError } from '../ledger/ledger.service';

const Q = schema.fieldQueries;
const P = schema.projects;
const V = schema.variations;
const STAFF: UserRole[] = ['owner', 'admin', 'project_manager', 'site_foreman', 'finance', 'viewer'];
const WORKERS: UserRole[] = ['owner', 'admin', 'project_manager', 'site_foreman'];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const today = () => new Date().toISOString().slice(0, 10);
const ref = (kind: string, no: number) => `${kind === 'rfi' ? 'RFI' : 'SI'}-${String(no).padStart(3, '0')}`;

const Raise = z.object({
  kind: z.enum(['rfi', 'si']),
  projectId: z.string().uuid(),
  subject: z.string().trim().min(1).max(300),
  detail: z.string().max(10000).optional(),
  party: z.string().trim().min(1).max(200),
  raisedOn: isoDate,
  requiredBy: isoDate.nullable().optional(),
});
const Edit = Raise.omit({ kind: true, projectId: true }).partial();
const Answer = z.object({ response: z.string().trim().min(1).max(10000), respondedOn: isoDate, costImpact: z.boolean().optional(), timeImpactDays: z.number().int().min(0).max(3650).optional() });

/**
 * Requests for information (to the engineer or client) and site instructions
 * (from them). An answered RFI or an SI with cost or time impact is the start
 * of a variation; a closed one cannot change.
 */
@Controller('field/queries')
@RequiresModule('mod_field')
export class FieldQueriesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: LedgerService,
  ) {}

  @Get()
  @Permission('field.view')
  list(@CurrentUser() p: Principal, @Query('projectId') projectId?: string, @Query('kind') kind?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx
        .select({ q: Q, projectCode: P.code, projectName: P.name, variationRef: V.ref, variationStatus: V.status })
        .from(Q)
        .innerJoin(P, eq(P.id, Q.projectId))
        .leftJoin(V, eq(V.id, Q.variationId))
        .where(and(projectId ? eq(Q.projectId, projectId) : undefined, kind === 'rfi' || kind === 'si' ? eq(Q.kind, kind) : undefined))
        .orderBy(desc(Q.raisedOn), desc(Q.queryNo));
      return rows.map((r) => this.view(r.q, r.projectCode, r.projectName, r.variationRef, r.variationStatus));
    });
  }

  @Post()
  @Permission('field.edit')
  async raise(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(Raise)) body: z.infer<typeof Raise>) {
    if (body.raisedOn > today()) throw new BadRequestException('A query cannot be dated in the future');
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const queryNo = await this.ledger.nextNo(tx, body.kind === 'rfi' ? 'field_rfi' : 'field_si');
        const [q] = await tx.insert(Q).values({ ...body, detail: body.detail ?? '', requiredBy: body.requiredBy ?? null, queryNo, tenantId: p.tenantId, raisedBy: p.userId }).returning();
        await this.audit(tx, p, 'field_query.raised', q!.id, { ref: ref(body.kind, queryNo), subject: body.subject, party: body.party });
        return this.load(tx, q!.id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch(':id')
  @Permission('field.edit')
  async edit(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Edit)) body: z.infer<typeof Edit>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [q] = await tx.update(Q).set(body).where(eq(Q.id, id)).returning();
        if (!q) throw new NotFoundException('Query not found');
        return this.load(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Record the engineer's or client's reply, and whether it changes cost or time. */
  @Post(':id/answer')
  @Permission('field.edit')
  async answer(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Answer)) body: z.infer<typeof Answer>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [q] = await tx.update(Q).set({ ...body, status: 'answered' }).where(eq(Q.id, id)).returning();
        if (!q) throw new NotFoundException('Query not found');
        if (q.respondedOn! < q.raisedOn) throw new BadRequestException('The response cannot be before the query was raised');
        await this.audit(tx, p, 'field_query.answered', id, { ref: ref(q.kind, q.queryNo), costImpact: q.costImpact, timeImpactDays: q.timeImpactDays });
        return this.load(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Post(':id/close')
  @Permission('field.close')
  async close(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [cur] = await tx.select().from(Q).where(eq(Q.id, id));
        if (!cur) throw new NotFoundException('Query not found');
        if (cur.status !== 'answered') throw new BadRequestException('Record the response before closing');
        await tx.update(Q).set({ status: 'closed' }).where(eq(Q.id, id));
        await this.audit(tx, p, 'field_query.closed', id, { ref: ref(cur.kind, cur.queryNo) });
        return this.load(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  private async load(tx: Tx, id: string) {
    const [r] = await tx.select({ q: Q, projectCode: P.code, projectName: P.name, variationRef: V.ref, variationStatus: V.status }).from(Q).innerJoin(P, eq(P.id, Q.projectId)).leftJoin(V, eq(V.id, Q.variationId)).where(eq(Q.id, id));
    if (!r) throw new NotFoundException('Query not found');
    return this.view(r.q, r.projectCode, r.projectName, r.variationRef, r.variationStatus);
  }

  private view(q: typeof Q.$inferSelect, projectCode: string, projectName: string, variationRef: string | null = null, variationStatus: string | null = null) {
    const t = today();
    const end = q.respondedOn ?? t;
    return {
      ...q,
      ref: ref(q.kind, q.queryNo),
      projectCode,
      projectName,
      variation: q.variationId && variationRef ? { id: q.variationId, ref: variationRef, status: variationStatus } : null,
      overdue: q.status === 'open' && q.requiredBy !== null && q.requiredBy < t,
      daysOpen: Math.max(0, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${q.raisedOn}T00:00:00Z`)) / 86_400_000)),
    };
  }

  private audit(tx: Tx, p: Principal, action: string, entityId: string, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType: 'field_query', entityId, payload });
  }
}
