import { useState } from 'react';
import { Link } from 'react-router';
import { Activity, Banknote, BriefcaseBusiness, HardHat, PiggyBank, Scale, TrendingUp, Truck, Warehouse } from 'lucide-react';
import { api, type Me } from '../api';
import { useAsync } from '../lib/useAsync';
import { date, zar, zarCompact } from '../lib/format';
import { Alert, Badge, Card, CardHeader, PageHeader, Select, Skeleton, Stat } from '../components/ui';
import { BarList, ChartCard } from '../components/charts';
import { ActionCentreCard, CashflowChart, CostMix, CostValueChart, ProfitChart } from '../components/analytics';

const COMMERCIAL = ['owner', 'admin', 'project_manager', 'finance'];
const FINANCE = ['owner', 'admin', 'finance'];
const FLEET = ['owner', 'admin', 'project_manager', 'site_foreman', 'finance'];
const STORES = ['owner', 'admin', 'project_manager', 'finance', 'site_foreman'];
/** Load only when the user may see it; otherwise resolve to nothing (no 403 round trip). */
const when = <T,>(allowed: boolean, load: () => Promise<T>): Promise<T | undefined> => (allowed ? load() : Promise.resolve(undefined));
const yearAgo = () => new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);

export function Analytics({ me }: { me: Me }) {
  const role = me.user.role;
  const has = (m: string) => me.modules.includes(m as never);
  const commercial = has('mod_finance') && COMMERCIAL.includes(role);
  const finance = has('mod_finance') && FINANCE.includes(role);
  const [months, setMonths] = useState(12);
  const [weeks, setWeeks] = useState(13);
  const alerts = useAsync(() => api.analytics.alerts(), []);
  const trends = useAsync(() => when(commercial, () => api.analytics.trends(months)), [months]);
  const cash = useAsync(() => when(finance, () => api.analytics.cashflow(weeks)), [weeks]);
  const portfolio = useAsync(() => when(commercial, () => api.portfolio()), []);
  const ar = useAsync(() => when(finance, () => api.finance.agedReceivables()), []);
  const ap = useAsync(() => when(finance, () => api.finance.agedPayables()), []);
  const hse = useAsync(() => when(has('mod_hse'), () => api.hse.kpis({ from: yearAgo() })), []);
  const crm = useAsync(() => when(has('mod_crm') && COMMERCIAL.includes(role), () => api.crm.dashboard()), []);
  const stock = useAsync(() => when(has('mod_procurement') && STORES.includes(role), () => Promise.all([api.inventory.valuation(), api.inventory.reorder()])), []);
  const plant = useAsync(() => when(has('mod_fleet') && FLEET.includes(role), () => api.plant.assets()), []);

  const t = portfolio.data?.totals;
  const lastFull = trends.data?.months.at(-2);
  const fyRevenue = trends.data?.months.reduce((s, m) => s + Number(m.revenue), 0);
  const fyNet = trends.data?.months.reduce((s, m) => s + Number(m.netProfit), 0);
  const activePlant = plant.data?.filter((a) => a.status !== 'disposed') ?? [];
  const avgUtil = activePlant.length ? activePlant.reduce((s, a) => s + Number(a.utilisation30d ?? 0), 0) / activePlant.length : null;
  const error = [trends.error, cash.error, portfolio.error].find(Boolean);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics"
        description="Live figures from every module: portfolio cost and value, the income statement month by month, a cash forecast, operational indicators and the exceptions that need someone’s attention."
        eyebrow={<Badge tone="brand">Business intelligence</Badge>}
      />
      {error && <Alert>{error}</Alert>}

      {commercial && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Revised contract value" icon={BriefcaseBusiness} value={t ? zarCompact(t.revisedContractValue) : <Skeleton className="h-7 w-24" />} hint={t ? `${zarCompact(t.pendingVariations)} in variations not yet approved` : ''} />
          <Stat label="Certified to date" icon={Scale} value={t ? zarCompact(t.certifiedValue) : <Skeleton className="h-7 w-24" />} hint={t ? `${t.valueCompletePct ?? '—'}% of contract value` : ''} />
          <Stat label="Margin to date" icon={TrendingUp} value={t ? (t.marginToDatePct ? `${t.marginToDatePct}%` : '—') : <Skeleton className="h-7 w-16" />} hint={t ? `${zar(t.marginToDate)} on certified work` : ''} />
          <Stat label="Forecast final margin" icon={PiggyBank} value={t ? (t.forecastMarginPct ? `${t.forecastMarginPct}%` : '—') : <Skeleton className="h-7 w-16" />} hint={t ? `${zar(t.forecastMargin)} at completion` : ''} />
        </div>
      )}
      {finance && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Cash in bank" icon={Banknote} value={cash.data ? zarCompact(cash.data.opening) : <Skeleton className="h-7 w-24" />} hint={cash.data ? `lowest ${zarCompact(cash.data.lowest.balance)} in ${cash.data.weeks} weeks` : ''} />
          <Stat label="Owed by clients" icon={Activity} value={ar.data ? zarCompact(ar.data.totals.total) : <Skeleton className="h-7 w-24" />} hint={cash.data ? `${zar(cash.data.overdueReceivables)} overdue` : ''} />
          <Stat label="Owed to suppliers" icon={Activity} value={ap.data ? zarCompact(ap.data.totals.total) : <Skeleton className="h-7 w-24" />} hint={cash.data ? `${zar(cash.data.overduePayables)} overdue` : ''} />
          <Stat
            label={`Net profit, last ${months} months`}
            icon={TrendingUp}
            value={fyNet === undefined ? <Skeleton className="h-7 w-24" /> : zarCompact(fyNet)}
            hint={fyRevenue ? `on revenue of ${zarCompact(fyRevenue)}${lastFull?.grossMarginPct ? ` · ${lastFull.grossMarginPct}% gross margin last month` : ''}` : ''}
          />
        </div>
      )}

      {commercial && (
        <>
          <div className="flex items-center justify-end gap-2 text-sm text-ink-2">
            <span>Period</span>
            <Select value={String(months)} onChange={(e) => setMonths(Number(e.target.value))} className="w-44" aria-label="Period">
              {[6, 12, 24, 36].map((n) => <option key={n} value={n}>Last {n} months</option>)}
            </Select>
          </div>
          <div className="grid gap-6 xl:grid-cols-2">
            <CostValueChart trends={trends.data} />
            <ProfitChart trends={trends.data} />
          </div>
          <div className="grid gap-6 xl:grid-cols-[1fr_1.2fr]">
            <CostMix trends={trends.data} />
            <ProjectMargins portfolio={portfolio.data} />
          </div>
        </>
      )}

      {finance && (
        <div className="space-y-4">
          <div className="flex items-center justify-end gap-2 text-sm text-ink-2">
            <span>Horizon</span>
            <Select value={String(weeks)} onChange={(e) => setWeeks(Number(e.target.value))} className="w-32" aria-label="Forecast horizon">
              {[4, 8, 13, 26].map((n) => <option key={n} value={n}>{n} weeks</option>)}
            </Select>
          </div>
          <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr] xl:items-start">
            <CashflowChart cash={cash.data} />
            <Card>
              <CardHeader title="Largest movements in the forecast" subtitle="What drives the curve" />
              {!cash.data ? <Skeleton className="mt-3 h-40" /> : (
                <div className="mt-3 space-y-4 text-sm">
                  <MoveList title="Coming in" items={cash.data.largest.receipts} />
                  <MoveList title="Going out" items={cash.data.largest.payments} />
                  <details className="text-[13px] text-ink-2">
                    <summary className="cursor-pointer font-medium text-ink">Assumptions</summary>
                    <ul className="mt-2 list-disc space-y-1 pl-5">{cash.data.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
                  </details>
                </div>
              )}
            </Card>
          </div>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr] xl:items-start">
        <ActionCentreCard data={alerts.data} error={alerts.error} />
        <OperationsSnapshot hse={hse.data} crm={crm.data} stock={stock.data} avgUtil={avgUtil} plantCount={activePlant.length} />
      </div>
    </div>
  );
}

