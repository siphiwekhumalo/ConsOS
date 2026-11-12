import { useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, CheckSquare, Lock, Plus } from 'lucide-react';
import { api, type PmTask, type TaskStatus } from '../../api';
import { Alert, Button, Card, Select, Skeleton, Table, Td, Th, Tr, errorMessage } from '../../components/ui';
import { Assignee, DueLabel, Empty, NewTaskDialog, PRIORITIES, PriorityBadge, STATUSES, StatusBadge, TaskFilters, useTaskFilter, type PmCtx } from './shared';

type Sort = 'due' | 'priority' | 'status' | 'ref';

/** Every task as a list: filter, sort and open. */
export function Tasks({ ctx }: { ctx: PmCtx }) {
  const [tasks, setTasks] = useState<PmTask[]>();
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<'' | 'open' | TaskStatus>('open');
  const [sort, setSort] = useState<Sort>('due');
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void api.pm.tasks({ projectId: ctx.projectId || undefined }).then(setTasks, (e) => setError(errorMessage(e)));
  }, [ctx.projectId, ctx.version]);
  const f = useTaskFilter(tasks);
  const list = useMemo(() => {
    const xs = f.list.filter((t) => !status || (status === 'open' ? t.status !== 'done' : t.status === status));
    const by: Record<Sort, (a: PmTask, b: PmTask) => number> = {
      due: (a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999'),
      priority: (a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority),
      status: (a, b) => STATUSES.findIndex((s) => s.id === a.status) - STATUSES.findIndex((s) => s.id === b.status),
      ref: (a, b) => a.taskNo - b.taskNo,
    };
    return [...xs].sort(by[sort]);
  }, [f.list, status, sort]);
  const head = (label: string, key: Sort) => (
    <button className="inline-flex items-center gap-1 uppercase hover:text-ink" onClick={() => setSort(key)}>
      {label}{sort === key && <ArrowDownUp className="size-3" />}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <TaskFilters f={f} people={ctx.people} me={ctx.me} />
        <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="w-40" aria-label="Status">
          <option value="open">Open tasks</option>
          <option value="">All tasks</option>
          {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </Select>
        <Button className="ml-auto" icon={Plus} disabled={!ctx.projects.length} onClick={() => setAdding(true)}>New task</Button>
      </div>
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        {!tasks ? <Skeleton className="m-5 h-48" /> : list.length === 0 ? <Empty>No tasks match.</Empty> : (
          <Table>
            <thead>
              <tr>
                <Th>{head('Task', 'ref')}</Th><Th>Project</Th><Th>{head('Status', 'status')}</Th><Th>{head('Priority', 'priority')}</Th><Th>Assignee</Th><Th>{head('Due', 'due')}</Th><Th right>Hours</Th><Th>Checklist</Th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <Tr key={t.id} onClick={() => ctx.openTask(t.id)}>
                  <Td>
                    <div className="flex items-center gap-2"><span className="font-mono text-xs text-ink-3">{t.ref}</span><span className="font-medium">{t.title}</span>{t.blockedBy.length > 0 && <Lock className="size-3.5 text-warning-ink" aria-label={`Waiting on ${t.blockedBy.join(', ')}`} />}</div>
                    {(t.milestoneName || t.labels.length > 0) && <div className="mt-0.5 text-xs text-ink-3">{[t.milestoneName && `◆ ${t.milestoneName}`, t.labels.join(', ')].filter(Boolean).join(' · ')}</div>}
                  </Td>
                  <Td className="text-ink-2">{t.projectCode}</Td>
                  <Td><StatusBadge s={t.status} /></Td>
                  <Td><PriorityBadge p={t.priority} /></Td>
                  <Td><Assignee name={t.assigneeName} /></Td>
                  <Td className="whitespace-nowrap text-[13px]"><DueLabel t={t} /></Td>
                  <Td right className="text-ink-2">{t.estimateHours ? Number(t.estimateHours) : '—'}</Td>
                  <Td className="text-xs text-ink-2">{t.checklistTotal ? <span className="inline-flex items-center gap-1"><CheckSquare className="size-3" />{t.checklistDone}/{t.checklistTotal}</span> : '—'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <NewTaskDialog ctx={ctx} open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
