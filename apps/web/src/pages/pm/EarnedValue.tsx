import { useEffect, useState } from 'react';
import { Coins, Gauge, Target, Timer } from 'lucide-react';
import { api, type EarnedValue as Ev, type TaskCostDetail, type TaskCosts } from '../../api';
import { date, plural, zar, zarCompact } from '../../lib/format';
import { Alert, Button, Card, CardHeader, Dialog, Field, Input, Skeleton, Stat, StatusPill, Table, Td, Th, Tr, cx, errorMessage } from '../../components/ui';
import { ChartCard, TrendChart } from '../../components/charts';
import { Empty, today, type PmCtx } from './shared';

const RAG = { green: { status: 'good', label: 'On track' }, amber: { status: 'warning', label: 'Watch' }, red: { status: 'critical', label: 'Act' } } as const;
const idx = (v: number | null) => (v === null ? '—' : v.toFixed(2));
const tone = (v: number | null) => (v === null ? '' : v < 0.9 ? 'text-critical-ink' : v < 0.97 ? 'text-warning-ink' : 'text-good-ink');
const signed = (v: string) => (Number(v) > 0 ? `+${zar(v)}` : zar(v));

/**
 * Earned value for one project: what was planned (PV), what the measured
 * progress is worth (EV), and what it cost (AC), with the forecasts they imply.
 */
