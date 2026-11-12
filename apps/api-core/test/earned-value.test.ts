import { describe, expect, it } from 'vitest';
import { curveDates, earnedValue, evRag, percentAt, plannedFraction, type EvTask } from '../src/pm/earned-value';
import { milestoneProgress } from '../src/pm/calc';

const task = (o: Partial<EvTask>): EvTask => ({ id: 'x', ref: 'PT-0001', title: 't', costCodeId: null, budget: '0', startOn: null, dueOn: null, percent: 0, completedOn: null, history: [], ...o });

describe('earned value', () => {
  it('spreads planned value evenly over the task days, inclusive', () => {
    expect(plannedFraction('2026-01-01', '2026-01-10', '2025-12-31')).toBe(0);
    expect(plannedFraction('2026-01-01', '2026-01-10', '2026-01-01')).toBe(0.1);
    expect(plannedFraction('2026-01-01', '2026-01-10', '2026-01-08')).toBe(0.8);
    expect(plannedFraction('2026-01-01', '2026-01-10', '2026-01-10')).toBe(1);
  });

  it('reads percent complete from the history for past dates', () => {
    const t = task({ percent: 60, history: [{ asOf: '2026-01-05', percent: 30 }, { asOf: '2026-01-09', percent: 60 }] });
    expect(percentAt(t, '2026-01-04', '2026-02-01')).toBe(0);
    expect(percentAt(t, '2026-01-07', '2026-02-01')).toBe(30);
    expect(percentAt(t, '2026-02-01', '2026-02-01')).toBe(60);
    expect(percentAt(task({ completedOn: '2026-01-07', percent: 100 }), '2026-01-08', '2026-02-01')).toBe(100);
  });

  it('measures PV, EV and AC with the standard indices', () => {
    const r = earnedValue({
      asOf: '2026-01-08',
      today: '2026-02-01',
      codes: [
        { id: 'X', code: '100', description: 'Scaffold', budget: '1200.00' },
        { id: 'Y', code: '200', description: 'Insulation', budget: '3000.00' },
        { id: 'Z', code: '900', description: 'Other', budget: '0.00' },
      ],
      tasks: [
        task({ id: 'a', costCodeId: 'X', budget: '1000.00', startOn: '2026-01-01', dueOn: '2026-01-10', percent: 50, history: [{ asOf: '2026-01-05', percent: 50 }] }),
        task({ id: 'b', costCodeId: 'Y', budget: '3000.00', startOn: '2026-01-06', dueOn: '2026-01-15', percent: 20, history: [{ asOf: '2026-01-08', percent: 20 }] }),
        task({ id: 'c', ref: 'PT-0003', budget: '500.00' }),
        task({ id: 'd' }),
      ],
      costs: [
        { costCodeId: 'X', date: '2026-01-03', amount: '600.00' },
        { costCodeId: 'Y', date: '2026-01-07', amount: '700.00' },
        { costCodeId: 'Y', date: '2026-01-09', amount: '999.00' },
        { costCodeId: 'Z', date: '2026-01-02', amount: '5000.00' },
      ],
    });
    expect(r).toMatchObject({ bac: '4000.00', pv: '1700.00', ev: '1100.00', ac: '1300.00', cv: '-200.00', sv: '-600.00', cpi: 0.85, spi: 0.65 });
    expect(r).toMatchObject({ eac: '4727.27', etc: '3427.27', vac: '-727.27', tcpi: 1.07, percentComplete: 27.5, percentPlanned: 42.5, rag: 'red' });
    expect(r).toMatchObject({ plannedStart: '2026-01-01', plannedFinish: '2026-01-15', forecastFinish: '2026-01-23', tasksInScope: 2, tasksOutOfScope: 2 });
    expect(r.incomplete).toEqual([{ id: 'c', ref: 'PT-0003', title: 't', missing: ['cost code', 'start date', 'due date'] }]);
    expect(r.byCostCode.map((c) => [c.code, c.ev, c.ac, c.cpi])).toEqual([['100', '500.00', '600.00', 0.83], ['200', '600.00', '700.00', 0.86]]);
    expect(r.curve.map((p) => p.date)).toEqual(['2026-01-04', '2026-01-08', '2026-01-11', '2026-01-15']);
    expect(r.curve[1]).toEqual({ date: '2026-01-08', pv: 1700, ev: 1100, ac: 1300 });
    expect(r.curve[3]).toEqual({ date: '2026-01-15', pv: 4000, ev: null, ac: null });
  });

  it('has no indices before any cost or plan', () => {
    const r = earnedValue({ asOf: '2026-01-01', today: '2026-01-01', codes: [], costs: [], tasks: [task({ costCodeId: 'X', budget: '100', startOn: '2026-02-01', dueOn: '2026-02-10' })] });
    expect(r).toMatchObject({ pv: '0.00', ev: '0.00', cpi: null, spi: null, eac: '100.00', rag: 'green', forecastFinish: null });
  });

  it('bands the indices and lays out the curve', () => {
    expect([evRag(1.02, 0.99), evRag(0.95, 1), evRag(1, 0.85), evRag(null, null)]).toEqual(['green', 'amber', 'red', 'green']);
    expect(curveDates('2026-01-01', '2026-01-15', '2026-01-08')).toEqual(['2026-01-04', '2026-01-08', '2026-01-11', '2026-01-15']);
  });

  it('weights milestone progress by budget when tasks carry one', () => {
    expect(milestoneProgress([{ status: 'done', budget: '1000', percent: 100 }, { status: 'todo', budget: '3000', percent: 20 }])).toBe(40);
    expect(milestoneProgress([{ status: 'done', budget: '0', percent: 100 }, { status: 'todo', budget: '0', percent: 0 }])).toBe(50);
    expect(milestoneProgress([])).toBe(0);
  });
});
