import { describe, expect, it } from 'vitest';
import { annualTax } from '../src/payroll/calc';
import { certificate, emp501, eti, etiLedger, reconciliationMonths } from '../src/payroll/year-end';

const table2027 = {
  brackets: [
    { from: 0, base: 0, rate: 18 },
    { from: 245101, base: 44118, rate: 26 },
    { from: 383101, base: 79998, rate: 31 },
    { from: 530201, base: 125599, rate: 36 },
    { from: 695801, base: 185215, rate: 39 },
    { from: 887001, base: 259783, rate: 41 },
    { from: 1878601, base: 666339, rate: 45 },
  ],
  primaryRebate: '17820',
  secondaryRebate: '9765',
  tertiaryRebate: '3249',
  uifCeilingMonthly: '17712',
  medicalCreditMain: '376',
  medicalCreditFirstDep: '376',
  medicalCreditAdditional: '254',
  endsOn: '2027-02-28',
};

describe('2027 tax tables (SARS, published 25 February 2026)', () => {
  it('no tax at the published thresholds', () => {
    expect(annualTax('99000', table2027, 40)).toBe('0.00');
    expect(annualTax('153250', table2027, 66)).toBe('0.00');
    expect(annualTax('171300', table2027, 80)).toBe('0.00');
  });
  it('bracket boundaries match the published fixed amounts', () => {
    // At the top of the first bracket, 18% × 245 100 = 44 118, the next bracket's base.
    expect(annualTax('245100', table2027, 40)).toBe('26298.00'); // 44 118 − 17 820
    expect(annualTax('383100', table2027, 40)).toBe('62178.00'); // 44 118 + 26% × 138 000 = 79 998 (the next base), less 17 820
  });
});

describe('ETI', () => {
  const base = { dateOfBirth: '2002-06-15', startDate: '2026-03-01', idNumber: '0206155800085', period: '2026-05', hours: null };
  it('first-year amounts by band', () => {
    expect(eti({ ...base, remuneration: '2400' }).reason).toBe('paid below R2 500 for 160 hours');
    expect(eti({ ...base, remuneration: '4000' })).toEqual({ amount: '1500.00', month: 3, reason: null });
    expect(eti({ ...base, remuneration: '6500' }).amount).toBe('750.00'); // 1500 − 75% × 1000
    expect(eti({ ...base, remuneration: '7500' }).reason).toBe('paid R7 500 or more');
  });
  it('second-year amounts from month 13, nothing after month 24', () => {
    expect(eti({ ...base, period: '2027-03', remuneration: '4000' })).toMatchObject({ amount: '750.00', month: 13 });
    expect(eti({ ...base, period: '2027-03', remuneration: '6500' }).amount).toBe('375.00'); // 750 − 37.5% × 1000
    expect(eti({ ...base, period: '2028-03', remuneration: '4000' }).reason).toBe('past the first 24 months of employment');
  });
  it('under 160 hours: band on grossed-up pay, amount pro-rated', () => {
    // 80 hours for R2 000 grosses up to R4 000 → R1 500 × 80/160.
    expect(eti({ ...base, remuneration: '2000', hours: '80' }).amount).toBe('750.00');
  });
  it('qualifying conditions', () => {
    expect(eti({ ...base, dateOfBirth: '1990-01-01', remuneration: '4000' }).reason).toMatch(/aged 36/);
    expect(eti({ ...base, idNumber: null, remuneration: '4000' }).reason).toBe('no South African ID number');
    expect(eti({ ...base, startDate: '2012-01-01', remuneration: '4000' }).reason).toBe('employed before 1 October 2013');
  });
  it('sets off against PAYE and carries the excess forward', () => {
    expect(etiLedger([
      { period: '2026-04', paye: '1000', eti: '1500' },
      { period: '2026-03', paye: '2000', eti: '1500' },
      { period: '2026-05', paye: '2000', eti: '0' },
    ])).toEqual([
      { period: '2026-03', earned: '1500.00', used: '1500.00', carriedForward: '0.00' },
      { period: '2026-04', earned: '1500.00', used: '1000.00', carriedForward: '500.00' },
      { period: '2026-05', earned: '0.00', used: '500.00', carriedForward: '0.00' },
    ]);
  });
});

describe('certificates', () => {
  const slip = (paye: string, overtime = '0') => ({
    period: '2026-03',
    earnings: [{ code: 'basic', label: 'Basic', quantity: '1', rate: '10000.00', amount: '10000.00' }, ...(overtime !== '0' ? [{ code: 'overtime', label: 'Overtime', quantity: '5', rate: '100.00', amount: overtime }] : [])],
    gross: String(10000 + Number(overtime)),
    paye,
    uifEmployee: '100.00',
    uifEmployer: '100.00',
    sdl: '100.00',
  });
  it('an IRP5 with source codes when tax was withheld', () => {
    const c = certificate([slip('800.00', '500.00'), slip('700.00')], { startDate: '2026-05-01', endDate: null }, { startsOn: '2026-03-01', endsOn: '2027-02-28' });
    expect(c.type).toBe('IRP5');
    expect(c.periodFrom).toBe('2026-05-01');
    expect(Object.fromEntries(c.codes.map((x) => [x.code, x.amount]))).toEqual({ '3601': '20000.00', '3607': '500.00', '3699': '20500.00', '4102': '1500.00', '4141': '400.00', '4142': '200.00', '4149': '2100.00' });
  });
  it('an IT3(a) with reason 02 when no tax was withheld', () => {
    const c = certificate([slip('0.00')], { startDate: '2020-01-01', endDate: '2026-09-30' }, { startsOn: '2026-03-01', endsOn: '2027-02-28' });
    expect(c).toMatchObject({ type: 'IT3(a)', reasonCode: '02', periodFrom: '2026-03-01', periodTo: '2026-09-30' });
  });
});

describe('EMP501', () => {
  it('interim and annual months', () => {
    expect(reconciliationMonths('2026/27', 'interim')).toEqual(['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08']);
    expect(reconciliationMonths('2026/27', 'annual').slice(-2)).toEqual(['2027-01', '2027-02']);
  });
  it('declared against paid against certificates', () => {
    const r = emp501(
      ['2026-03', '2026-04', '2026-05'],
      [
        { period: '2026-03', status: 'finalised', paye: '3000', uif: '400', sdl: '200', eti: '1000' },
        { period: '2026-04', status: 'finalised', paye: '3000', uif: '400', sdl: '200', eti: '0' },
        { period: '2026-05', status: 'draft', paye: '3000', uif: '400', sdl: '200', eti: '0' },
      ],
      { '2026-03': '2600.00', '2026-04': '3500.00' },
      [{ paye: '6000.00', uif: '800.00', sdl: '400.00' }],
    );
    expect(r.rows.map((x) => [x.period, x.status, x.payable, x.difference])).toEqual([
      ['2026-03', 'finalised', '2600.00', '0.00'],
      ['2026-04', 'finalised', '3600.00', '100.00'],
      ['2026-05', 'draft', '0.00', '0.00'],
    ]);
    expect(r.declared).toMatchObject({ paye: '6000.00', etiUsed: '1000.00', payable: '6200.00', paid: '6100.00' });
    expect(r.checks.map((c) => c.ok)).toEqual([false, true, false]);
    expect(r.balanced).toBe(false);
  });
});
