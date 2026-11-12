import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Calculator, CalendarDays, Flag, Gauge, GanttChart, KanbanSquare, LayoutDashboard, ListTodo, Plus, ShieldAlert, Users } from 'lucide-react';
import { EarnedValue } from './EarnedValue';
import { api, type Me, type Project } from '../../api';
import { useSection } from '../../lib/section';
import { Badge, Button, PageHeader, Select, Tabs } from '../../components/ui';
import { Pipeline } from '../commercial/Pipeline';
import { Board } from './Board';
import { Meetings } from './Meetings';
import { Milestones } from './Milestones';
import { Overview } from './Overview';
import { Risks } from './Risks';
import { Schedule } from './Schedule';
import { Tasks } from './Tasks';
import { Workload } from './Workload';
import { MANAGERS, NewTaskDialog, TaskPanel, type PmCtx, type Person } from './shared';

type Section = 'board' | 'tasks' | 'schedule' | 'milestones' | 'risks' | 'meetings' | 'workload' | 'earned-value' | 'estimates';
const COMMERCIAL = ['owner', 'admin', 'project_manager', 'finance'];

/** Project management: the Kanban board and everything around it, filtered to one project or all. */
export function ProjectManagement({ me }: { me: Me }) {
  const [section, setSection] = useSection<Section>('/pm', me);
  const [params, setParams] = useSearchParams();
  const projectId = params.get('project') ?? '';
  const [projects, setProjects] = useState<Project[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [version, setVersion] = useState(0);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    void api.projects().then((ps) => setProjects(ps.filter((p) => p.status !== 'closed')), () => undefined);
    void api.pm.people().then(setPeople, () => undefined);
  }, []);
  const changed = useCallback(() => setVersion((v) => v + 1), []);
  const ctx: PmCtx = useMemo(
    () => ({ me, projectId, projects, people, manager: MANAGERS.includes(me.user.role), version, changed, openTask: setTaskId }),
    [me, projectId, projects, people, version, changed],
  );
  const setProject = (id: string) => setParams((p) => { const next = new URLSearchParams(p); if (id) next.set('project', id); else next.delete('project'); return next; }, { replace: true });
  const go = (s: string) => setSection(s as Section | '');

  return (
    <div>
      <PageHeader
        title="Project management"
        description="Plan and run the work: tasks on a Kanban board, milestones and the programme, risks and issues, meetings and their actions, and who is carrying what."
        eyebrow={<Badge tone="brand">Module 0</Badge>}
        actions={
          <>
            <Select value={projectId} onChange={(e) => setProject(e.target.value)} className="w-64" aria-label="Project">
              <option value="">All projects</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
            </Select>
            {section !== 'estimates' && <Button icon={Plus} disabled={!projects.length} onClick={() => setAdding(true)}>New task</Button>}
          </>
        }
      />
      <Tabs<Section | ''>
        value={section}
        onChange={setSection}
        tabs={[
          { id: '', label: 'Overview', icon: LayoutDashboard },
          { id: 'board', label: 'Board', icon: KanbanSquare },
          { id: 'tasks', label: 'Tasks', icon: ListTodo },
          { id: 'schedule', label: 'Schedule', icon: GanttChart },
          { id: 'milestones', label: 'Milestones', icon: Flag },
          { id: 'risks', label: 'Risks & issues', icon: ShieldAlert },
          { id: 'meetings', label: 'Meetings', icon: CalendarDays },
          { id: 'workload', label: 'Workload', icon: Users },
          ...(COMMERCIAL.includes(me.user.role)
            ? [
                { id: 'earned-value' as Section, label: 'Earned value', icon: Gauge },
                { id: 'estimates' as Section, label: 'Estimates & baselines', icon: Calculator },
              ]
            : []),
        ]}
      />
      {section === '' && <Overview ctx={ctx} onSection={go} />}
      {section === 'board' && <Board ctx={ctx} />}
      {section === 'tasks' && <Tasks ctx={ctx} />}
      {section === 'schedule' && <Schedule ctx={ctx} />}
      {section === 'milestones' && <Milestones ctx={ctx} />}
      {section === 'risks' && <Risks ctx={ctx} />}
      {section === 'meetings' && <Meetings ctx={ctx} />}
      {section === 'workload' && <Workload ctx={ctx} />}
      {section === 'earned-value' && <EarnedValue ctx={ctx} onProject={setProject} />}
      {section === 'estimates' && <Pipeline me={me} />}
      <TaskPanel ctx={ctx} id={taskId} onClose={() => setTaskId(null)} />
      <NewTaskDialog ctx={ctx} open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