export function EarnedValue({ ctx, onProject }: { ctx: PmCtx; onProject: (id: string) => void }) {
  const [asOf, setAsOf] = useState(today());
  const [d, setD] = useState<Ev>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    setD(undefined);
    if (ctx.projectId) void api.pm.earnedValue(ctx.projectId, asOf).then(setD, (e) => setError(errorMessage(e)));
  }, [ctx.projectId, asOf, ctx.version]);

  if (!ctx.projectId) {
    return (
      <Card>
        <CardHeader title="Choose a project" subtitle="Earned value is measured one project at a time." />
        <div className="mt-4 flex flex-wrap gap-2">
          {ctx.projects.map((p) => <Button key={p.id} variant="secondary" onClick={() => onProject(p.id)}>{p.code} · {p.name}</Button>)}
        </div>
      </Card>
    );
  }
  if (error) return <Alert>{error}</Alert>;
  if (!d) return <Skeleton className="h-96" />;

  const late = d.forecastFinish && d.plannedFinish && d.forecastFinish > d.plannedFinish;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <Field label="As of" className="w-44"><Input type="date" value={asOf} max={today()} onChange={(e) => e.target.value && setAsOf(e.target.value)} /></Field>
        <p className="pb-2 text-sm text-ink-2">
          {plural(d.tasksInScope, 'task')} measured{d.plannedStart && <> · planned {date(d.plannedStart)} to {date(d.plannedFinish!)}</>}
          {d.forecastFinish && <> · <span className={cx(late ? 'font-medium text-critical-ink' : 'text-good-ink')}>forecast finish {date(d.forecastFinish)}</span></>}
        </p>
        <div className="ml-auto pb-2"><StatusPill status={RAG[d.rag].status}>{RAG[d.rag].label}</StatusPill></div>
      </div>

      {d.tasksInScope === 0 ? (
        <Card>
          <CardHeader title="Nothing to measure yet" subtitle="Give tasks a budget, a cost code and start and due dates (open a task, then Budget and progress). Earned value appears as soon as one task has all four." />
          {d.incomplete.length > 0 && <Incomplete d={d} ctx={ctx} />}
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Cost performance (CPI)" icon={Coins} value={<span className={tone(d.cpi)}>{idx(d.cpi)}</span>} hint={d.cpi === null ? 'no cost booked yet' : `R${d.cpi.toFixed(2)} of work earned per R1 spent`} />
            <Stat label="Schedule performance (SPI)" icon={Timer} value={<span className={tone(d.spi)}>{idx(d.spi)}</span>} hint={d.spi === null ? 'nothing planned yet' : `${d.percentComplete}% done against ${d.percentPlanned}% planned`} />
            <Stat label="Estimate at completion" icon={Target} value={zarCompact(d.eac)} hint={`budget ${zarCompact(d.bac)} · ${Number(d.vac) < 0 ? 'overrun' : 'saving'} ${zarCompact(String(Math.abs(Number(d.vac))))}`} />
            <Stat label="To-complete performance" icon={Gauge} value={idx(d.tcpi)} hint={d.tcpi === null ? 'budget already spent' : 'CPI needed on the rest to land on budget'} />
          </div>

          <ChartCard
            title="S-curve"
            subtitle="Planned value to finish; earned value and actual cost to the as-of date"
            table={{ columns: ['Date', 'Planned (PV)', 'Earned (EV)', 'Actual (AC)'], rows: d.curve.map((p) => [date(p.date), zar(p.pv), p.ev === null ? '—' : zar(p.ev), p.ac === null ? '—' : zar(p.ac)]) }}
          >
            <TrendChart
              data={d.curve.map((p) => ({ date: date(p.date).replace(/ \d{4}$/, ''), pv: p.pv, ev: p.ev, ac: p.ac }))}
              xKey="date"
              format={(v) => zarCompact(v)}
              height={280}
              series={[
                { key: 'pv', label: 'Planned value', color: 'var(--series-3)' },
                { key: 'ev', label: 'Earned value', color: 'var(--series-1)' },
                { key: 'ac', label: 'Actual cost', color: 'var(--series-2)' },
              ]}
            />
          </ChartCard>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Figure label="Planned value (PV)" value={zar(d.pv)} hint="budget of the work scheduled by now" />
            <Figure label="Earned value (EV)" value={zar(d.ev)} hint="budget of the work actually done" />
            <Figure label="Actual cost (AC)" value={zar(d.ac)} hint="cost booked to these cost codes" />
            <Figure label="Cost / schedule variance" value={<><span className={Number(d.cv) < 0 ? 'text-critical-ink' : 'text-good-ink'}>{signed(d.cv)}</span> <span className="text-ink-3">/</span> <span className={Number(d.sv) < 0 ? 'text-critical-ink' : 'text-good-ink'}>{signed(d.sv)}</span></>} hint={`EV − AC and EV − PV · ${zar(d.etc)} still to spend`} />
          </div>

          <Card padded={false}>
            <div className="p-5 pb-4"><CardHeader title="By cost code" subtitle="Task budgets on each cost code against what has been booked to it" /></div>
            <Table>
              <thead><tr><Th>Cost code</Th><Th right>Tasks</Th><Th right>Budget (BAC)</Th><Th right>PV</Th><Th right>EV</Th><Th right>AC</Th><Th right>CPI</Th><Th right>SPI</Th><Th right>EAC</Th><Th right>VAC</Th><Th>Status</Th></tr></thead>
              <tbody>
                {d.byCostCode.map((c) => (
                  <Tr key={c.costCodeId}>
                    <Td><span className="font-mono text-xs text-ink-3">{c.code}</span> {c.description}</Td>
                    <Td right>{c.tasks}</Td>
                    <Td right>{zar(c.bac)}{Number(c.codeBudget) !== Number(c.bac) && <div className="text-xs text-ink-3">code budget {zar(c.codeBudget)}</div>}</Td>
                    <Td right>{zar(c.pv)}</Td>
                    <Td right>{zar(c.ev)}</Td>
                    <Td right>{zar(c.ac)}</Td>
                    <Td right className={tone(c.cpi)}>{idx(c.cpi)}</Td>
                    <Td right className={tone(c.spi)}>{idx(c.spi)}</Td>
                    <Td right>{zar(c.eac)}</Td>
                    <Td right className={Number(c.vac) < 0 ? 'text-critical-ink' : undefined}>{zar(c.vac)}</Td>
                    <Td><StatusPill status={RAG[c.rag].status}>{RAG[c.rag].label}</StatusPill></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Card>

          {d.incomplete.length > 0 && (
            <Card>
              <CardHeader title="Not yet measured" subtitle="These tasks have a budget or cost code but are missing something, so they are left out of the figures above." />
              <Incomplete d={d} ctx={ctx} />
            </Card>
          )}
        </>
      )}
      <ByTask ctx={ctx} />
    </div>
  );
}

const FLAG = { over_budget: { status: 'critical', label: 'Over budget' }, overrunning: { status: 'warning', label: 'Spending ahead' } } as const;

/** Actual cost booked to each task (time, plant, stores), against its budget and progress. */
function ByTask({ ctx }: { ctx: PmCtx }) {
  const [d, setD] = useState<TaskCosts>();
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    setD(undefined);
    setError(null);
    if (ctx.projectId) void api.pm.taskCosts(ctx.projectId).then(setD, (e) => setError(errorMessage(e)));
  }, [ctx.projectId, ctx.version]);
  if (error) return <Alert>{error}</Alert>;
  if (!d) return <Skeleton className="h-48" />;
  const rows = d.tasks.filter((t) => Number(t.budget) > 0 || Number(t.actual) !== 0 || Number(t.hours) > 0);
  const t = d.totals;
  return (
    <Card padded={false}>
      <div className="p-5 pb-4">
        <CardHeader
          title="Cost by task"
          subtitle={`Time, plant and stores booked to each task. ${Number(t.untasked) ? `${zar(t.untasked)} of project cost is on cost codes but not on a task${t.taskedPercent === null ? '' : ` (${t.taskedPercent}% is on tasks)`}.` : 'All project cost is booked to tasks.'}`}
        />
      </div>
      {rows.length === 0 ? (
        <div className="px-5 pb-5"><Empty>Nothing booked to a task yet. Pick a task when capturing time, logging plant or issuing stores.</Empty></div>
      ) : (
        <Table>
          <thead><tr><Th>Task</Th><Th right>Budget</Th><Th right>Done</Th><Th right>Earned</Th><Th right>Labour</Th><Th right>Plant</Th><Th right>Materials</Th><Th right>Actual</Th><Th right>Variance</Th><Th right>CPI</Th><Th right>Hours</Th><Th /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Tr key={r.id} onClick={() => setOpenId(r.id)} className="cursor-pointer">
                <Td className="min-w-[16rem]"><span className="font-medium">{r.title}</span><div className="font-mono text-xs text-ink-3">{r.ref}{r.costCode ? ` · cost code ${r.costCode}` : ''}</div></Td>
                <Td right>{Number(r.budget) ? zar(r.budget) : '—'}</Td>
                <Td right>{r.percent}%</Td>
                <Td right>{zar(r.earned)}</Td>
                <Td right>{zar(r.byCategory.labour)}</Td>
                <Td right>{zar(r.byCategory.plant)}</Td>
                <Td right>{zar(r.byCategory.material)}</Td>
                <Td right className="font-medium">{zar(r.actual)}</Td>
                <Td right className={Number(r.variance) < 0 ? 'text-critical-ink' : undefined}>{Number(r.budget) ? signed(r.variance) : '—'}</Td>
                <Td right className={tone(r.cpi)}>{idx(r.cpi)}</Td>
                <Td right>
                  {Number(r.hours).toString()}{r.estimateHours ? <span className="text-ink-3"> / {Number(r.estimateHours)}</span> : null}
                  {Number(r.hoursNotCosted) > 0 && <div className="text-xs text-ink-3">{Number(r.hoursNotCosted)} h not yet costed</div>}
                </Td>
                <Td>{r.flag && <StatusPill status={FLAG[r.flag].status}>{FLAG[r.flag].label}</StatusPill>}</Td>
              </Tr>
            ))}
          </tbody>
          <tfoot>
            <Tr>
              <Td className="font-semibold">Total</Td>
              <Td right className="font-semibold">{zar(t.budget)}</Td>
              <Td />
              <Td right className="font-semibold">{zar(t.earned)}</Td>
              <Td /><Td /><Td />
              <Td right className="font-semibold">{zar(t.actual)}</Td>
              <Td right className={cx('font-semibold', Number(t.variance) < 0 && 'text-critical-ink')}>{signed(t.variance)}</Td>
              <Td right className={tone(t.cpi)}>{idx(t.cpi)}</Td>
              <Td right className="font-semibold">{Number(t.hours)}</Td>
              <Td />
            </Tr>
          </tfoot>
        </Table>
      )}
      <p className="px-5 py-3 text-xs text-ink-3">Labour is costed when the month’s payroll is finalised; until then its hours show as not yet costed. Stores returns are credited to the task.</p>
      <TaskCostDialog id={openId} onClose={() => setOpenId(null)} onOpenTask={(id) => { setOpenId(null); ctx.openTask(id); }} />
    </Card>
  );
}

