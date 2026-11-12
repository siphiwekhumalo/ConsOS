import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, ListTodo, Lock, UserX } from 'lucide-react';
import { api, type PmDashboard } from '../../api';
import { date, plural } from '../../lib/format';
import { Alert, Card, CardHeader, Skeleton, Stat, StatusPill, Table, Td, Th, Tr, errorMessage } from '../../components/ui';
import { BarList, ChartCard, TrendChart } from '../../components/charts';
import { Assignee, DueLabel, Empty, PriorityBadge, STATUSES, type PmCtx } from './shared';
import { HeatMap } from './Risks';

const RAG = { green: { status: 'good', label: 'On track' }, amber: { status: 'warning', label: 'Watch' }, red: { status: 'critical', label: 'Act' } } as const;
const MS = { complete: ['good', 'Complete'], late: ['critical', 'Late'], at_risk: ['warning', 'At risk'], on_track: ['good', 'On track'] } as const;

/** The project management dashboard: delivery health across projects, what is late, and who carries the work. */
export function Overview({ ctx, onSection }: { ctx: PmCtx; onSection: (s: string) => void }) {
  const [d, setD] = useState<PmDashboard>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.pm.dashboard(ctx.projectId || undefined).then(setD, (e) => setError(errorMessage(e)));
  }, [ctx.projectId, ctx.version]);
  if (error) return <Alert>{error}</Alert>;
  if (!d) return <Skeleton className="h-96" />;
  const c = d.counts;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Open tasks" icon={ListTodo} value={String(c.open)} hint={`${plural(c.total - c.open, 'task')} done · ${c.doneLast30} in the last 30 days`} />
        <Stat label="Overdue" icon={AlertTriangle} value={String(c.overdue)} hint={c.open ? `${Math.round((c.overdue / c.open) * 100)}% of open work` : 'nothing open'} />
        <Stat label="Due this week" icon={CalendarClock} value={String(c.dueThisWeek)} hint="next 7 days" />
        <Stat label="Blocked" icon={Lock} value={String(c.blocked)} hint={`waiting on other tasks · ${plural(c.unassigned, 'task')} unassigned`} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_1.4fr] xl:items-start">
        <ChartCard title="Work by stage" subtitle="All tasks on the board" table={{ columns: ['Stage', 'Tasks'], rows: d.byStatus.map((s) => [STATUSES.find((x) => x.id === s.status)!.label, s.count]) }}>
          <BarList rows={d.byStatus.map((s) => ({ label: STATUSES.find((x) => x.id === s.status)!.label, value: s.count }))} format={(v) => String(v)} />
        </ChartCard>
        <ChartCard title="Tasks completed per week" subtitle="Last 8 weeks" table={{ columns: ['Week of', 'Completed'], rows: d.throughput.map((w) => [date(w.week), w.done]) }}>
          <TrendChart data={d.throughput.map((w) => ({ week: date(w.week).replace(/ \d{4}$/, ''), done: w.done }))} xKey="week" format={(v) => String(Math.round(v))} height={220} series={[{ key: 'done', label: 'Completed', color: 'var(--series-1)' }]} />
        </ChartCard>
      </div>

      <Card padded={false}>
        <div className="p-5 pb-4"><CardHeader title="Project health" subtitle="Red: a late milestone, a high risk open, or over a fifth of open work overdue. Amber: anything overdue, a milestone at risk, or a medium-high risk." /></div>
        {d.health.length === 0 ? <Empty>No live projects.</Empty> : (
          <Table>
            <thead><tr><Th>Project</Th><Th>Health</Th><Th className="w-48">Progress</Th><Th right>Overdue</Th><Th right>Open risks</Th><Th>Next milestone</Th></tr></thead>
            <tbody>
              {d.health.map((h) => (
                <Tr key={h.project.id}>
                  <Td><span className="font-mono text-xs text-ink-3">{h.project.code}</span> <span className="font-medium">{h.project.name}</span></Td>
                  <Td><StatusPill status={RAG[h.rag].status}>{RAG[h.rag].label}</StatusPill>{h.reasons.length > 0 && <div className="mt-1 text-xs text-ink-3">{h.reasons.join(' · ')}</div>}</Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 flex-1 rounded-full bg-surface-3"><div className="h-1.5 rounded-full bg-brand" style={{ width: `${h.progress}%` }} /></div>
                      <span className="num w-20 text-right text-xs text-ink-2">{h.done}/{h.tasks} · {h.progress}%</span>
                    </div>
                  </Td>
                  <Td right className={h.overdue ? 'font-medium text-critical-ink' : undefined}>{h.overdue}</Td>
                  <Td right>{h.openRisks}</Td>
                  <Td>{h.nextMilestone ? <span className="text-[13px]">{h.nextMilestone.name} <span className="text-ink-3">· {date(h.nextMilestone.dueOn)}</span> <StatusPill status={MS[h.nextMilestone.state][0]}>{MS[h.nextMilestone.state][1]}</StatusPill></span> : <span className="text-ink-3">—</span>}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <div className="grid gap-6 xl:grid-cols-3 xl:items-start">
        <Card>
          <CardHeader title="Overdue work" subtitle="Oldest first" actions={<button className="text-[13px] font-medium text-brand hover:underline" onClick={() => onSection('tasks')}>All tasks</button>} />
          {d.overdue.length === 0 ? <div className="mt-3 flex items-center gap-2 text-sm text-ink-2"><CheckCircle2 className="size-4 text-good-ink" />Nothing overdue.</div> : (
            <ul className="mt-3 space-y-2.5">
              {d.overdue.map((t) => (
                <li key={t.id}>
                  <button className="w-full text-left" onClick={() => ctx.openTask(t.id)}>
                    <div className="flex items-center gap-2 text-[13px]"><span className="font-mono text-xs text-ink-3">{t.ref}</span><span className="truncate font-medium hover:underline">{t.title}</span></div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs"><span className="whitespace-nowrap text-ink-3">{t.projectCode}</span><span className="whitespace-nowrap"><DueLabel t={t} /></span><PriorityBadge p={t.priority} /><span className="ml-auto"><Assignee name={t.assigneeName} /></span></div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Upcoming milestones" actions={<button className="text-[13px] font-medium text-brand hover:underline" onClick={() => onSection('milestones')}>All milestones</button>} />
          {d.upcomingMilestones.length === 0 ? <Empty>No open milestones.</Empty> : (
            <ul className="mt-3 space-y-2.5 text-[13px]">
              {d.upcomingMilestones.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span className="min-w-0"><span className="font-medium">{m.name}</span><div className="text-xs text-ink-3">{m.projectCode} · {date(m.dueOn)}</div></span>
                  <StatusPill status={MS[m.state][0]}>{MS[m.state][1]}</StatusPill>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Risks and issues" subtitle={`${d.risks.open} open · ${d.risks.high} high · ${plural(d.risks.issues, 'live issue')}`} actions={<button className="text-[13px] font-medium text-brand hover:underline" onClick={() => onSection('risks')}>Register</button>} />
          <div className="mt-3"><HeatMap grid={d.risks.heatMap} compact /></div>
        </Card>
      </div>

      <ChartCard
        title="Who is carrying the work"
        subtitle="Open tasks per person; estimated hours and overdue in the note"
        table={{ columns: ['Person', 'Open tasks', 'Overdue', 'Estimated hours'], rows: d.workload.map((w) => [w.name, w.open, w.overdue, Math.round(w.hours)]) }}
      >
        {d.workload.length === 0 ? <Empty>No open tasks.</Empty> : (
          <BarList rows={d.workload.map((w) => ({ label: w.name, value: w.open, note: `${Math.round(w.hours)} h estimated${w.overdue ? ` · ${w.overdue} overdue` : ''}` }))} format={(v) => String(v)} />
        )}
        <div className="mt-3 flex items-center gap-1.5 text-xs text-ink-3"><UserX className="size-3.5" />Plan hours week by week under Workload.</div>
      </ChartCard>
    </div>
  );
}
