import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type PmTask, type Tx, type UserRole } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, RequiresModule, Permission } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import type { Principal } from '../auth/auth.types';
import { LedgerService, ledgerError } from '../ledger/ledger.service';
import {
  NEEDS_DEPENDENCIES,
  STATUSES,
  blockers,
  createsCycle,
  heatMap,
  milestoneProgress,
  milestoneState,
  positionBetween,
  projectHealth,
  riskBand,
  riskRef,
  taskRef,
  throughput,
  workload,
  type DepTask,
  type TaskStatus,
} from './calc';
import { earnedValue, type EvTask } from './earned-value';
import { taskCost, taskCosts, type TcHours, type TcTask } from './task-costs';

const T = schema.pmTasks;
const M = schema.pmMilestones;
const R = schema.pmRisks;
const MT = schema.pmMeetings;
const C = schema.pmTaskComments;
const U = schema.users;
const P = schema.projects;
const CC = schema.costCodes;
const CE = schema.costEntries;
const PU = schema.pmProgressUpdates;
const TE = schema.timeEntries;

const PM_ROLES: UserRole[] = ['owner', 'admin', 'project_manager', 'finance', 'site_foreman'];
const MANAGERS: UserRole[] = ['owner', 'admin', 'project_manager'];
const COMMERCIAL: UserRole[] = ['owner', 'admin', 'project_manager', 'finance'];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const hours = z.string().regex(/^\d{1,6}(\.\d{1,2})?$/, 'hours as a decimal string');
const amount = z.string().regex(/^\d{1,15}(\.\d{1,2})?$/, 'an amount as a decimal string');
const today = () => new Date().toISOString().slice(0, 10);

const Checklist = z.array(z.object({ id: z.string().min(1).max(40), text: z.string().trim().min(1).max(300), done: z.boolean() })).max(50);
const TaskFields = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(10000).optional(),
  milestoneId: z.string().uuid().nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  startOn: isoDate.nullable().optional(),
  dueOn: isoDate.nullable().optional(),
  estimateHours: hours.nullable().optional(),
  costCodeId: z.string().uuid().nullable().optional(),
  budget: amount.optional(),
  labels: z.array(z.string().trim().min(1).max(30)).max(10).optional(),
  checklist: Checklist.optional(),
  dependsOn: z.array(z.string().uuid()).max(20).optional(),
});
const NewTask = TaskFields.extend({ projectId: z.string().uuid(), status: z.enum(['backlog', 'todo', 'in_progress', 'review', 'done']).optional() });
const Move = z.object({ status: z.enum(['backlog', 'todo', 'in_progress', 'review', 'done']), beforeId: z.string().uuid().nullable().optional(), afterId: z.string().uuid().nullable().optional() });
const Comment = z.object({ body: z.string().trim().min(1).max(4000) });
const Progress = z.object({ percent: z.number().int().min(0).max(100), asOf: isoDate.optional(), note: z.string().trim().max(2000).optional() });
const MilestoneBody = z.object({ projectId: z.string().uuid(), name: z.string().trim().min(1).max(200), description: z.string().max(4000).optional(), dueOn: isoDate });
const RiskBody = z.object({
  projectId: z.string().uuid(),
  kind: z.enum(['risk', 'issue']).optional(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).optional(),
  category: z.enum(['safety', 'commercial', 'programme', 'technical', 'client', 'supply_chain', 'environmental', 'other']).optional(),
  likelihood: z.number().int().min(1).max(5),
  impact: z.number().int().min(1).max(5),
  ownerId: z.string().uuid().nullable().optional(),
  mitigation: z.string().max(4000).optional(),
  reviewOn: isoDate.nullable().optional(),
});
const RiskUpdate = RiskBody.omit({ projectId: true }).partial().extend({ status: z.enum(['open', 'mitigating', 'closed']).optional() });
const MeetingBody = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  heldOn: isoDate,
  kind: z.enum(['progress', 'site', 'client', 'design', 'safety', 'other']).optional(),
  attendees: z.string().max(2000).optional(),
  notes: z.string().max(20000).optional(),
  actions: z.array(z.object({ title: z.string().trim().min(1).max(300), assigneeId: z.string().uuid().nullable().optional(), dueOn: isoDate.nullable().optional(), priority: z.enum(['low', 'medium', 'high', 'urgent']).optional() })).max(50).optional(),
});

type TaskRow = PmTask & { projectCode: string; projectName: string; assigneeName: string | null; milestoneName: string | null; costCode: string | null };

/**
 * Project management: tasks on a Kanban board, milestones, the schedule, a
 * risk and issue register, meetings with actions, and team workload.
 * Everyone in a project role works tasks; only managers delete or sign off.
 */
