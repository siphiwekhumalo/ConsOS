import { Link, useNavigate } from 'react-router';
import { Columns3, Inbox, LayoutDashboard, Lock, Percent, Send } from 'lucide-react';
import { api, type EstimateHeader, type LineFlag, type Me } from '../../api';
import { useAsync } from '../../lib/useAsync';
import { num, relative, zar, zarCompact } from '../../lib/format';
import { Alert, Badge, Card, CardHeader, PageHeader, Skeleton, Stat, Tabs } from '../../components/ui';
import { BarList, ChartCard } from '../../components/charts';
import { ActionCentreCard } from '../../components/analytics';
import { PhaseRail } from './Pipeline';
import { STAGES } from './stages';

/** The two views of Commercial Intake: the dashboard and the estimate board. */
export function CommercialTabs({ value }: { value: '' | 'board' }) {
  const navigate = useNavigate();
  return (
    <Tabs<'' | 'board'>
      value={value}
      onChange={(v) => navigate(v ? `/commercial/${v}` : '/commercial')}
      tabs={[
        { id: '', label: 'Overview', icon: LayoutDashboard },
        { id: 'board', label: 'Estimate board', icon: Columns3 },
      ]}
    />
  );
}

const FLAG_LABEL: Record<LineFlag, string> = {
  missing_internal: 'Client line with no internal takeoff',
  missing_client: 'Internal cost the client has not priced',
  qty_mismatch: 'Quantity mismatch',
  rate_variance: 'Rate variance',
  under_recovery: 'Under-recovery (rate below cost)',
};
const stageLabel = (id: string) => STAGES.find((s) => s.id === id)?.label ?? 'Rejected';
const sumOf = (xs: EstimateHeader[], f: (e: EstimateHeader) => string | null) => xs.reduce((s, e) => s + Number(f(e) ?? 0), 0);

