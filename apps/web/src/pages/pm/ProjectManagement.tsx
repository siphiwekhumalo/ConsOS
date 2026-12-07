import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Plus } from 'lucide-react';
import { EarnedValue } from './EarnedValue';
import { api, type Me, type Project } from '../../api';
import { useSection } from '../../lib/section';
import { modeMeta, useWorkMode } from '../../lib/workMode';
import { ALL_NAV, sectionAllowed } from '../../modules';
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
import { WorkSetup } from './work/Setup';
import { Jobs } from './work/Jobs';
import { Approvals } from './work/Approvals';
import { ClientPos } from './work/ClientPos';
import { WorkPack } from './work/WorkPack';
import { PpmBoard } from './work/PpmBoard';
import { Crews } from './work/Crews';
import { PlanningReport } from './work/PlanningReport';
import { TimeImports } from './work/TimeImports';
import { Transmittals } from './work/Transmittals';
import { Remittance } from './work/Remittance';
import { WorkReports } from './work/WorkReports';
import { NotificationBell } from './work/NotificationBell';
import { MANAGERS, NewTaskDialog, TaskPanel, type PmCtx, type Person } from './shared';

type Section = 'board' | 'tasks' | 'schedule' | 'milestones' | 'risks' | 'meetings' | 'workload' | 'earned-value' | 'estimates' | 'setup' | 'jobs' | 'approvals' | 'client-pos' | 'workpack' | 'ppm' | 'crews' | 'planning-report' | 'time-imports' | 'transmittals' | 'remittance' | 'work-reports';
/** Which job phases each mode's job register shows. */
const MODE_PHASES: Record<string, string> = { projects: 'scoping,estimation', scoping: 'scoping,estimation', planning: 'planning', execution: 'execution', invoicing: 'handover,invoicing,transmission,payment' };
/** Sections that work on one project's tasks; the others have their own filters. */
const TASK_SECTIONS: (Section | '')[] = ['', 'board', 'tasks', 'schedule', 'milestones', 'risks', 'meetings', 'workload', 'earned-value'];

/**
 * Project management: projects (tasks, milestones, risks, meetings) and client
 * work (scope, price, plan, execute, invoice). The mode switch picks which
 * pages are in view; it never changes what anyone may do.
 */
export function ProjectManagement({ me }: { me: Me }) {
  const [section, setSection] = useSection<Section>('/pm', me);
  const [mode] = useWorkMode();
  const meta = modeMeta(mode);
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

  // Tabs: this mode's pages, plus the open page if it belongs to another mode (a deep link keeps working).
  const all = (ALL_NAV.find((n) => n.path === '/pm')?.sections ?? []).filter((s) => sectionAllowed(s, me.user.role, me.permissions));
  const tabs = all.filter((s) => !s.modes || s.modes.includes(mode) || s.id === section).map((s) => ({ id: s.id as Section | '', label: s.label, icon: s.icon }));
  const projectTools = mode === 'projects' && TASK_SECTIONS.includes(section);

  return (
    <div>
      <PageHeader
        title="Project management"
        description={meta.hint}
        eyebrow={<Badge tone="brand"><span className="inline-block size-2 rounded-full" style={{ backgroundColor: meta.accent }} /> {meta.label}</Badge>}
        actions={
          <>
          <NotificationBell />
          {projectTools && (
            <>
              <Select value={projectId} onChange={(e) => setProject(e.target.value)} className="w-64" aria-label="Project">
                <option value="">All projects</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
              </Select>
              <Button icon={Plus} disabled={!projects.length} onClick={() => setAdding(true)}>New task</Button>
            </>
          )}
          </>
        }
      />
      <div className="mb-4 h-0.5 rounded-full" style={{ backgroundColor: meta.accent }} aria-hidden />
      <Tabs<Section | ''> value={section} onChange={setSection} tabs={tabs} />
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
      {section === 'setup' && <WorkSetup me={me} />}
      {section === 'jobs' && <Jobs me={me} phase={MODE_PHASES[mode]} />}
      {section === 'approvals' && <Approvals />}
      {section === 'client-pos' && <ClientPos me={me} />}
      {section === 'workpack' && <WorkPack me={me} />}
      {section === 'ppm' && <PpmBoard me={me} />}
      {section === 'crews' && <Crews me={me} />}
      {section === 'planning-report' && <PlanningReport />}
      {section === 'time-imports' && <TimeImports me={me} />}
      {section === 'transmittals' && <Transmittals me={me} />}
      {section === 'remittance' && <Remittance me={me} />}
      {section === 'work-reports' && <WorkReports />}
      <TaskPanel ctx={ctx} id={taskId} onClose={() => setTaskId(null)} />
      <NewTaskDialog ctx={ctx} open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
