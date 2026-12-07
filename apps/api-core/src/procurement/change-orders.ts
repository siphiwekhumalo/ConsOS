import { Decimal } from '@constructos/dsl-parser';
import { lineAmount } from './calc';

/** Change orders on commitments. Pure and decimal-only: amounts are fixed-2 strings. */

type D = InstanceType<typeof Decimal>;
const d = (v: string | number | null | undefined) => new Decimal(v ?? 0);
const money = (v: D) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

export const changeRef = (no: number) => `CO-${String(no).padStart(3, '0')}`;
export const revisionRef = (no: number) => `BR-${String(no).padStart(3, '0')}`;

export interface OrderLineNow {
  id: string;
  lineNo: number;
  description: string;
  quantity: string;
  unitPrice: string;
  /** Already delivered: the new quantity may not go below it. */
  received: string;
}

export interface OrderChangeLine {
  poLineId?: string | null;
  description?: string | null;
  quantity: string;
  unitPrice: string;
}

export interface PricedChangeLine extends OrderChangeLine {
  lineNo: number | null;
  was: string;
  now: string;
  delta: string;
}

/**
 * Price an order change: each changed line is the difference between its new
 * and current value; a new line is its full value. Problems (unknown line, the
 * same line twice, below what was received, no change at all) come back as
 * messages so the API can refuse before the database does.
 */
export function priceOrderChange(current: OrderLineNow[], lines: OrderChangeLine[]): { amount: string; lines: PricedChangeLine[]; problems: string[] } {
  const byId = new Map(current.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const problems: string[] = [];
  let total = new Decimal(0);
  const priced = lines.map((l): PricedChangeLine => {
    const now = d(lineAmount(l.quantity, l.unitPrice));
    if (!l.poLineId) {
      total = total.plus(now);
      return { ...l, lineNo: null, was: '0.00', now: money(now), delta: money(now) };
    }
    const cur = byId.get(l.poLineId);
    if (!cur) {
      problems.push('A changed line is not on this order');
      return { ...l, lineNo: null, was: '0.00', now: money(now), delta: '0.00' };
    }
    if (seen.has(l.poLineId)) problems.push(`Line ${cur.lineNo} is changed twice`);
    seen.add(l.poLineId);
    if (d(l.quantity).lessThan(d(cur.received))) problems.push(`Line ${cur.lineNo}: ${d(cur.received).toFixed()} already received, so the quantity cannot go below that`);
    const was = d(lineAmount(cur.quantity, cur.unitPrice));
    const unchanged = d(l.quantity).equals(d(cur.quantity)) && d(l.unitPrice).equals(d(cur.unitPrice)) && (!l.description || l.description === cur.description);
    if (unchanged) problems.push(`Line ${cur.lineNo} is not changed`);
    total = total.plus(now.minus(was));
    return { ...l, lineNo: cur.lineNo, was: money(was), now: money(now), delta: money(now.minus(was)) };
  });
  if (!lines.length) problems.push('Add at least one changed or new line');
  return { amount: money(total), lines: priced, problems };
}

export interface ChangeSummaryInput {
  status: string;
  amount: string;
}

/**
 * The value story of a subcontract or order: what it started at, approved
 * changes, what is pending, and the current (revised) value. The current value
 * already includes approved changes, so the original is worked back from it.
 */
export function commitmentStory(currentValue: string, changes: ChangeSummaryInput[]) {
  const sum = (s: string[]) => changes.filter((c) => s.includes(c.status)).reduce((t, c) => t.plus(d(c.amount)), new Decimal(0));
  const approved = sum(['approved']);
  const pending = sum(['draft', 'submitted']);
  return {
    originalValue: money(d(currentValue).minus(approved)),
    approvedChanges: money(approved),
    pendingChanges: money(pending),
    revisedValue: money(d(currentValue)),
    /** If every pending change were approved. */
    projectedValue: money(d(currentValue).plus(pending)),
  };
}

/** Whether a budget revision is a pure transfer (lines net to zero) and its net effect. */
export function revisionNet(lines: { amount: string }[]) {
  const net = lines.reduce((t, l) => t.plus(d(l.amount)), new Decimal(0));
  return { net: money(net), transfer: lines.length > 1 && net.isZero() };
}
