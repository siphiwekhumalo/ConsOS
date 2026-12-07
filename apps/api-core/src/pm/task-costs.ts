import { Decimal } from '@constructos/dsl-parser';

/**
 * Cost by task. Pure: the controller loads rows, this adds them up.
 *
 * A task's actual cost is the cost entries booked to it (labour from payroll,
 * plant usage, stores issues less returns, anything else posted to the task).
 * Labour reaches the cost ledger when the month's payroll is finalised, so
 * hours booked in an open month are shown as hours not yet costed.
 */

export const CATEGORIES = ['labour', 'material', 'plant', 'subcontract', 'overhead', 'other'] as const;
export type CostCategory = (typeof CATEGORIES)[number];

export interface TcTask {
  id: string;
  ref: string;
  title: string;
  status: string;
  costCode: string | null;
  budget: string;
  percent: number;
  estimateHours: string | null;
}
export interface TcCost {
  taskId: string | null;
  category: CostCategory;
  amount: string;
}
export interface TcHours {
  taskId: string;
  hours: string;
  /** Payroll for the month is finalised, so these hours are in the cost ledger. */
  costed: boolean;
  status: 'submitted' | 'approved' | 'rejected';
}

type Decimal = InstanceType<typeof Decimal>;
const ZERO = new Decimal(0);
const money = (d: Decimal) => d.toFixed(2);
const ratio = (a: Decimal, b: Decimal) => (b.greaterThan(0) ? Number(a.div(b).toFixed(2)) : null);

export function taskCost(task: TcTask, costs: TcCost[], hours: TcHours[]) {
  const by = Object.fromEntries(CATEGORIES.map((c) => [c, ZERO])) as Record<CostCategory, Decimal>;
  for (const c of costs) if (c.taskId === task.id) by[c.category] = by[c.category].plus(c.amount);
  const actual = CATEGORIES.reduce((s, c) => s.plus(by[c]), ZERO);
  const budget = new Decimal(task.budget);
  const earned = budget.times(task.percent).div(100);
  let booked = ZERO;
  let uncosted = ZERO;
  for (const h of hours) {
    if (h.taskId !== task.id || h.status === 'rejected') continue;
    booked = booked.plus(h.hours);
    if (!h.costed) uncosted = uncosted.plus(h.hours);
  }
  const estimate = task.estimateHours === null ? null : new Decimal(task.estimateHours);
  return {
    ...task,
    actual: money(actual),
    byCategory: Object.fromEntries(CATEGORIES.map((c) => [c, money(by[c])])) as Record<CostCategory, string>,
    earned: money(earned),
    /** Budget less actual: negative is an overrun. */
    variance: money(budget.minus(actual)),
    cpi: budget.greaterThan(0) ? ratio(earned, actual) : null,
    /** Share of the budget spent, against percent complete. */
    spentPercent: budget.greaterThan(0) ? Number(actual.div(budget).times(100).toFixed(1)) : null,
    hours: booked.toFixed(2),
    hoursNotCosted: uncosted.toFixed(2),
    hoursPercent: estimate && estimate.greaterThan(0) ? Number(booked.div(estimate).times(100).toFixed(1)) : null,
    flag: flag(budget, actual, earned, task.percent),
  };
}

/** Over budget outright, or spending faster than the work is getting done. A task with no budget has nothing to measure against. */
export function flag(budget: Decimal, actual: Decimal, earned: Decimal, percent: number): 'over_budget' | 'overrunning' | null {
  if (budget.greaterThan(0) && actual.greaterThan(budget)) return 'over_budget';
  if (budget.greaterThan(0) && actual.greaterThan(0) && percent < 100 && actual.greaterThan(earned.times(1.1))) return 'overrunning';
  return null;
}

export function taskCosts(tasks: TcTask[], costs: TcCost[], hours: TcHours[]) {
  const rows = tasks.map((t) => taskCost(t, costs, hours));
  const sum = (k: 'budget' | 'actual' | 'earned') => rows.reduce((s, r) => s.plus(r[k]), ZERO);
  const untasked = costs.filter((c) => !c.taskId).reduce((s, c) => s.plus(c.amount), ZERO);
  const actual = sum('actual');
  return {
    tasks: rows,
    totals: {
      budget: money(sum('budget')),
      actual: money(actual),
      earned: money(sum('earned')),
      variance: money(sum('budget').minus(actual)),
      cpi: ratio(sum('earned'), actual),
      hours: rows.reduce((s, r) => s.plus(r.hours), ZERO).toFixed(2),
      hoursNotCosted: rows.reduce((s, r) => s.plus(r.hoursNotCosted), ZERO).toFixed(2),
      /** Project cost not booked to any task: what task-level reporting can't see. */
      untasked: money(untasked),
      taskedPercent: actual.plus(untasked).greaterThan(0) ? Number(actual.div(actual.plus(untasked)).times(100).toFixed(1)) : null,
    },
  };
}
