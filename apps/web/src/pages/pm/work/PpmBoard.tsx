import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
import { ChevronLeft, ChevronRight, ShieldAlert } from 'lucide-react';
import type { Me } from '../../../api';
import { PHASE_LABEL, holds, planApi, workApi, type BoardCard, type Crew, type WorkSite } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Button, Dialog, Field, Input, Select, Skeleton, Tabs, Textarea, errorMessage } from '../../../components/ui';

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const monday = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STATE = { not_agreed: ['Not agreed', 'neutral'], agreed: ['Agreed', 'brand'], in_execution: ['In execution', 'warning'], complete: ['Complete', 'good'] } as const;
const STATUSES = ['planned', 'active', 'hold', 'done', 'cancelled'] as const;
type View = 'week' | 'status';

/** The PPM board: plan cards onto days and crews, record progress, see each crew's load. */
export function PpmBoard({ me }: { me: Me }) {
  const [week, setWeek] = useState(monday(new Date().toISOString().slice(0, 10)));
  const [view, setView] = useState<View>('week');
  const [sites, setSites] = useState<WorkSite[]>([]);
  const [siteId, setSiteId] = useState('');
  const [data, setData] = useState<Awaited<ReturnType<typeof planApi.board>>>();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<BoardCard | null>(null);
  const [filter, setFilter] = useState('');
  const canPlan = holds(me, 'planning.edit', ['owner', 'admin', 'project_manager']);
  useEffect(() => {
    void workApi.sites().then(setSites, () => undefined);
  }, []);
  const load = useCallback(() => void planApi.board(week, 1, siteId || undefined).then((d) => { setData(d); setError(null); }, (e) => setError(errorMessage(e))), [week, siteId]);
  useEffect(load, [load]);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week]);
  const match = (c: BoardCard) => !filter || `${c.ref} ${c.label} ${c.workOrder} ${c.unitNumber ?? ''}`.toLowerCase().includes(filter.toLowerCase());

  const move = async (card: BoardCard, patch: Record<string, unknown>) => {
    try {
      await planApi.card(card.id, { version: card.version, ...patch });
      load();
    } catch (e) {
      setError(errorMessage(e));
      load();
    }
  };
  const onDrop = (target: { day?: string | null; status?: string }) => (e: DragEvent) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain');
    const card = [...(data?.cards ?? []), ...(data?.unplanned ?? [])].find((c) => c.id === id);
    if (!card || !canPlan) return;
    if (target.status !== undefined) void move(card, { planStatus: target.status });
    else void move(card, { start: target.day ?? null });
  };
  const allow = (e: DragEvent) => canPlan && e.preventDefault();
  const crewName = (id: string | null) => data?.crews.find((c) => c.id === id)?.name ?? 'No crew';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" icon={ChevronLeft} onClick={() => setWeek(addDays(week, -7))} aria-label="Previous week" />
        <span className="text-sm font-medium">Week of {date(week)}</span>
        <Button size="sm" variant="ghost" icon={ChevronRight} onClick={() => setWeek(addDays(week, 7))} aria-label="Next week" />
        <Button size="sm" variant="ghost" onClick={() => setWeek(monday(new Date().toISOString().slice(0, 10)))}>This week</Button>
        <Select value={siteId} onChange={(e) => setSiteId(e.target.value)} className="w-44" aria-label="Site"><option value="">All my sites</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        <Input className="w-56" placeholder="Find a job or card" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <div className="ml-auto"><Tabs<View> value={view} onChange={setView} tabs={[{ id: 'week', label: 'Week' }, { id: 'status', label: 'Status' }]} /></div>
      </div>
      {error && <Alert>{error}</Alert>}
      {!data ? <Skeleton className="h-96" /> : view === 'week' ? (
        <div className="overflow-x-auto pb-2">
        <div className="grid min-w-[68rem] gap-2" style={{ gridTemplateColumns: '12rem repeat(7, minmax(7.5rem, 1fr))' }}>
          <Column title={`Unplanned (${data.unplanned.length})`} onDrop={onDrop({ day: null })} onDragOver={allow}>
            {data.unplanned.filter(match).map((c) => <Card key={c.id} c={c} draggable={canPlan} onOpen={() => setOpen(c)} />)}
          </Column>
          {days.map((d, i) => {
            const cards = data.cards.filter((c) => match(c) && c.plannedStart && c.plannedStart <= d && (c.plannedEnd ?? c.plannedStart) >= d);
            const groups = [...new Set(cards.map((c) => c.crewId ?? ''))].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || crewName(a).localeCompare(crewName(b)));
            return (
              <Column key={d} title={`${DAY[i]} ${date(d)}`} weekend={i >= 5} onDrop={onDrop({ day: d })} onDragOver={allow}>
                {groups.map((g) => {
                  const crew = data.crews.find((c) => c.id === g);
                  const load = crew?.load?.[d] ?? 0;
                  return (
                    <div key={g || 'none'} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-ink-3">
                        <span className="truncate">{g ? crewName(g) : 'No crew'}</span>
                        {crew && <span className={load > data.dayLimit ? 'font-semibold text-critical-ink' : ''}>{load}/{data.dayLimit} h</span>}
                      </div>
                      {cards.filter((c) => (c.crewId ?? '') === g).sort((a, b) => a.planOrder - b.planOrder || a.priority - b.priority).map((c) => <Card key={c.id} c={c} draggable={canPlan && c.plannedStart === d} onOpen={() => setOpen(c)} />)}
                    </div>
                  );
                })}
              </Column>
            );
          })}
        </div>
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-5">
          {STATUSES.map((s) => (
            <Column key={s} title={`${s[0]!.toUpperCase()}${s.slice(1)}`} onDrop={onDrop({ status: s })} onDragOver={allow}>
              {[...data.cards, ...data.unplanned].filter((c) => match(c) && c.status === s).map((c) => <Card key={c.id} c={c} draggable={canPlan} onOpen={() => setOpen(c)} />)}
            </Column>
          ))}
        </div>
      )}
      <p className="text-xs text-ink-3">Drag a card onto a day to plan it (a move keeps its length), onto Unplanned to take it off the plan, or onto a status. A crew carries at most {data?.dayLimit ?? 8} hours a day; a move that would overload it is refused.</p>
      <CardDrawer me={me} card={open} crews={data?.crews ?? []} onClose={() => setOpen(null)} onChanged={load} />
    </div>
  );
}

