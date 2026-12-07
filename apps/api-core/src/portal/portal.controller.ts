import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx, type UserRole } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, RequiresModule, Permission } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import type { Principal } from '../auth/auth.types';
import { milestoneState } from '../pm/calc';

const PA = schema.portalAccess;
const P = schema.projects;
const M = schema.pmMilestones;
const T = schema.pmTasks;
const SO = schema.milestoneSignoffs;
const U = schema.users;

/** Who opens the portal: the client, and the staff who manage what the client sees. */
const VIEWERS: UserRole[] = ['owner', 'admin', 'project_manager', 'client'];
const MANAGERS: UserRole[] = ['owner', 'admin', 'project_manager'];
const today = () => new Date().toISOString().slice(0, 10);
const Decide = z.object({ decision: z.enum(['accepted', 'rejected']), comment: z.string().trim().max(2000).optional() }).refine((v) => v.decision === 'accepted' || (v.comment ?? '').length > 0, 'Say why the milestone is not accepted');
const Grant = z.object({ userId: z.string().uuid(), projectId: z.string().uuid() });

/**
 * The client portal: what a client sees of the projects shared with them.
 * Progress, programme, safety, certified valuations and variations; never
 * internal cost, margins, cost codes or supplier prices, which are not even
 * selected here. Clients sign milestones off.
 */
@Controller('portal')
@RequiresModule('mod_portal')
export class PortalController {
  constructor(private readonly db: DatabaseService) {}

