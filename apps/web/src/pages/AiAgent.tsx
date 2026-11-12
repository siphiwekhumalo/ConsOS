import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bot, CheckCircle2, FileSearch, FileSpreadsheet, LayoutDashboard, ShieldAlert, Sparkles } from 'lucide-react';
import { api, type AiJob, type Me, type Project } from '../api';
import { useSection } from '../lib/section';
import { num } from '../lib/format';
import { AiJobCard } from '../components/AiResults';
import { BarList, ChartCard } from '../components/charts';
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, Select, Stat, Button, Tabs, errorMessage } from '../components/ui';

type Section = 'risk-reviews' | 'boq';
const flagsOf = (j: AiJob) => {
  const r = j.result as { warnings?: string[]; risks?: unknown[] } | null;
  return (r?.warnings?.length ?? 0) + (r?.risks?.length ?? 0);
};

export function AiAgent({ me }: { me: Me }) {
  const [tab, setTab] = useSection<Section>('/agent', me);
  const [jobs, setJobs] = useState<AiJob[]>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reviewProject, setReviewProject] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.aiJobs().then(setJobs, (e) => setError(errorMessage(e))), []);
  useEffect(() => {
    void load();
    api.projects().then(setProjects, () => undefined);
  }, [load]);
  useEffect(() => {
    if (!jobs?.some((j) => j.status === 'queued' || j.status === 'running')) return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [jobs, load]);

  const names = useMemo(() => Object.fromEntries(projects.map((p) => [p.id, `${p.code} · ${p.name}`])), [projects]);
  const all = jobs ?? [];
  const reviews = all.filter((j) => j.kind === 'diary_risk_review');
  const boqs = all.filter((j) => j.kind === 'boq_extraction');
  const finished = all.filter((j) => j.status === 'succeeded' || j.status === 'failed');
  const succeeded = all.filter((j) => j.status === 'succeeded');
  const flagged = all.reduce((n, j) => n + flagsOf(j), 0);

  const runReview = async () => {
    if (!reviewProject) return;
    setBusy(true);
    setError(null);
    try {
      await api.createAiJob({ kind: 'diary_risk_review', projectId: reviewProject });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const reviewCard = (
    <Card className="flex flex-col">
      <div className="flex items-center gap-3">
        <span className="grid size-9 place-items-center rounded-lg bg-warning-soft text-warning-ink"><ShieldAlert className="size-[18px]" /></span>
        <div>
          <div className="text-sm font-semibold text-ink">Site diary risk review</div>
          <div className="text-[13px] text-ink-2">Flags recurring delays, weather losses and safety trends.</div>
        </div>
      </div>
      <div className="mt-4 flex gap-2">
        <Select value={reviewProject} onChange={(e) => setReviewProject(e.target.value)}>
          <option value="">Choose a project…</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
        </Select>
        <Button onClick={() => void runReview()} loading={busy} disabled={!reviewProject}>Run</Button>
      </div>
    </Card>
  );
  const boqCard = (
    <Card className="flex flex-col">
      <div className="flex items-center gap-3">
        <span className="grid size-9 place-items-center rounded-lg bg-brand-soft text-brand-ink"><FileSearch className="size-[18px]" /></span>
        <div>
          <div className="text-sm font-semibold text-ink">Tender BOQ extraction</div>
          <div className="text-[13px] text-ink-2">Turns a tender PDF into structured BOQ lines and checks every extension.</div>
        </div>
      </div>
      <p className="mt-4 text-[13px] text-ink-3">Start from a project’s Documents tab: choose a PDF and select “Extract BOQ”.</p>
    </Card>
  );
  const history = (list: AiJob[], empty: string) => (
    <div className="space-y-3">
      {jobs && list.length === 0 && <Card><EmptyState icon={Bot} title="No analyses yet">{empty}</EmptyState></Card>}
      {list.map((j) => <AiJobCard key={j.id} job={j} projectName={j.projectId ? names[j.projectId] : undefined} />)}
    </div>
  );
  const byProject = projects.map((p) => ({ label: `${p.code} · ${p.name}`, value: all.filter((j) => j.projectId === p.id).length })).filter((r) => r.value > 0);

  return (
    <div>
      <PageHeader
        title="AI Operations Agent"
        description="Document intelligence and risk auditing. Every result is a suggestion for a person to check; the agent has read-only access and never changes your records."
        eyebrow={<Badge tone="brand">Module 10</Badge>}
      />
      <Tabs<Section | ''>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: '', label: 'Overview', icon: LayoutDashboard },
          { id: 'risk-reviews', label: 'Diary risk reviews', icon: ShieldAlert, count: reviews.length },
          { id: 'boq', label: 'BOQ extraction', icon: FileSearch, count: boqs.length },
        ]}
      />
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {tab === '' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Analyses run" icon={Sparkles} value={jobs ? num(all.length) : '…'} hint={`${num(all.filter((j) => j.status === 'queued' || j.status === 'running').length)} in progress`} />
            <Stat label="Completed successfully" icon={CheckCircle2} value={jobs ? (finished.length ? `${Math.round((succeeded.length / finished.length) * 100)}%` : '—') : '…'} hint={`${num(all.filter((j) => j.status === 'failed').length)} failed`} />
            <Stat label="Tender BOQs extracted" icon={FileSpreadsheet} value={jobs ? num(boqs.filter((j) => j.status === 'succeeded').length) : '…'} />
            <Stat label="Items flagged for review" icon={ShieldAlert} value={jobs ? num(flagged) : '…'} hint="risks and BOQ arithmetic errors" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {reviewCard}
            {boqCard}
          </div>
          <div className="grid gap-6 xl:grid-cols-[1fr_1.4fr] xl:items-start">
            <ChartCard title="Analyses by project" subtitle="All time" table={{ columns: ['Project', 'Analyses'], rows: byProject.map((r) => [r.label, r.value]) }}>
              {byProject.length === 0 ? <p className="text-sm text-ink-2">No analyses linked to a project yet.</p> : <BarList rows={byProject.sort((a, b) => b.value - a.value)} format={(v) => String(v)} />}
            </ChartCard>
            <div>
              <CardHeader className="mb-3" title="Latest results" subtitle="The three most recent analyses" />
              {history(all.slice(0, 3), 'Run a risk review above or extract a BOQ from a tender PDF.')}
            </div>
          </div>
        </div>
      )}

      {tab === 'risk-reviews' && (
        <div className="space-y-6">
          <div className="max-w-2xl">{reviewCard}</div>
          {history(reviews, 'Choose a project above and run a review of its site diaries.')}
        </div>
      )}

      {tab === 'boq' && (
        <div className="space-y-6">
          <div className="max-w-2xl">{boqCard}</div>
          {history(boqs, 'Upload a tender PDF to a project, then choose “Extract BOQ” in its Documents tab.')}
        </div>
      )}
    </div>
  );
}
