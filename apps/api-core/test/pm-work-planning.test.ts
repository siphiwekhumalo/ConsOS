import { describe, expect, it } from 'vitest';
import { DEFAULT_WORK_SETTINGS as S } from '../src/pm/work/settings';
import { bucketFor, crewOverload, diffPack, disciplineOf, endAfterWorkingDays, findingsFor, gaps, parsePack, phaseOf, propagatePos, spread, t0For, type RuleRow } from '../src/pm/work/planning';

const P = { ...S.planning, workCentreDisciplines: [{ prefix: 'SCAF', discipline: 'scaffolding' as const }, { prefix: 'INS', discipline: 'insulation' as const }], donorControlKeys: ['DON'], plannableControlKeys: ['WRK'] };

describe('weeks', () => {
  it('T0 is the pack week’s Monday, or the next from the cutover day', () => {
    expect(t0For('2026-11-18', null)).toBe('2026-11-16');
    expect(t0For('2026-11-20', 5)).toBe('2026-11-23');
    expect(t0For('2026-11-18', 5)).toBe('2026-11-16');
  });
  it('buckets by weeks from T0; started-but-running work is T0', () => {
    expect(bucketFor('2026-11-18', null, '2026-11-16', 7)).toBe('t0');
    expect(bucketFor('2026-11-24', null, '2026-11-16', 7)).toBe('t1');
    expect(bucketFor('2026-11-10', '2026-11-20', '2026-11-16', 7)).toBe('t0');
    expect(bucketFor('2026-11-10', '2026-11-12', '2026-11-16', 7)).toBe('past');
    expect(bucketFor('2027-03-01', null, '2026-11-16', 7)).toBe('beyond');
    expect(bucketFor(null, null, '2026-11-16', 7)).toBe('none');
  });
});

describe('work pack parsing', () => {
  const csv = ['Order;Activity;Control Key;Work Centre;Functional Location;Earliest Start;Earliest End;Short Text;Priority;PR Number;PO Number;Status',
    '8001.0;10;WRK;SCAF01;FL-1;16.11.2026;20.11.2026;Erect scaffold to valve;2;;;REL',
    '8001;20;DON;ADM;FL-1;;;Admin;;PR9;PO-77;',
    '8001;30;WRK;SCAF01;FL-1;2026-11-30;;Dismantle scaffold;2;;;REL CNF',
    ';40;WRK;SCAF01;;;;No order;;;;'].join('\n');
  it('reads columns by the mapping, cleans numbers, pads operations, builds the key', () => {
    const { rows, warnings } = parsePack(csv, P);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ workOrder: '8001', operation: '0010', start: '2026-11-16', end: '2026-11-20', diffKey: '8001|0010|WRK|SCAF01' });
    expect(rows[2]!.status).toEqual(['CNF', 'REL']);
    expect(warnings).toEqual(['Line 5: no work order, skipped']);
  });
  it('copies the donor PO onto its works order siblings', () => {
    const rows = propagatePos(parsePack(csv, P).rows, P);
    expect(rows[0]!.poNumber).toBe('PO-77');
    expect(rows[0]!.prNumber).toBe('PR9');
  });
  it('names a missing key column', () => {
    expect(parsePack('Foo,Bar\n1,2', P).warnings[0]).toMatch(/no Order, Activity, Control Key, Work Centre column/);
  });
  it('discipline from the work centre, phase from the text', () => {
    expect(disciplineOf('SCAF01', P)).toBe('scaffolding');
    expect(disciplineOf('XYZ', P)).toBeNull();
    expect(phaseOf('Erect scaffold to valve', 'scaffolding', P)).toEqual({ phase: 'erect', status: 'resolved' });
    expect(phaseOf('Erect and dismantle', 'scaffolding', P).status).toBe('combined');
    expect(phaseOf('Inspect', 'scaffolding', P).status).toBe('no_word');
  });
});

describe('comparing packs', () => {
  const rows = parsePack(['Order,Activity,Control Key,Work Centre,Earliest Start', '1,10,WRK,SCAF,2026-11-20', '2,10,WRK,SCAF,2026-11-20', '3,10,WRK,SCAF,2026-11-20', '3,10,WRK,SCAF,2026-11-21'].join('\n'), P).rows;
  const open = [
    { diffKey: '0001|0010|WRK|SCAF'.replace('0001', '1'), state: 'open' as const, start: '2026-11-25', end: null, priority: '', functionalLocation: '', shortText: '', status: [] },
    { diffKey: '9|0010|WRK|SCAF', state: 'open' as const, start: null, end: null, priority: '', functionalLocation: '', shortText: '', status: [] },
    { diffKey: '2|0010|WRK|SCAF', state: 'deleted' as const, start: '2026-11-20', end: null, priority: '', functionalLocation: '', shortText: '', status: [] },
  ];
  it('new, changed, reopened, ambiguous and deleted', () => {
    const d = diffPack(rows, open);
    expect(d.kinds.get('1|0010|WRK|SCAF')).toEqual({ kind: 'changed', changes: ['start'] });
    expect(d.kinds.get('2|0010|WRK|SCAF')?.kind).toBe('reopened');
    expect(d.kinds.get('3|0010|WRK|SCAF')?.kind).toBe('ambiguous');
    expect(d.deleted).toEqual(['9|0010|WRK|SCAF']);
  });
});