function Column({ title, children, weekend, onDrop, onDragOver }: { title: string; children: React.ReactNode; weekend?: boolean; onDrop: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void }) {
  return (
    <div onDrop={onDrop} onDragOver={onDragOver} className={`min-h-[24rem] rounded-xl border border-line p-2 ${weekend ? 'bg-surface-2' : 'bg-surface'}`}>
      <div className="mb-2 text-xs font-semibold text-ink-2">{title}</div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

function Card({ c, draggable, onOpen }: { c: BoardCard; draggable: boolean; onOpen: () => void }) {
  const hours = Number(c.plannedHours ?? c.budgetHours);
  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={(e) => e.dataTransfer.setData('text/plain', c.id)}
      onClick={onOpen}
      className={`w-full rounded-lg border bg-surface p-2 text-left text-xs shadow-card transition hover:border-line-strong ${c.priority === 1 ? 'border-l-4 border-l-critical' : c.priority === 2 ? 'border-l-4 border-l-warning' : 'border-line'}`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="font-semibold text-ink">{c.ref}</span>
        <span className="text-ink-3">{PHASE_LABEL[c.phase]}</span>
      </div>
      <div className="mt-0.5 truncate text-ink-2" title={c.label}>{c.label}</div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <Badge tone={STATE[c.state][1]}>{STATE[c.state][0]}</Badge>
        {c.outsideWindow && <Badge tone="warning">Outside window</Badge>}
        {c.permitRequired && <ShieldAlert className="size-3.5 text-warning-ink" aria-label="Permit required" />}
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-brand" style={{ width: `${c.percent}%` }} /></div>
      <div className="mt-0.5 flex justify-between text-[10px] text-ink-3"><span>{c.percent}%</span><span>{c.spentHours}/{hours} h</span></div>
    </button>
  );
}

function CardDrawer({ me, card, crews, onClose, onChanged }: { me: Me; card: BoardCard | null; crews: Crew[]; onClose: () => void; onChanged: () => void }) {
  const [hist, setHist] = useState<Awaited<ReturnType<typeof planApi.history>>>();
  const [f, setF] = useState({ start: '', end: '', crewId: '', planStatus: '', plannedHours: '', permitRequired: false, planNote: '' });
  const [prog, setProg] = useState({ percent: '', hours: '', note: '' });
  const [hin, setHin] = useState({ startDate: '', endDate: '', reason: '', note: '' });
  const [reasons, setReasons] = useState<{ code: string; label: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState('');
  const canPlan = holds(me, 'planning.edit', ['owner', 'admin', 'project_manager']);
  const canProgress = holds(me, 'progress.record', ['owner', 'admin', 'project_manager', 'site_foreman']);
  useEffect(() => {
    if (!card) return;
    setError(null);
    setVersion(card.version);
    setF({ start: card.plannedStart ?? '', end: card.plannedEnd ?? '', crewId: card.crewId ?? '', planStatus: card.planStatus, plannedHours: card.plannedHours ?? '', permitRequired: card.permitRequired, planNote: card.planNote });
    setProg({ percent: String(card.percent), hours: '', note: '' });
    void planApi.history(card.id).then(setHist, () => undefined);
    void workApi.settings().then((s) => setReasons(s.settings.hindranceReasons), () => undefined);
  }, [card]);
  if (!card) return null;
  const save = async () => {
    try {
      const a = await planApi.card(card.id, { version, start: f.start || null, end: f.end || null, crewId: f.crewId || null, planStatus: f.planStatus, plannedHours: f.plannedHours || null, permitRequired: f.permitRequired, planNote: f.planNote });
      setVersion(a.version ?? version);
      onChanged();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog open onClose={onClose} title={`${card.ref} · ${PHASE_LABEL[card.phase]} · ${card.label}`} wide>
      <div className="space-y-5">
        {error && <Alert>{error}</Alert>}
        <div className="text-xs text-ink-3">{card.workOrder}/{card.operation} · unit {card.unitNumber ?? '—'} · {card.quantity}{card.windowStart ? ` · client window ${date(card.windowStart)} – ${card.windowEnd ? date(card.windowEnd) : '?'}` : ''}</div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Start"><Input type="date" value={f.start} disabled={!canPlan} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="End"><Input type="date" value={f.end} min={f.start} disabled={!canPlan} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
          <Field label="Crew"><Select value={f.crewId} disabled={!canPlan} onChange={(e) => setF({ ...f, crewId: e.target.value })}><option value="">No crew</option>{crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label="Status"><Select value={f.planStatus} disabled={!canPlan} onChange={(e) => setF({ ...f, planStatus: e.target.value })}><option value="">Automatic</option>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
          <Field label="Planned hours" hint={`Budget ${card.budgetHours} h`}><Input inputMode="decimal" value={f.plannedHours} disabled={!canPlan} onChange={(e) => setF({ ...f, plannedHours: e.target.value })} /></Field>
          <Field label="Note" className="sm:col-span-2"><Input value={f.planNote} maxLength={200} disabled={!canPlan} onChange={(e) => setF({ ...f, planNote: e.target.value })} /></Field>
          <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.permitRequired} disabled={!canPlan} onChange={(e) => setF({ ...f, permitRequired: e.target.checked })} /> Permit needed</label>
        </div>
        {canPlan && <Button onClick={() => void save()}>Save plan</Button>}

        <div className="border-t border-line pt-4">
          <div className="mb-2 text-sm font-medium">Progress</div>
          {canProgress && (
            <div className="grid gap-3 sm:grid-cols-[6rem_6rem_1fr_auto] sm:items-end">
              <Field label="% complete"><Input inputMode="numeric" value={prog.percent} onChange={(e) => setProg({ ...prog, percent: e.target.value })} /></Field>
              <Field label="Hours since last"><Input inputMode="decimal" value={prog.hours} onChange={(e) => setProg({ ...prog, hours: e.target.value })} /></Field>
              <Field label="Note"><Input value={prog.note} maxLength={500} onChange={(e) => setProg({ ...prog, note: e.target.value })} /></Field>
              <Button onClick={async () => { try { await planApi.progress(card.id, { percent: Number(prog.percent), hours: prog.hours || undefined, note: prog.note || undefined }); onChanged(); onClose(); } catch (e) { setError(errorMessage(e)); } }}>Record</Button>
            </div>
          )}
          <ul className="mt-3 space-y-1 text-xs text-ink-2">
            {hist?.progress.map((p) => <li key={p.id}>{date(p.onDate)} · {p.percent}% · {p.hours} h{p.note ? ` · ${p.note}` : ''} · {p.by}</li>)}
            {hist && !hist.progress.length && <li className="text-ink-3">No progress yet.</li>}
          </ul>
        </div>

        <div className="border-t border-line pt-4">
          <div className="mb-2 text-sm font-medium">Hindrances</div>
          {canPlan && (
            <div className="grid gap-3 sm:grid-cols-[9rem_9rem_12rem_1fr_auto] sm:items-end">
              <Field label="From"><Input type="date" value={hin.startDate} onChange={(e) => setHin({ ...hin, startDate: e.target.value })} /></Field>
              <Field label="To"><Input type="date" value={hin.endDate} min={hin.startDate} onChange={(e) => setHin({ ...hin, endDate: e.target.value })} /></Field>
              <Field label="Reason"><Select value={hin.reason} onChange={(e) => setHin({ ...hin, reason: e.target.value })}><option value="">Choose</option>{reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}</Select></Field>
              <Field label="Note"><Textarea rows={1} value={hin.note} onChange={(e) => setHin({ ...hin, note: e.target.value })} maxLength={300} /></Field>
              <Button variant="secondary" onClick={async () => { try { await planApi.addHindrance(card.id, hin); setHin({ startDate: '', endDate: '', reason: '', note: '' }); setHist(await planApi.history(card.id)); } catch (e) { setError(errorMessage(e)); } }}>Add</Button>
            </div>
          )}
          <ul className="mt-3 space-y-1 text-xs text-ink-2">
            {hist?.hindrances.map((h) => (
              <li key={h.id} className="flex items-center gap-2">{date(h.startDate)} – {date(h.endDate)} ({h.days}d) · {reasons.find((r) => r.code === h.reason)?.label ?? h.reason}{h.note ? ` · ${h.note}` : ''}{canPlan && <button className="text-ink-3 hover:text-critical-ink" onClick={async () => { await planApi.removeHindrance(h.id); setHist(await planApi.history(card.id)); }}>remove</button>}</li>
            ))}
          </ul>
        </div>
      </div>
    </Dialog>
  );
}
