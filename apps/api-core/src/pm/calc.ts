/**
 * Project management calculations. Pure: the controller loads rows, these shape them.
 */

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'done';
export const STATUSES: TaskStatus[] = ['backlog', 'todo', 'in_progress', 'review', 'done'];
/** Moving a task into these needs every task it depends on to be done. */
export const NEEDS_DEPENDENCIES: TaskStatus[] = ['in_progress', 'review', 'done'];

const DAY = 86_400_000;
const toTime = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(toTime(d) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((toTime(to) - toTime(from)) / DAY);
/** Monday of the week containing the date. */
export function weekStart(d: string) {
  const day = new Date(toTime(d)).getUTCDay(); // 0 = Sunday
  return addDays(d, day === 0 ? -6 : 1 - day);
}

// ---------------------------------------------------------------- board order

/**
 * A position between two neighbours on the board, so a moved card needs no
 * renumbering of the rest of the column. Positions are spaced 1000 apart.
 */
export function positionBetween(before: number | null, after: number | null) {
  if (before === null && after === null) return 1000;
  if (before === null) return after! - 1000;
  if (after === null) return before + 1000;
  return (before + after) / 2;
}

// ---------------------------------------------------------------- dependencies

export interface DepTask {
  id: string;
  taskNo: number;
  status: TaskStatus;
  dependsOn: string[];
}

/** The unfinished tasks this one is waiting on. */
export function blockers(task: Pick<DepTask, 'dependsOn'>, byId: Map<string, DepTask>) {
  return task.dependsOn.map((id) => byId.get(id)).filter((t): t is DepTask => Boolean(t && t.status !== 'done'));
}

/** Would giving `taskId` these dependencies create a loop (A waits on B waits on A)? */
export function createsCycle(taskId: string, newDeps: string[], depsOf: Map<string, string[]>) {
  const seen = new Set<string>();
  const stack = [...newDeps];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(depsOf.get(id) ?? []));
  }
  return false;
}

export const taskRef = (n: number) => `PT-${String(n).padStart(4, '0')}`;
export const riskRef = (n: number) => `R-${String(n).padStart(3, '0')}`;

// ---------------------------------------------------------------- milestones

export type MilestoneState = 'complete' | 'late' | 'at_risk' | 'on_track';

/**
 * Complete when signed off. Late when past due. At risk when due within 14
 * days with less than three-quarters of its tasks done, or when any of its
 * tasks is already overdue.
 */
export function milestoneState(m: { dueOn: string; completedOn: string | null }, tasks: { status: TaskStatus; dueOn: string | null }[], today: string): MilestoneState {
  if (m.completedOn) return 'complete';
  if (m.dueOn < today) return 'late';
  const done = tasks.filter((t) => t.status === 'done').length;
  const progress = tasks.length ? done / tasks.length : 0;
  const overdueTask = tasks.some((t) => t.status !== 'done' && t.dueOn !== null && t.dueOn < today);
  if (overdueTask || (daysBetween(today, m.dueOn) <= 14 && progress < 0.75)) return 'at_risk';
  return 'on_track';
}

/**
 * A milestone's progress. Weighted by task budget when its tasks carry budgets
 * (so a big task counts for more), otherwise the share of tasks done.
 */
export function milestoneProgress(tasks: { status: TaskStatus; budget: string; percent: number }[]) {
  if (!tasks.length) return 0;
  const total = tasks.reduce((s, t) => s + Number(t.budget), 0);
  if (total > 0) return Math.round(tasks.reduce((s, t) => s + Number(t.budget) * t.percent, 0) / total);
  return Math.round((tasks.filter((t) => t.status === 'done').length / tasks.length) * 100);
}

// ---------------------------------------------------------------- project health

export type Rag = 'green' | 'amber' | 'red';

/**
 * Red: a late milestone, a high risk (score 15+) still open, or more than a
 * fifth of open tasks overdue. Amber: any overdue task, a milestone at risk,
 * or a medium-high risk (10+). Otherwise green.
 */
