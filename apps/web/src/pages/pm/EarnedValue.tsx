import { useEffect, useState } from 'react';
import { Coins, Gauge, Target, Timer } from 'lucide-react';
import { api, type EarnedValue as Ev } from '../../api';
import { date, plural, zar, zarCompact } from '../../lib/format';
import { Alert, Button, Card, CardHeader, Field, Input, Skeleton, Stat, StatusPill, Table, Td, Th, Tr, cx, errorMessage } from '../../components/ui';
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