function MoveList({ title, items }: { title: string; items: { date: string; amount: string; label: string }[] }) {
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div>
      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">{title}</h4>
      {items.length === 0 ? <p className="text-ink-3">Nothing in the period.</p> : (
        <ul className="space-y-1">
          {items.slice(0, 5).map((i) => (
            <li key={`${i.label}-${i.date}`} className="flex justify-between gap-3">
              <span className="truncate text-ink-2">{i.label} <span className={i.date < today ? 'text-critical-ink' : 'text-ink-3'}>· {i.date < today ? `overdue since ${date(i.date)}` : date(i.date)}</span></span>
              <span className="num shrink-0">{zar(i.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProjectMargins({ portfolio }: { portfolio?: Awaited<ReturnType<typeof api.portfolio>> }) {
  if (!portfolio) return <Skeleton className="h-80" />;
  const rows = portfolio.projects.filter((p) => p.summary.forecastMarginPct !== null);
  return (
    <ChartCard
      title="Forecast margin by project"
      subtitle="Revised contract value less forecast final cost, as a share of contract value"
      table={{
        columns: ['Project', 'Contract', 'Certified', 'Cost to date', 'Forecast margin', 'Overrunning codes'],
        rows: portfolio.projects.map((p) => [`${p.project.code} ${p.project.name}`, zar(p.summary.revisedContractValue), zar(p.summary.certifiedValue), zar(p.summary.costToDate), p.summary.forecastMarginPct ? `${p.summary.forecastMarginPct}%` : '—', p.overrunCodes]),
      }}
    >
      {rows.length === 0 ? <p className="text-sm text-ink-2">No projects with a contract value yet.</p> : (
        <BarList
          rows={[...rows].sort((a, b) => Number(b.summary.forecastMarginPct) - Number(a.summary.forecastMarginPct)).map((p) => ({
            label: `${p.project.code} · ${p.project.name}`,
            value: Math.max(Number(p.summary.forecastMarginPct), 0),
            note: `${zar(p.summary.forecastMargin)}${p.overrunCodes ? ` · ${p.overrunCodes} cost code${p.overrunCodes === 1 ? '' : 's'} over budget` : ''}${Number(p.summary.forecastMarginPct) < 0 ? ' · loss-making' : ''}`,
          }))}
          format={(v) => `${v.toFixed(1)}%`}
        />
      )}
    </ChartCard>
  );
}

function OperationsSnapshot({
  hse,
  crm,
  stock,
  avgUtil,
  plantCount,
}: {
  hse?: Awaited<ReturnType<typeof api.hse.kpis>>;
  crm?: Awaited<ReturnType<typeof api.crm.dashboard>>;
  stock?: [Awaited<ReturnType<typeof api.inventory.valuation>>, Awaited<ReturnType<typeof api.inventory.reorder>>];
  avgUtil: number | null;
  plantCount: number;
}) {
  const tiles = [
    hse && { icon: HardHat, to: '/hse', title: 'Safety, last 12 months', main: `LTIFR ${hse.ltifr ?? '—'}`, sub: `TRIFR ${hse.trifr ?? '—'} · ${hse.daysSinceLastLti ?? '—'} days since a lost-time injury · ${hse.manHours.toLocaleString('en-ZA')} man-hours` },
    crm && { icon: BriefcaseBusiness, to: '/crm', title: 'Tender pipeline', main: zarCompact(crm.pipeline.weightedValue), sub: `weighted, of ${zarCompact(crm.pipeline.openValue)} open · win rate ${crm.winRate.byCount ?? '—'}% by count` },
    stock && { icon: Warehouse, to: '/procurement', title: 'Stores', main: zarCompact(stock[0].total), sub: `stock on hand · ${stock[1].length} item${stock[1].length === 1 ? '' : 's'} to reorder` },
    plantCount > 0 && { icon: Truck, to: '/fleet', title: 'Plant utilisation, 30 days', main: avgUtil === null ? '—' : `${avgUtil.toFixed(0)}%`, sub: `average across ${plantCount} machines` },
  ].filter(Boolean) as { icon: typeof HardHat; to: string; title: string; main: string; sub: string }[];
  if (tiles.length === 0) return <div />;
  return (
    <Card>
      <CardHeader title="Operations" subtitle="Headline indicators from each module" />
      <ul className="mt-3 divide-y divide-line">
        {tiles.map((x) => (
          <li key={x.title}>
            <Link to={x.to} className="flex items-start gap-3 py-3 hover:opacity-80">
              <x.icon className="mt-0.5 size-4 text-ink-3" />
              <div className="min-w-0 flex-1">
                <div className="text-xs text-ink-3">{x.title}</div>
                <div className="text-lg font-semibold text-ink">{x.main}</div>
                <div className="text-[13px] text-ink-2">{x.sub}</div>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
