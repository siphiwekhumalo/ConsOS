import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckSquare, Gauge, Link2, Lock, MessageSquare, Plus, Square, Trash2, X } from 'lucide-react';
import { api, type Me, type PmMilestone, type PmTask, type PmTaskDetail, type Priority, type Project, type Role, type TaskStatus } from '../../api';
import { date, relative, zar } from '../../lib/format';
import { FormDialog, useAction } from '../../components/forms';
import { TaskCostDialog } from './EarnedValue';
import { Alert, Avatar, Badge, Button, Dialog, Field, Input, Select, Skeleton, Textarea, cx } from '../../components/ui';

export const MANAGERS: Role[] = ['owner', 'admin', 'project_manager'];
export const STATUSES: { id: TaskStatus; label: string; hint: string }[] = [
  { id: 'backlog', label: 'Backlog', hint: 'Not yet planned' },
  { id: 'todo', label: 'To do', hint: 'Planned and ready' },
  { id: 'in_progress', label: 'In progress', hint: 'Being worked on' },
  { id: 'review', label: 'Review', hint: 'Waiting for sign-off' },
  { id: 'done', label: 'Done', hint: 'Complete' },
];
export const statusLabel = (s: TaskStatus) => STATUSES.find((x) => x.id === s)!.label;
export const PRIORITIES: Priority[] = ['urgent', 'high', 'medium', 'low'];
const PRIORITY_TONE: Record<Priority, 'critical' | 'serious' | 'neutral' | 'brand'> = { urgent: 'critical', high: 'serious', medium: 'neutral', low: 'brand' };
export const today = () => new Date().toISOString().slice(0, 10);
export type Person = { id: string; fullName: string; role: Role };

/** What every PM page receives: who is looking, the project filter, and the pick-lists. */
export interface PmCtx {
  me: Me;
  projectId: string;
  projects: Project[];
  people: Person[];
  manager: boolean;
  /** Bumped after any change, so every page reloads. */
  version: number;
  changed: () => void;
  openTask: (id: string) => void;
}

export function PriorityBadge({ p }: { p: Priority }) {
  return <Badge tone={PRIORITY_TONE[p]}><span className="capitalize">{p}</span></Badge>;
}

export function StatusBadge({ s }: { s: TaskStatus }) {
  const tone = s === 'done' ? 'good' : s === 'review' ? 'warning' : s === 'in_progress' ? 'brand' : 'neutral';
  return <Badge tone={tone} dot>{statusLabel(s)}</Badge>;
}

export function DueLabel({ t }: { t: Pick<PmTask, 'dueOn' | 'overdue' | 'status'> }) {
  if (!t.dueOn) return <span className="text-ink-3">No due date</span>;
  return <span className={cx(t.overdue ? 'font-medium text-critical-ink' : 'text-ink-2')}>{t.overdue ? 'Overdue · ' : ''}{date(t.dueOn)}</span>;
}

export function Assignee({ name, size = 'sm' }: { name: string | null; size?: 'sm' | 'md' }) {
  if (!name) return <span className="text-xs text-ink-3">Unassigned</span>;
  return (
    <span className="inline-flex items-center gap-1.5" title={name}>
      <Avatar name={name} size={size} />
      <span className="truncate text-xs text-ink-2">{name.split(' ')[0]}</span>
    </span>
  );
}

// ---------------------------------------------------------------- new task

