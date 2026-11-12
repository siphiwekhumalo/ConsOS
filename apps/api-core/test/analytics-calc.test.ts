import { describe, expect, it } from 'vitest';
import {
  cashflowForecast,
  costByCategory,
  costValueTrend,
  dayOfMonth,
  monthEnd,
  monthKeys,
  monthRange,
  payrollAnomalies,
  payrollOutflows,
  profitTrend,
  rankAlerts,
  type Alert,
} from '../src/analytics/calc';

describe('dates', () => {
  it('lists months ending with the given month, across a year end', () => {
    expect(monthKeys('2026-02-14', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthRange('2025-11', '2026-02')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });
  it('knows month ends and clamps pay days', () => {
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(dayOfMonth('2026-02', 31)).toBe('2026-02-28');
    expect(dayOfMonth('2026-03', 25)).toBe('2026-03-25');
  });
});

describe('costValueTrend', () => {
  it('takes each project’s latest certificate at each month end and accumulates cost', () => {
    const rows = costValueTrend(
      ['2026-01', '2026-02', '2026-03'],
      [
        { projectId: 'a', periodEnd: '2026-01-31', grossToDate: '100000.00' },
        { projectId: 'a', periodEnd: '2026-03-31', grossToDate: '250000.00' },
        { projectId: 'b', periodEnd: '2026-02-28', grossToDate: '40000.00' },
      ],
      [
        { entryDate: '2025-12-15', amount: '10000.00' },
        { entryDate: '2026-01-20', amount: '60000.00' },
        { entryDate: '2026-03-02', amount: '90000.00' },
        { entryDate: '2026-03-05', amount: '-5000.00' },
      ],
    );
    expect(rows).toEqual([
      { month: '2026-01', value: '100000.00', cost: '70000.00', margin: '30000.00' },
      { month: '2026-02', value: '140000.00', cost: '70000.00', margin: '70000.00' },
      { month: '2026-03', value: '290000.00', cost: '155000.00', margin: '135000.00' },
    ]);
  });
});

describe('profitTrend', () => {
  it('splits expenses into cost of sales (5xxx) and overheads, and income is a credit', () => {
    const [jan, feb] = profitTrend(['2026-01', '2026-02'], [
      { month: '2026-01', type: 'income', code: '4000', net: '-200000.00' },
      { month: '2026-01', type: 'expense', code: '5000', net: '120000.00' },
      { month: '2026-01', type: 'expense', code: '6100', net: '30000.00' },
      { month: '2026-01', type: 'asset', code: '1000', net: '999.00' },
    ]);
    expect(jan).toEqual({ month: '2026-01', revenue: '200000.00', costOfSales: '120000.00', overheads: '30000.00', grossProfit: '80000.00', netProfit: '50000.00', grossMarginPct: '40.0' });
    expect(feb!.grossMarginPct).toBeNull();
  });
});

describe('costByCategory', () => {
  it('totals each category per month', () => {
    const [row] = costByCategory(['2026-01'], [
      { entryDate: '2026-01-01', category: 'labour', amount: '100.00' },
      { entryDate: '2026-01-31', category: 'labour', amount: '50.50' },
      { entryDate: '2026-02-01', category: 'labour', amount: '999.00' },
      { entryDate: '2026-01-10', category: 'plant', amount: '20.00' },
    ]);
    expect(row).toMatchObject({ month: '2026-01', labour: '150.50', plant: '20.00', material: '0.00' });
  });
});

describe('cashflowForecast', () => {
  const base = { today: '2026-03-02', weeks: 4, opening: '100000.00', receivables: [], payables: [], payroll: [], commitments: [] };

  it('buckets by week from today, puts overdue items in week 1 and finds the low point', () => {
    const f = cashflowForecast({
      ...base,
      receivables: [
        { date: '2026-02-01', amount: '20000.00', label: 'overdue' },
        { date: '2026-03-20', amount: '150000.00', label: 'week 3' },
        { date: '2026-06-01', amount: '1.00', label: 'beyond' },
      ],
      payables: [{ date: '2026-03-09', amount: '80000.00', label: 'week 2' }],
      payroll: [{ date: '2026-03-12', amount: '60000.00', label: 'net pay' }],
      commitments: [{ date: '2026-03-29', amount: '10000.00', label: 'week 4' }],
    });
    expect(f.rows.map((r) => [r.from, r.receipts, r.suppliers, r.payroll, r.commitments, r.closing])).toEqual([
      ['2026-03-02', '20000.00', '0.00', '0.00', '0.00', '120000.00'],
      ['2026-03-09', '0.00', '80000.00', '60000.00', '0.00', '-20000.00'],
      ['2026-03-16', '150000.00', '0.00', '0.00', '0.00', '130000.00'],
      ['2026-03-23', '0.00', '0.00', '0.00', '10000.00', '120000.00'],
    ]);
    expect(f.lowest).toEqual({ week: 1, balance: '-20000.00', from: '2026-03-09' });
    expect(f.weeksBelowZero).toBe(1);
    expect(f.overdueReceivables).toBe('20000.00');
    expect(f.beyondHorizon.receipts).toBe('1.00');
  });

  it('with nothing due, holds the opening balance', () => {
    const f = cashflowForecast(base);
    expect(f.closing).toBe('100000.00');
    expect(f.rows).toHaveLength(4);
  });
});

describe('payrollOutflows', () => {
  const run = { payDate: '2026-02-25', netTotal: '200000.00', payeTotal: '30000.00', uifTotal: '3000.00', sdlTotal: '2500.00' };

  it('pays what the ledger still owes, then repeats the run monthly with SARS by the 7th', () => {
    expect(payrollOutflows(run, '2026-03-01', 6, { wages: '0.00', statutory: '35500.00' })).toEqual([
      { date: '2026-03-07', amount: '35500.00', label: 'PAYE, UIF and SDL still payable' },
      { date: '2026-03-25', amount: '200000.00', label: 'Net pay 2026-03 (projected)' },
      { date: '2026-04-07', amount: '35500.00', label: 'EMP201 2026-03 (projected)' },
    ]);
  });

  it('pays unpaid wages of the last run on its pay date, or now if that has passed', () => {
    expect(payrollOutflows(run, '2026-02-20', 1, { wages: '200000.00', statutory: '0' })).toEqual([{ date: '2026-02-25', amount: '200000.00', label: 'Net wages still payable' }]);
    expect(payrollOutflows(run, '2026-02-27', 1, { wages: '1500.00', statutory: '0' })[0]!.date).toBe('2026-02-27');
  });

  it('does not project the month of the run it is based on, and is empty without a run', () => {
    expect(payrollOutflows(run, '2026-02-20', 1)).toEqual([]);
    expect(payrollOutflows(null, '2026-03-01', 4)).toEqual([]);
  });
});

describe('payrollAnomalies', () => {
  it('flags big swings, no pay, heavy deductions and new joiners', () => {
    const issues = payrollAnomalies(
      [
        { employeeId: 'a', name: 'A', gross: '10000.00', net: '8000.00' },
        { employeeId: 'b', name: 'B', gross: '20000.00', net: '16000.00' },
        { employeeId: 'c', name: 'C', gross: '0.00', net: '0.00' },
        { employeeId: 'd', name: 'D', gross: '10000.00', net: '4000.00' },
        { employeeId: 'e', name: 'E', gross: '10000.00', net: '8000.00' },
      ],
      [
        { employeeId: 'a', net: '7800.00' },
        { employeeId: 'b', net: '8000.00' },
        { employeeId: 'c', net: '5000.00' },
        { employeeId: 'd', net: '4100.00' },
      ],
    );
    expect(issues.map((i) => [i.employeeId, i.issue])).toEqual([
      ['b', 'swing'],
      ['c', 'no_pay'],
      ['d', 'high_deductions'],
      ['e', 'new'],
    ]);
    expect(issues[0]!.detail).toBe('Net pay up 100% on last run');
  });
});

describe('rankAlerts', () => {
  const a = (id: string, severity: Alert['severity'], count: number): Alert => ({ id, module: 'x', severity, title: id, detail: '', count, link: '/' });
  it('drops empty checks and orders by severity then size', () => {
    expect(rankAlerts([a('info', 'info', 9), a('w1', 'warning', 1), a('none', 'critical', 0), a('c', 'critical', 2), a('w5', 'warning', 5)]).map((x) => x.id)).toEqual(['c', 'w5', 'w1', 'info']);
  });
});
