import { Decimal } from '@constructos/dsl-parser';
import { addDays, daysBetween, weekStart } from './calc';

/**
 * Earned value. Pure: the controller loads rows, this measures them.
 *
 * Scope is the tasks that carry a budget, a cost code and start and due dates.
 *  - Planned value (PV): each task's budget spread evenly over its days, start to due.
 *  - Earned value (EV): each task's budget times its measured percent complete.
 *  - Actual cost (AC): costs booked to the cost codes those tasks sit on.
 * Indices: CPI = EV / AC, SPI = EV / PV. Forecasts assume the cost performance
 * to date continues: EAC = BAC / CPI.
 */

export interface EvTask {
  id: string;
  ref: string;
  title: string;
  costCodeId: string | null;
  budget: string;
  startOn: string | null;
  dueOn: string | null;
  /** The latest measurement, as held on the task. */
  percent: number;
  completedOn: string | null;
  /** Measurements, oldest first. */
  history: { asOf: string; percent: number }[];
}
export interface EvCost {
  costCodeId: string;
  date: string;
  amount: string;
}
export interface EvCode {
  id: string;
  code: string;
  description: string;
  budget: string;
}

type Decimal = InstanceType<typeof Decimal>;
const ZERO = new Decimal(0);
const money = (d: Decimal) => d.toFixed(2);
const ratio = (a: Decimal, b: Decimal) => (b.greaterThan(0) ? Number(a.div(b).toFixed(2)) : null);

/** Share of a task's budget planned to be spent by the end of day `d`. */
export function plannedFraction(startOn: string, dueOn: string, d: string) {
  if (d < startOn) return 0;
  if (d >= dueOn) return 1;
  return (daysBetween(startOn, d) + 1) / (daysBetween(startOn, dueOn) + 1);
}

/** Percent complete at the end of day `d`: the latest measurement on or before it. */
export function percentAt(t: Pick<EvTask, 'history' | 'completedOn' | 'percent'>, d: string, today: string) {
  if (d >= today) return t.percent;
  let pct = 0;
  for (const h of t.history) if (h.asOf <= d) pct = h.percent;
  if (t.completedOn && t.completedOn <= d) pct = 100;
  return pct;
}

export function missing(t: Pick<EvTask, 'budget' | 'costCodeId' | 'startOn' | 'dueOn'>) {
  const out: string[] = [];
  if (!new Decimal(t.budget).greaterThan(0)) out.push('budget');
  if (!t.costCodeId) out.push('cost code');
  if (!t.startOn) out.push('start date');
  if (!t.dueOn) out.push('due date');
  return out;
}

function measure(tasks: EvTask[], costs: EvCost[], d: string, today: string) {
  let bac = ZERO;
  let pv = ZERO;
  let ev = ZERO;
  for (const t of tasks) {
    const b = new Decimal(t.budget);
    bac = bac.plus(b);
    pv = pv.plus(b.times(plannedFraction(t.startOn!, t.dueOn!, d)));
    ev = ev.plus(b.times(percentAt(t, d, today)).div(100));
  }
  const ac = costs.filter((c) => c.date <= d).reduce((s, c) => s.plus(c.amount), ZERO);
  return { bac, pv, ev, ac };
}

function indices(m: { bac: Decimal; pv: Decimal; ev: Decimal; ac: Decimal }) {
  const cpi = ratio(m.ev, m.ac);
  const spi = ratio(m.ev, m.pv);
  const eac = cpi ? m.bac.times(m.ac).div(m.ev) : m.bac;
  return {
    bac: money(m.bac),
    pv: money(m.pv),
    ev: money(m.ev),
    ac: money(m.ac),
    cv: money(m.ev.minus(m.ac)),
    sv: money(m.ev.minus(m.pv)),
    cpi,
    spi,
    eac: money(eac),
    etc: money(Decimal.max(eac.minus(m.ac), ZERO)),
    vac: money(m.bac.minus(eac)),
    tcpi: m.bac.greaterThan(m.ac) ? Number(m.bac.minus(m.ev).div(m.bac.minus(m.ac)).toFixed(2)) : null,
    percentComplete: m.bac.greaterThan(0) ? Number(m.ev.div(m.bac).times(100).toFixed(1)) : 0,
    percentPlanned: m.bac.greaterThan(0) ? Number(m.pv.div(m.bac).times(100).toFixed(1)) : 0,
  };
}

