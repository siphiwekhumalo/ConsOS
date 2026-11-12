import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { CloudOff, CloudRain, LayoutDashboard, MessageSquareQuote, NotebookPen, ShieldAlert, Users } from 'lucide-react';
import { api, type DiaryEntry, type Me, type Project } from '../api';
import { useAsync } from '../lib/useAsync';
import { useSection } from '../lib/section';
import { date, num } from '../lib/format';
import { Badge, Card, CardHeader, EmptyState, PageHeader, SampleChip, Select, Skeleton, Stat, StatusPill, Table, Tabs, Td, Th, Tr } from '../components/ui';
import { BarList, ChartCard, TrendChart } from '../components/charts';
import { ActionCentreCard } from '../components/analytics';
import { DiaryItem } from './projects/ProjectDetail';
import { rfis } from '../demo/data';

type Row = DiaryEntry & { project: Project };
type Section = 'diaries' | 'rfis';
const DAY = 86_400_000;
const dayKey = (offset: number) => new Date(Date.now() - offset * DAY).toISOString().slice(0, 10);

export function FieldOps({ me }: { me: Me }) {
  const [tab, setTab] = useSection<Section>('/field', me);
  const [project, setProject] = useState('all');
  const data = useAsync(async () => {
    const projects = await api.projects();
    const lists = await Promise.all(projects.map(async (p) => (await api.diary(p.id).catch(() => [])).map((e) => ({ ...e, project: p }))));
    return { projects, entries: lists.flat().sort((a, b) => b.entryDate.localeCompare(a.entryDate) || b.createdAt.localeCompare(a.createdAt)) as Row[] };
  });
  const entries = useMemo(() => (data.data?.entries ?? []).filter((e) => project === 'all' || e.project.id === project), [data.data, project]);

  return (
    <div>
      <PageHeader
        title="Field Operations"
        description="Daily site diaries from every project, captured on the web or offline on site tablets and synced when connectivity returns."
        eyebrow={<Badge tone="brand">Module 6</Badge>}
      />
      <Tabs<Section | ''>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: '', label: 'Overview', icon: LayoutDashboard },
          { id: 'diaries', label: 'Site diaries', icon: NotebookPen, count: data.data?.entries.length },
          { id: 'rfis', label: 'RFIs & site instructions', icon: MessageSquareQuote },
        ]}
      />

      {tab === '' && <FieldOverview me={me} rows={data.data?.entries} projects={data.data?.projects} />}

      {tab === 'diaries' && (
        <Card padded={false}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4">
            <span className="text-sm font-medium text-ink">All diary entries</span>
            <Select value={project} onChange={(e) => setProject(e.target.value)} className="w-64">
              <option value="all">All projects</option>
              {data.data?.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="p-6">
            {!data.data && <Skeleton className="h-32" />}
            {data.data && entries.length === 0 && (
              <EmptyState icon={NotebookPen} title="No diary entries">Open a project to log the first entry, or sync from a site device.</EmptyState>
            )}
            {entries.slice(0, 50).map((e) => (
              <DiaryItem key={e.id} entry={e} projectLabel={e.project.code} />
            ))}
          </div>
        </Card>
      )}

      {tab === 'rfis' && (
        <Card padded={false}>
          <div className="p-5 pb-4">
            <CardHeader title="Requests for information & site instructions" subtitle="Consulting engineer correspondence with photo and document attachments" actions={<SampleChip />} />
          </div>
          <Table>
            <thead>
              <tr><Th>Ref</Th><Th>Subject</Th><Th>Addressed to</Th><Th>Raised</Th><Th>Status</Th></tr>
            </thead>
            <tbody>
              {rfis.map((r) => (
                <Tr key={r.no}>
                  <Td mono className="text-ink-2">{r.no}</Td>
                  <Td className="font-medium">{r.subject}</Td>
                  <Td className="text-ink-2">{r.to}</Td>
                  <Td className="text-ink-2">{r.raised}</Td>
                  <Td>
                    {r.overdue ? <StatusPill status="critical">Overdue</StatusPill> : r.status === 'open' ? <Badge tone="brand" dot>Open</Badge> : <StatusPill status="good">Actioned</StatusPill>}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <div className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-ink-3">
            <ShieldAlert className="size-3.5" /> RFI tracking is a design preview with sample data; the site diaries are live.
          </div>
        </Card>
      )}
    </div>
  );
}

/** The field dashboard: diary discipline, labour on site, weather and what site is reporting. */
function FieldOverview({ me, rows, projects }: { me: Me; rows?: Row[]; projects?: Project[] }) {
  const hse = me.modules.includes('mod_hse');
  const alerts = useAsync(() => (hse ? api.analytics.alerts() : Promise.resolve(undefined)), [hse]);
  const all = rows ?? [];
  const since = (days: number) => all.filter((e) => e.entryDate >= dayKey(days));
  const week = since(7);
  const month = since(30);
  const days = Array.from({ length: 14 }, (_, i) => dayKey(13 - i));
  const perDay = days.map((d) => ({ day: date(d).replace(/ \d{4}$/, ''), crew: all.filter((e) => e.entryDate === d).reduce((s, e) => s + (e.workforceCount ?? 0), 0) }));
  const active = (projects ?? []).filter((p) => p.status === 'active');
  const lastEntry = (p: Project) => all.find((e) => e.project.id === p.id)?.entryDate ?? null;
  const silent = active.filter((p) => (lastEntry(p) ?? '') < dayKey(3));
  const byProject = active.map((p) => ({ label: `${p.code} · ${p.name}`, value: month.filter((e) => e.project.id === p.id).reduce((s, e) => s + (e.workforceCount ?? 0), 0) }));
  const notes = all.filter((e) => e.delays || e.safetyNotes).slice(0, 6);
  const sk = <Skeleton className="h-7 w-12" />;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Diary entries, 7 days" icon={NotebookPen} value={rows ? num(week.length) : sk} hint={`${num(month.length)} in the last 30 days`} />
        <Stat label="Labour-days, 7 days" icon={Users} value={rows ? num(week.reduce((s, e) => s + (e.workforceCount ?? 0), 0)) : sk} hint="sum of daily headcounts on site" />
        <Stat label="Weather-affected days" icon={CloudRain} value={rows ? num(month.filter((e) => e.weather === 'rain' || e.weather === 'storm').length) : sk} hint="rain or storm, last 30 days" />
        <Stat label="Synced from site devices" icon={CloudOff} value={rows ? num(all.filter((e) => e.deviceId && e.deviceId !== 'web').length) : sk} hint="captured offline on site" />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr] xl:items-start">
        <ChartCard title="People on site per day" subtitle="Headcount from site diaries, all projects, last 14 days" table={{ columns: ['Day', 'Headcount'], rows: perDay.map((d) => [d.day, d.crew]) }}>
          {!rows ? <Skeleton className="h-40" /> : <TrendChart data={perDay} xKey="day" format={(v) => String(Math.round(v))} height={220} series={[{ key: 'crew', label: 'Headcount', color: 'var(--series-1)' }]} />}
        </ChartCard>
        <Card>
          <CardHeader title="Sites without a diary" subtitle="Active projects with no entry in the last 3 days" />
          {!rows ? <Skeleton className="mt-3 h-20" /> : silent.length === 0 ? <p className="mt-3 text-sm text-ink-2">Every active site has a recent entry.</p> : (
            <ul className="mt-3 space-y-2 text-sm">
              {silent.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3">
                  <Link to={`/projects/${p.id}`} className="hover:underline"><span className="font-mono text-xs text-ink-3">{p.code}</span> <span className="font-medium">{p.name}</span></Link>
                  <StatusPill status="warning">{lastEntry(p) ? `Last ${date(lastEntry(p)!)}` : 'No entries'}</StatusPill>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <div className="grid gap-6 xl:grid-cols-3 xl:items-start">
        <ChartCard title="Labour-days by project" subtitle="Last 30 days" table={{ columns: ['Project', 'Labour-days'], rows: byProject.map((r) => [r.label, r.value]) }}>
          {!rows ? <Skeleton className="h-24" /> : byProject.every((r) => r.value === 0) ? <p className="text-sm text-ink-2">No headcounts recorded.</p> : (
            <BarList rows={[...byProject].sort((a, b) => b.value - a.value)} format={(v) => num(v)} />
          )}
        </ChartCard>
        <Card>
          <CardHeader title="Delays and safety notes" subtitle="Latest reported from site" />
          {!rows ? <Skeleton className="mt-3 h-24" /> : notes.length === 0 ? <p className="mt-3 text-sm text-ink-2">Nothing reported.</p> : (
            <ul className="mt-3 space-y-3 text-[13px]">
              {notes.map((e) => (
                <li key={e.id}>
                  <div className="text-xs text-ink-3">{e.project.code} · {date(e.entryDate)}</div>
                  {e.delays && <div className="text-ink"><span className="font-medium">Delay:</span> {e.delays}</div>}
                  {e.safetyNotes && <div className="text-ink-2"><span className="font-medium text-ink">Safety:</span> {e.safetyNotes}</div>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        {hse ? <ActionCentreCard data={alerts.data} error={alerts.error} modules={['hse']} title="Safety follow-ups" /> : <div />}
      </div>
    </div>
  );
}
