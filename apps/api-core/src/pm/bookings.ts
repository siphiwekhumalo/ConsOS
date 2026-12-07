import { BadRequestException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { schema, type Tx } from '@constructos/db';
import { taskRef } from './calc';

const T = schema.pmTasks;
const CC = schema.costCodes;

/**
 * Time, plant and stores can be booked to a PM task. A task on a cost code
 * fixes the cost code; a task without one takes whichever code is chosen.
 * The database enforces the same rules; these give the clear messages first.
 */

/** A project's tasks to book to: open work first, then finished tasks (late timesheets still land on them). */
export async function bookableTasks(tx: Tx, projectId: string) {
  const rows = await tx
    .select({ id: T.id, taskNo: T.taskNo, title: T.title, status: T.status, costCodeId: T.costCodeId, costCode: CC.code })
    .from(T)
    .leftJoin(CC, eq(CC.id, T.costCodeId))
    .where(eq(T.projectId, projectId))
    .orderBy(sql`${T.status} = 'done'`, asc(T.taskNo));
  return rows.map(({ taskNo, ...r }) => ({ ...r, ref: taskRef(taskNo) }));
}

/**
 * The cost code a booking lands on. Each task is looked up once per call,
 * so a crew's timesheet with many lines on one task costs one query.
 */
export function bookingResolver(tx: Tx) {
  const cache = new Map<string, { projectId: string; costCodeId: string | null; ref: string }>();
  return async (b: { projectId: string; costCodeId?: string | null; taskId?: string | null }): Promise<{ costCodeId: string; taskId: string | null }> => {
    if (!b.taskId) {
      if (!b.costCodeId) throw new BadRequestException('Choose a cost code or a task');
      return { costCodeId: b.costCodeId, taskId: null };
    }
    let t = cache.get(b.taskId);
    if (!t) {
      const [row] = await tx.select({ projectId: T.projectId, costCodeId: T.costCodeId, taskNo: T.taskNo }).from(T).where(eq(T.id, b.taskId));
      if (!row) throw new BadRequestException('Unknown task');
      t = { projectId: row.projectId, costCodeId: row.costCodeId, ref: taskRef(row.taskNo) };
      cache.set(b.taskId, t);
    }
    if (t.projectId !== b.projectId) throw new BadRequestException(`${t.ref} is on another project`);
    if (t.costCodeId) {
      if (b.costCodeId && b.costCodeId !== t.costCodeId) throw new BadRequestException(`${t.ref} is on another cost code; leave the cost code blank to use the task's`);
      return { costCodeId: t.costCodeId, taskId: b.taskId };
    }
    if (!b.costCodeId) throw new BadRequestException(`${t.ref} has no cost code; choose one`);
    return { costCodeId: b.costCodeId, taskId: b.taskId };
  };
}
