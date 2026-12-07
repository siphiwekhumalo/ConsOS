import { describe, expect, it } from 'vitest';
import { DEFAULT_WORK_SETTINGS as S } from '../src/pm/work/settings';
import { doubleCounted, flag, gateWorkedHours, pairGate, parseGateCsv, parseHoursCsv, reconcile } from '../src/pm/work/labour';
import { saIdProblem } from '../src/pm/work/workforce';

describe('gate events', () => {
  const csv = ['Badge,First Name,Last Name,Date,Time,Direction,Terminal', '1234,Sam,Lee,2026-11-16,06:55,Entry,Main', '1234,Sam,Lee,2026-11-16,16:10,Exit,Main', '1234,Sam,Lee,2026-11-17,18:00,In,Main', '1234,Sam,Lee,2026-11-18,04:30,Out,Main', '99,,,16/11/2026,7:00,Sideways,'].join('\n');
  it('reads the mapped columns and words', () => {
    const { events, errors } = parseGateCsv(csv, S.gate);
    expect(events).toHaveLength(4);
    expect(events[2]).toMatchObject({ direction: 'entry', time: '18:00:00' });
    expect(errors).toEqual(['Line 6: direction "Sideways" is neither in nor out']);
  });
  it('pairs entry with the next exit on the entry’s date (night shifts too)', () => {
    const m = pairGate(parseGateCsv(csv, S.gate).events);
    expect(m.get('1234|2026-11-16')).toMatchObject({ hours: 9.25, firstIn: '06:55:00', lastOut: '16:10:00' });
    expect(m.get('1234|2026-11-17')).toMatchObject({ hours: 10.5, lastOut: '04:30:00' });
  });
  it('worked hours: lunch off over 6 h, rounded down to a quarter', () => {
    expect(gateWorkedHours(9.25, S.gate)).toBe(8.25);
    expect(gateWorkedHours(9.4, S.gate)).toBe(8.25);
    expect(gateWorkedHours(5.9, S.gate)).toBe(5.75);
  });
});

describe('hours import', () => {
  it('reads time and attendance rows, totalling when no total', () => {
    const { rows, errors } = parseHoursCsv(['ID Number,Date,Normal,Overtime,Double Time,Clock In,Clock Out', '8001015009087,2026-11-16,8.5,1.5,0,06:30,17:00', ',2026-11-16,1,,,,'].join('\n'), S.hoursImport);
    expect(rows[0]).toMatchObject({ person: '8001015009087', nt: 8.5, ot: 1.5, total: 10, clockIn: '06:30' });
    expect(errors).toEqual(['Line 3: no person']);
  });
});

describe('reconciliation', () => {
  it('flags absent, under, over and ok against planned hours × headcount', () => {
    expect([flag(8, null), flag(8, 0), flag(8, 6), flag(8, 9), flag(8, 8), flag(0, null)]).toEqual(['absent', 'absent', 'under', 'over', 'ok', 'none']);
    const r = reconcile([{ id: 's', qty: 2, days: [{ date: '2026-11-16', hours: 8 }] }], [{ slotId: 's', personId: 'a', workDate: '2026-11-16', total: 8 }, { slotId: 's', personId: 'b', workDate: '2026-11-16', total: 6 }]);
    expect(r).toEqual([{ slotId: 's', date: '2026-11-16', estimated: 16, actual: 14, variance: -2, flag: 'under' }]);
  });
  it('catches a person billed on two slots the same day', () => {
    expect(doubleCounted([{ slotId: 'a', personId: 'p', workDate: 'd', total: 4 }, { slotId: 'b', personId: 'p', workDate: 'd', total: 4 }, { slotId: 'a', personId: 'q', workDate: 'd', total: 8 }])).toEqual([{ personId: 'p', workDate: 'd' }]);
  });
});

describe('ID numbers', () => {
  it('checks South African IDs and accepts passports', () => {
    expect(saIdProblem('8001015009087')).toBeNull();
    expect(saIdProblem('8001015009088')).toMatch(/check digit/);
    expect(saIdProblem('8013015009087')).toMatch(/date of birth/);
    expect(saIdProblem('A12345678')).toBeNull();
    expect(saIdProblem('!!')).toMatch(/does not look right/);
  });
});