export function NewTaskDialog({ ctx, open, onClose, status = 'todo', defaults }: { ctx: PmCtx; open: boolean; onClose: () => void; status?: TaskStatus; defaults?: { milestoneId?: string } }) {
  const blank = { projectId: ctx.projectId || ctx.projects[0]?.id || '', title: '', description: '', priority: 'medium' as Priority, assigneeId: '', startOn: '', dueOn: '', estimateHours: '', milestoneId: defaults?.milestoneId ?? '', labels: '' };
  const [form, setForm] = useState(blank);
  const [milestones, setMilestones] = useState<PmMilestone[]>([]);
  useEffect(() => {
    if (open) setForm({ ...blank, projectId: ctx.projectId || ctx.projects[0]?.id || '', milestoneId: defaults?.milestoneId ?? '' });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (open && form.projectId) void api.pm.milestones(form.projectId).then(setMilestones, () => setMilestones([]));
  }, [open, form.projectId]);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="New task"
      description={`Added to ${statusLabel(status)}.`}
      submitLabel="Add task"
      wide
      onSubmit={async () => {
        const t = await api.pm.addTask({
          projectId: form.projectId,
          title: form.title,
          description: form.description || undefined,
          status,
          priority: form.priority,
          assigneeId: form.assigneeId || null,
          startOn: form.startOn || null,
          dueOn: form.dueOn || null,
          estimateHours: form.estimateHours || null,
          milestoneId: form.milestoneId || null,
          labels: form.labels.split(',').map((l) => l.trim()).filter(Boolean),
        });
        ctx.changed();
        onClose();
        ctx.openTask(t.id);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-6">
        <Field label="Task" className="sm:col-span-6"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required maxLength={300} placeholder="e.g. Erect scaffold to pipe rack level 2" /></Field>
        <Field label="Project" className="sm:col-span-3">
          <Select value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value, milestoneId: '' })} required>
            {ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </Select>
        </Field>
        <Field label="Milestone" className="sm:col-span-3">
          <Select value={form.milestoneId} onChange={(e) => setForm({ ...form, milestoneId: e.target.value })}>
            <option value="">None</option>
            {milestones.filter((m) => !m.completedOn).map((m) => <option key={m.id} value={m.id}>{m.name} · {date(m.dueOn)}</option>)}
          </Select>
        </Field>
        <Field label="Assignee" className="sm:col-span-2">
          <Select value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
            <option value="">Unassigned</option>
            {ctx.people.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
          </Select>
        </Field>
        <Field label="Priority" className="sm:col-span-2">
          <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as Priority })}>
            {PRIORITIES.map((p) => <option key={p} value={p} className="capitalize">{p}</option>)}
          </Select>
        </Field>
        <Field label="Estimate (hours)" className="sm:col-span-2"><Input inputMode="decimal" value={form.estimateHours} onChange={(e) => setForm({ ...form, estimateHours: e.target.value })} pattern="\d{1,6}(\.\d{1,2})?" /></Field>
        <Field label="Start" className="sm:col-span-2"><Input type="date" value={form.startOn} onChange={(e) => setForm({ ...form, startOn: e.target.value })} /></Field>
        <Field label="Due" className="sm:col-span-2"><Input type="date" value={form.dueOn} min={form.startOn || undefined} onChange={(e) => setForm({ ...form, dueOn: e.target.value })} /></Field>
        <Field label="Labels" hint="comma separated" className="sm:col-span-2"><Input value={form.labels} onChange={(e) => setForm({ ...form, labels: e.target.value })} placeholder="scaffold, hot work" /></Field>
        <Field label="Description" className="sm:col-span-6"><Textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={10000} /></Field>
      </div>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- task panel

