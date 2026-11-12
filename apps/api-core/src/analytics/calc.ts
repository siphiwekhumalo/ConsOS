import { Decimal } from '@constructos/dsl-parser';

/**
 * Business-intelligence calculations. Pure: the controller loads rows, these
 * functions shape them. All money stays in decimal strings.
 */

type D = InstanceType<typeof Decimal>;
const money = (v: D) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const zero = () => new Decimal(0);

// ---------------------------------------------------------------- dates

/** Last day of a YYYY-MM month. */
export function monthEnd(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** The `count` calendar months ending with the month of `to`, oldest first. */
export function monthKeys(to: string, count: number) {
  const [y, m] = to.split('-').map(Number) as [number, number];
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}

export function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** A day of the given month, clamped to the month's length (pay day 31 → 28 Feb). */
export function dayOfMonth(month: string, day: number) {
  const last = Number(monthEnd(month).slice(8));
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- portfolio cost vs value

/**
 * Cumulative certified value and actual cost at each month end, across all
 * projects. A project's certified value at a date is the gross of its latest
 * certified valuation with a period end on or before that date.
 */
export function costValueTrend(
  months: string[],
  certified: { projectId: string; periodEnd: string; grossToDate: string }[],
  costs: { entryDate: string; amount: string }[],
) {
  const byProject = new Map<string, { periodEnd: string; grossToDate: string }[]>();
  for (const v of certified) {
    const list = byProject.get(v.projectId) ?? [];
    list.push(v);
    byProject.set(v.projectId, list);
  }
  for (const list of byProject.values()) list.sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  const sortedCosts = [...costs].sort((a, b) => a.entryDate.localeCompare(b.entryDate));

  let costIdx = 0;
  let runningCost = zero();
  return months.map((month) => {
    const end = monthEnd(month);
    while (costIdx < sortedCosts.length && sortedCosts[costIdx]!.entryDate <= end) runningCost = runningCost.plus(sortedCosts[costIdx++]!.amount);
    let value = zero();
    for (const list of byProject.values()) {
      const latest = [...list].reverse().find((v) => v.periodEnd <= end);
      if (latest) value = value.plus(latest.grossToDate);
    }
    return { month, value: money(value), cost: money(runningCost), margin: money(value.minus(runningCost)) };
  });
}

// ---------------------------------------------------------------- income statement by month

/**
 * Revenue, cost of sales (expense accounts coded 5xxx, as on the income
 * statement), overheads and profit per month. `rows` are per-account monthly
 * movements: debit minus credit.
 */
export function profitTrend(months: string[], rows: { month: string; type: string; code: string; net: string }[]) {
  return months.map((month) => {
    let revenue = zero();
    let costOfSales = zero();
    let overheads = zero();
    for (const r of rows.filter((x) => x.month === month)) {
      if (r.type === 'income') revenue = revenue.minus(r.net);
      else if (r.type === 'expense' && r.code.startsWith('5')) costOfSales = costOfSales.plus(r.net);
      else if (r.type === 'expense') overheads = overheads.plus(r.net);
    }
    const gross = revenue.minus(costOfSales);
    return {
      month,
      revenue: money(revenue),
      costOfSales: money(costOfSales),
      overheads: money(overheads),
      grossProfit: money(gross),
      netProfit: money(gross.minus(overheads)),
      grossMarginPct: revenue.isZero() ? null : gross.dividedBy(revenue).times(100).toDecimalPlaces(1).toFixed(1),
    };
  });
}

/** Project cost per month split by cost category. */
export function costByCategory(months: string[], costs: { entryDate: string; category: string; amount: string }[]) {
  const cats = ['labour', 'material', 'plant', 'subcontract', 'overhead', 'other'] as const;
  return months.map((month) => {
    const row: Record<string, string> = { month };
    for (const c of cats) row[c] = money(costs.filter((x) => x.category === c && x.entryDate.startsWith(month)).reduce((s, x) => s.plus(x.amount), zero()));
    return row as { month: string } & Record<(typeof cats)[number], string>;
  });
}

// ---------------------------------------------------------------- cash-flow forecast

export interface CashItem {
  date: string;
  amount: string;
  label: string;
}

export interface CashflowInput {
  today: string;
  weeks: number;
  opening: string;
  receivables: CashItem[];
  payables: CashItem[];
  payroll: CashItem[];
  commitments: CashItem[];
}

/**
 * Weekly cash forecast from today. Anything already overdue is assumed to
 * move in the first week. Inflows and outflows are positive amounts.
 */
export function cashflowForecast(i: CashflowInput) {
  const bucket = (date: string) => {
    if (date <= i.today) return 0;
    const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${i.today}T00:00:00Z`)) / 86_400_000);
    return Math.floor(days / 7);
  };
  const horizonEnd = addDays(i.today, i.weeks * 7 - 1);
  const sum = (items: CashItem[], week: number) =>
    items.filter((x) => x.date <= horizonEnd && bucket(x.date) === week).reduce((s, x) => s.plus(x.amount), zero());

  let balance = new Decimal(i.opening);
  let lowest = { week: 0, balance: money(balance) };
  const rows = Array.from({ length: i.weeks }, (_, w) => {
    const receipts = sum(i.receivables, w);
    const suppliers = sum(i.payables, w);
    const payroll = sum(i.payroll, w);
    const commitments = sum(i.commitments, w);
    const net = receipts.minus(suppliers).minus(payroll).minus(commitments);
    const opening = balance;
    balance = balance.plus(net);
    if (w === 0 || balance.lessThan(lowest.balance)) lowest = { week: w, balance: money(balance) };
    return {
      week: w + 1,
      from: addDays(i.today, w * 7),
      to: addDays(i.today, w * 7 + 6),
      opening: money(opening),
      receipts: money(receipts),
      suppliers: money(suppliers),
      payroll: money(payroll),
      commitments: money(commitments),
      net: money(net),
      closing: money(balance),
    };
  });
  const beyond = (items: CashItem[]) => money(items.filter((x) => x.date > horizonEnd).reduce((s, x) => s.plus(x.amount), zero()));
  return {
    opening: money(new Decimal(i.opening)),
    closing: money(balance),
    lowest: { ...lowest, from: rows[lowest.week]?.from ?? i.today },
    weeksBelowZero: rows.filter((r) => new Decimal(r.closing).lessThan(0)).length,
    overdueReceivables: money(i.receivables.filter((x) => x.date < i.today).reduce((s, x) => s.plus(x.amount), zero())),
    overduePayables: money(i.payables.filter((x) => x.date < i.today).reduce((s, x) => s.plus(x.amount), zero())),
    beyondHorizon: { receipts: beyond(i.receivables), payments: beyond([...i.payables, ...i.commitments]) },
    rows,
  };
}

/**
 * Expected payroll outflows over the horizon.
 *
 * What the ledger says is still owed comes first: net wages payable on the last
 * run's pay date (or now, if that has passed) and PAYE, UIF and SDL payable by
 * the 7th of the month after that run. Later months repeat the last finalised
 * run: net pay on the same day of each month, SARS by the 7th of the next.
 */
export function payrollOutflows(
  last: { payDate: string; netTotal: string; payeTotal: string; uifTotal: string; sdlTotal: string } | null,
  today: string,
  weeks: number,
  owed: { wages: string; statutory: string } = { wages: '0', statutory: '0' },
): CashItem[] {
  if (!last) return [];
  const end = addDays(today, weeks * 7 - 1);
  const payDay = Number(last.payDate.slice(8));
  const lastMonth = last.payDate.slice(0, 7);
  const statutory = money(new Decimal(last.payeTotal).plus(last.uifTotal).plus(last.sdlTotal));
  const net = money(new Decimal(last.netTotal));
  const atLeastToday = (d: string) => (d < today ? today : d);
  const out: CashItem[] = [];
  if (new Decimal(owed.wages).greaterThan(0)) out.push({ date: atLeastToday(last.payDate), amount: money(new Decimal(owed.wages)), label: 'Net wages still payable' });
  if (new Decimal(owed.statutory).greaterThan(0)) out.push({ date: atLeastToday(`${nextMonth(lastMonth)}-07`), amount: money(new Decimal(owed.statutory)), label: 'PAYE, UIF and SDL still payable' });
  for (const month of monthRange(nextMonth(lastMonth), end.slice(0, 7))) {
    const payOn = dayOfMonth(month, payDay);
    if (payOn >= today && payOn <= end) out.push({ date: payOn, amount: net, label: `Net pay ${month} (projected)` });
    const emp201 = `${nextMonth(month)}-07`;
    if (payOn >= today && emp201 <= end) out.push({ date: emp201, amount: statutory, label: `EMP201 ${month} (projected)` });
  }
  return out.filter((x) => x.date <= end).sort((a, b) => a.date.localeCompare(b.date));
}

export const nextMonth = (month: string) => monthKeys(addDays(monthEnd(month), 1), 1)[0]!;

/** YYYY-MM months from `from` to `to` inclusive. */
export function monthRange(from: string, to: string) {
  const out: string[] = [];
  for (let m = from; m <= to; m = nextMonth(m)) out.push(m);
  return out;
}

// ---------------------------------------------------------------- payroll control checks

/**
 * Exceptions to look at before a pay run is finalised, in the spirit of a
 * payroll control centre: big swings against the last finalised run, nothing
 * paid, or deductions eating most of the gross.
 */
export function payrollAnomalies(
  current: { employeeId: string; name: string; gross: string; net: string }[],
  previous: { employeeId: string; net: string }[],
  thresholdPct = 25,
) {
  const out: { employeeId: string; name: string; issue: string; detail: string }[] = [];
  for (const c of current) {
    const gross = new Decimal(c.gross);
    const net = new Decimal(c.net);
    if (!gross.greaterThan(0)) {
      out.push({ employeeId: c.employeeId, name: c.name, issue: 'no_pay', detail: 'No earnings this period' });
      continue;
    }
    if (net.lessThan(gross.times('0.5'))) out.push({ employeeId: c.employeeId, name: c.name, issue: 'high_deductions', detail: `Net is ${net.dividedBy(gross).times(100).toFixed(0)}% of gross` });
    const prev = previous.find((p) => p.employeeId === c.employeeId);
    if (!prev) {
      out.push({ employeeId: c.employeeId, name: c.name, issue: 'new', detail: 'Not paid in the previous run' });
      continue;
    }
    const before = new Decimal(prev.net);
    if (before.greaterThan(0)) {
      const change = net.minus(before).dividedBy(before).times(100);
      if (change.abs().greaterThan(thresholdPct)) out.push({ employeeId: c.employeeId, name: c.name, issue: 'swing', detail: `Net pay ${change.greaterThan(0) ? 'up' : 'down'} ${change.abs().toFixed(0)}% on last run` });
    }
  }
  return out;
}

// ---------------------------------------------------------------- action centre

export type AlertSeverity = 'critical' | 'warning' | 'info';
export interface Alert {
  id: string;
  module: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  count: number;
  amount?: string;
  link: string;
}

const RANK: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };

/** Most severe first; within a severity, the most items first. Empty checks are dropped. */
export function rankAlerts(alerts: Alert[]) {
  return alerts.filter((a) => a.count > 0).sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.count - a.count || a.title.localeCompare(b.title));
}