describe('findings', () => {
  const row = (o: Partial<RuleRow>): RuleRow => ({ diffKey: 'k', kind: 'changed', previousStart: null, start: '2026-11-18', bucket: 't0', hasJob: true, hasScope: true, hasPo: true, poCancelled: false, jobStarted: false, jobComplete: false, jobPriority: 2, feedPriority: 2, phase: 'erect', workOrder: 'W', scopeMismatch: null, ...o });
  const codes = (r: RuleRow, all: RuleRow[] = [r]) => findingsFor(r, all, P).map((f) => f.code);
  it('a date pulled into the near term without scope or PO blocks', () => {
    expect(codes(row({ previousStart: '2026-12-20', hasScope: false }))).toEqual(['DATE_PULLED_NO_SCOPE']);
    expect(codes(row({ previousStart: '2026-12-20', hasPo: false }))).toEqual(['DATE_PULLED_NO_PO']);
    expect(codes(row({ previousStart: '2026-12-20' }))).toEqual(['DATE_PULLED_SA_RECOMMENDED']);
    expect(codes(row({ previousStart: '2026-11-10' }))).toEqual(['DATE_PUSHED']);
    expect(codes(row({ previousStart: '2027-03-20', start: '2027-02-20', bucket: 't14' }))).toEqual(['DATE_PULLED']);
  });
  it('first dates, new and deleted work', () => {
    expect(codes(row({ kind: 'new', hasJob: false, hasScope: false }))).toEqual(['DATE_FIRST_NO_SCOPE', 'NEW_NOT_SCOPED']);
    expect(codes(row({ kind: 'deleted', jobStarted: true }))).toEqual(['DELETE_IN_PROGRESS']);
    expect(codes(row({ kind: 'deleted' }))).toEqual(['DELETE_NOT_STARTED']);
    expect(codes(row({ kind: 'deleted', jobComplete: true }))).toEqual([]);
  });
  it('phase order on a works order', () => {
    const erect = row({ diffKey: 'a', phase: 'erect', start: '2026-11-20' });
    const dismantle = row({ diffKey: 'b', phase: 'dismantle', start: '2026-11-18' });
    expect(codes(dismantle, [erect, dismantle])).toContain('PHASE_PAIR_REVERSED');
  });
  it('mismatches are reported, and every finding carries a stable identity', () => {
    const f = findingsFor(row({ previousStart: '2026-11-18', feedPriority: 1, scopeMismatch: { picked: 'insulation', job: 'scaffolding' } }), [], P);
    expect(f.map((x) => x.code)).toEqual(['SCOPE_MISMATCH', 'PRIORITY_MISMATCH']);
    expect(f[1]!.dedup).toBe('k|PRIORITY_MISMATCH|1>2');
  });
});

describe('readiness and crews', () => {
  it('lists what is missing', () => {
    expect(gaps({ hasJob: false, matchConfirmed: false, hasScope: false, hasPo: false })).toEqual(['NO_JOB']);
    expect(gaps({ hasJob: true, matchConfirmed: true, hasScope: false, hasPo: false })).toEqual(['NO_SCOPE', 'NO_PO']);
  });
  it('spreads a job’s hours over its working days', () => {
    const m = spread({ id: 'a', crewId: 'c', start: '2026-11-20', end: '2026-11-23', plannedHours: 10, usedHours: 0 });
    expect([...m.entries()]).toEqual([['2026-11-20', 5], ['2026-11-23', 5]]);
  });
  it('refuses a move that overloads a crew day, saying how many days the work needs', () => {
    const others = [{ id: 'x', crewId: 'c', start: '2026-11-16', end: '2026-11-16', plannedHours: 6, usedHours: 0 }];
    expect(crewOverload({ id: 'a', crewId: 'c', start: '2026-11-16', end: null, plannedHours: 4, usedHours: 0 }, others, 8)).toEqual({ day: '2026-11-16', load: 10, daysNeeded: 1 });
    expect(crewOverload({ id: 'a', crewId: 'c', start: '2026-11-17', end: null, plannedHours: 4, usedHours: 0 }, others, 8)).toBeNull();
    expect(crewOverload({ id: 'a', crewId: 'd', start: '2026-11-16', end: null, plannedHours: 20, usedHours: 0 }, others, 8)?.daysNeeded).toBe(3);
  });
  it('working-day spans skip weekends', () => {
    expect(endAfterWorkingDays('2026-11-19', 3)).toBe('2026-11-23');
  });
});
