import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { Me } from '../../../api';
import { PHASE_LABEL, holds, planApi, type ActivityGroup, type JobDetail } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Button, Card, CardHeader, Input, Skeleton, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

/** A job's phases: agreement (SA/SNA), the client's window, and progress on each card. */
export function JobActivities({ me, job, onChanged }: { me: Me; job: JobDetail; onChanged: () => void }) {
  const [groups, setGroups] = useState<ActivityGroup[]>();
  const [error, setError] = useState<string | null>(null);
  const [entry, setEntry] = useState<Record<string, { percent: string; hours: string }>>({});
  useEffect(() => {
    void planApi.activities(job.id).then((r) => setGroups(r.groups), (e) => setError(errorMessage(e)));
  }, [job.id, job.status]);
  const canPlan = holds(me, 'planning.edit', ['owner', 'admin', 'project_manager']);
  const canProgress = holds(me, 'progress.record', ['owner', 'admin', 'project_manager', 'site_foreman']);
  const run = async (fn: () => Promise<{ groups: ActivityGroup[] }>) => {
    try {
      setGroups((await fn()).groups);
      setError(null);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  if (!groups) return error ? <Alert>{error}</Alert> : <Skeleton className="h-40" />;
  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <div className="flex items-center justify-between">
        <p className="text-sm text-ink-2">Each phase is agreed (SA) or not (SNA) for the client; progress on the cards moves the job through execution.</p>
        {canPlan && <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => void run(() => planApi.sync(job.id))}>Refresh from scope</Button>}
      </div>
      {groups.length === 0 && <Card><p className="text-sm text-ink-3">No activities yet: they are made from the scope when the scope is completed.</p></Card>}
      {groups.map((g) => (
        <Card key={g.id} padded={false}>
          <div className="p-5 pb-3">
            <CardHeader
              title={`${PHASE_LABEL[g.phase]} · ${g.percent}%`}
              subtitle={`${g.budgetHours} h budget · ${g.spentHours} h spent${g.windowStart ? ` · client window ${date(g.windowStart)} – ${g.windowEnd ? date(g.windowEnd) : '?'}` : ''}${g.agreement ? ` · ${g.agreement.status.toUpperCase()} on ${date(g.agreement.onDate)} by ${g.agreement.by ?? 'system'}${g.agreement.source === 'pack' ? ' (work pack)' : ''}` : ' · not decided'}`}
              actions={canPlan && (
                <div className="flex gap-1">
                  {(['sa', 'sna'] as const).map((s) => (
                    <button key={s} type="button" onClick={() => void run(() => planApi.agree(g.id, s))} className={`h-8 rounded-md border px-3 text-xs font-semibold ${g.agreement?.status === s ? (s === 'sa' ? 'border-good bg-good-soft text-good-ink' : 'border-critical bg-critical-soft text-critical-ink') : 'border-line text-ink-2 hover:bg-surface-3'}`}>{s.toUpperCase()}</button>
                  ))}
                </div>
              )}
            />
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-3"><div className="h-full bg-brand" style={{ width: `${g.percent}%` }} /></div>
          </div>
          <Table>
            <thead><tr><Th>Card</Th><Th>Planned</Th><Th className="text-right">Budget h</Th><Th className="text-right">Spent h</Th><Th className="text-right">Done</Th>{canProgress && <Th>Record progress</Th>}</tr></thead>
            <tbody>
              {g.activities.map((a) => {
                const e = entry[a.id] ?? { percent: String(a.percent), hours: '' };
                return (
                  <Tr key={a.id}>
                    <Td>{a.label}<div className="text-xs text-ink-3">{a.quantity}</div></Td>
                    <Td className="text-ink-2">{a.plannedStart ? `${date(a.plannedStart)}${a.plannedEnd ? ` – ${date(a.plannedEnd)}` : ''}` : <span className="text-ink-3">Unplanned</span>}{a.outsideWindow && <Badge tone="warning" className="ml-1.5">Outside window</Badge>}</Td>
                    <Td className="text-right tabular-nums">{Number(a.plannedHours ?? a.budgetHours).toFixed(1)}</Td>
                    <Td className="text-right tabular-nums">{a.spentHours.toFixed(1)}</Td>
                    <Td className="text-right tabular-nums">{a.percent}%</Td>
                    {canProgress && (
                      <Td>
                        <div className="flex items-center gap-1">
                          <Input className="w-16" inputMode="numeric" aria-label="Percent" value={e.percent} onChange={(ev) => setEntry({ ...entry, [a.id]: { ...e, percent: ev.target.value } })} />
                          <span className="text-xs text-ink-3">%</span>
                          <Input className="w-16" inputMode="decimal" aria-label="Hours" placeholder="h" value={e.hours} onChange={(ev) => setEntry({ ...entry, [a.id]: { ...e, hours: ev.target.value } })} />
                          <Button size="sm" variant="secondary" onClick={() => void run(() => planApi.progress(a.id, { percent: Number(e.percent), hours: e.hours || undefined }))}>Save</Button>
                        </div>
                      </Td>
                    )}
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      ))}
    </div>
  );
}
