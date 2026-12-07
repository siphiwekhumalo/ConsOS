import { parseDate } from './planning';
import { splitCsvLine } from './rules';
import type { WorkSettings } from './settings';

/**
 * Labour actuals: gate access events and time-and-attendance imports read
 * through the organisation's column mappings, gate hours worked out, and
 * booked hours reconciled against the estimate. Pure.
 */

// ============================================================================ gate events

export interface GateEvent {
  badge: string;
  firstName: string;
  lastName: string;
  date: string;
  time: string;
  direction: 'entry' | 'exit';
  terminal: string;
}

const readCsv = (text: string) => {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  const sep = lines[0] && (lines[0].match(/;/g)?.length ?? 0) > (lines[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  const head = lines[0] ? splitCsvLine(lines[0], sep).map((h) => h.toLowerCase()) : [];
  return { lines: lines.slice(1).map((l) => splitCsvLine(l, sep)), at: (name: string) => (name ? head.indexOf(name.toLowerCase()) : -1) };
};

const normTime = (s: string) => {
  const m = s.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}` : null;
};

export function parseGateCsv(text: string, g: WorkSettings['gate']): { events: GateEvent[]; errors: string[] } {
  const { lines, at } = readCsv(text);
  const c = Object.fromEntries(Object.entries(g.columns).map(([k, v]) => [k, at(v)])) as Record<keyof WorkSettings['gate']['columns'], number>;
  const missing = [c.badge < 0 && g.columns.badge, c.direction < 0 && g.columns.direction, c.dateTime < 0 && (c.date < 0 || c.time < 0) && 'date and time'].filter(Boolean);
  if (missing.length) return { events: [], errors: [`The file has no ${missing.join(', ')} column (check the gate columns in Factors & rules)`] };
  const events: GateEvent[] = [];
  const errors: string[] = [];
  const entry = g.entryWords.map((w) => w.toLowerCase());
  const exit = g.exitWords.map((w) => w.toLowerCase());
  lines.forEach((cells, i) => {
    const get = (k: keyof typeof c) => (c[k] >= 0 ? (cells[c[k]] ?? '').trim() : '');
    let date: string | null;
    let time: string | null;
    if (c.dateTime >= 0) {
      const [d, t] = get('dateTime').split(/[ T]/);
      date = parseDate(d ?? '');
      time = normTime(t ?? '');
    } else {
      date = parseDate(get('date'));
      time = normTime(get('time'));
    }
    const dir = get('direction').toLowerCase();
    const direction = entry.some((w) => dir.startsWith(w)) ? 'entry' : exit.some((w) => dir.startsWith(w)) ? 'exit' : null;
    const badge = get('badge').replace(/^(\d+)\.0+$/, '$1');
    if (!badge || !date || !time || !direction) return errors.push(`Line ${i + 2}: ${!badge ? 'no badge' : !date ? 'date not understood' : !time ? 'time not understood' : `direction "${get('direction')}" is neither in nor out`}`);
    events.push({ badge, firstName: get('firstName'), lastName: get('lastName'), date, time, direction, terminal: get('terminal') });
  });
  return { events, errors };
}

const secs = (d: string, t: string) => Date.parse(`${d}T${t}Z`) / 1000;

/**
 * Pair each entry with the next exit for the same badge; the pair belongs to
 * the entry's date (so a night shift lands on the day it started). Returns
 * per (badge, date): raw hours, the first in and the last out.
 */
export function pairGate(events: Pick<GateEvent, 'badge' | 'date' | 'time' | 'direction'>[]) {
  const by = new Map<string, typeof events>();
  for (const e of events) by.set(e.badge, [...(by.get(e.badge) ?? []), e]);
  const out = new Map<string, { badge: string; date: string; hours: number; firstIn: string; lastOut: string | null }>();
  for (const [badge, list] of by) {
    const sorted = [...list].sort((a, b) => secs(a.date, a.time) - secs(b.date, b.time) || (a.direction === 'entry' ? -1 : 1));
    for (let i = 0; i < sorted.length; i++) {
      const e = sorted[i]!;
      if (e.direction !== 'entry') continue;
      const next = sorted[i + 1];
      const k = `${badge}|${e.date}`;
      const row = out.get(k) ?? { badge, date: e.date, hours: 0, firstIn: e.time, lastOut: null };
      if (e.time < row.firstIn) row.firstIn = e.time;
      if (next && next.direction === 'exit') {
        row.hours = Math.round((row.hours + (secs(next.date, next.time) - secs(e.date, e.time)) / 3600) * 100) / 100;
        row.lastOut = next.time;
        i++;
      }
      out.set(k, row);
    }
  }
  return out;
}

/** Hours worked from a gate duration: lunch off above the threshold, then rounded down. */
export function gateWorkedHours(raw: number, g: WorkSettings['gate']) {
  const worked = raw > g.lunchAfterHours ? raw - g.lunchHours : raw;
  return Math.max(0, Math.floor(worked / g.roundDownTo + 1e-9) * g.roundDownTo);
}

// ============================================================================ time and attendance

export interface HoursRow {
  person: string;
  date: string;
  nt: number;
  ot: number;
  dt: number;
  publicHoliday: number;
  total: number;
  clockIn: string;
  clockOut: string;
  absence: string;
}

export function parseHoursCsv(text: string, h: WorkSettings['hoursImport']): { rows: HoursRow[]; errors: string[] } {
  const { lines, at } = readCsv(text);
  const c = Object.fromEntries(Object.entries(h.columns).map(([k, v]) => [k, at(v)])) as Record<keyof WorkSettings['hoursImport']['columns'], number>;
  if (c.person < 0 || c.date < 0) return { rows: [], errors: [`The file needs the ${h.columns.person} and ${h.columns.date} columns (check the hours import in Factors & rules)`] };
  const rows: HoursRow[] = [];
  const errors: string[] = [];
  const num = (s: string) => {
    const n = Number(s.replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  lines.forEach((cells, i) => {
    const get = (k: keyof typeof c) => (c[k] >= 0 ? (cells[c[k]] ?? '').trim() : '');
    const date = parseDate(get('date'));
    const person = get('person').replace(/^(\d+)\.0+$/, '$1');
    if (!person || !date) return errors.push(`Line ${i + 2}: ${!person ? 'no person' : 'date not understood'}`);
    const nt = num(get('nt'));
    const ot = num(get('ot'));
    const dt = num(get('dt'));
    const total = num(get('total')) || nt + ot + dt;
    rows.push({ person, date, nt, ot, dt, publicHoliday: num(get('publicHoliday')), total, clockIn: normTime(get('clockIn'))?.slice(0, 5) ?? '', clockOut: normTime(get('clockOut'))?.slice(0, 5) ?? '', absence: get('absence') });
  });
  return { rows, errors };
}

// ============================================================================ reconciliation

export type Flag = 'absent' | 'under' | 'over' | 'ok' | 'none';
export function flag(estimated: number, actual: number | null): Flag {
  if (actual === null) return estimated > 0 ? 'absent' : 'none';
  if (actual <= 0 && estimated > 0) return 'absent';
  if (actual < estimated) return 'under';
  if (actual > estimated) return 'over';
  return 'ok';
}

export interface ActualLite {
  slotId: string;
  personId: string | null;
  workDate: string;
  total: number;
}

/** People billed on more than one slot on the same day. */
export function doubleCounted(actuals: ActualLite[]) {
  const seen = new Map<string, Set<string>>();
  for (const a of actuals) {
    if (!a.personId || a.total <= 0) continue;
    const k = `${a.personId}|${a.workDate}`;
    seen.set(k, (seen.get(k) ?? new Set()).add(a.slotId));
  }
  return [...seen].filter(([, s]) => s.size > 1).map(([k]) => {
    const [personId, workDate] = k.split('|');
    return { personId: personId!, workDate: workDate! };
  });
}

/** Per slot and day: estimated hours (planned × headcount) against booked, with a flag. */
export function reconcile(slots: { id: string; qty: number; days: { date: string; hours: number }[] }[], actuals: ActualLite[]) {
  const rows: { slotId: string; date: string; estimated: number; actual: number; variance: number; flag: Flag }[] = [];
  for (const s of slots) {
    const dates = new Set([...s.days.map((d) => d.date), ...actuals.filter((a) => a.slotId === s.id).map((a) => a.workDate)]);
    for (const d of [...dates].sort()) {
      const estimated = (s.days.find((x) => x.date === d)?.hours ?? 0) * s.qty;
      const mine = actuals.filter((a) => a.slotId === s.id && a.workDate === d);
      const actual = Math.round(mine.reduce((t, a) => t + a.total, 0) * 100) / 100;
      rows.push({ slotId: s.id, date: d, estimated, actual, variance: Math.round((actual - estimated) * 100) / 100, flag: flag(estimated, mine.length ? actual : null) });
    }
  }
  return rows;
}
