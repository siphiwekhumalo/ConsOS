import { describe, expect, it } from 'vitest';
import { Decimal } from '@constructos/dsl-parser';
import { flag, taskCost, taskCosts, type TcCost, type TcHours, type TcTask } from '../src/pm/task-costs';

const task = (over: Partial<TcTask> = {}): TcTask => ({
  id: 't1',
  ref: 'PT-0001',
  title: 'Lag pipe rack',
  status: 'in_progress',
  costCode: '100',
  budget: '10000.00',
  percent: 50,
  estimateHours: '80.00',
  ...over,
});

describe('cost by task', () => {
  const costs: TcCost[] = [
    { taskId: 't1', category: 'labour', amount: '3000.00' },
    { taskId: 't1', category: 'plant', amount: '1500.00' },
    { taskId: 't1', category: 'material', amount: '1200.00' },
    { taskId: 't1', category: 'material', amount: '-200.00' }, // a return to stores
    { taskId: 't2', category: 'labour', amount: '999.00' },
    { taskId: null, category: 'other', amount: '500.00' },
  ];
  const hours: TcHours[] = [
    { taskId: 't1', hours: '40.00', costed: true, status: 'approved' },
    { taskId: 't1', hours: '8.00', costed: false, status: 'submitted' },
    { taskId: 't1', hours: '8.00', costed: false, status: 'rejected' },
    { taskId: 't2', hours: '9.00', costed: false, status: 'approved' },
  ];

  it('adds a task’s own costs by category, net of returns', () => {
    const r = taskCost(task(), costs, hours);
    expect(r.actual).toBe('5500.00');
    expect(r.byCategory).toMatchObject({ labour: '3000.00', plant: '1500.00', material: '1000.00', subcontract: '0.00' });
    expect(r.earned).toBe('5000.00');
    expect(r.variance).toBe('4500.00');
    expect(r.cpi).toBe(0.91);
    expect(r.spentPercent).toBe(55);
  });

  it('counts hours booked, leaves out rejected time, and shows what payroll has not costed yet', () => {
    const r = taskCost(task(), costs, hours);
    expect(r.hours).toBe('48.00');
    expect(r.hoursNotCosted).toBe('8.00');
    expect(r.hoursPercent).toBe(60);
  });

  it('has no ratios without a budget, actuals or an estimate', () => {
    const r = taskCost(task({ id: 'x', budget: '0', estimateHours: null }), costs, hours);
    expect(r).toMatchObject({ actual: '0.00', cpi: null, spentPercent: null, hoursPercent: null, flag: null });
  });

  it('flags a task over budget, or spending well ahead of its progress', () => {
    const D = (v: string) => new Decimal(v);
    expect(flag(D('1000'), D('1001'), D('900'), 90)).toBe('over_budget');
    expect(flag(D('1000'), D('600'), D('500'), 50)).toBe('overrunning');
    expect(flag(D('1000'), D('540'), D('500'), 50)).toBe(null);
    expect(flag(D('1000'), D('900'), D('1000'), 100)).toBe(null);
    expect(flag(D('0'), D('900'), D('0'), 0)).toBe(null);
  });

  it('totals a project and shows how much cost is not on any task', () => {
    const r = taskCosts([task(), task({ id: 't2', ref: 'PT-0002', budget: '2000.00', percent: 0, estimateHours: null })], costs, hours);
    expect(r.totals).toMatchObject({ budget: '12000.00', actual: '6499.00', earned: '5000.00', variance: '5501.00', hours: '57.00', hoursNotCosted: '17.00', untasked: '500.00' });
    expect(r.totals.taskedPercent).toBe(92.9);
    expect(r.tasks[1]!.flag).toBe('overrunning');
  });
});