/** Red under 0.9, amber under 0.97, on either index. */
export function evRag(cpi: number | null, spi: number | null) {
  const worst = Math.min(cpi ?? 1, spi ?? 1);
  return worst < 0.9 ? 'red' : worst < 0.97 ? 'amber' : 'green';
}

/** Dates for the S-curve: week ends from the first start to the later of finish and as-of, plus as-of itself. */
export function curveDates(from: string, to: string, asOf: string) {
  const weeks = Math.ceil((daysBetween(weekStart(from), to) + 1) / 7);
  const step = weeks > 104 ? 28 : weeks > 52 ? 14 : 7;
  const out = new Set<string>();
  for (let d = addDays(weekStart(from), 6); d < to; d = addDays(d, step)) out.add(d);
  out.add(to);
  out.add(asOf);
  return [...out].sort();
}

export function earnedValue(input: { tasks: EvTask[]; costs: EvCost[]; codes: EvCode[]; asOf: string; today: string }) {
  const { asOf, today } = input;
  const scope = input.tasks.filter((t) => missing(t).length === 0);
  const incomplete = input.tasks
    .filter((t) => missing(t).length > 0 && (new Decimal(t.budget).greaterThan(0) || t.costCodeId))
    .map((t) => ({ id: t.id, ref: t.ref, title: t.title, missing: missing(t) }));
  const codeIds = new Set(scope.map((t) => t.costCodeId!));
  const costs = input.costs.filter((c) => codeIds.has(c.costCodeId));

  const now = indices(measure(scope, costs, asOf, today));
  const plannedStart = scope.length ? scope.reduce((m, t) => (t.startOn! < m ? t.startOn! : m), scope[0]!.startOn!) : null;
  const plannedFinish = scope.length ? scope.reduce((m, t) => (t.dueOn! > m ? t.dueOn! : m), scope[0]!.dueOn!) : null;

  // At the schedule performance to date, the remaining planned duration stretches by 1 / SPI.
  let forecastFinish: string | null = null;
  if (plannedStart && plannedFinish && now.spi && now.percentComplete < 100 && asOf >= plannedStart) {
    const duration = daysBetween(plannedStart, plannedFinish) + 1;
    forecastFinish = addDays(plannedStart, Math.round(duration / now.spi) - 1);
  }

  const byCostCode = [...codeIds]
    .map((id) => {
      const code = input.codes.find((c) => c.id === id);
      const mine = scope.filter((t) => t.costCodeId === id);
      const m = indices(measure(mine, costs.filter((c) => c.costCodeId === id), asOf, today));
      return { costCodeId: id, code: code?.code ?? '?', description: code?.description ?? '', codeBudget: code?.budget ?? '0.00', tasks: mine.length, ...m, rag: evRag(m.cpi, m.spi) };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const curve =
    plannedStart && plannedFinish
      ? curveDates(plannedStart, plannedFinish > asOf ? plannedFinish : asOf, asOf).map((d) => {
          const m = measure(scope, costs, d, today);
          const past = d <= asOf;
          return { date: d, pv: Number(m.pv.toFixed(2)), ev: past ? Number(m.ev.toFixed(2)) : null, ac: past ? Number(m.ac.toFixed(2)) : null };
        })
      : [];

  return {
    asOf,
    ...now,
    rag: evRag(now.cpi, now.spi),
    plannedStart,
    plannedFinish,
    forecastFinish,
    tasksInScope: scope.length,
    tasksOutOfScope: input.tasks.length - scope.length,
    incomplete,
    byCostCode,
    curve,
  };
}
