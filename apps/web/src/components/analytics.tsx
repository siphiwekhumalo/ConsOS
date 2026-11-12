import { Link } from 'react-router';
import { AlertTriangle, ArrowUpRight, CheckCircle2, Info, OctagonAlert } from 'lucide-react';
import type { ActionAlert, ActionCentre, Cashflow, Trends } from '../api';
import { date, zar } from '../lib/format';
import { Badge, Card, CardHeader, Skeleton } from './ui';
import { BarList, ChartCard, TrendChart } from './charts';

/** "2026-03" → "Mar 26" */
export const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const rm = (v: string | number) => Number(v) / 1_000_000;
const fmtRm = (v: number) => {
  const x = Math.abs(v) < 0.05 ? 0 : v; // no "R-0.0m"
  return `R${x.toFixed(Math.abs(x) < 10 ? 1 : 0)}m`;
};
const thisMonth = () => new Date().toISOString().slice(0, 7);

// ---------------------------------------------------------------- action centre

const SEVERITY = {
  critical: { icon: OctagonAlert, tone: 'critical', label: 'Act now' },
  warning: { icon: AlertTriangle, tone: 'warning', label: 'Attention' },
  info: { icon: Info, tone: 'neutral', label: 'To do' },
} as const;

const MODULE_LABEL: Record<string, string> = {
  pm: 'Project management',
  projects: 'Projects',
  finance: 'Finance',
  procurement: 'Procurement',
  stores: 'Stores',
  plant: 'Plant',
  hse: 'HSE & quality',
  people: 'People',
  crm: 'CRM',
};

export function ActionCentreCard({
  data: all,
  error,
  limit,
  title = 'Action centre',
  modules,
}: {
  data?: ActionCentre;
  error?: string | null;
  limit?: number;
  title?: string;
  /** Only these modules' items (a module dashboard). */
  modules?: string[];
}) {
  const data = all && modules ? filterAlerts(all, modules) : all;
  const shown = limit ? data?.alerts.slice(0, limit) : data?.alerts;
  return (
    <Card padded={false}>
      <div className="p-5 pb-3">
        <CardHeader
          title={title}
          subtitle={limit || modules ? 'Most urgent first; each clears itself when the work is done' : 'Exceptions across every module you can see, most urgent first. Each one clears itself when the underlying work is done.'}
        />
        {data && data.alerts.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {(['critical', 'warning', 'info'] as const).map((s) =>
              data.counts[s] ? (
                <Badge key={s} tone={SEVERITY[s].tone}>
                  {data.counts[s]} {SEVERITY[s].label.toLowerCase()}
                </Badge>
              ) : null,
            )}
          </div>
        )}
      </div>
      {error ? (
        <p className="px-5 pb-5 text-sm text-critical-ink">{error}</p>
      ) : !data ? (
        <div className="space-y-2 px-5 pb-5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : data.alerts.length === 0 ? (
        <div className="flex items-center gap-3 px-5 pb-5 text-sm text-ink-2">
          <CheckCircle2 className="size-5 text-good-ink" /> Nothing needs attention right now.
        </div>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {shown!.map((a) => <AlertRow key={a.id} alert={a} showModule={!modules || modules.length > 1} />)}
          {limit && data.alerts.length > limit && (
            <li className="px-5 py-3 text-[13px]">
              <Link to="/analytics" className="font-medium text-brand hover:underline">
                {data.alerts.length - limit} more in Analytics
              </Link>
            </li>
          )}
        </ul>
      )}
    </Card>
  );
}

function filterAlerts(all: ActionCentre, modules: string[]): ActionCentre {
  const alerts = all.alerts.filter((a) => modules.includes(a.module));
  const count = (s: ActionAlert['severity']) => alerts.filter((a) => a.severity === s).length;
  return { ...all, alerts, counts: { critical: count('critical'), warning: count('warning'), info: count('info') } };
}

function AlertRow({ alert: a, showModule }: { alert: ActionAlert; showModule: boolean }) {
  const s = SEVERITY[a.severity];
  const Icon = s.icon;
  return (
    <li>
      <Link to={a.link} className="group flex gap-3 px-5 py-3 transition-colors hover:bg-surface-2">
        <Icon className={`mt-0.5 size-4 shrink-0 ${a.severity === 'critical' ? 'text-critical-ink' : a.severity === 'warning' ? 'text-warning-ink' : 'text-ink-3'}`} aria-label={s.label} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-ink">
            {a.title}
            {a.amount && Number(a.amount) !== 0 && <span className="num text-[13px] font-normal text-ink-2">{zar(a.amount)}</span>}
          </div>
          {a.detail && <div className="mt-0.5 line-clamp-2 text-[13px] text-ink-2">{a.detail}</div>}
        </div>
        {showModule && <span className="hidden shrink-0 text-xs text-ink-3 sm:block">{MODULE_LABEL[a.module] ?? a.module}</span>}
        <ArrowUpRight className="size-4 shrink-0 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
      </Link>
    </li>
  );
}

// ---------------------------------------------------------------- trends

