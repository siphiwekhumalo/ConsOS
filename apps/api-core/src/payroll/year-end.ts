import { Decimal } from '@constructos/dsl-parser';
import type { PayslipEarning } from '@constructos/db';
import { ageOn, monthBounds } from './calc';

/**
 * Payroll year-end: the Employment Tax Incentive, IRP5/IT3(a) certificates and
 * the EMP501 reconciliation. Pure and decimal-only.
 *
 * ETI: SARS "Employment Tax Incentive" page, amounts effective 1 April 2025
 * (the incentive runs to 28 February 2029). Read on 12 November 2026.
 */

type D = InstanceType<typeof Decimal>;
const d = (v: string | number | null | undefined) => new Decimal(v ?? 0);
const s = (v: D) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const ZERO = new Decimal(0);

// ----------------------------------------------------------------- ETI

export interface EtiInput {
  dateOfBirth: string;
  startDate: string;
  idNumber: string | null;
  period: string; // YYYY-MM
  remuneration: string; // the month's gross remuneration
  /** Hours worked in the month; null for salaried staff on a full month (treated as 160). */
  hours: string | null;
}

export interface EtiResult {
  amount: string;
  /** Month of employment (1 = the month they started). */
  month: number;
  /** Why nothing is due, when nothing is due. */
  reason: string | null;
}

/**
 * The monthly ETI for one employee. Qualifying: 18 to 29 years old at the end of
 * the month, a South African ID number, employed on or after 1 October 2013,
 * within their first 24 months, and paid less than R7 500. Months 1–12 use the
 * first-year amounts, 13–24 the second-year amounts. Under 160 hours in the month,
 * remuneration is grossed up to 160 hours to find the band and the incentive is
 * scaled by hours ÷ 160. Paid below R2 500 for 160 hours (the floor where no
 * sectoral minimum wage applies) does not qualify.
 */
export function eti(i: EtiInput): EtiResult {
  const { to } = monthBounds(i.period);
  const [sy, sm] = i.startDate.split('-').map(Number) as [number, number];
  const [py, pm] = i.period.split('-').map(Number) as [number, number];
  const month = (py - sy) * 12 + (pm - sm) + 1;
  const none = (reason: string): EtiResult => ({ amount: '0.00', month, reason });
  if (i.startDate > to) return none('not yet employed');
  if (i.startDate < '2013-10-01') return none('employed before 1 October 2013');
  if (!i.idNumber || !/^\d{13}$/.test(i.idNumber)) return none('no South African ID number');
  const age = ageOn(i.dateOfBirth, to);
  if (age < 18 || age > 29) return none(`aged ${age} (must be 18 to 29)`);
  if (month > 24) return none('past the first 24 months of employment');
  const rem = d(i.remuneration);
  if (!rem.greaterThan(0)) return none('no remuneration this month');
  const hours = i.hours === null ? new Decimal(160) : d(i.hours);
  if (!hours.greaterThan(0)) return none('no hours worked');
  const full = hours.greaterThanOrEqualTo(160);
  const grossedUp = full ? rem : rem.times(160).dividedBy(hours);
  if (grossedUp.greaterThanOrEqualTo(7500)) return none('paid R7 500 or more');
  if (grossedUp.lessThan(2500)) return none('paid below R2 500 for 160 hours');
  const firstYear = month <= 12;
  let amount: D;
  if (grossedUp.lessThan(5500)) amount = new Decimal(firstYear ? 1500 : 750);
  else amount = firstYear ? new Decimal(1500).minus(grossedUp.minus(5500).times('0.75')) : new Decimal(750).minus(grossedUp.minus(5500).times('0.375'));
  if (!full) amount = amount.times(hours).dividedBy(160);
  return { amount: s(Decimal.max(amount, ZERO)), month, reason: null };
}

/**
 * ETI against PAYE, month by month through a tax year. ETI reduces the PAYE paid
 * over; what PAYE cannot absorb is carried forward to later months in the year.
 */
export function etiLedger(runs: { period: string; paye: string; eti: string }[]) {
  let carried = ZERO;
  return [...runs]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((r) => {
      const available = d(r.eti).plus(carried);
      const used = Decimal.min(available, d(r.paye));
      carried = available.minus(used);
      return { period: r.period, earned: s(d(r.eti)), used: s(used), carriedForward: s(carried) };
    });
}

// ----------------------------------------------------------------- certificates

/** SARS source codes used on the certificates this payroll produces. */
export const SOURCE_CODES: Record<string, string> = {
  '3601': 'Income (taxable)',
  '3607': 'Overtime (taxable)',
  '3699': 'Gross remuneration',
  '4102': 'PAYE',
  '4141': 'UIF contribution (employee and employer)',
  '4142': 'SDL contribution',
  '4149': 'Total tax, SDL and UIF',
};

export interface CertificateSlip {
  period: string;
  earnings: PayslipEarning[];
  gross: string;
  paye: string;
  uifEmployee: string;
  uifEmployer: string;
  sdl: string;
}

export interface Certificate {
  type: 'IRP5' | 'IT3(a)';
  /** IT3(a) reason when no tax was withheld. */
  reasonCode: string | null;
  periodFrom: string;
  periodTo: string;
  months: number;
  codes: { code: string; description: string; amount: string }[];
  gross: string;
  paye: string;
  uif: string;
  sdl: string;
}

/**
 * One employee's tax certificate for a tax year, from their finalised payslips.
 * An IRP5 when PAYE was withheld; otherwise an IT3(a) with reason code 02
 * (remuneration below the tax threshold).
 */
