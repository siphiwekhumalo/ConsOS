import { useEffect, useState } from 'react';
import { CalendarDays, Plus, Trash2, Users } from 'lucide-react';
import { api, type MeetingKind, type PmMeeting, type PmTask, type Priority } from '../../api';
import { date, sentence } from '../../lib/format';
import { FormDialog } from '../../components/forms';
import { Alert, Badge, Button, Card, Dialog, Field, Input, Select, Skeleton, Table, Td, Textarea, Th, Tr, errorMessage } from '../../components/ui';
import { Assignee, DueLabel, Empty, PRIORITIES, StatusBadge, today, type PmCtx } from './shared';

const KINDS: MeetingKind[] = ['progress', 'site', 'client', 'design', 'safety', 'other'];

/** Meeting minutes. Each action item becomes a task on the board, so nothing agreed gets lost. */
export function Meetings({ ctx }: { ctx: PmCtx }) {
  const [list, setList] = useState<PmMeeting[]>();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  useEffect(() => {
    void api.pm.meetings(ctx.projectId || undefined).then(setList, (e) => setError(errorMessage(e)));
  }, [ctx.projectId, ctx.version]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-ink-2">Record progress, site, client and safety meetings. Action items go straight onto the board with an owner and a due date.</p>
        <Button icon={Plus} disabled={!ctx.projects.length} onClick={() => setAdding(true)}>Record meeting</Button>
      </div>
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        {!list ? <Skeleton className="m-5 h-40" /> : list.length === 0 ? <Empty><CalendarDays className="mx-auto mb-2 size-5" />No meetings recorded yet.</Empty> : (
          <Table>
            <thead><tr><Th>Date</Th><Th>Meeting</Th><Th>Type</Th><Th>Project</Th><Th right>Actions</Th><Th right>Still open</Th></tr></thead>
            <tbody>
              {list.map((m) => (
                <Tr key={m.id} onClick={() => setViewing(m.id)}>
                  <Td className="whitespace-nowrap text-ink-2">{date(m.heldOn)}</Td>
                  <Td className="font-medium">{m.title}{m.attendees && <div className="truncate text-xs font-normal text-ink-3">{m.attendees}</div>}</Td>
                  <Td><Badge tone="neutral">{sentence(m.kind)}</Badge></Td>
                  <Td className="text-ink-2">{m.projectCode}</Td>
                  <Td right>{m.actions}</Td>
                  <Td right className={m.openActions ? 'font-medium text-warning-ink' : 'text-ink-3'}>{m.openActions}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <MeetingDialog ctx={ctx} open={adding} onClose={() => setAdding(false)} />
      <MeetingDetail ctx={ctx} id={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

type Action = { title: string; assigneeId: string; dueOn: string; priority: Priority };

function MeetingDialog({ ctx, open, onClose }: { ctx: PmCtx; open: boolean; onClose: () => void }) {
  const blankAction = (): Action => ({ title: '', assigneeId: '', dueOn: '', priority: 'medium' });
  const [f, setF] = useState({ projectId: '', title: '', heldOn: today(), kind: 'progress' as MeetingKind, attendees: '', notes: '' });
  const [actions, setActions] = useState<Action[]>([blankAction()]);
  useEffect(() => {
    if (!open) return;
    setF({ projectId: ctx.projectId || ctx.projects[0]?.id || '', title: '', heldOn: today(), kind: 'progress', attendees: '', notes: '' });
    setActions([blankAction()]);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (i: number, patch: Partial<Action>) => setActions(actions.map((a, n) => (n === i ? { ...a, ...patch } : a)));
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Record a meeting"
      description="Each action item is created as a task in To do."
      submitLabel="Save minutes"
      wide
      onSubmit={async () => {
        await api.pm.addMeeting({ ...f, actions: actions.filter((a) => a.title.trim()).map((a) => ({ title: a.title.trim(), assigneeId: a.assigneeId || null, dueOn: a.dueOn || null, priority: a.priority })) });
        ctx.changed();
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-6">
        <Field label="Meeting" className="sm:col-span-3"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={200} placeholder="e.g. Weekly progress meeting no. 14" /></Field>
        <Field label="Date" className="sm:col-span-1"><Input type="date" value={f.heldOn} onChange={(e) => setF({ ...f, heldOn: e.target.value })} required /></Field>
        <Field label="Type" className="sm:col-span-2"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as MeetingKind })}>{KINDS.map((k) => <option key={k} value={k}>{sentence(k)}</option>)}</Select></Field>
        <Field label="Project" className="sm:col-span-3"><Select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} required>{ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</Select></Field>
        <Field label="Attendees" className="sm:col-span-3"><Input value={f.attendees} onChange={(e) => setF({ ...f, attendees: e.target.value })} maxLength={2000} placeholder="Names and companies" /></Field>
        <Field label="Minutes" className="sm:col-span-6"><Textarea rows={4} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={20000} /></Field>
      </div>
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Action items</div>
        {actions.map((a, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_11rem_9rem_7rem_auto]">
            <Input value={a.title} onChange={(e) => set(i, { title: e.target.value })} placeholder="What needs doing" maxLength={300} aria-label="Action" />
            <Select value={a.assigneeId} onChange={(e) => set(i, { assigneeId: e.target.value })} aria-label="Owner"><option value="">Owner…</option>{ctx.people.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</Select>
            <Input type="date" value={a.dueOn} onChange={(e) => set(i, { dueOn: e.target.value })} aria-label="Due" />
            <Select value={a.priority} onChange={(e) => set(i, { priority: e.target.value as Priority })} aria-label="Priority">{PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>)}</Select>
            <Button type="button" variant="ghost" icon={Trash2} aria-label="Remove action" disabled={actions.length === 1} onClick={() => setActions(actions.filter((_, n) => n !== i))} />
          </div>
        ))}
        <Button type="button" size="sm" variant="secondary" icon={Plus} onClick={() => setActions([...actions, blankAction()])}>Add action</Button>
      </div>
    </FormDialog>
  );
}

function MeetingDetail({ ctx, id, onClose }: { ctx: PmCtx; id: string | null; onClose: () => void }) {
  const [m, setM] = useState<PmMeeting & { actionItems: PmTask[] }>();
  useEffect(() => {
    setM(undefined);
    if (id) void api.pm.meeting(id).then(setM);
  }, [id, ctx.version]);
  return (
    <Dialog open={id !== null} onClose={onClose} title={m ? m.title : 'Meeting'} description={m ? `${date(m.heldOn)} · ${sentence(m.kind)} · ${m.projectCode}` : undefined} wide>
      {!m ? <Skeleton className="h-40" /> : (
        <div className="space-y-4 text-sm">
          {m.attendees && <p className="flex items-start gap-2 text-ink-2"><Users className="mt-0.5 size-4 shrink-0" />{m.attendees}</p>}
          {m.notes ? <p className="whitespace-pre-wrap text-ink">{m.notes}</p> : <p className="text-ink-3">No minutes recorded.</p>}
          <div>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Action items</div>
            {m.actionItems.length === 0 ? <p className="text-ink-3">None.</p> : (
              <ul className="space-y-2">
                {m.actionItems.map((t) => (
                  <li key={t.id}>
                    <button className="flex w-full flex-wrap items-center gap-2 text-left" onClick={() => { onClose(); ctx.openTask(t.id); }}>
                      <span className="font-mono text-xs text-ink-3">{t.ref}</span>
                      <span className="flex-1 font-medium hover:underline">{t.title}</span>
                      <Assignee name={t.assigneeName} />
                      <span className="text-xs"><DueLabel t={t} /></span>
                      <StatusBadge s={t.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
