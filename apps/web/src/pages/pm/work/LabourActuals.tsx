import { useEffect, useMemo, useState } from 'react';
import { Download, LogIn, Save } from 'lucide-react';
import { session, type Me } from '../../../api';
import { execApi, holds, type ActualsGrid, type JobDetail } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Button, Card, CardHeader, Select, Skeleton, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const monday = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const FLAG = { absent: 'critical', under: 'warning', over: 'serious', ok: 'good', none: 'neutral' } as const;
type Edit = { personId: string; nt: string; ot: string; dt: string; diaryNo: string; dirty: boolean };

/** Who worked each seat on each day, billed NT/OT/DT, with gate and time-and-attendance clocks beside them. */
export function LabourActuals({ me, job, onChanged }: { me: Me; job: JobDetail; onChanged: () => void }) {
  const [grid, setGrid] = useState<ActualsGrid>();
  const [recon, setRecon] = useState<Awaited<ReturnType<typeof execApi.recon>>>();
  const [week, setWeek] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'info' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const can = holds(me, 'actuals.edit', ['owner', 'admin', 'project_manager', 'site_foreman']);
  const load = () => {
    void execApi.grid(job.id).then((g) => {
      setGrid(g);
      setWeek((w) => w ?? (g.slots[0] ? monday(g.slots.flatMap((s) => s.actuals.map((a) => a.workDate)).sort().pop() ?? g.slots[0].start) : null));
    }, (e) => setMsg({ tone: 'critical', text: errorMessage(e) }));
    void execApi.recon(job.id).then(setRecon, () => undefined);
  };
  useEffect(load, [job.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const days = useMemo(() => (week ? Array.from({ length: 7 }, (_, i) => addDays(week, i)) : []), [week]);
  if (!grid) return msg ? <Alert tone="critical">{msg.text}</Alert> : <Skeleton className="h-48" />;
  if (!grid.slots.length) return <Card><p className="text-sm text-ink-3">This job has no labour estimate. Add labour under Scope to capture actuals against it.</p></Card>;
  const key = (slotId: string, d: string, seat: number) => `${slotId}|${d}|${seat}`;
  const cell = (slotId: string, d: string, seat: number) => {
    const k = key(slotId, d, seat);
    if (edits[k]) return edits[k]!;
    const a = grid.slots.find((s) => s.id === slotId)!.actuals.find((x) => x.workDate === d && x.seat === seat);
    return { personId: a?.personId ?? '', nt: a ? String(Number(a.nt)) : '', ot: a ? String(Number(a.ot)) : '', dt: a ? String(Number(a.dt)) : '', diaryNo: a?.diaryNo ?? '', dirty: false };
  };
  const set = (slotId: string, d: string, seat: number, patch: Partial<Edit>) => setEdits({ ...edits, [key(slotId, d, seat)]: { ...cell(slotId, d, seat), ...patch, dirty: true } });
  const save = async () => {
    const rows = Object.entries(edits).filter(([, e]) => e.dirty).map(([k, e]) => {
      const [slotId, d, seat] = k.split('|');
      return { slotId: slotId!, date: d!, seat: Number(seat), personId: e.personId || null, nt: Number(e.nt || 0), ot: Number(e.ot || 0), dt: Number(e.dt || 0), diaryNo: e.diaryNo };
    });
    if (!rows.length) return;
    setBusy(true);
    try {
      setGrid(await execApi.save(job.id, rows));
      setEdits({});
      setMsg({ tone: 'good', text: `Saved ${rows.length} row${rows.length === 1 ? '' : 's'}. Typed hours are kept; gate and imports will not overwrite them.` });
      onChanged();
      void execApi.recon(job.id).then(setRecon, () => undefined);
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const populate = async (source: 'gate' | 'import', force = false) => {
    setBusy(true);
    try {
      const r = await execApi.populate(job.id, source, force);
      setMsg({ tone: r.missing.length || r.skippedTyped ? 'warning' : 'good', text: `Filled ${r.filled} from ${source === 'gate' ? 'gate times' : 'time and attendance'}${r.skippedTyped ? `; ${r.skippedTyped} typed left alone` : ''}${r.missing.length ? `; nothing found for ${r.missing.map((d) => date(d)).join(', ')}` : ''}${r.noKey ? `; ${r.noKey} people have no badge` : ''}${r.publicHoliday.length ? `; public holiday hours to enter by hand on ${r.publicHoliday.map((d) => date(d)).join(', ')}` : ''}.` });
      setEdits({});
      load();
      onChanged();
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    const res = await fetch(execApi.timesheetUrl(job.id), { headers: { Authorization: `Bearer ${session.token}` } });
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `timesheet-${job.ref}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const dirty = Object.values(edits).filter((e) => e.dirty).length;
  const allDays = [...new Set(grid.slots.flatMap((s) => [s.start, s.end]))].sort();
  const weeks: string[] = [];
  for (let w = monday(allDays[0]!); w <= allDays[allDays.length - 1]!; w = addDays(w, 7)) weeks.push(w);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={week ?? ''} onChange={(e) => setWeek(e.target.value)} className="w-48" aria-label="Week">{weeks.map((w) => <option key={w} value={w}>Week of {date(w)}</option>)}</Select>
        {can && <Button size="sm" icon={Save} disabled={!dirty || busy} onClick={() => void save()}>Save{dirty ? ` (${dirty})` : ''}</Button>}
        {can && <Button size="sm" variant="secondary" icon={LogIn} disabled={busy} onClick={() => void populate('gate')}>Fill from gate times</Button>}
        {can && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void populate('import')}>Fill from time and attendance</Button>}
        <Button size="sm" variant="ghost" icon={Download} onClick={() => void download()}>Timesheet</Button>
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {recon && (
        <div className="flex flex-wrap gap-3 text-sm">
          <Badge>Estimated {recon.totals.estimated} h</Badge>
          <Badge tone={recon.totals.actual > recon.totals.estimated ? 'serious' : 'neutral'}>Booked {recon.totals.actual} h</Badge>
          {recon.doubles.length > 0 && <Badge tone="critical">{recon.doubles.length} person-day{recon.doubles.length === 1 ? '' : 's'} booked twice</Badge>}
        </div>
      )}
      {grid.slots.map((s) => (
        <Card key={s.id} padded={false}>
          <div className="p-4 pb-2"><CardHeader title={`${s.trade} · ${s.shift} shift`} subtitle={`${s.qty} head${s.qty === 1 ? '' : 's'} planned · ${date(s.start)} – ${date(s.end)}`} /></div>
          <Table>
            <thead><tr><Th>Day</Th><Th>Seat</Th><Th>Person</Th><Th className="text-right">NT</Th><Th className="text-right">OT</Th><Th className="text-right">DT</Th><Th>Gate</Th><Th>T&amp;A</Th><Th>Source</Th></tr></thead>
            <tbody>
              {days.filter((d) => d >= s.start && d <= s.end).flatMap((d) => {
                const planned = s.days.find((x) => x.date === d)?.plannedHours;
                const flagRow = recon?.rows.find((r) => r.slotId === s.id && r.date === d);
                const seats = Math.max(s.qty, ...s.actuals.filter((a) => a.workDate === d).map((a) => a.seat), 1);
                return Array.from({ length: seats }, (_, i) => i + 1).map((seat) => {
                  const a = s.actuals.find((x) => x.workDate === d && x.seat === seat);
                  const c = cell(s.id, d, seat);
                  const num = (k: 'nt' | 'ot' | 'dt') => can ? <input className="w-14 rounded border border-line bg-surface px-1 py-0.5 text-right tabular-nums" inputMode="decimal" aria-label={k} value={c[k]} onChange={(e) => set(s.id, d, seat, { [k]: e.target.value })} /> : c[k];
                  return (
                    <Tr key={`${d}-${seat}`}>
                      <Td className="whitespace-nowrap">{seat === 1 ? <>{date(d)}{planned && <span className="ml-1 text-xs text-ink-3">{planned} h</span>}{flagRow && <Badge tone={FLAG[flagRow.flag as keyof typeof FLAG]} className="ml-1.5">{flagRow.flag}</Badge>}</> : null}</Td>
                      <Td className="text-ink-3">{seat > s.qty ? 'cover' : seat}</Td>
                      <Td>
                        {can ? (
                          <select className="w-44 rounded border border-line bg-surface px-1 py-0.5 text-sm" aria-label="Person" value={c.personId} onChange={(e) => set(s.id, d, seat, { personId: e.target.value })}>
                            <option value="">—</option>
                            {grid.people.map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName}</option>)}
                          </select>
                        ) : a?.personName ?? '—'}
                        {a?.doubleCounted && <Badge tone="critical" className="ml-1">Twice today</Badge>}
                      </Td>
                      <Td className="text-right">{num('nt')}</Td>
                      <Td className="text-right">{num('ot')}</Td>
                      <Td className="text-right">{num('dt')}</Td>
                      <Td className="whitespace-nowrap text-xs text-ink-2">{a?.gate ? `${a.gate.in}–${a.gate.out ?? '?'} (${a.gate.worked} h)` : '—'}</Td>
                      <Td className="whitespace-nowrap text-xs text-ink-2">{a?.clockIn ? `${a.clockIn}–${a.clockOut ?? '?'}${a.importTotal ? ` (${Number(a.importTotal)} h)` : ''}` : '—'}</Td>
                      <Td className="text-xs text-ink-3">{a ? (a.overridden ? 'typed' : a.source || '—') : ''}</Td>
                    </Tr>
                  );
                });
              })}
            </tbody>
          </Table>
        </Card>
      ))}
      <p className="text-xs text-ink-3">Overtime starts after the day’s normal hours (settings); Saturday is overtime, Sunday and public holidays double time. Typed hours keep their total; only the rate moves. Saving hours moves the job to actuals approval.</p>
    </div>
  );
}