export function certificate(slips: CertificateSlip[], employment: { startDate: string; endDate: string | null }, year: { startsOn: string; endsOn: string }): Certificate {
  const sum = (f: (x: CertificateSlip) => D) => slips.reduce((a, x) => a.plus(f(x)), ZERO);
  const overtime = sum((x) => x.earnings.filter((e) => e.code === 'overtime').reduce((a, e) => a.plus(e.amount), ZERO));
  const gross = sum((x) => d(x.gross));
  const income = gross.minus(overtime);
  const paye = sum((x) => d(x.paye));
  const uif = sum((x) => d(x.uifEmployee).plus(x.uifEmployer));
  const sdl = sum((x) => d(x.sdl));
  const codes = [
    { code: '3601', amount: income },
    { code: '3607', amount: overtime },
    { code: '3699', amount: gross },
    { code: '4102', amount: paye },
    { code: '4141', amount: uif },
    { code: '4142', amount: sdl },
    { code: '4149', amount: paye.plus(uif).plus(sdl) },
  ]
    .filter((c) => !c.amount.isZero() || c.code === '3699' || c.code === '4102')
    .map((c) => ({ code: c.code, description: SOURCE_CODES[c.code]!, amount: s(c.amount) }));
  const periodFrom = employment.startDate > year.startsOn ? employment.startDate : year.startsOn;
  const periodTo = employment.endDate && employment.endDate < year.endsOn ? employment.endDate : year.endsOn;
  return {
    type: paye.greaterThan(0) ? 'IRP5' : 'IT3(a)',
    reasonCode: paye.greaterThan(0) ? null : '02',
    periodFrom,
    periodTo,
    months: slips.length,
    codes,
    gross: s(gross),
    paye: s(paye),
    uif: s(uif),
    sdl: s(sdl),
  };
}

// ----------------------------------------------------------------- EMP501

/** Tax-year months for the interim (March–August) or annual (March–February) reconciliation. */
export function reconciliationMonths(taxYear: string, kind: 'interim' | 'annual') {
  const start = Number(taxYear.slice(0, 4));
  const months = Array.from({ length: kind === 'interim' ? 6 : 12 }, (_, i) => {
    const m = ((2 + i) % 12) + 1; // March = 3
    const y = m >= 3 ? start : start + 1;
    return `${y}-${String(m).padStart(2, '0')}`;
  });
  return months;
}

export interface Emp501Month {
  period: string;
  status: 'finalised' | 'draft' | 'none';
  paye: string;
  uif: string;
  sdl: string;
  etiUsed: string;
  payable: string;
  paid: string;
  difference: string;
}

/**
 * The EMP501: what each month's EMP201 declared (from finalised pay runs, ETI
 * applied), against what was paid to SARS, against the certificates' totals.
 */
export function emp501(
  months: string[],
  runs: { period: string; status: string; paye: string; uif: string; sdl: string; eti: string }[],
  paymentsByPeriod: Record<string, string>,
  certificates: { paye: string; uif: string; sdl: string }[],
) {
  const finalised = runs.filter((r) => r.status === 'finalised');
  const ledger = etiLedger(finalised);
  const rows: Emp501Month[] = months.map((period) => {
    const run = runs.find((r) => r.period === period);
    const used = ledger.find((l) => l.period === period)?.used ?? '0.00';
    if (!run || run.status !== 'finalised') {
      const paid = d(paymentsByPeriod[period]);
      return { period, status: run ? 'draft' : 'none', paye: '0.00', uif: '0.00', sdl: '0.00', etiUsed: '0.00', payable: '0.00', paid: s(paid), difference: s(paid.negated()) };
    }
    const payable = d(run.paye).minus(used).plus(run.uif).plus(run.sdl);
    const paid = d(paymentsByPeriod[period]);
    return { period, status: 'finalised', paye: s(d(run.paye)), uif: s(d(run.uif)), sdl: s(d(run.sdl)), etiUsed: used, payable: s(payable), paid: s(paid), difference: s(payable.minus(paid)) };
  });
  const total = (k: keyof Omit<Emp501Month, 'period' | 'status'>) => s(rows.reduce((a, r) => a.plus(r[k]), ZERO));
  const declared = { paye: total('paye'), uif: total('uif'), sdl: total('sdl'), etiUsed: total('etiUsed'), payable: total('payable'), paid: total('paid') };
  const certs = {
    paye: s(certificates.reduce((a, c) => a.plus(c.paye), ZERO)),
    uif: s(certificates.reduce((a, c) => a.plus(c.uif), ZERO)),
    sdl: s(certificates.reduce((a, c) => a.plus(c.sdl), ZERO)),
  };
  const checks = [
    { ok: rows.every((r) => r.status !== 'draft'), message: rows.some((r) => r.status === 'draft') ? `Draft pay runs not finalised: ${rows.filter((r) => r.status === 'draft').map((r) => r.period).join(', ')}` : 'Every pay run in the period is finalised' },
    { ok: declared.paye === certs.paye && declared.uif === certs.uif && declared.sdl === certs.sdl, message: declared.paye === certs.paye && declared.uif === certs.uif && declared.sdl === certs.sdl ? 'Certificates agree with the EMP201 declarations' : `Certificates differ from the declarations (PAYE ${certs.paye} vs ${declared.paye})` },
    { ok: rows.every((r) => d(r.difference).isZero()), message: rows.every((r) => d(r.difference).isZero()) ? 'Every month was paid in full' : `Payment differences in ${rows.filter((r) => !d(r.difference).isZero()).map((r) => r.period).join(', ')}` },
  ];
  return { rows, declared, certificates: certs, checks, balanced: checks.every((c) => c.ok) };
}
