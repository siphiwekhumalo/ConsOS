import { useEffect, useState } from 'react';
import { api, type PmWorkload } from '../../api';
import { date, label } from '../../lib/format';
import { Alert, Avatar, Card, CardHeader, Select, Skeleton, Table, Td, Th, Tr, cx, errorMessage } from '../../components/ui';
import { Empty, type PmCtx } from './shared';

/** Estimated hours of open work per person per week, against a 40-hour week. */
export function Workload({ ctx }: { ctx: PmCtx }) {
  const [weeks, setWeeks] = useState(6);
  const [w, setW] = useState<PmWorkload>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.pm.workload(weeks).then(setW, (e) => setError(errorMessage(e)));
  }, [weeks, ctx.version]);
  const cap = w?.capacityPerWeek ?? 40;
  const shade = (h: number) => (h === 0 ? '' : h > cap ? 'bg-critical-soft text-critical-ink font-semibold' : h > cap * 0.8 ? 'bg-warning-soft text-warning-ink' : 'bg-good-soft text-good-ink');

  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        <div className="p-5 pb-4">
          <CardHeader
            title="Team workload"
            subtitle={`Each open task's estimate is spread over the weeks to its due date; overdue work counts this week. Over ${cap} hours is overbooked, over ${Math.round(cap * 0.8)} is near capacity.`}
            actions={<Select value={String(weeks)} onChange={(e) => setWeeks(Number(e.target.value))} className="w-32" aria-label="Weeks">{[4, 6, 8, 12].map((n) => <option key={n} value={n}>{n} weeks</option>)}</Select>}
          />
          {w && w.unassigned > 0 && <p className="mt-2 text-xs text-warning-ink">{w.unassigned} open task{w.unassigned === 1 ? ' has' : 's have'} nobody assigned and {w.unassigned === 1 ? 'is' : 'are'} not counted.</p>}
        </div>
        {!w ? <Skeleton className="m-5 h-48" /> : w.people.length === 0 ? <Empty>No one has open work.</Empty> : (
          <div className="overflow-x-auto">
            <Table>
              <thead>
                <tr>
                  <Th>Person</Th><Th right>Open tasks</Th>
                  {w.weeks.map((wk, i) => <Th key={wk} right>{i === 0 ? 'This week' : `w/c ${date(wk).replace(/ \d{4}$/, '')}`}</Th>)}
                </tr>
              </thead>
              <tbody>
                {w.people.map((p) => (
                  <Tr key={p.id}>
                    <Td><span className="inline-flex items-center gap-2"><Avatar name={p.fullName} size="sm" /><span className="font-medium">{p.fullName}</span><span className="text-xs capitalize text-ink-3">{label(p.role)}</span></span></Td>
                    <Td right>{p.openTasks}</Td>
                    {p.hours.map((h, i) => <Td key={i} right><span className={cx('inline-block min-w-12 rounded px-1.5 py-0.5 text-center', shade(h))} title={`${h} h of ${cap}`}>{h ? `${h} h` : '—'}</span></Td>)}
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
    </div>
  );
}