export function CostValueChart({ trends }: { trends?: Trends }) {
  if (!trends) return <Skeleton className="h-80" />;
  const data = trends.months.map((m) => ({ month: monthLabel(m.month), value: rm(m.value), cost: rm(m.cost) }));
  return (
    <ChartCard
      title="Portfolio cost vs value"
      subtitle="Cumulative certified value against actual project cost at each month end, R million"
      table={{ columns: ['Month', 'Certified value', 'Actual cost', 'Margin'], rows: trends.months.map((m) => [monthLabel(m.month), zar(m.value), zar(m.cost), zar(m.margin)]) }}
    >
      <TrendChart
        data={data}
        xKey="month"
        format={fmtRm}
        series={[
          { key: 'value', label: 'Certified value', color: 'var(--series-1)' },
          { key: 'cost', label: 'Actual cost', color: 'var(--series-2)' },
        ]}
      />
    </ChartCard>
  );
}

export function ProfitChart({ trends }: { trends?: Trends }) {
  if (!trends) return <Skeleton className="h-80" />;
  // Monthly flows: a month still in progress would read as a collapse, so chart complete months only.
  const months = trends.months.filter((m) => m.month < thisMonth());
  const data = months.map((m) => ({ month: monthLabel(m.month), revenue: rm(m.revenue), costOfSales: rm(m.costOfSales), netProfit: rm(m.netProfit) }));
  return (
    <ChartCard
      title="Revenue and profit by month"
      subtitle="From the general ledger, complete months: contract revenue, cost of sales (5xxx accounts) and net profit after overheads, R million"
      table={{
        columns: ['Month', 'Revenue', 'Cost of sales', 'Gross margin', 'Overheads', 'Net profit'],
        rows: months.map((m) => [monthLabel(m.month), zar(m.revenue), zar(m.costOfSales), m.grossMarginPct ? `${m.grossMarginPct}%` : '—', zar(m.overheads), zar(m.netProfit)]),
      }}
    >
      <TrendChart
        data={data}
        xKey="month"
        format={fmtRm}
        series={[
          { key: 'revenue', label: 'Revenue', color: 'var(--series-1)' },
          { key: 'costOfSales', label: 'Cost of sales', color: 'var(--series-2)' },
          { key: 'netProfit', label: 'Net profit', color: 'var(--series-3)' },
        ]}
      />
    </ChartCard>
  );
}

const CATEGORY_LABEL = { labour: 'Labour', material: 'Materials', plant: 'Plant', subcontract: 'Subcontractors', overhead: 'Site overheads', other: 'Other' } as const;

export function CostMix({ trends }: { trends?: Trends }) {
  if (!trends) return <Skeleton className="h-80" />;
  const keys = Object.keys(CATEGORY_LABEL) as (keyof typeof CATEGORY_LABEL)[];
  const totals = keys.map((k) => ({ label: CATEGORY_LABEL[k], value: trends.costByCategory.reduce((s, m) => s + Number(m[k]), 0) })).filter((r) => r.value !== 0);
  const all = totals.reduce((s, r) => s + r.value, 0);
  return (
    <ChartCard
      title="Project cost by type"
      subtitle={`${monthLabel(trends.months[0]!.month)} to ${monthLabel(trends.months.at(-1)!.month)}, all projects`}
      table={{ columns: ['Month', ...keys.map((k) => CATEGORY_LABEL[k])], rows: trends.costByCategory.map((m) => [monthLabel(m.month), ...keys.map((k) => zar(m[k]))]) }}
    >
      {totals.length === 0 ? (
        <p className="text-sm text-ink-2">No project costs in this period.</p>
      ) : (
        <BarList rows={[...totals].sort((a, b) => b.value - a.value).map((r) => ({ ...r, note: `${((r.value / all) * 100).toFixed(0)}% of cost` }))} format={(v) => zar(v)} />
      )}
    </ChartCard>
  );
}

// ---------------------------------------------------------------- cash

export function CashflowChart({ cash, compact }: { cash?: Cashflow; compact?: boolean }) {
  if (!cash) return <Skeleton className="h-80" />;
  const data = [{ week: 'Today', balance: rm(cash.opening) }, ...cash.rows.map((r) => ({ week: date(r.to).replace(/ \d{4}$/, ''), balance: rm(r.closing) }))];
  return (
    <ChartCard
      title={`Cash forecast, next ${cash.weeks} weeks`}
      subtitle={
        <>
          Bank today {zar(cash.opening)}; lowest point {zar(cash.lowest.balance)} in the week of {date(cash.lowest.from)}
          {cash.weeksBelowZero > 0 && <span className="font-medium text-critical-ink"> · overdrawn in {cash.weeksBelowZero} week{cash.weeksBelowZero === 1 ? '' : 's'}</span>}
        </>
      }
      table={{
        columns: ['Week to', 'Opening', 'Receipts', 'Suppliers', 'Payroll and SARS', 'Open orders', 'Closing'],
        rows: cash.rows.map((r) => [date(r.to), zar(r.opening), zar(r.receipts), zar(r.suppliers), zar(r.payroll), zar(r.commitments), zar(r.closing)]),
      }}
    >
      <TrendChart data={data} xKey="week" format={fmtRm} height={compact ? 220 : 260} series={[{ key: 'balance', label: 'Projected bank balance', color: 'var(--series-1)' }]} />
    </ChartCard>
  );
}