export function projectHealth(i: { openTasks: number; overdueTasks: number; lateMilestones: number; atRiskMilestones: number; topRiskScore: number }) {
  const reasons: string[] = [];
  let rag: Rag = 'green';
  const red = (why: string) => {
    rag = 'red';
    reasons.push(why);
  };
  const amber = (why: string) => {
    if (rag === 'green') rag = 'amber';
    reasons.push(why);
  };
  if (i.lateMilestones) red(`${i.lateMilestones} milestone${i.lateMilestones === 1 ? '' : 's'} late`);
  if (i.topRiskScore >= 15) red(`high risk open (score ${i.topRiskScore})`);
  if (i.openTasks && i.overdueTasks / i.openTasks > 0.2) red(`${i.overdueTasks} of ${i.openTasks} open tasks overdue`);
  else if (i.overdueTasks) amber(`${i.overdueTasks} task${i.overdueTasks === 1 ? '' : 's'} overdue`);
  if (i.atRiskMilestones) amber(`${i.atRiskMilestones} milestone${i.atRiskMilestones === 1 ? '' : 's'} at risk`);
  if (i.topRiskScore >= 10 && i.topRiskScore < 15) amber(`risk scored ${i.topRiskScore} open`);
  return { rag, reasons };
}

// ---------------------------------------------------------------- risks

/** Open risks and issues counted by likelihood (rows, 5 at the top) and impact (columns). */
export function heatMap(risks: { likelihood: number; impact: number; status: string }[]) {
  const grid = Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => 0));
  for (const r of risks) if (r.status !== 'closed') grid[5 - r.likelihood]![r.impact - 1]! += 1;
  return grid;
}

export const riskBand = (score: number) => (score >= 15 ? 'high' : score >= 8 ? 'medium' : 'low');

// ---------------------------------------------------------------- workload

export interface LoadTask {
  assigneeId: string | null;
  status: TaskStatus;
  startOn: string | null;
  dueOn: string | null;
  estimateHours: string | null;
}

/**
 * Estimated hours of open work per person per week, for `weeks` weeks from
 * this week. A task's estimate is spread evenly over the weeks from its start
 * (or this week) to its due date; overdue work lands in this week, and work
 * with no due date in the week it starts.
 */
export function workload(tasks: LoadTask[], today: string, weeks: number) {
  const first = weekStart(today);
  const starts = Array.from({ length: weeks }, (_, i) => addDays(first, i * 7));
  const out = new Map<string, number[]>();
  for (const t of tasks) {
    if (t.status === 'done' || !t.assigneeId) continue;
    const hours = Number(t.estimateHours ?? 0);
    const row = out.get(t.assigneeId) ?? Array.from({ length: weeks }, () => 0);
    out.set(t.assigneeId, row);
    if (!hours) continue;
    const from = weekStart(t.startOn && t.startOn > today ? t.startOn : today);
    const to = weekStart(t.dueOn && t.dueOn > today ? t.dueOn : (t.dueOn ? today : from));
    const span = Math.max(1, daysBetween(from, to) / 7 + 1);
    for (let w = 0; w < span; w++) {
      const i = starts.indexOf(addDays(from, w * 7));
      if (i >= 0) row[i]! += hours / span;
    }
  }
  return { weeks: starts, byAssignee: [...out].map(([assigneeId, hours]) => ({ assigneeId, hours: hours.map((h) => Math.round(h * 10) / 10) })) };
}

/** Tasks completed in each of the last `weeks` weeks, oldest first. */
export function throughput(completedOn: string[], today: string, weeks: number) {
  const first = addDays(weekStart(today), -(weeks - 1) * 7);
  return Array.from({ length: weeks }, (_, i) => {
    const from = addDays(first, i * 7);
    const to = addDays(from, 6);
    return { week: from, done: completedOn.filter((d) => d >= from && d <= to).length };
  });
}