/** Everything about one task: edit, move, checklist, dependencies and discussion. */
export function TaskPanel({ ctx, id, onClose }: { ctx: PmCtx; id: string | null; onClose: () => void }) {
  const [t, setT] = useState<PmTaskDetail>();
  const [form, setForm] = useState<Record<string, string>>({});
  const [milestones, setMilestones] = useState<PmMilestone[]>([]);
  const [siblings, setSiblings] = useState<PmTask[]>([]);
  const [newItem, setNewItem] = useState('');
  const [comment, setComment] = useState('');
  const [editingDeps, setEditingDeps] = useState(false);
  const [codes, setCodes] = useState<{ id: string; code: string; description: string }[]>([]);
  const [measure, setMeasure] = useState({ percent: '', asOf: today(), note: '' });
  const [costsOpen, setCostsOpen] = useState(false);
  const seesCosts = ctx.me.permissions ? ctx.me.permissions.includes('pm.earned_value') : ['owner', 'admin', 'project_manager', 'finance'].includes(ctx.me.user.role);
  const action = useAction();

  const formOf = (d: PmTaskDetail) => ({ title: d.title, description: d.description, priority: d.priority, assigneeId: d.assigneeId ?? '', startOn: d.startOn ?? '', dueOn: d.dueOn ?? '', estimateHours: d.estimateHours ? String(Number(d.estimateHours)) : '', milestoneId: d.milestoneId ?? '', labels: d.labels.join(', '), costCodeId: d.costCodeId ?? '', budget: String(Number(d.budget)) });
  const load = (tid: string) =>
    api.pm.task(tid).then((d) => {
      setT(d);
      setForm(formOf(d));
      setMeasure({ percent: String(d.percentComplete), asOf: today(), note: '' });
      void api.pm.milestones(d.projectId).then(setMilestones);
      void api.pm.tasks({ projectId: d.projectId }).then((xs) => setSiblings(xs.filter((x) => x.id !== d.id)));
      void api.pm.costCodes(d.projectId).then(setCodes, () => setCodes([]));
    });
  useEffect(() => {
    setT(undefined);
    setEditingDeps(false);
    action.setError(null);
    if (id) void load(id);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const canWork = Boolean(t && (ctx.manager || t.assigneeId === ctx.me.user.id || t.createdBy === ctx.me.user.id));
  const apply = (p: Promise<PmTaskDetail>) => action.run(async () => { const d = await p; setT(d); setMeasure({ percent: String(d.percentComplete), asOf: today(), note: '' }); ctx.changed(); });
  const baseline = t ? formOf(t) : undefined;
  const dirty = baseline && Object.keys(baseline).some((k) => form[k] !== baseline[k as keyof typeof baseline]);
  const budgetDirty = baseline && (form.costCodeId !== baseline.costCodeId || form.budget !== baseline.budget);
  const save = () =>
    apply(api.pm.updateTask(t!.id, {
      title: form.title,
      description: form.description,
      priority: form.priority as Priority,
      assigneeId: form.assigneeId || null,
      startOn: form.startOn || null,
      dueOn: form.dueOn || null,
      estimateHours: form.estimateHours || null,
      milestoneId: form.milestoneId || null,
      labels: (form.labels ?? '').split(',').map((l) => l.trim()).filter(Boolean),
      ...(ctx.manager && budgetDirty ? { costCodeId: form.costCodeId || null, budget: form.budget || '0' } : {}),
    }));
  const pct = Number(measure.percent);
  const validPct = measure.percent !== '' && Number.isInteger(pct) && pct >= 0 && pct <= 100;
  const setChecklist = (items: PmTaskDetail['checklist']) => apply(api.pm.updateTask(t!.id, { checklist: items }));

  return (
    <Dialog open={id !== null} onClose={onClose} title={t ? `${t.ref} · ${t.title}` : 'Task'} description={t ? `${t.projectCode} · ${t.projectName}${t.milestoneName ? ` · ${t.milestoneName}` : ''}` : undefined} wide>
      {!t ? <Skeleton className="h-64" /> : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={t.status} disabled={!canWork || action.busy} onChange={(e) => void apply(api.pm.moveTask(t.id, { status: e.target.value as TaskStatus }))} className="w-40" aria-label="Status">
              {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>
            <PriorityBadge p={t.priority} />
            {t.blockedBy.length > 0 && <Badge tone="warning"><Lock className="mr-1 size-3" />Waiting on {t.blockedBy.join(', ')}</Badge>}
            {t.overdue && <Badge tone="critical"><AlertTriangle className="mr-1 size-3" />Overdue</Badge>}
            {t.completedAt && <span className="text-xs text-ink-3">Completed {relative(t.completedAt)}</span>}
            <div className="ml-auto flex gap-1.5">
              {ctx.manager && <Button size="sm" variant="ghost" icon={Trash2} onClick={() => void action.run(async () => { await api.pm.deleteTask(t.id); ctx.changed(); onClose(); })}>Delete</Button>}
            </div>
          </div>
          {action.error && <Alert>{action.error}</Alert>}
          {!canWork && <p className="text-xs text-ink-3">You can view this task. Only its assignee, the person who raised it, or a project manager can change it.</p>}

          <div className="grid gap-4 sm:grid-cols-6">
            <Field label="Task" className="sm:col-span-6"><Input value={form.title ?? ''} disabled={!canWork} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={300} /></Field>
            <Field label="Assignee" className="sm:col-span-2">
              <Select value={form.assigneeId ?? ''} disabled={!canWork} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
                <option value="">Unassigned</option>
                {ctx.people.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
              </Select>
            </Field>
            <Field label="Priority" className="sm:col-span-2">
              <Select value={form.priority ?? 'medium'} disabled={!canWork} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>)}
              </Select>
            </Field>
            <Field label="Milestone" className="sm:col-span-2">
              <Select value={form.milestoneId ?? ''} disabled={!canWork} onChange={(e) => setForm({ ...form, milestoneId: e.target.value })}>
                <option value="">None</option>
                {milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            <Field label="Start" className="sm:col-span-2"><Input type="date" value={form.startOn ?? ''} disabled={!canWork} onChange={(e) => setForm({ ...form, startOn: e.target.value })} /></Field>
            <Field label="Due" className="sm:col-span-2"><Input type="date" value={form.dueOn ?? ''} disabled={!canWork} min={form.startOn || undefined} onChange={(e) => setForm({ ...form, dueOn: e.target.value })} /></Field>
            <Field label="Estimate (hours)" className="sm:col-span-2"><Input inputMode="decimal" value={form.estimateHours ?? ''} disabled={!canWork} onChange={(e) => setForm({ ...form, estimateHours: e.target.value })} pattern="\d{1,6}(\.\d{1,2})?" /></Field>
            <Field label="Labels" hint="comma separated" className="sm:col-span-6"><Input value={form.labels ?? ''} disabled={!canWork} onChange={(e) => setForm({ ...form, labels: e.target.value })} /></Field>
            <Field label="Description" className="sm:col-span-6"><Textarea rows={3} value={form.description ?? ''} disabled={!canWork} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={10000} /></Field>
          </div>
          {canWork && dirty && <div className="flex justify-end"><Button loading={action.busy} onClick={() => void save()}>Save changes</Button></div>}

          <Section title={`Budget and progress · ${t.percentComplete}% complete`} icon={<Gauge className="size-4" />} action={seesCosts ? <Button size="sm" variant="ghost" onClick={() => setCostsOpen(true)}>Costs booked</Button> : undefined}>
            <div className="grid gap-4 sm:grid-cols-6">
              <Field label="Cost code" hint={ctx.manager ? 'where its cost is booked' : undefined} className="sm:col-span-3">
                <Select value={form.costCodeId ?? ''} disabled={!ctx.manager} onChange={(e) => setForm({ ...form, costCodeId: e.target.value })}>
                  <option value="">Not linked</option>
                  {codes.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.description}</option>)}
                </Select>
              </Field>
              <Field label="Budget (R)" hint="planned cost of this task" className="sm:col-span-3">
                <Input inputMode="decimal" value={form.budget ?? ''} disabled={!ctx.manager} onChange={(e) => setForm({ ...form, budget: e.target.value })} pattern="\d{1,15}(\.\d{1,2})?" />
              </Field>
            </div>
            <div className="mt-4 flex items-center gap-3">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${t.percentComplete}%` }} /></div>
              <span className="num w-28 text-right text-xs text-ink-2">{Number(t.budget) > 0 ? `${zar(String((Number(t.budget) * t.percentComplete) / 100), true)} earned` : 'no budget'}</span>
            </div>
            {canWork && (
              <form className="mt-3 grid gap-2 sm:grid-cols-[6rem_10rem_1fr_auto]" onSubmit={(e) => { e.preventDefault(); if (validPct) void apply(api.pm.progress(t.id, { percent: pct, asOf: measure.asOf, note: measure.note || undefined })); }}>
                <Input type="number" min={0} max={100} step={1} value={measure.percent} onChange={(e) => setMeasure({ ...measure, percent: e.target.value })} aria-label="Percent complete" />
                <Input type="date" value={measure.asOf} max={today()} onChange={(e) => setMeasure({ ...measure, asOf: e.target.value })} aria-label="As of" />
                <Input value={measure.note} onChange={(e) => setMeasure({ ...measure, note: e.target.value })} placeholder={validPct && pct < t.percentComplete ? 'Why progress went down (required)' : 'Note, e.g. 120 m of 300 m lagged'} maxLength={2000} aria-label="Note" />
                <Button type="submit" variant="secondary" disabled={!validPct || (pct === t.percentComplete && !measure.note)} loading={action.busy}>Record progress</Button>
              </form>
            )}
            {t.progress.length > 0 && (
              <ul className="mt-3 space-y-1 text-xs">
                {t.progress.slice(0, 6).map((u) => (
                  <li key={u.id} className="flex gap-2 text-ink-2">
                    <span className="num w-10 text-right font-medium text-ink">{u.percent}%</span>
                    <span className="w-24 text-ink-3">{date(u.asOf)}</span>
                    <span className="flex-1 truncate">{u.note || '—'}</span>
                    <span className="text-ink-3">{u.authorName}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title={`Checklist${t.checklistTotal ? ` · ${t.checklistDone}/${t.checklistTotal}` : ''}`} icon={<CheckSquare className="size-4" />}>
            <ul className="space-y-1">
              {t.checklist.map((c) => (
                <li key={c.id} className="group flex items-center gap-2 text-sm">
                  <button type="button" disabled={!canWork} onClick={() => void setChecklist(t.checklist.map((x) => (x.id === c.id ? { ...x, done: !x.done } : x)))} aria-label={c.done ? 'Mark not done' : 'Mark done'} className="text-ink-2 disabled:opacity-50">
                    {c.done ? <CheckSquare className="size-4 text-good-ink" /> : <Square className="size-4" />}
                  </button>
                  <span className={cx('flex-1', c.done && 'text-ink-3 line-through')}>{c.text}</span>
                  {canWork && <button type="button" className="text-ink-3 opacity-0 group-hover:opacity-100" onClick={() => void setChecklist(t.checklist.filter((x) => x.id !== c.id))} aria-label="Remove item"><X className="size-3.5" /></button>}
                </li>
              ))}
            </ul>
            {canWork && (
              <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!newItem.trim()) return; void setChecklist([...t.checklist, { id: crypto.randomUUID().slice(0, 8), text: newItem.trim(), done: false }]); setNewItem(''); }}>
                <Input value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="Add a checklist item" maxLength={300} />
                <Button type="submit" variant="secondary" icon={Plus}>Add</Button>
              </form>
            )}
          </Section>

          <Section title="Depends on" icon={<Link2 className="size-4" />} action={canWork && <Button size="sm" variant="ghost" onClick={() => setEditingDeps(!editingDeps)}>{editingDeps ? 'Done' : 'Change'}</Button>}>
            {!editingDeps ? (
              t.dependencies.length === 0 ? <p className="text-sm text-ink-3">Nothing. This task can start any time.</p> : (
                <ul className="space-y-1 text-sm">
                  {t.dependencies.map((d) => (
                    <li key={d.id} className="flex items-center gap-2">
                      <button className="font-mono text-xs text-brand hover:underline" onClick={() => ctx.openTask(d.id)}>{d.ref}</button>
                      <span className="flex-1 truncate">{d.title}</span>
                      <StatusBadge s={d.status} />
                    </li>
                  ))}
                </ul>
              )
            ) : (
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line p-2 text-sm">
                {siblings.length === 0 && <p className="text-ink-3">No other tasks on this project.</p>}
                {siblings.map((s) => {
                  const on = t.dependsOn.includes(s.id);
                  return (
                    <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-surface-2">
                      <input type="checkbox" checked={on} onChange={() => void apply(api.pm.updateTask(t.id, { dependsOn: on ? t.dependsOn.filter((x) => x !== s.id) : [...t.dependsOn, s.id] }))} />
                      <span className="font-mono text-xs text-ink-3">{s.ref}</span>
                      <span className="flex-1 truncate">{s.title}</span>
                      <StatusBadge s={s.status} />
                    </label>
                  );
                })}
              </div>
            )}
          </Section>

          <Section title={`Discussion · ${t.comments.length}`} icon={<MessageSquare className="size-4" />}>
            <ul className="space-y-3">
              {t.comments.map((c) => (
                <li key={c.id} className="flex gap-2.5">
                  <Avatar name={c.authorName} size="sm" />
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="text-xs text-ink-3"><span className="font-medium text-ink">{c.authorName}</span> · {relative(c.createdAt)}</div>
                    <p className="whitespace-pre-wrap text-ink-2">{c.body}</p>
                  </div>
                </li>
              ))}
            </ul>
            <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!comment.trim()) return; void apply(api.pm.comment(t.id, comment.trim())).then(() => setComment('')); }}>
              <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Write an update or question" maxLength={4000} />
              <Button type="submit" variant="secondary">Post</Button>
            </form>
          </Section>
        </div>
      )}
      {seesCosts && <TaskCostDialog id={costsOpen && t ? t.id : null} onClose={() => setCostsOpen(false)} />}
    </Dialog>
  );
}

function Section({ title, icon, action, children }: { title: string; icon: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-4">
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{icon}{title}<span className="ml-auto normal-case tracking-normal">{action}</span></div>
      {children}
    </section>
  );
}

/** Filter tasks by text, person and priority. */
export function useTaskFilter(tasks: PmTask[] | undefined) {
  const [q, setQ] = useState('');
  const [who, setWho] = useState('');
  const [priority, setPriority] = useState('');
  const list = useMemo(
    () =>
      (tasks ?? []).filter(
        (t) =>
          (!q || `${t.ref} ${t.title} ${t.labels.join(' ')} ${t.projectCode}`.toLowerCase().includes(q.toLowerCase())) &&
          (!who || (who === 'none' ? !t.assigneeId : t.assigneeId === who)) &&
          (!priority || t.priority === priority),
      ),
    [tasks, q, who, priority],
  );
  return { list, q, setQ, who, setWho, priority, setPriority };
}

export function TaskFilters({ f, people, me }: { f: ReturnType<typeof useTaskFilter>; people: Person[]; me: Me }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input value={f.q} onChange={(e) => f.setQ(e.target.value)} placeholder="Search tasks, labels, projects" className="w-64" aria-label="Search" />
      <Select value={f.who} onChange={(e) => f.setWho(e.target.value)} className="w-44" aria-label="Assignee">
        <option value="">Everyone</option>
        <option value={me.user.id}>My tasks</option>
        <option value="none">Unassigned</option>
        {people.filter((u) => u.id !== me.user.id).map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
      </Select>
      <Select value={f.priority} onChange={(e) => f.setPriority(e.target.value)} className="w-36" aria-label="Priority">
        <option value="">Any priority</option>
        {PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>)}
      </Select>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-ink-3">{children}</p>;
}

export type { Project };