  @Get('projects')
  @Permission('portal.view')
  projects(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = p.role === 'client'
        ? await tx.select({ id: P.id, code: P.code, name: P.name, status: P.status }).from(P).innerJoin(PA, and(eq(PA.projectId, P.id), eq(PA.userId, p.userId))).orderBy(asc(P.code))
        : await tx.select({ id: P.id, code: P.code, name: P.name, status: P.status }).from(P).orderBy(asc(P.code));
      return Promise.all(rows.map(async (r) => ({ ...r, ...(await this.summary(tx, r.id)) })));
    });
  }

  @Get('projects/:id')
  @Permission('portal.view')
  project(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await this.mustSee(tx, p, id);
      const [project] = await tx.select({ id: P.id, code: P.code, name: P.name, status: P.status, startDate: P.startDate, plannedCompletion: P.plannedCompletion, contractForm: P.contractForm }).from(P).where(eq(P.id, id));
      if (!project) throw new NotFoundException('Project not found');
      const V = schema.valuations;
      const VO = schema.variations;
      const I = schema.incidents;
      const D = schema.siteDiaryEntries;
      const [summary, milestones, valuations, variations, incidents, diary] = await Promise.all([
        this.summary(tx, id),
        this.milestones(tx, id),
        tx.select({ no: V.valuationNo, periodEnd: V.periodEnd, status: V.status, grossToDate: V.grossToDate, retentionToDate: V.retentionToDate, amountDue: V.amountDue, certificateRef: V.certificateRef }).from(V).where(and(eq(V.projectId, id), inArray(V.status, ['submitted', 'certified', 'paid']))).orderBy(desc(V.valuationNo)),
        tx.select({ ref: VO.ref, title: VO.title, status: VO.status, valueClaimed: VO.valueClaimed, valueApproved: VO.valueApproved, timeImpactDays: VO.timeImpactDays }).from(VO).where(and(eq(VO.projectId, id), inArray(VO.status, ['submitted', 'approved', 'rejected']))).orderBy(desc(VO.notifiedOn)),
        tx.select({ occurredAt: I.occurredAt, severity: I.severity, type: I.type }).from(I).where(eq(I.projectId, id)),
        tx.select({ entryDate: D.entryDate, weather: D.weather, workforceCount: D.workforceCount, workCompleted: D.workCompleted }).from(D).where(eq(D.projectId, id)).orderBy(desc(D.entryDate)).limit(6),
      ]);
      const yearAgo = new Date(Date.now() - 365 * 86_400_000);
      const lti = incidents.filter((i) => i.severity === 'lost_time' || i.severity === 'fatality').sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0];
      return {
        project,
        ...summary,
        milestones,
        valuations,
        variations,
        safety: {
          daysSinceLostTimeInjury: lti ? Math.floor((Date.now() - lti.occurredAt.getTime()) / 86_400_000) : null,
          recordable12m: incidents.filter((i) => i.occurredAt >= yearAgo && ['medical_treatment', 'restricted_work', 'lost_time', 'fatality'].includes(i.severity)).length,
          nearMisses12m: incidents.filter((i) => i.occurredAt >= yearAgo && i.type === 'near_miss').length,
        },
        siteProgress: diary.filter((d) => d.workCompleted),
      };
    });
  }

  /** Staff ask the client to sign off a completed milestone. */
  @Post('milestones/:id/request-signoff')
  @Permission('portal.manage')
  requestSignoff(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [m] = await tx.select().from(M).where(eq(M.id, id));
      if (!m) throw new NotFoundException('Milestone not found');
      if (!m.completedOn) throw new BadRequestException('Sign the milestone off internally (all its tasks done) before asking the client');
      const [accepted] = await tx.select({ id: SO.id }).from(SO).where(and(eq(SO.milestoneId, id), eq(SO.decision, 'accepted')));
      if (accepted) throw new ConflictException('The client has already accepted this milestone');
      await tx.update(M).set({ signoffRequestedAt: new Date() }).where(eq(M.id, id));
      await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'portal.signoff_requested', entityType: 'pm_milestone', entityId: id, payload: { name: m.name } });
      return this.milestones(tx, m.projectId);
    });
  }

  /** The client accepts or rejects a milestone they were asked to sign off. */
  @Post('milestones/:id/signoff')
  @Permission('portal.signoff')
  signoff(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Decide)) body: z.infer<typeof Decide>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [m] = await tx.select().from(M).where(eq(M.id, id));
      if (!m) throw new NotFoundException('Milestone not found');
      await this.mustSee(tx, p, m.projectId);
      if (!m.signoffRequestedAt) throw new ConflictException('This milestone is not waiting for your sign-off');
      const [me] = await tx.select({ fullName: U.fullName }).from(U).where(eq(U.id, p.userId));
      await tx.insert(SO).values({ tenantId: p.tenantId, milestoneId: id, decision: body.decision, comment: body.comment ?? '', signedBy: p.userId, signedName: me!.fullName });
      await tx.update(M).set({ signoffRequestedAt: null }).where(eq(M.id, id));
      await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: `portal.milestone_${body.decision}`, entityType: 'pm_milestone', entityId: id, payload: { name: m.name, comment: body.comment ?? '' } });
      return this.milestones(tx, m.projectId);
    });
  }

  // ================================================================ access

  /** Client accounts and the projects each can see. */
  @Get('access')
  @Permission('portal.manage')
  access(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [clients, grants] = await Promise.all([
        tx.select({ id: U.id, fullName: U.fullName, email: U.email, isActive: U.isActive }).from(U).where(eq(U.role, 'client')).orderBy(asc(U.fullName)),
        tx.select({ userId: PA.userId, projectId: PA.projectId, code: P.code, name: P.name, grantedAt: PA.grantedAt }).from(PA).innerJoin(P, eq(P.id, PA.projectId)),
      ]);
      return clients.map((c) => ({ ...c, projects: grants.filter((g) => g.userId === c.id).map(({ userId: _u, ...g }) => g) }));
    });
  }

  @Post('access')
  @Permission('portal.manage')
  grant(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(Grant)) body: z.infer<typeof Grant>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [u] = await tx.select({ role: U.role, fullName: U.fullName }).from(U).where(eq(U.id, body.userId));
      if (!u) throw new NotFoundException('User not found');
      if (u.role !== 'client') throw new BadRequestException('Only client accounts are given portal access to projects');
      await tx.insert(PA).values({ tenantId: p.tenantId, userId: body.userId, projectId: body.projectId, grantedBy: p.userId }).onConflictDoNothing();
      await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'portal.access_granted', entityType: 'project', entityId: body.projectId, payload: { userId: body.userId, client: u.fullName } });
      return { granted: true };
    });
  }

  @Delete('access/:userId/:projectId')
  @Permission('portal.manage')
  revoke(@CurrentUser() p: Principal, @Param('userId', ParseUUIDPipe) userId: string, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await tx.delete(PA).where(and(eq(PA.userId, userId), eq(PA.projectId, projectId)));
      await appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action: 'portal.access_revoked', entityType: 'project', entityId: projectId, payload: { userId } });
      return { revoked: true };
    });
  }

  // ================================================================ helpers

  /** A client sees only projects shared with them; staff see all. */
  private async mustSee(tx: Tx, p: Principal, projectId: string) {
    if (p.role !== 'client') return;
    const [ok] = await tx.select({ projectId: PA.projectId }).from(PA).where(and(eq(PA.userId, p.userId), eq(PA.projectId, projectId)));
    if (!ok) throw new ForbiddenException('This project is not shared with you');
  }

  /** Contract value, certified value and progress: client-facing figures only. */
  private async summary(tx: Tx, projectId: string) {
    const V = schema.valuations;
    const VO = schema.variations;
    const [[proj], [approved], [cert], ms] = await Promise.all([
      tx.select({ contractValue: P.contractValue }).from(P).where(eq(P.id, projectId)),
      tx.select({ v: sql<string>`coalesce(sum(${VO.valueApproved}), 0)::text` }).from(VO).where(and(eq(VO.projectId, projectId), eq(VO.status, 'approved'))),
      tx.select({ gross: V.grossToDate }).from(V).where(and(eq(V.projectId, projectId), inArray(V.status, ['certified', 'paid']))).orderBy(desc(V.valuationNo)).limit(1),
      tx.select({ dueOn: M.dueOn, completedOn: M.completedOn, signoffRequestedAt: M.signoffRequestedAt }).from(M).where(eq(M.projectId, projectId)),
    ]);
    const contract = new Decimal(proj?.contractValue ?? 0).plus(approved?.v ?? 0);
    const certified = new Decimal(cert?.gross ?? 0);
    const t = today();
    return {
      contractValue: contract.toFixed(2),
      certifiedToDate: certified.toFixed(2),
      progressPct: contract.greaterThan(0) ? Math.min(100, Math.round(certified.dividedBy(contract).times(100).toNumber())) : 0,
      milestonesDone: ms.filter((m) => m.completedOn).length,
      milestonesTotal: ms.length,
      milestonesLate: ms.filter((m) => !m.completedOn && m.dueOn < t).length,
      awaitingSignoff: ms.filter((m) => m.signoffRequestedAt).length,
    };
  }

  private async milestones(tx: Tx, projectId: string) {
    const [ms, tasks, decisions] = await Promise.all([
      tx.select().from(M).where(eq(M.projectId, projectId)).orderBy(asc(M.dueOn)),
      tx.select({ milestoneId: T.milestoneId, status: T.status, dueOn: T.dueOn }).from(T).where(and(eq(T.projectId, projectId), isNotNull(T.milestoneId))),
      tx.select().from(SO).innerJoin(M, eq(M.id, SO.milestoneId)).where(eq(M.projectId, projectId)).orderBy(desc(SO.signedAt)),
    ]);
    const t = today();
    return ms.map((m) => {
      const mine = tasks.filter((x) => x.milestoneId === m.id);
      const done = mine.filter((x) => x.status === 'done').length;
      const history = decisions.filter((d) => d.milestone_signoffs.milestoneId === m.id).map((d) => ({ decision: d.milestone_signoffs.decision, comment: d.milestone_signoffs.comment, signedName: d.milestone_signoffs.signedName, signedAt: d.milestone_signoffs.signedAt }));
      return {
        id: m.id,
        name: m.name,
        description: m.description,
        dueOn: m.dueOn,
        completedOn: m.completedOn,
        progress: m.completedOn ? 100 : mine.length ? Math.round((done / mine.length) * 100) : 0,
        state: milestoneState(m, mine, t),
        signoff: history[0]?.decision === 'accepted' ? 'accepted' : m.signoffRequestedAt ? 'requested' : history[0]?.decision === 'rejected' ? 'rejected' : 'not_requested',
        history,
      };
    });
  }
}