@Controller('pm')
@RequiresModule('mod_commercial')
export class PmController {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: LedgerService,
  ) {}

  // ================================================================ people

  /** Who work can be assigned to. */
  @Get('people')
  @Permission('pm.view')
  people(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) =>
      tx.select({ id: U.id, fullName: U.fullName, role: U.role }).from(U).where(eq(U.isActive, true)).orderBy(asc(U.fullName)),
    );
  }

  // ================================================================ tasks

  @Get('tasks')
  @Permission('pm.view')
  tasks(@CurrentUser() p: Principal, @Query('projectId') projectId?: string, @Query('assigneeId') assigneeId?: string, @Query('mine') mine?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await this.loadTasks(tx, and(projectId ? eq(T.projectId, projectId) : undefined, assigneeId ? eq(T.assigneeId, assigneeId) : undefined, mine === 'true' ? eq(T.assigneeId, p.userId) : undefined));
      return this.decorate(tx, rows);
    });
  }

  @Get('tasks/:id')
  @Permission('pm.view')
  task(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) => this.detail(tx, id));
  }

  @Post('tasks')
  @Permission('pm.edit')
  async addTask(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(NewTask)) body: z.infer<typeof NewTask>) {
    try {
      this.budgetGuard(p, body);
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const status = body.status ?? 'todo';
        await this.checkDeps(tx, null, body.projectId, body.dependsOn ?? [], status);
        const [last] = await tx.select({ pos: sql<number>`max(${T.position})` }).from(T).where(eq(T.status, status));
        const taskNo = await this.ledger.nextNo(tx, 'pm_task');
        const [t] = await tx
          .insert(T)
          .values({ ...this.fields(body), title: body.title, tenantId: p.tenantId, taskNo, projectId: body.projectId, status, position: positionBetween(last?.pos ?? null, null), createdBy: p.userId })
          .returning();
        await this.audit(tx, p, 'pm_task.created', t!.id, { task: taskRef(taskNo), title: body.title, projectId: body.projectId, assigneeId: body.assigneeId ?? null });
        return this.detail(tx, t!.id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch('tasks/:id')
  @Permission('pm.edit')
  async updateTask(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(TaskFields.partial())) body: Partial<z.infer<typeof TaskFields>>) {
    try {
      this.budgetGuard(p, body);
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const t = await this.mayWork(tx, p, id);
        if (body.dependsOn) await this.checkDeps(tx, id, t.projectId, body.dependsOn, t.status);
        await tx.update(T).set(this.fields(body)).where(eq(T.id, id));
        const budgetChange = body.budget !== undefined && body.budget !== t.budget ? { budget: { from: t.budget, to: body.budget } } : {};
        await this.audit(tx, p, 'pm_task.updated', id, { task: taskRef(t.taskNo), changes: Object.keys(body), ...budgetChange });
        return this.detail(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Drag on the board: a new column and a place between two cards. */
  @Post('tasks/:id/move')
  @Permission('pm.edit')
  async move(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Move)) body: z.infer<typeof Move>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const t = await this.mayWork(tx, p, id);
      if (NEEDS_DEPENDENCIES.includes(body.status)) {
        const waiting = await this.waitingOn(tx, t.dependsOn);
        if (waiting.length) throw new BadRequestException(`Waiting on ${waiting.map((w) => taskRef(w.taskNo)).join(', ')}: finish ${waiting.length === 1 ? 'it' : 'them'} first`);
      }
      const near = [body.beforeId, body.afterId].filter((x): x is string => Boolean(x));
      const neighbours = near.length ? await tx.select({ id: T.id, position: T.position }).from(T).where(inArray(T.id, near)) : [];
      const pos = (nid?: string | null) => (nid ? (neighbours.find((n) => n.id === nid)?.position ?? null) : null);
      let position = positionBetween(pos(body.beforeId), pos(body.afterId));
      if (!body.beforeId && !body.afterId) {
        const [last] = await tx.select({ pos: sql<number>`max(${T.position})` }).from(T).where(eq(T.status, body.status));
        position = positionBetween(last?.pos ?? null, null);
      }
      await tx.update(T).set({ status: body.status, position }).where(eq(T.id, id));
      // Finishing a task is a measurement: 100% as of today, so earned value history shows it.
      if (body.status === 'done' && t.status !== 'done' && t.percentComplete < 100) {
        await this.recordProgress(tx, p, t, 100, today(), 'Task finished');
      }
      if (t.status !== body.status) await this.audit(tx, p, 'pm_task.moved', id, { task: taskRef(t.taskNo), from: t.status, to: body.status });
      return this.detail(tx, id);
    });
  }

  /** Measure progress: percent complete as of a date. Kept as history for earned value. */
  @Post('tasks/:id/progress')
  @Permission('pm.edit')
  async progress(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Progress)) body: z.infer<typeof Progress>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const t = await this.mayWork(tx, p, id);
        const asOf = body.asOf ?? today();
        if (asOf > today()) throw new BadRequestException('Progress cannot be recorded for a future date');
        if (t.status === 'done' && body.percent < 100) throw new BadRequestException('This task is done; reopen it before recording less than 100%');
        if (body.percent < t.percentComplete && !body.note) throw new BadRequestException(`Progress is going down from ${t.percentComplete}%: add a note saying why`);
        const [last] = await tx.select({ asOf: PU.asOf }).from(PU).where(eq(PU.taskId, id)).orderBy(desc(PU.asOf)).limit(1);
        if (last && last.asOf > asOf) throw new BadRequestException(`Progress is already recorded as of ${last.asOf}; record this as of that date or later`);
        await this.recordProgress(tx, p, t, body.percent, asOf, body.note ?? '');
        return this.detail(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('tasks/:id')
  @Permission('pm.manage')
  async deleteTask(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [t] = await tx.select().from(T).where(eq(T.id, id));
      if (!t) throw new NotFoundException('Task not found');
      const dependants = await tx.select({ taskNo: T.taskNo }).from(T).where(sql`${id} = ANY (${T.dependsOn})`);
      if (dependants.length) throw new BadRequestException(`${dependants.map((d) => taskRef(d.taskNo)).join(', ')} depend on this task; remove the dependency first`);
      const [booked] = (await tx.execute(sql`select
        (select count(*) from time_entries where task_id = ${id}) + (select count(*) from plant_usage where task_id = ${id})
        + (select count(*) from stock_movements where task_id = ${id}) + (select count(*) from cost_entries where task_id = ${id}) as n`)) as unknown as { n: number }[];
      if (Number(booked?.n ?? 0) > 0) throw new BadRequestException('Time, plant, stores or costs are booked to this task, so it cannot be deleted; mark it done instead');
      await tx.delete(T).where(eq(T.id, id));
      await this.audit(tx, p, 'pm_task.deleted', id, { task: taskRef(t.taskNo), title: t.title });
      return { deleted: true };
    });
  }

  @Post('tasks/:id/comments')
  @Permission('pm.edit')
  async comment(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Comment)) body: z.infer<typeof Comment>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [t] = await tx.select({ id: T.id }).from(T).where(eq(T.id, id));
      if (!t) throw new NotFoundException('Task not found');
      await tx.insert(C).values({ tenantId: p.tenantId, taskId: id, authorId: p.userId, body: body.body });
      return this.detail(tx, id);
    });
  }

  // ================================================================ milestones

  @Get('milestones')
  @Permission('pm.view')
  milestones(@CurrentUser() p: Principal, @Query('projectId') projectId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [ms, tasks] = await Promise.all([
        tx.select({ m: M, projectCode: P.code, projectName: P.name }).from(M).innerJoin(P, eq(P.id, M.projectId)).where(projectId ? eq(M.projectId, projectId) : undefined).orderBy(asc(M.dueOn)),
        tx.select({ milestoneId: T.milestoneId, status: T.status, dueOn: T.dueOn, budget: T.budget, percent: T.percentComplete }).from(T).where(sql`${T.milestoneId} is not null`),
      ]);
      const t = today();
      return ms.map(({ m, projectCode, projectName }) => {
        const mine = tasks.filter((x) => x.milestoneId === m.id);
        const done = mine.filter((x) => x.status === 'done').length;
        return { ...m, projectCode, projectName, tasks: mine.length, done, progress: milestoneProgress(mine), state: milestoneState(m, mine, t) };
      });
    });
  }

  @Post('milestones')
  @Permission('pm.manage')
  async addMilestone(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(MilestoneBody)) body: z.infer<typeof MilestoneBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [m] = await tx.insert(M).values({ ...body, description: body.description ?? '', tenantId: p.tenantId, createdBy: p.userId }).returning();
        await this.audit(tx, p, 'pm_milestone.created', m!.id, { name: body.name, dueOn: body.dueOn, projectId: body.projectId });
        return m;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch('milestones/:id')
  @Permission('pm.manage')
  async updateMilestone(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(MilestoneBody.omit({ projectId: true }).partial())) body: Partial<z.infer<typeof MilestoneBody>>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [m] = await tx.update(M).set(body).where(eq(M.id, id)).returning();
      if (!m) throw new NotFoundException('Milestone not found');
      await this.audit(tx, p, 'pm_milestone.updated', id, { changes: body });
      return m;
    });
  }

  /** Sign a milestone off. Its tasks must all be done. */
  @Post('milestones/:id/complete')
  @Permission('pm.manage')
  async completeMilestone(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ completedOn: isoDate }))) body: { completedOn: string }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const open = await tx.select({ taskNo: T.taskNo }).from(T).where(and(eq(T.milestoneId, id), sql`${T.status} <> 'done'`));
      if (open.length) throw new BadRequestException(`${open.length} task${open.length === 1 ? ' is' : 's are'} still open: ${open.slice(0, 5).map((o) => taskRef(o.taskNo)).join(', ')}`);
      const [m] = await tx.update(M).set({ completedOn: body.completedOn }).where(eq(M.id, id)).returning();
      if (!m) throw new NotFoundException('Milestone not found');
      await this.audit(tx, p, 'pm_milestone.completed', id, { name: m.name, completedOn: body.completedOn });
      return m;
    });
  }

  @Delete('milestones/:id')
  @Permission('pm.manage')
  async deleteMilestone(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [m] = await tx.delete(M).where(eq(M.id, id)).returning();
      if (!m) throw new NotFoundException('Milestone not found');
      await this.audit(tx, p, 'pm_milestone.deleted', id, { name: m.name });
      return { deleted: true };
    });
  }

  // ================================================================ risks and issues

  @Get('risks')
  @Permission('pm.view')
  risks(@CurrentUser() p: Principal, @Query('projectId') projectId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx
        .select({ r: R, projectCode: P.code, ownerName: U.fullName, variationRef: schema.variations.ref, variationStatus: schema.variations.status })
        .from(R)
        .innerJoin(P, eq(P.id, R.projectId))
        .leftJoin(U, eq(U.id, R.ownerId))
        .leftJoin(schema.variations, eq(schema.variations.id, R.variationId))
        .where(projectId ? eq(R.projectId, projectId) : undefined)
        .orderBy(desc(R.score), asc(R.riskNo));
      const list = rows.map(({ r, projectCode, ownerName, variationRef, variationStatus }) => ({ ...r, ref: riskRef(r.riskNo), projectCode, ownerName, variation: r.variationId && variationRef ? { id: r.variationId, ref: variationRef, status: variationStatus } : null, band: riskBand(r.score ?? r.likelihood * r.impact), reviewDue: Boolean(r.reviewOn && r.reviewOn <= today() && r.status !== 'closed') }));
      return { risks: list, heatMap: heatMap(list) };
    });
  }

  @Post('risks')
  @Permission('pm.edit')
  async addRisk(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(RiskBody)) body: z.infer<typeof RiskBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const riskNo = await this.ledger.nextNo(tx, 'pm_risk');
        const [r] = await tx.insert(R).values({ ...body, tenantId: p.tenantId, riskNo, createdBy: p.userId }).returning();
        await this.audit(tx, p, 'pm_risk.raised', r!.id, { risk: riskRef(riskNo), kind: r!.kind, title: body.title, score: body.likelihood * body.impact });
        return r;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch('risks/:id')
  @Permission('pm.edit')
  async updateRisk(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(RiskUpdate)) body: z.infer<typeof RiskUpdate>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        if (body.status === 'closed' && !MANAGERS.includes(p.role)) throw new ForbiddenException('Only a project manager can close a risk or issue');
        const closedOn = body.status === undefined ? undefined : body.status === 'closed' ? today() : null;
        const [r] = await tx.update(R).set({ ...body, ...(closedOn !== undefined ? { closedOn } : {}) }).where(eq(R.id, id)).returning();
        if (!r) throw new NotFoundException('Risk not found');
        await this.audit(tx, p, 'pm_risk.updated', id, { risk: riskRef(r.riskNo), changes: body });
        return r;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ meetings

  @Get('meetings')
  @Permission('pm.view')
  meetings(@CurrentUser() p: Principal, @Query('projectId') projectId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [rows, actions] = await Promise.all([
        tx.select({ m: MT, projectCode: P.code }).from(MT).innerJoin(P, eq(P.id, MT.projectId)).where(projectId ? eq(MT.projectId, projectId) : undefined).orderBy(desc(MT.heldOn)),
        tx.select({ meetingId: T.meetingId, status: T.status }).from(T).where(sql`${T.meetingId} is not null`),
      ]);
      return rows.map(({ m, projectCode }) => {
        const mine = actions.filter((a) => a.meetingId === m.id);
        return { ...m, projectCode, actions: mine.length, openActions: mine.filter((a) => a.status !== 'done').length };
      });
    });
  }

  @Get('meetings/:id')
  @Permission('pm.view')
  meeting(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [row] = await tx.select({ m: MT, projectCode: P.code }).from(MT).innerJoin(P, eq(P.id, MT.projectId)).where(eq(MT.id, id));
      if (!row) throw new NotFoundException('Meeting not found');
      const actions = await this.decorate(tx, await this.loadTasks(tx, eq(T.meetingId, id)));
      return { ...row.m, projectCode: row.projectCode, actionItems: actions };
    });
  }

  /** Minutes, with each action item created as a task on the board. */
  @Post('meetings')
  @Permission('pm.edit')
  async addMeeting(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(MeetingBody)) body: z.infer<typeof MeetingBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const { actions = [], ...m } = body;
        const [meeting] = await tx.insert(MT).values({ ...m, tenantId: p.tenantId, createdBy: p.userId }).returning();
        const [last] = await tx.select({ pos: sql<number>`max(${T.position})` }).from(T).where(eq(T.status, 'todo'));
        let pos = last?.pos ?? null;
        for (const a of actions) {
          pos = positionBetween(pos, null);
          const taskNo = await this.ledger.nextNo(tx, 'pm_task');
          await tx.insert(T).values({
            tenantId: p.tenantId,
            taskNo,
            projectId: body.projectId,
            meetingId: meeting!.id,
            title: a.title,
            description: `Action from ${body.title} (${body.heldOn}).`,
            priority: a.priority ?? 'medium',
            assigneeId: a.assigneeId ?? null,
            dueOn: a.dueOn ?? null,
            status: 'todo',
            position: pos,
            labels: ['meeting action'],
            createdBy: p.userId,
          });
        }
        await this.audit(tx, p, 'pm_meeting.recorded', meeting!.id, { title: body.title, heldOn: body.heldOn, actions: actions.length });
        return meeting;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch('meetings/:id')
  @Permission('pm.edit')
  async updateMeeting(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(MeetingBody.omit({ projectId: true, actions: true }).partial())) body: Partial<z.infer<typeof MeetingBody>>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [m] = await tx.update(MT).set(body).where(eq(MT.id, id)).returning();
      if (!m) throw new NotFoundException('Meeting not found');
      return m;
    });
  }

  // ================================================================ earned value

  /** The project's cost codes, for linking tasks to the budget. */
  @Get('projects/:id/cost-codes')
  @Permission('pm.view')
  costCodes(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) =>
      tx.select({ id: CC.id, code: CC.code, description: CC.description, budget: CC.budget }).from(CC).where(eq(CC.projectId, id)).orderBy(asc(CC.code)),
    );
  }

  /** Planned value, earned value and actual cost for one project, as of a date (default today). */
  @Get('earned-value')
  @Permission('pm.earned_value')
  earnedValue(@CurrentUser() p: Principal, @Query('projectId') projectId?: string, @Query('asOf') asOfParam?: string) {
    if (!projectId || !z.string().uuid().safeParse(projectId).success) throw new BadRequestException('Choose a project');
    if (asOfParam && !isoDate.safeParse(asOfParam).success) throw new BadRequestException('asOf as YYYY-MM-DD');
    const asOf = asOfParam ?? today();
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [project] = await tx.select({ id: P.id, code: P.code, name: P.name }).from(P).where(eq(P.id, projectId));
      if (!project) throw new NotFoundException('Project not found');
      const [tasks, history, codes, costs] = await Promise.all([
        tx.select().from(T).where(eq(T.projectId, projectId)),
        tx.select({ taskId: PU.taskId, asOf: PU.asOf, percent: PU.percent }).from(PU).innerJoin(T, eq(T.id, PU.taskId)).where(eq(T.projectId, projectId)).orderBy(asc(PU.asOf), asc(PU.createdAt)),
        tx.select({ id: CC.id, code: CC.code, description: CC.description, budget: CC.budget }).from(CC).where(eq(CC.projectId, projectId)),
        tx.select({ costCodeId: CE.costCodeId, date: CE.entryDate, amount: CE.amount }).from(CE).where(eq(CE.projectId, projectId)),
      ]);
      const evTasks: EvTask[] = tasks.map((t) => ({
        id: t.id,
        ref: taskRef(t.taskNo),
        title: t.title,
        costCodeId: t.costCodeId,
        budget: t.budget,
        startOn: t.startOn,
        dueOn: t.dueOn,
        percent: t.percentComplete,
        completedOn: t.completedAt ? t.completedAt.toISOString().slice(0, 10) : null,
        history: history.filter((h) => h.taskId === t.id),
      }));
      return { project, ...earnedValue({ tasks: evTasks, costs, codes, asOf, today: today() }) };
    });
  }

  // ================================================================ cost by task

  /** Budget, actual cost, earned value and hours for each of a project's tasks. */
  @Get('task-costs')
  @Permission('pm.earned_value')
  taskCosts(@CurrentUser() p: Principal, @Query('projectId') projectId?: string) {
    if (!projectId || !z.string().uuid().safeParse(projectId).success) throw new BadRequestException('Choose a project');
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [project] = await tx.select({ id: P.id, code: P.code, name: P.name }).from(P).where(eq(P.id, projectId));
      if (!project) throw new NotFoundException('Project not found');
      const [tasks, costs, hours] = await Promise.all([
        tx.select({ t: T, costCode: CC.code }).from(T).leftJoin(CC, eq(CC.id, T.costCodeId)).where(eq(T.projectId, projectId)).orderBy(asc(T.taskNo)),
        tx.select({ taskId: CE.taskId, category: CE.category, amount: CE.amount }).from(CE).where(eq(CE.projectId, projectId)),
        this.taskHours(tx, eq(TE.projectId, projectId)),
      ]);
      return { project, ...taskCosts(tasks.map((r) => this.tcTask(r.t, r.costCode)), costs, hours) };
    });
  }

  /** Everything booked to one task: time, plant, stores and other costs. */
  @Get('tasks/:id/costs')
  @Permission('pm.earned_value')
  taskCostDetail(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [row] = await tx.select({ t: T, costCode: CC.code }).from(T).leftJoin(CC, eq(CC.id, T.costCodeId)).where(eq(T.id, id));
      if (!row) throw new NotFoundException('Task not found');
      const E = schema.employees;
      const PLU = schema.plantUsage;
      const AS = schema.assets;
      const MV = schema.stockMovements;
      const IT = schema.stockItems;
      const [costs, hours, time, plant, stores, other] = await Promise.all([
        tx.select({ taskId: CE.taskId, category: CE.category, amount: CE.amount }).from(CE).where(eq(CE.taskId, id)),
        this.taskHours(tx, eq(TE.taskId, id)),
        tx
          .select({ id: TE.id, workDate: TE.workDate, employee: sql<string>`${E.firstName} || ' ' || ${E.lastName}`, normalHours: TE.normalHours, overtimeHours: TE.overtimeHours, sundayHours: TE.sundayHours, status: TE.status, note: TE.note })
          .from(TE)
          .innerJoin(E, eq(E.id, TE.employeeId))
          .where(eq(TE.taskId, id))
          .orderBy(desc(TE.workDate))
          .limit(500),
        tx
          .select({ id: PLU.id, usedOn: PLU.usedOn, assetNo: AS.assetNo, asset: AS.name, quantity: PLU.quantity, rateUnit: PLU.rateUnit, amount: PLU.amount, operatorName: PLU.operatorName })
          .from(PLU)
          .innerJoin(AS, eq(AS.id, PLU.assetId))
          .where(eq(PLU.taskId, id))
          .orderBy(desc(PLU.usedOn))
          .limit(500),
        tx
          .select({ id: MV.id, movedOn: MV.movedOn, kind: MV.kind, sku: IT.sku, item: IT.name, unit: IT.unit, quantity: MV.quantity, value: MV.value, docNo: MV.docNo })
          .from(MV)
          .innerJoin(IT, eq(IT.id, MV.itemId))
          .where(eq(MV.taskId, id))
          .orderBy(desc(MV.movedOn))
          .limit(500),
        tx
          .select({ id: CE.id, entryDate: CE.entryDate, category: CE.category, description: CE.description, amount: CE.amount, reference: CE.reference, source: CE.source })
          .from(CE)
          .where(and(eq(CE.taskId, id), sql`${CE.source} not in ('plant', 'stores')`))
          .orderBy(desc(CE.entryDate))
          .limit(500),
      ]);
      return {
        summary: taskCost(this.tcTask(row.t, row.costCode), costs, hours),
        time: time.map((r) => ({ ...r, hours: new Decimal(r.normalHours).plus(r.overtimeHours).plus(r.sundayHours).toFixed(2) })),
        plant,
        stores: stores.map((r) => ({ ...r, value: r.value === null ? null : new Decimal(r.value).negated().toFixed(2) })),
        other,
      };
    });
  }

  private tcTask(t: PmTask, costCode: string | null): TcTask {
    return { id: t.id, ref: taskRef(t.taskNo), title: t.title, status: t.status, costCode, budget: t.budget, percent: t.percentComplete, estimateHours: t.estimateHours };
  }

  private async taskHours(tx: Tx, where: ReturnType<typeof eq>): Promise<TcHours[]> {
    const rows = await tx
      .select({ taskId: TE.taskId, hours: sql<string>`(${TE.normalHours} + ${TE.overtimeHours} + ${TE.sundayHours})::text`, costed: sql<boolean>`period_finalised(${TE.tenantId}, ${TE.workDate})`, status: TE.status })
      .from(TE)
      .where(and(where, sql`${TE.taskId} is not null`));
    return rows.map((r) => ({ ...r, taskId: r.taskId!, status: r.status as TcHours['status'] }));
  }

  // ================================================================ dashboard and workload

  @Get('dashboard')
  @Permission('pm.view')
  dashboard(@CurrentUser() p: Principal, @Query('projectId') projectId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const t = today();
      const scope = projectId ? eq(T.projectId, projectId) : undefined;
      const [tasks, ms, risks, projects, people] = await Promise.all([
        this.decorate(tx, await this.loadTasks(tx, scope)),
        tx.select().from(M).where(projectId ? eq(M.projectId, projectId) : undefined),
        tx.select().from(R).where(projectId ? eq(R.projectId, projectId) : undefined),
        tx.select({ id: P.id, code: P.code, name: P.name, status: P.status }).from(P).where(projectId ? eq(P.id, projectId) : undefined).orderBy(asc(P.code)),
        tx.select({ id: U.id, fullName: U.fullName }).from(U),
      ]);
      const open = tasks.filter((x) => x.status !== 'done');
      const overdue = open.filter((x) => x.overdue);
      const weekEnd = new Date(Date.parse(`${t}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
      const msWithState = ms.map((m) => ({ ...m, state: milestoneState(m, tasks.filter((x) => x.milestoneId === m.id), t) }));

      const health = projects
        .filter((pr) => pr.status !== 'final_account' && pr.status !== 'closed')
        .map((pr) => {
          const pt = tasks.filter((x) => x.projectId === pr.id);
          const pOpen = pt.filter((x) => x.status !== 'done');
          const pms = msWithState.filter((m) => m.projectId === pr.id);
          const pr_risks = risks.filter((r) => r.projectId === pr.id && r.status !== 'closed');
          const next = pms.filter((m) => !m.completedOn).sort((a, b) => a.dueOn.localeCompare(b.dueOn))[0];
          return {
            project: pr,
            tasks: pt.length,
            done: pt.length - pOpen.length,
            progress: pt.length ? Math.round(((pt.length - pOpen.length) / pt.length) * 100) : 0,
            overdue: pOpen.filter((x) => x.overdue).length,
            openRisks: pr_risks.length,
            nextMilestone: next ? { name: next.name, dueOn: next.dueOn, state: next.state } : null,
            ...projectHealth({
              openTasks: pOpen.length,
              overdueTasks: pOpen.filter((x) => x.overdue).length,
              lateMilestones: pms.filter((m) => m.state === 'late').length,
              atRiskMilestones: pms.filter((m) => m.state === 'at_risk').length,
              topRiskScore: Math.max(0, ...pr_risks.map((r) => r.score ?? r.likelihood * r.impact)),
            }),
          };
        });

      const byAssignee = new Map<string, { open: number; overdue: number; hours: number }>();
      for (const x of open) {
        const k = x.assigneeId ?? 'unassigned';
        const row = byAssignee.get(k) ?? { open: 0, overdue: 0, hours: 0 };
        row.open += 1;
        if (x.overdue) row.overdue += 1;
        row.hours += Number(x.estimateHours ?? 0);
        byAssignee.set(k, row);
      }
      return {
        counts: {
          total: tasks.length,
          open: open.length,
          overdue: overdue.length,
          dueThisWeek: open.filter((x) => x.dueOn && x.dueOn >= t && x.dueOn <= weekEnd).length,
          blocked: open.filter((x) => x.blockedBy.length > 0).length,
          unassigned: open.filter((x) => !x.assigneeId).length,
          doneLast30: tasks.filter((x) => x.completedAt && x.completedAt.toISOString().slice(0, 10) >= new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)).length,
        },
        byStatus: STATUSES.map((s) => ({ status: s, count: tasks.filter((x) => x.status === s).length })),
        byPriority: (['urgent', 'high', 'medium', 'low'] as const).map((pr) => ({ priority: pr, count: open.filter((x) => x.priority === pr).length })),
        overdue: overdue.sort((a, b) => (a.dueOn ?? '').localeCompare(b.dueOn ?? '')).slice(0, 8),
        upcomingMilestones: msWithState.filter((m) => !m.completedOn).sort((a, b) => a.dueOn.localeCompare(b.dueOn)).slice(0, 6).map((m) => ({ ...m, projectCode: projects.find((x) => x.id === m.projectId)?.code ?? '' })),
        health,
        risks: { open: risks.filter((r) => r.status !== 'closed').length, high: risks.filter((r) => r.status !== 'closed' && (r.score ?? 0) >= 15).length, issues: risks.filter((r) => r.status !== 'closed' && r.kind === 'issue').length, heatMap: heatMap(risks) },
        workload: [...byAssignee].map(([id, v]) => ({ assigneeId: id === 'unassigned' ? null : id, name: id === 'unassigned' ? 'Unassigned' : (people.find((u) => u.id === id)?.fullName ?? 'Unknown'), ...v })).sort((a, b) => b.open - a.open),
        throughput: throughput(tasks.filter((x) => x.completedAt).map((x) => x.completedAt!.toISOString().slice(0, 10)), t, 8),
      };
    });
  }

  @Get('workload')
  @Permission('pm.view')
  workloadReport(@CurrentUser() p: Principal, @Query('weeks') weeksParam?: string) {
    const weeks = Math.min(Math.max(Number(weeksParam ?? 6) || 6, 2), 12);
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [tasks, people] = await Promise.all([
        tx.select({ assigneeId: T.assigneeId, status: T.status, startOn: T.startOn, dueOn: T.dueOn, estimateHours: T.estimateHours }).from(T).where(sql`${T.status} <> 'done'`),
        tx.select({ id: U.id, fullName: U.fullName, role: U.role }).from(U).where(eq(U.isActive, true)),
      ]);
      const w = workload(tasks, today(), weeks);
      const openCount = (id: string) => tasks.filter((x) => x.assigneeId === id).length;
      return {
        weeks: w.weeks,
        capacityPerWeek: 40,
        people: people
          .map((u) => ({ ...u, openTasks: openCount(u.id), hours: w.byAssignee.find((b) => b.assigneeId === u.id)?.hours ?? Array.from({ length: weeks }, () => 0) }))
          .filter((u) => u.openTasks > 0 || MANAGERS.includes(u.role) || u.role === 'site_foreman')
          .sort((a, b) => b.openTasks - a.openTasks),
        unassigned: tasks.filter((x) => !x.assigneeId).length,
      };
    });
  }

  // ================================================================ helpers

  private fields(b: Partial<z.infer<typeof TaskFields>>) {
    const out: Partial<typeof T.$inferInsert> = {};
    if (b.title !== undefined) out.title = b.title;
    if (b.description !== undefined) out.description = b.description;
    if (b.milestoneId !== undefined) out.milestoneId = b.milestoneId;
    if (b.priority !== undefined) out.priority = b.priority;
    if (b.assigneeId !== undefined) out.assigneeId = b.assigneeId;
    if (b.startOn !== undefined) out.startOn = b.startOn;
    if (b.dueOn !== undefined) out.dueOn = b.dueOn;
    if (b.estimateHours !== undefined) out.estimateHours = b.estimateHours;
    if (b.costCodeId !== undefined) out.costCodeId = b.costCodeId;
    if (b.budget !== undefined) out.budget = b.budget;
    if (b.labels !== undefined) out.labels = b.labels;
    if (b.checklist !== undefined) out.checklist = b.checklist;
    if (b.dependsOn !== undefined) out.dependsOn = [...new Set(b.dependsOn)];
    return out;
  }

  private loadTasks(tx: Tx, where?: ReturnType<typeof and>) {
    return tx
      .select({ t: T, projectCode: P.code, projectName: P.name, assigneeName: U.fullName, milestoneName: M.name, costCode: CC.code })
      .from(T)
      .innerJoin(P, eq(P.id, T.projectId))
      .leftJoin(U, eq(U.id, T.assigneeId))
      .leftJoin(M, eq(M.id, T.milestoneId))
      .leftJoin(CC, eq(CC.id, T.costCodeId))
      .where(where)
      .orderBy(asc(T.status), asc(T.position))
      .then((rows) => rows.map((r) => ({ ...r.t, projectCode: r.projectCode, projectName: r.projectName, assigneeName: r.assigneeName, milestoneName: r.milestoneName, costCode: r.costCode }) as TaskRow));
  }

  /** Reference, checklist progress, overdue, and what each task is waiting on. */
  private async decorate(tx: Tx, rows: TaskRow[]) {
    const depIds = [...new Set(rows.flatMap((r) => r.dependsOn))];
    const deps = depIds.length ? await tx.select({ id: T.id, taskNo: T.taskNo, status: T.status, dependsOn: T.dependsOn }).from(T).where(inArray(T.id, depIds)) : [];
    const byId = new Map<string, DepTask>(deps.map((d) => [d.id, d]));
    const t = today();
    return rows.map((r) => ({
      ...r,
      ref: taskRef(r.taskNo),
      overdue: r.status !== 'done' && r.dueOn !== null && r.dueOn < t,
      checklistDone: r.checklist.filter((c) => c.done).length,
      checklistTotal: r.checklist.length,
      blockedBy: r.status === 'done' ? [] : blockers(r, byId).map((b) => taskRef(b.taskNo)),
    }));
  }

  private async detail(tx: Tx, id: string) {
    const rows = await this.loadTasks(tx, eq(T.id, id));
    if (!rows.length) throw new NotFoundException('Task not found');
    const [task] = await this.decorate(tx, rows);
    const [comments, deps, progress] = await Promise.all([
      tx.select({ id: C.id, body: C.body, createdAt: C.createdAt, authorName: U.fullName }).from(C).innerJoin(U, eq(U.id, C.authorId)).where(eq(C.taskId, id)).orderBy(asc(C.createdAt)),
      task!.dependsOn.length ? tx.select({ id: T.id, taskNo: T.taskNo, title: T.title, status: T.status }).from(T).where(inArray(T.id, task!.dependsOn)) : Promise.resolve([]),
      tx.select({ id: PU.id, asOf: PU.asOf, percent: PU.percent, note: PU.note, createdAt: PU.createdAt, authorName: U.fullName }).from(PU).innerJoin(U, eq(U.id, PU.createdBy)).where(eq(PU.taskId, id)).orderBy(desc(PU.asOf), desc(PU.createdAt)),
    ]);
    return { ...task!, comments, dependencies: deps.map((d) => ({ ...d, ref: taskRef(d.taskNo) })), progress };
  }

  private async recordProgress(tx: Tx, p: Principal, t: PmTask, percent: number, asOf: string, note: string) {
    await tx.insert(PU).values({ tenantId: p.tenantId, taskId: t.id, asOf, percent, note, createdBy: p.userId });
    await tx.update(T).set({ percentComplete: percent }).where(eq(T.id, t.id));
    await this.audit(tx, p, 'pm_task.progress', t.id, { task: taskRef(t.taskNo), from: t.percentComplete, to: percent, asOf, earned: new Decimal(t.budget).times(percent).div(100).toFixed(2) });
  }

  /** Budgets and cost codes are the commercial baseline: only managers set them. */
  private budgetGuard(p: Principal, b: Partial<z.infer<typeof TaskFields>>) {
    if ((b.budget !== undefined || b.costCodeId !== undefined) && !MANAGERS.includes(p.role)) throw new ForbiddenException('Only a project manager can set a task budget or cost code');
  }

  /** Managers work any task; others the tasks assigned to them or that they raised. */
  private async mayWork(tx: Tx, p: Principal, id: string) {
    const [t] = await tx.select().from(T).where(eq(T.id, id));
    if (!t) throw new NotFoundException('Task not found');
    if (!MANAGERS.includes(p.role) && t.assigneeId !== p.userId && t.createdBy !== p.userId) throw new ForbiddenException('You can change tasks assigned to you or that you raised');
    return t;
  }

  private async waitingOn(tx: Tx, ids: string[]) {
    if (!ids.length) return [];
    return tx.select({ taskNo: T.taskNo }).from(T).where(and(inArray(T.id, ids), sql`${T.status} <> 'done'`));
  }

  /** Dependencies must be tasks on the same project, without loops; started work needs them done. */
  private async checkDeps(tx: Tx, taskId: string | null, projectId: string, deps: string[], status: TaskStatus) {
    if (!deps.length) return;
    const found = await tx.select({ id: T.id, projectId: T.projectId }).from(T).where(inArray(T.id, deps));
    if (found.length !== new Set(deps).size || found.some((f) => f.projectId !== projectId)) throw new BadRequestException('A task can only depend on other tasks on the same project');
    if (taskId) {
      const all = await tx.select({ id: T.id, dependsOn: T.dependsOn }).from(T).where(eq(T.projectId, projectId));
      if (createsCycle(taskId, deps, new Map(all.map((a) => [a.id, a.dependsOn])))) throw new BadRequestException('That would make the tasks wait on each other in a loop');
    }
    if (NEEDS_DEPENDENCIES.includes(status)) {
      const waiting = await this.waitingOn(tx, deps);
      if (waiting.length) throw new BadRequestException(`Waiting on ${waiting.map((w) => taskRef(w.taskNo)).join(', ')}: finish ${waiting.length === 1 ? 'it' : 'them'} first`);
    }
  }

  private audit(tx: Tx, p: Principal, action: string, entityId: string, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType: action.split('.')[0]!, entityId, payload });
  }
}
