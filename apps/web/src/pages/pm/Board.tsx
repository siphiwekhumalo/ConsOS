import { useEffect, useState, type DragEvent } from 'react';
import { CheckSquare, Lock, Plus } from 'lucide-react';
import { api, type PmTask, type TaskStatus } from '../../api';
import { errorMessage, Alert, Badge, Button, Input, Skeleton, cx } from '../../components/ui';
import { Assignee, DueLabel, NewTaskDialog, PriorityBadge, STATUSES, TaskFilters, useTaskFilter, type PmCtx } from './shared';

const DONE_SHOWN = 15;

/** The Kanban board: drag cards between columns and within a column to reorder. */
export function Board({ ctx }: { ctx: PmCtx }) {
  const [tasks, setTasks] = useState<PmTask[]>();
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ status: TaskStatus; index: number } | null>(null);
  const [adding, setAdding] = useState<TaskStatus | null>(null);
  const [showAllDone, setShowAllDone] = useState(false);
  const f = useTaskFilter(tasks);

  const load = () => api.pm.tasks({ projectId: ctx.projectId || undefined }).then(setTasks, (e) => setError(errorMessage(e)));
  useEffect(() => {
    void load();
  }, [ctx.projectId, ctx.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const column = (s: TaskStatus) => f.list.filter((t) => t.status === s).sort((a, b) => a.position - b.position);

  const onDrop = async (status: TaskStatus, index: number) => {
    const id = dragging;
    setDragging(null);
    setDrop(null);
    if (!id || !tasks) return;
    const moving = tasks.find((t) => t.id === id)!;
    const others = column(status).filter((t) => t.id !== id);
    const before = others[index - 1] ?? null;
    const after = others[index] ?? null;
    const position = before && after ? (before.position + after.position) / 2 : before ? before.position + 1000 : after ? after.position - 1000 : 1000;
    const previous = tasks;
    setTasks(tasks.map((t) => (t.id === id ? { ...t, status, position } : t)));
    setError(null);
    try {
      await api.pm.moveTask(id, { status, beforeId: before?.id ?? null, afterId: after?.id ?? null });
      ctx.changed();
    } catch (e) {
      setTasks(previous);
      setError(`${moving.ref}: ${errorMessage(e)}`);
    }
  };

  const dragOverCard = (e: DragEvent, status: TaskStatus, index: number) => {
    e.preventDefault();
    e.stopPropagation(); // the column would otherwise treat it as "drop at the end"
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDrop({ status, index: e.clientY > rect.top + rect.height / 2 ? index + 1 : index });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TaskFilters f={f} people={ctx.people} me={ctx.me} />
        <span className="text-xs text-ink-3">Drag a card to another column or position. Work can only start once the tasks it depends on are done.</span>
      </div>
      {error && <Alert>{error}</Alert>}
      {!tasks ? <Skeleton className="h-96" /> : (
        <div className="grid gap-3 lg:grid-cols-5">
          {STATUSES.map((s) => {
            let cards = column(s.id);
            const hidden = s.id === 'done' && !showAllDone ? Math.max(0, cards.length - DONE_SHOWN) : 0;
            if (hidden) cards = [...cards].sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? '')).slice(0, DONE_SHOWN);
            const hours = cards.reduce((n, t) => n + Number(t.estimateHours ?? 0), 0);
            const over = drop?.status === s.id;
            return (
              <section
                key={s.id}
                aria-label={s.label}
                onDragOver={(e) => { e.preventDefault(); if (!over || drop?.index !== cards.length) setDrop({ status: s.id, index: cards.length }); }}
                onDrop={(e) => { e.preventDefault(); void onDrop(s.id, drop?.status === s.id ? drop.index : cards.length); }}
                className={cx('flex min-h-[18rem] flex-col rounded-xl border bg-surface-2 p-2.5 transition-colors', over ? 'border-brand/50 bg-brand-soft/40' : 'border-line')}
              >
                <header className="mb-2 flex items-baseline justify-between px-1">
                  <span className="text-sm font-semibold text-ink">{s.label} <span className="ml-1 text-xs font-normal text-ink-3">{column(s.id).length}</span></span>
                  <span className="text-[11px] text-ink-3" title={s.hint}>{hours ? `${Math.round(hours)} h` : s.hint}</span>
                </header>
                <div className="flex-1 space-y-2">
                  {cards.map((t, i) => (
                    <div key={t.id}>
                      {over && drop?.index === i && dragging !== t.id && <div className="mb-2 h-1 rounded-full bg-brand" />}
                      <Card t={t} showProject={!ctx.projectId} dragging={dragging === t.id} onOpen={() => ctx.openTask(t.id)} onDragStart={() => setDragging(t.id)} onDragEnd={() => { setDragging(null); setDrop(null); }} onDragOver={(e) => dragOverCard(e, s.id, i)} />
                    </div>
                  ))}
                  {over && drop?.index === cards.length && <div className="h-1 rounded-full bg-brand" />}
                  {cards.length === 0 && !over && <p className="px-1 py-6 text-center text-xs text-ink-3">Nothing here</p>}
                  {hidden > 0 && <button className="w-full py-1 text-center text-xs font-medium text-brand hover:underline" onClick={() => setShowAllDone(true)}>Show {hidden} older</button>}
                </div>
                {s.id !== 'done' && (
                  adding === s.id ? (
                    <QuickAdd ctx={ctx} status={s.id} onDone={() => setAdding(null)} onAdded={() => { void load(); ctx.changed(); }} />
                  ) : (
                    <Button size="sm" variant="ghost" icon={Plus} className="mt-2 w-full justify-start" onClick={() => setAdding(s.id)}>Add task</Button>
                  )
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Card({ t, showProject, dragging, onOpen, onDragStart, onDragEnd, onDragOver }: { t: PmTask; showProject: boolean; dragging: boolean; onOpen: () => void; onDragStart: () => void; onDragEnd: () => void; onDragOver: (e: DragEvent) => void }) {
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); onDragStart(); }}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onClick={onOpen}
      className={cx(
        'block w-full cursor-grab rounded-lg border bg-surface p-2.5 text-left shadow-card transition hover:border-brand/40 active:cursor-grabbing',
        t.overdue ? 'border-critical/40' : 'border-line',
        dragging && 'opacity-40',
      )}
    >
      <div className="mb-1 flex items-center gap-1.5 whitespace-nowrap text-[11px] text-ink-3">
        <span className="font-mono">{t.ref}</span>
        {showProject && <span className="truncate">· {t.projectCode}</span>}
        <span className="ml-auto"><PriorityBadge p={t.priority} /></span>
      </div>
      <div className="text-[13px] font-medium leading-snug text-ink">{t.title}</div>
      {t.milestoneName && <div className="mt-0.5 truncate text-[11px] text-ink-3">◆ {t.milestoneName}</div>}
      {t.labels.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {t.labels.slice(0, 3).map((l) => <span key={l} className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] text-ink-2">{l}</span>)}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2 text-[11px]">
        <Assignee name={t.assigneeName} />
        <span className="ml-auto"><DueLabel t={t} /></span>
      </div>
      {(t.checklistTotal > 0 || t.blockedBy.length > 0) && (
        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-ink-3">
          {t.checklistTotal > 0 && <span className={cx('inline-flex items-center gap-1', t.checklistDone === t.checklistTotal && 'text-good-ink')}><CheckSquare className="size-3" />{t.checklistDone}/{t.checklistTotal}</span>}
          {t.blockedBy.length > 0 && <Badge tone="warning"><Lock className="mr-1 size-3" />{t.blockedBy.join(', ')}</Badge>}
        </div>
      )}
      {t.status !== 'done' && t.percentComplete > 0 && (
        <div className="mt-2 flex items-center gap-2" title={`${t.percentComplete}% complete`}>
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-brand" style={{ width: `${t.percentComplete}%` }} /></div>
          <span className="num text-[11px] text-ink-3">{t.percentComplete}%</span>
        </div>
      )}
    </button>
  );
}

function QuickAdd({ ctx, status, onDone, onAdded }: { ctx: PmCtx; status: TaskStatus; onDone: () => void; onAdded: () => void }) {
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const projectId = ctx.projectId || ctx.projects[0]?.id;
  if (more) return <NewTaskDialog ctx={ctx} open status={status} onClose={() => { setMore(false); onDone(); }} />;
  return (
    <form
      className="mt-2 space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!title.trim() || !projectId) return;
        void api.pm.addTask({ projectId, title: title.trim(), status }).then(() => { setTitle(''); onAdded(); }, (err) => setError(errorMessage(err)));
      }}
    >
      <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={ctx.projectId ? 'Task title, then Enter' : `Task for ${ctx.projects[0]?.code ?? 'a project'}`} maxLength={300} onKeyDown={(e) => e.key === 'Escape' && onDone()} />
      {error && <p className="text-xs text-critical-ink">{error}</p>}
      <div className="flex gap-1.5">
        <Button size="sm" type="submit">Add</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => setMore(true)}>More details</Button>
        <Button size="sm" variant="ghost" type="button" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