/** Everything booked to one task. */
export function TaskCostDialog({ id, onClose, onOpenTask }: { id: string | null; onClose: () => void; onOpenTask?: (id: string) => void }) {
  const [d, setD] = useState<TaskCostDetail>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setD(undefined);
    setError(null);
    if (id) void api.pm.taskCostDetail(id).then(setD, (e) => setError(errorMessage(e)));
  }, [id]);
  const s = d?.summary;
  return (
    <Dialog open={id !== null} onClose={onClose} title={s ? `${s.ref} · ${s.title}` : 'Task costs'} description={s ? `Budget ${zar(s.budget)} · ${s.percent}% done · actual ${zar(s.actual)}` : undefined} wide>
      {error && <Alert>{error}</Alert>}
      {!d && !error && <Skeleton className="h-48" />}
      {d && s && (
        <div className="space-y-5 text-sm">
          <div className="grid gap-3 sm:grid-cols-4">
            <Figure label="Earned" value={zar(s.earned)} hint={`${s.percent}% of the budget`} />
            <Figure label="Actual" value={zar(s.actual)} hint={s.spentPercent === null ? 'no budget' : `${s.spentPercent}% of the budget`} />
            <Figure label="Variance" value={<span className={Number(s.variance) < 0 ? 'text-critical-ink' : undefined}>{signed(s.variance)}</span>} hint="budget less actual" />
            <Figure label="Hours" value={`${Number(s.hours)}${s.estimateHours ? ` / ${Number(s.estimateHours)}` : ''}`} hint={Number(s.hoursNotCosted) ? `${Number(s.hoursNotCosted)} h not yet costed` : 'all costed'} />
          </div>
          <Section title="Time" empty="No time booked." rows={d.time} render={(r) => <><span>{date(r.workDate)} · {r.employee}</span><span className="text-ink-3">{r.status === 'approved' ? '' : `${r.status} · `}{r.hours} h</span></>} />
          <Section title="Plant" empty="No plant booked." rows={d.plant} render={(r) => <><span>{date(r.usedOn)} · {r.assetNo} {r.asset}{r.operatorName ? ` (${r.operatorName})` : ''}</span><span className="text-ink-3">{Number(r.quantity)} {r.rateUnit}{Number(r.quantity) === 1 ? '' : 's'} · {zar(r.amount)}</span></>} />
          <Section title="Stores" empty="No stores issued." rows={d.stores} render={(r) => <><span>{date(r.movedOn)} · {r.kind === 'issue' ? 'Issued' : 'Returned'} {Math.abs(Number(r.quantity))} {r.unit} {r.item}</span><span className="text-ink-3">{r.value === null ? '—' : zar(r.value)}</span></>} />
          {d.other.length > 0 && <Section title="Other costs" empty="" rows={d.other} render={(r) => <><span>{date(r.entryDate)} · {r.description}</span><span className="text-ink-3">{zar(r.amount)}</span></>} />}
          {onOpenTask && <Button variant="secondary" size="sm" onClick={() => onOpenTask(s.id)}>Open the task</Button>}
        </div>
      )}
    </Dialog>
  );
}

