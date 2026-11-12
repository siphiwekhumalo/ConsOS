import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api, type PmMilestone, type PmTask } from '../../api';
import { date } from '../../lib/format';
import { Alert, Button, Card, Select, Skeleton, cx, errorMessage } from '../../components/ui';
import { Empty, today, type PmCtx } from './shared';

const DAY = 86_400_000;
const t0 = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
function monday(d: string) {
  const day = new Date(t0(d)).getUTCDay();
  return iso(t0(d) - ((day + 6) % 7) * DAY);
}

/** The programme: task bars and milestone diamonds on a weekly timeline, grouped by project. */
export function Schedule({ ctx }: { ctx: PmCtx }) {
  const [tasks, setTasks] = useState<PmTask[]>();
  const [milestones, setMilestones] = useState<PmMilestone[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [weeks, setWeeks] = useState(13);
  const [start, setStart] = useState(() => iso(t0(monday(today())) - 14 * DAY));
  const [showDone, setShowDone] = useState(true);
  useEffect(() => {
    void Promise.all([api.pm.tasks({ projectId: ctx.projectId || undefined }), api.pm.milestones(ctx.projectId || undefined)]).then(([t, m]) => { setTasks(t); setMilestones(m); }, (e) => setError(errorMessage(e)));
  }, [ctx.projectId, ctx.version]);

  const from = t0(start);
  const to = from + weeks * 7 * DAY;
  const pct = (ms: number) => ((Math.min(Math.max(ms, from), to) - from) / (to - from)) * 100;
  const todayPct = t0(today()) >= from && t0(today()) <= to ? pct(t0(today())) : null;
  const span = (t: PmTask): [number, number] | null => {
    const s = t.startOn ?? t.dueOn;
    const e = t.dueOn ?? t.startOn;
    return s && e ? [t0(s), t0(e) + DAY] : null;
  };
  const scheduled = (tasks ?? []).filter((t) => span(t) && (showDone || t.status !== 'done'));
  const unscheduled = (tasks ?? []).filter((t) => !span(t) && t.status !== 'done').length;
  const groups = useMemo(
    () =>
      ctx.projects
        .filter((p) => !ctx.projectId || p.id === ctx.projectId)
        .map((p) => ({ p, ms: milestones.filter((m) => m.projectId === p.id), ts: scheduled.filter((t) => t.projectId === p.id).sort((a, b) => span(a)![0] - span(b)![0]) }))
        .filter((g) => g.ms.length || g.ts.length),
    [ctx.projects, ctx.projectId, milestones, scheduled], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const weekCols = Array.from({ length: weeks }, (_, i) => iso(from + i * 7 * DAY));
  const shift = (n: number) => setStart(iso(from + n * 7 * DAY));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" icon={ChevronLeft} aria-label="Earlier" onClick={() => shift(-4)} />
        <Button variant="secondary" size="sm" onClick={() => setStart(iso(t0(monday(today())) - 14 * DAY))}>Today</Button>
        <Button variant="secondary" size="sm" icon={ChevronRight} aria-label="Later" onClick={() => shift(4)} />
        <span className="text-sm text-ink-2">{date(start)} to {date(iso(to - DAY))}</span>
        <Select value={String(weeks)} onChange={(e) => setWeeks(Number(e.target.value))} className="ml-auto w-32" aria-label="Span">{[6, 13, 26].map((n) => <option key={n} value={n}>{n} weeks</option>)}</Select>
        <label className="flex items-center gap-1.5 text-[13px] text-ink-2"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done</label>
      </div>
      <div className="flex flex-wrap gap-4 text-xs text-ink-2">
        <Legend cls="bg-brand" label="In progress" /><Legend cls="bg-surface-3 border border-line-strong" label="Planned" /><Legend cls="bg-warning-ink/70" label="In review" /><Legend cls="bg-good-ink/70" label="Done" /><Legend cls="bg-critical-ink" label="Overdue" />
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rotate-45 bg-ink-2" />Milestone</span>
        {unscheduled > 0 && <span className="text-ink-3">{unscheduled} open task{unscheduled === 1 ? '' : 's'} without dates not shown</span>}
      </div>
      {error && <Alert>{error}</Alert>}
      <Card padded={false} className="overflow-hidden">
        {!tasks ? <Skeleton className="m-5 h-64" /> : groups.length === 0 ? <Empty>No dated tasks or milestones. Give tasks a start or due date to see them here.</Empty> : (
          <div className="overflow-x-auto">
            <div className="min-w-[56rem]">
              <div className="sticky top-0 z-10 grid grid-cols-[18rem_1fr] border-b border-line bg-surface-2 text-[11px] text-ink-3">
                <div className="px-4 py-2 font-medium uppercase tracking-wide">Task</div>
                <div className="relative grid" style={{ gridTemplateColumns: `repeat(${weeks}, 1fr)` }}>
                  {weekCols.map((w) => <div key={w} className="border-l border-line px-1 py-2">{date(w).replace(/ \d{4}$/, '')}</div>)}
                </div>
              </div>
              {groups.map(({ p, ms, ts }) => (
                <div key={p.id}>
                  <div className="grid grid-cols-[18rem_1fr] border-b border-line bg-surface-2/60">
                    <div className="px-4 py-1.5 text-[13px] font-semibold text-ink">{p.code} · {p.name}</div>
                    <Track weeks={weeks} todayPct={todayPct}>
                      {ms.map((m) => t0(m.dueOn) >= from && t0(m.dueOn) <= to && (
                        <span key={m.id} className="absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2" style={{ left: `${pct(t0(m.dueOn) + DAY / 2)}%` }} title={`${m.name} · due ${date(m.dueOn)} · ${m.progress}% done`}>
                          <span className={cx('block size-3 rotate-45 rounded-[2px]', m.completedOn ? 'bg-good-ink' : m.state === 'late' ? 'bg-critical-ink' : m.state === 'at_risk' ? 'bg-warning-ink' : 'bg-ink-2')} />
                        </span>
                      ))}
                    </Track>
                  </div>
                  {ts.map((t) => {
                    const [s, e] = span(t)!;
                    const visible = e > from && s < to;
                    const cls = t.overdue ? 'bg-critical-ink text-white' : t.status === 'done' ? 'bg-good-ink/70 text-white' : t.status === 'review' ? 'bg-warning-ink/70 text-white' : t.status === 'in_progress' ? 'bg-brand text-white' : 'bg-surface-3 border border-line-strong text-ink-2';
                    return (
                      <div key={t.id} className="grid grid-cols-[18rem_1fr] border-b border-line hover:bg-surface-2">
                        <button className="truncate px-4 py-1.5 text-left text-[13px] text-ink-2 hover:text-ink" onClick={() => ctx.openTask(t.id)} title={t.title}>
                          <span className="font-mono text-[11px] text-ink-3">{t.ref}</span> {t.title}
                        </button>
                        <Track weeks={weeks} todayPct={todayPct}>
                          {visible && (
                            <button
                              onClick={() => ctx.openTask(t.id)}
                              className={cx('absolute top-1/2 h-4 -translate-y-1/2 truncate rounded px-1.5 text-left text-[10px] leading-4', cls)}
                              style={{ left: `${pct(s)}%`, width: `max(${pct(e) - pct(s)}%, 6px)` }}
                              title={`${t.ref} ${t.title} · ${t.startOn ? date(t.startOn) : ''}${t.startOn && t.dueOn ? ' to ' : ''}${t.dueOn ? date(t.dueOn) : ''}${t.assigneeName ? ` · ${t.assigneeName}` : ''}`}
                            >
                              {t.assigneeName?.split(' ')[0]}
                            </button>
                          )}
                        </Track>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function Track({ weeks, todayPct, children }: { weeks: number; todayPct: number | null; children: React.ReactNode }) {
  return (
    <div className="relative h-8">
      <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${weeks}, 1fr)` }} aria-hidden>
        {Array.from({ length: weeks }, (_, i) => <div key={i} className="border-l border-line/60" />)}
      </div>
      {todayPct !== null && <div className="absolute inset-y-0 z-10 w-px bg-critical-ink/60" style={{ left: `${todayPct}%` }} aria-label="Today" />}
      {children}
    </div>
  );
}

function Legend({ cls, label }: { cls: string; label: string }) {
  return <span className="inline-flex items-center gap-1.5"><span className={cx('h-2.5 w-5 rounded-sm', cls)} />{label}</span>;
}