export function CommercialOverview(_props: { me: Me }) {
  const { data, error } = useAsync(() => api.estimates());
  const alerts = useAsync(() => api.analytics.alerts(), []);
  const all = data ?? [];
  const open = all.filter((e) => e.stage !== 'baseline_locked' && e.stage !== 'rejected');
  const awaiting = all.filter((e) => e.stage === 'client_approval');
  const locked = all.filter((e) => e.stage === 'baseline_locked');
  const openValue = sumOf(open, (e) => e.summary.clientTotal);
  const openMargin = sumOf(open, (e) => e.summary.margin);
  const leakage = sumOf(open, (e) => e.summary.leakage);
  const flags = (Object.keys(FLAG_LABEL) as LineFlag[]).map((f) => ({ flag: f, n: open.reduce((s, e) => s + (e.summary.flagCounts?.[f] ?? 0), 0) })).filter((x) => x.n > 0);
  const recent = [...all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  const sk = <Skeleton className="h-7 w-16" />;

  return (
    <div>
      <PageHeader
        title="Commercial Intake"
        description="Every client Job Card Estimate passes through here: standardised, technically scoped, compared line by line against internal takeoffs, approved by the client and frozen as the project baseline before any work starts."
        eyebrow={<PhaseRail active={0} />}
      />
      <CommercialTabs value="" />
      {error && <Alert>{error}</Alert>}
      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Open estimates" icon={Inbox} value={data ? num(open.length) : sk} hint={data ? `${zarCompact(openValue)} client-priced` : ''} />
          <Stat label="With the client" icon={Send} value={data ? num(awaiting.length) : sk} hint={data ? `${zarCompact(sumOf(awaiting, (e) => e.summary.clientTotal))} awaiting approval` : ''} />
          <Stat label="Baselined" icon={Lock} value={data ? num(locked.length) : sk} hint={data ? `${zarCompact(sumOf(locked, (e) => e.baselineClientTotal))} frozen as project budgets` : ''} />
          <Stat
            label="Margin on open estimates"
            icon={Percent}
            value={data ? (openValue ? `${((openMargin / openValue) * 100).toFixed(1)}%` : '—') : sk}
            hint={data ? `${zarCompact(leakage)} leakage at risk` : ''}
          />
        </div>

        <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
          <ChartCard
            title="Estimates by stage"
            subtitle="Client-priced value at each stage"
            table={{ columns: ['Stage', 'Estimates', 'Client value'], rows: [...STAGES.map((s) => s.id), 'rejected'].map((st) => { const xs = all.filter((e) => e.stage === st); return [stageLabel(st), xs.length, zar(sumOf(xs, (e) => e.summary.clientTotal))]; }) }}
          >
            {!data ? <Skeleton className="h-32" /> : all.length === 0 ? <p className="text-sm text-ink-2">No estimates yet.</p> : (
              <BarList
                rows={STAGES.map((s) => { const xs = all.filter((e) => e.stage === s.id); return { label: s.label, value: sumOf(xs, (e) => e.summary.clientTotal), note: `${xs.length} estimate${xs.length === 1 ? '' : 's'}` }; })}
                format={(v) => zar(v)}
              />
            )}
          </ChartCard>
          <ChartCard
            title="Margin by open estimate"
            subtitle="Client price less internal takeoff, as a share of the client price"
            table={{ columns: ['Estimate', 'Client', 'Client total', 'Internal total', 'Margin'], rows: open.map((e) => [`${e.ref} ${e.title}`, e.clientName, zar(e.summary.clientTotal), zar(e.summary.internalTotal), e.summary.marginPct ? `${e.summary.marginPct}%` : '—']) }}
          >
            {!data ? <Skeleton className="h-32" /> : open.length === 0 ? <p className="text-sm text-ink-2">No open estimates.</p> : (
              <BarList
                rows={[...open].sort((a, b) => Number(b.summary.marginPct ?? 0) - Number(a.summary.marginPct ?? 0)).map((e) => ({
                  label: `${e.ref} · ${e.title}`,
                  value: Math.max(Number(e.summary.marginPct ?? 0), 0),
                  note: `${stageLabel(e.stage)}${Number(e.summary.marginPct ?? 0) < 0 ? ' · priced below cost' : ''}`,
                }))}
                format={(v) => `${v.toFixed(1)}%`}
              />
            )}
          </ChartCard>
        </div>

        <div className="grid gap-6 xl:grid-cols-3 xl:items-start">
          <ChartCard title="Discrepancy flags" subtitle="Lines on open estimates needing a decision before client approval" table={{ columns: ['Flag', 'Lines'], rows: flags.map((f) => [FLAG_LABEL[f.flag], f.n]) }}>
            {!data ? <Skeleton className="h-24" /> : flags.length === 0 ? <p className="text-sm text-ink-2">No open discrepancies.</p> : (
              <BarList rows={flags.sort((a, b) => b.n - a.n).map((f) => ({ label: FLAG_LABEL[f.flag], value: f.n }))} format={(v) => String(v)} />
            )}
          </ChartCard>
          <Card>
            <CardHeader title="Recently updated" subtitle="Open one to review or move it on" />
            {!data ? <Skeleton className="mt-3 h-24" /> : (
              <ul className="mt-3 space-y-2 text-sm">
                {recent.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3">
                    <Link to={`/commercial/${e.id}`} className="min-w-0 truncate hover:underline"><span className="font-mono text-xs text-ink-3">{e.ref}</span> <span className="font-medium">{e.title}</span></Link>
                    <span className="shrink-0 text-xs text-ink-3"><Badge tone={e.stage === 'baseline_locked' ? 'good' : e.stage === 'rejected' ? 'critical' : 'neutral'}>{stageLabel(e.stage)}</Badge> {relative(e.updatedAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <ActionCentreCard data={alerts.data} error={alerts.error} modules={['crm']} title="Tenders and follow-ups" />
        </div>
      </div>
    </div>
  );
}
