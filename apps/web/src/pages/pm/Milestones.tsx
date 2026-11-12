import { useEffect, useState } from 'react';
import { CheckCircle2, Flag, Pencil, Plus, Trash2 } from 'lucide-react';
import { api, type PmMilestone } from '../../api';
import { date, plural } from '../../lib/format';
import { FormDialog, useAction } from '../../components/forms';
import { Alert, Button, Card, CardHeader, Field, Input, Select, Skeleton, StatusPill, Textarea } from '../../components/ui';
import { Empty, NewTaskDialog, today, type PmCtx } from './shared';

const STATE = { complete: ['good', 'Complete'], late: ['critical', 'Late'], at_risk: ['warning', 'At risk'], on_track: ['good', 'On track'] } as const;

/** Milestones per project with the progress of their tasks, signed off by a project manager. */
export function Milestones({ ctx }: { ctx: PmCtx }) {
  const [list, setList] = useState<PmMilestone[]>();
  const [editing, setEditing] = useState<PmMilestone | 'new' | null>(null);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const action = useAction();
  useEffect(() => {
    void api.pm.milestones(ctx.projectId || undefined).then(setList, (e) => action.setError(String(e.message ?? e)));
  }, [ctx.projectId, ctx.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const projects = ctx.projects.filter((p) => !ctx.projectId || p.id === ctx.projectId);
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-ink-2">A milestone is at risk when it is due within two weeks with under three-quarters of its tasks done, or any of its tasks is overdue. It can only be signed off once every task is done.</p>
        {ctx.manager && <Button className="shrink-0 whitespace-nowrap" icon={Plus} disabled={!ctx.projects.length} onClick={() => setEditing('new')}>New milestone</Button>}
      </div>
      {action.error && <Alert>{action.error}</Alert>}
      {!list ? <Skeleton className="h-64" /> : projects.map((p) => {
        const ms = list.filter((m) => m.projectId === p.id);
        if (!ms.length && ctx.projectId === '') return null;
        return (
          <Card key={p.id} padded={false}>
            <div className="p-5 pb-3"><CardHeader title={`${p.code} · ${p.name}`} subtitle={`${plural(ms.length, 'milestone')} · ${ms.filter((m) => m.completedOn).length} complete`} /></div>
            {ms.length === 0 ? <Empty>No milestones on this project yet.</Empty> : (
              <ol className="relative mx-5 mb-5 border-l border-line">
                {ms.map((m) => (
                  <li key={m.id} className="ml-5 border-b border-line py-3 last:border-b-0">
                    <span className={`absolute -left-[7px] mt-1.5 size-3 rotate-45 rounded-[2px] ${m.completedOn ? 'bg-good-ink' : m.state === 'late' ? 'bg-critical-ink' : m.state === 'at_risk' ? 'bg-warning-ink' : 'bg-brand'}`} aria-hidden />
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2"><span className="font-medium text-ink">{m.name}</span><StatusPill status={STATE[m.state][0]}>{STATE[m.state][1]}</StatusPill></div>
                        <div className="text-xs text-ink-3">Due {date(m.dueOn)}{m.completedOn ? ` · signed off ${date(m.completedOn)}` : ''}{m.description ? ` · ${m.description}` : ''}</div>
                      </div>
                      <div className="flex w-56 items-center gap-2">
                        <div className="h-1.5 flex-1 rounded-full bg-surface-3"><div className="h-1.5 rounded-full bg-brand" style={{ width: `${m.progress}%` }} /></div>
                        <span className="num w-20 text-right text-xs text-ink-2">{m.done}/{m.tasks} tasks</span>
                      </div>
                      <div className="flex gap-1">
                        {!m.completedOn && <Button size="sm" variant="ghost" icon={Plus} onClick={() => setAddingTo(m.id)}>Task</Button>}
                        {ctx.manager && !m.completedOn && (
                          <Button size="sm" variant="secondary" icon={CheckCircle2} disabled={m.done < m.tasks} title={m.done < m.tasks ? 'Finish its tasks first' : undefined} onClick={() => void action.run(async () => { await api.pm.completeMilestone(m.id, today()); ctx.changed(); })}>Sign off</Button>
                        )}
                        {ctx.manager && <Button size="sm" variant="ghost" icon={Pencil} aria-label="Edit milestone" onClick={() => setEditing(m)} />}
                        {ctx.manager && m.tasks === 0 && <Button size="sm" variant="ghost" icon={Trash2} aria-label="Delete milestone" onClick={() => void action.run(async () => { await api.pm.deleteMilestone(m.id); ctx.changed(); })} />}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        );
      })}
      {list && list.length === 0 && <Card><Empty><Flag className="mx-auto mb-2 size-5" />No milestones yet. Break each project into stages people can see progress against.</Empty></Card>}
      <MilestoneDialog ctx={ctx} milestone={editing} onClose={() => setEditing(null)} />
      {addingTo && <NewTaskDialog ctx={{ ...ctx, projectId: list?.find((m) => m.id === addingTo)?.projectId ?? ctx.projectId }} open status="todo" defaults={{ milestoneId: addingTo }} onClose={() => setAddingTo(null)} />}
    </div>
  );
}

function MilestoneDialog({ ctx, milestone, onClose }: { ctx: PmCtx; milestone: PmMilestone | 'new' | null; onClose: () => void }) {
  const existing = milestone && milestone !== 'new' ? milestone : null;
  const [f, setF] = useState({ projectId: '', name: '', description: '', dueOn: '' });
  useEffect(() => {
    if (milestone) setF(existing ? { projectId: existing.projectId, name: existing.name, description: existing.description, dueOn: existing.dueOn } : { projectId: ctx.projectId || ctx.projects[0]?.id || '', name: '', description: '', dueOn: '' });
  }, [milestone]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog
      open={milestone !== null}
      onClose={onClose}
      title={existing ? `Edit ${existing.name}` : 'New milestone'}
      submitLabel="Save"
      onSubmit={async () => {
        if (existing) await api.pm.updateMilestone(existing.id, { name: f.name, description: f.description, dueOn: f.dueOn });
        else await api.pm.addMilestone(f);
        ctx.changed();
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {!existing && <Field label="Project" className="sm:col-span-2"><Select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} required>{ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</Select></Field>}
        <Field label="Milestone"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={200} placeholder="e.g. Scaffold handed over" /></Field>
        <Field label="Due"><Input type="date" value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} required /></Field>
        <Field label="Description" className="sm:col-span-2"><Textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={4000} /></Field>
      </div>
    </FormDialog>
  );
}