function Section<R extends { id: string }>({ title, empty, rows, render }: { title: string; empty: string; rows: R[]; render: (r: R) => React.ReactNode }) {
  return (
    <div>
      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">{title}{rows.length ? ` · ${rows.length}` : ''}</h4>
      {rows.length === 0 ? <p className="text-ink-3">{empty}</p> : (
        <ul className="divide-y divide-line">
          {rows.map((r) => <li key={r.id} className="flex items-center justify-between gap-3 py-1.5">{render(r)}</li>)}
        </ul>
      )}
    </div>
  );
}

function Figure({ label, value, hint }: { label: string; value: React.ReactNode; hint: string }) {
  return (
    <Card>
      <div className="text-xs font-medium text-ink-3">{label}</div>
      <div className="num mt-1 text-lg font-semibold">{value}</div>
      <div className="mt-0.5 text-xs text-ink-3">{hint}</div>
    </Card>
  );
}

function Incomplete({ d, ctx }: { d: Ev; ctx: PmCtx }) {
  if (!d.incomplete.length) return <Empty>Every budgeted task is measured.</Empty>;
  return (
    <ul className="mt-3 divide-y divide-line text-sm">
      {d.incomplete.map((t) => (
        <li key={t.id} className="flex items-center gap-3 py-2">
          <button className="font-mono text-xs text-brand hover:underline" onClick={() => ctx.openTask(t.id)}>{t.ref}</button>
          <span className="flex-1 truncate">{t.title}</span>
          <span className="text-xs text-ink-3">needs {t.missing.join(', ')}</span>
        </li>
      ))}
    </ul>
  );
}
