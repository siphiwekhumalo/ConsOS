import { useEffect, useState } from 'react';
import type { BookableTask } from '../api';
import { Field, Select } from './ui';

type Code = { id: string; code: string; description: string };

/**
 * Loads a project's cost codes and PM tasks for a booking form (time, plant,
 * stores). Each module passes its own loaders so the caller's permissions apply.
 */
export function useBookingTargets(projectId: string, loadCodes: (projectId: string) => Promise<Code[]>, loadTasks: (projectId: string) => Promise<BookableTask[]>) {
  const [codes, setCodes] = useState<Code[]>([]);
  const [tasks, setTasks] = useState<BookableTask[]>([]);
  useEffect(() => {
    setCodes([]);
    setTasks([]);
    if (!projectId) return;
    void loadCodes(projectId).then(setCodes, () => setCodes([]));
    void loadTasks(projectId).then(setTasks, () => setTasks([]));
    // The loaders are module-level API functions; only the project changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  return { codes, tasks };
}

/**
 * Task (optional) and cost code. A task on a cost code fixes the cost code,
 * as the database does; a task without one takes whichever code is chosen.
 */
export function TaskAndCostCode({
  projectId,
  codes,
  tasks,
  taskId,
  costCodeId,
  onChange,
}: {
  projectId: string;
  codes: Code[];
  tasks: BookableTask[];
  taskId: string;
  costCodeId: string;
  onChange: (v: { taskId: string; costCodeId: string }) => void;
}) {
  const task = tasks.find((t) => t.id === taskId);
  const fixed = Boolean(task?.costCodeId);
  const open = tasks.filter((t) => t.status !== 'done');
  const done = tasks.filter((t) => t.status === 'done');
  return (
    <>
      <Field label="Task" hint={tasks.length ? 'Optional: books the cost to a programme task' : undefined}>
        <Select value={taskId} onChange={(e) => {
          const t = tasks.find((x) => x.id === e.target.value);
          onChange({ taskId: e.target.value, costCodeId: t?.costCodeId ?? costCodeId });
        }} disabled={!projectId || !tasks.length}>
          <option value="">{projectId && !tasks.length ? 'No tasks on this project' : 'No task'}</option>
          {open.map((t) => <option key={t.id} value={t.id}>{t.ref} · {t.title}{t.costCode ? ` (${t.costCode})` : ''}</option>)}
          {done.length > 0 && <optgroup label="Done">{done.map((t) => <option key={t.id} value={t.id}>{t.ref} · {t.title}</option>)}</optgroup>}
        </Select>
      </Field>
      <Field label="Cost code" hint={fixed ? `Set by ${task!.ref}` : undefined}>
        <Select value={costCodeId} onChange={(e) => onChange({ taskId, costCodeId: e.target.value })} disabled={fixed} required>
          <option value="">{projectId && !codes.length ? 'No cost codes on this project' : 'Choose…'}</option>
          {codes.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.description}</option>)}
        </Select>
      </Field>
    </>
  );
}
