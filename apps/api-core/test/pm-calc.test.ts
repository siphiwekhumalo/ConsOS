import { describe, expect, it } from 'vitest';
import { blockers, createsCycle, heatMap, milestoneState, positionBetween, projectHealth, riskBand, throughput, weekStart, workload, type DepTask } from '../src/pm/calc';

describe('positionBetween', () => {
  it('places a card between, before or after its neighbours', () => {
    expect(positionBetween(null, null)).toBe(1000);
    expect(positionBetween(1000, 2000)).toBe(1500);
    expect(positionBetween(null, 1000)).toBe(0);
    expect(positionBetween(3000, null)).toBe(4000);
  });
});

describe('dependencies', () => {
  const t = (id: string, taskNo: number, status: DepTask['status'], dependsOn: string[] = []): DepTask => ({ id, taskNo, status, dependsOn });
  const byId = new Map([t('a', 1, 'done'), t('b', 2, 'in_progress'), t('c', 3, 'todo')].map((x) => [x.id, x]));

  it('lists only unfinished dependencies', () => {
    expect(blockers({ dependsOn: ['a', 'b', 'c'] }, byId).map((x) => x.taskNo)).toEqual([2, 3]);
    expect(blockers({ dependsOn: ['a'] }, byId)).toEqual([]);
  });

  it('spots a loop, directly or through other tasks', () => {
    const depsOf = new Map([['b', ['c']], ['c', ['a']]]);
    expect(createsCycle('a', ['b'], depsOf)).toBe(true);
    expect(createsCycle('a', ['a'], new Map())).toBe(true);
    expect(createsCycle('d', ['b'], depsOf)).toBe(false);
  });
});

describe('milestoneState', () => {
  const today = '2026-11-12';
  it('complete, late, at risk or on track', () => {
    expect(milestoneState({ dueOn: '2026-11-01', completedOn: '2026-10-30' }, [], today)).toBe('complete');
    expect(milestoneState({ dueOn: '2026-11-10', completedOn: null }, [], today)).toBe('late');
    expect(milestoneState({ dueOn: '2026-11-20', completedOn: null }, [{ status: 'done', dueOn: null }, { status: 'todo', dueOn: null }], today)).toBe('at_risk');
    expect(milestoneState({ dueOn: '2027-01-30', completedOn: null }, [{ status: 'todo', dueOn: '2026-11-01' }], today)).toBe('at_risk');
    expect(milestoneState({ dueOn: '2027-01-30', completedOn: null }, [{ status: 'todo', dueOn: '2026-12-01' }], today)).toBe('on_track');
  });
});

describe('projectHealth', () => {
  it('rates red, amber or green with reasons', () => {
    expect(projectHealth({ openTasks: 10, overdueTasks: 0, lateMilestones: 0, atRiskMilestones: 0, topRiskScore: 6 })).toEqual({ rag: 'green', reasons: [] });
    expect(projectHealth({ openTasks: 10, overdueTasks: 1, lateMilestones: 0, atRiskMilestones: 1, topRiskScore: 12 })).toEqual({ rag: 'amber', reasons: ['1 task overdue', '1 milestone at risk', 'risk scored 12 open'] });
    expect(projectHealth({ openTasks: 10, overdueTasks: 3, lateMilestones: 1, atRiskMilestones: 0, topRiskScore: 20 }).rag).toBe('red');
    expect(projectHealth({ openTasks: 10, overdueTasks: 3, lateMilestones: 0, atRiskMilestones: 0, topRiskScore: 0 }).reasons).toEqual(['3 of 10 open tasks overdue']);
  });
});

describe('risks', () => {
  it('counts open risks on a 5×5 grid, likelihood 5 at the top', () => {
    const grid = heatMap([
      { likelihood: 5, impact: 5, status: 'open' },
      { likelihood: 5, impact: 5, status: 'mitigating' },
      { likelihood: 1, impact: 2, status: 'open' },
      { likelihood: 3, impact: 3, status: 'closed' },
    ]);
    expect(grid[0]![4]).toBe(2);
    expect(grid[4]![1]).toBe(1);
    expect(grid[2]![2]).toBe(0);
  });
  it('bands scores', () => {
    expect([riskBand(16), riskBand(9), riskBand(4)]).toEqual(['high', 'medium', 'low']);
  });
});

describe('workload', () => {
  const today = '2026-11-12'; // a Thursday
  it('starts weeks on Monday', () => {
    expect(weekStart(today)).toBe('2026-11-09');
    expect(weekStart('2026-11-15')).toBe('2026-11-09');
  });
  it('spreads estimates over the weeks to the due date; overdue work lands this week', () => {
    const w = workload(
      [
        { assigneeId: 'u1', status: 'todo', startOn: null, dueOn: '2026-11-25', estimateHours: '30' },
        { assigneeId: 'u1', status: 'in_progress', startOn: null, dueOn: '2026-11-01', estimateHours: '8' },
        { assigneeId: 'u1', status: 'done', startOn: null, dueOn: '2026-11-13', estimateHours: '99' },
        { assigneeId: null, status: 'todo', startOn: null, dueOn: null, estimateHours: '5' },
      ],
      today,
      4,
    );
    expect(w.weeks).toEqual(['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
    expect(w.byAssignee).toEqual([{ assigneeId: 'u1', hours: [18, 10, 10, 0] }]);
  });
});

describe('throughput', () => {
  it('counts completions per week, oldest first', () => {
    expect(throughput(['2026-11-10', '2026-11-11', '2026-11-03', '2026-10-01'], '2026-11-12', 2)).toEqual([
      { week: '2026-11-02', done: 1 },
      { week: '2026-11-09', done: 2 },
    ]);
  });
});
