import { useEffect, useState } from 'react';
import { Award, Building2, Clock, FileQuestion, HardHat, LayoutDashboard, Settings, ShieldAlert, ShoppingCart, Truck, Wallet, Warehouse } from 'lucide-react';
import { api, type Me, type Party } from '../../api';
import { useAsync } from '../../lib/useAsync';
import { useSection } from '../../lib/section';
import { date, zar, zarCompact } from '../../lib/format';
import { ActionCentreCard } from '../../components/analytics';
import { AmountInput } from '../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, PageHeader, Skeleton, Stat, StatusPill, Table, Tabs, Td, Th, Tr } from '../../components/ui';
import { BarList, ChartCard, ORDINAL } from '../../components/charts';
import { PartyDialog } from '../finance/shared';
import { PartyTable } from '../finance/Payables';
import { Orders } from './Orders';
import { Rfqs } from './Rfqs';
import { Subcontracts } from './Subcontracts';
import { Stores } from './Stores';
import { today } from './shared';

type Tab = 'orders' | 'stores' | 'rfqs' | 'subcontracts' | 'suppliers' | 'bbbee' | 'settings';
const BUYERS = ['owner', 'admin', 'project_manager', 'finance'];

export function Procurement({ me }: { me: Me }) {
  const role = me.user.role;
  const buyer = BUYERS.includes(role);
  const [tab, setTab] = useSection<Tab>('/procurement', me);
  const suppliers = useAsync(() => api.procurement.suppliers(), []);
  const projects = useAsync(() => api.projects(), []);
  const accounts = useAsync(() => api.procurement.accounts(), []);
  const [party, setParty] = useState<Party | 'new' | null>(null);

  return (
    <div>
      <PageHeader
        title="Procurement & subcontracts"
        description="Requisitions and purchase orders with approval limits, quotes compared side by side, goods received on site or into stores, three-way invoice matching, stores and stock control, subcontract payment certificates and B-BBEE procurement spend."
        eyebrow={<Badge tone="brand">Module 5</Badge>}
      />
      <Tabs<Tab | ''>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: '', label: 'Overview', icon: LayoutDashboard },
          { id: 'orders', label: 'Purchase orders', icon: ShoppingCart },
          ...(role !== 'viewer' ? [{ id: 'stores' as Tab, label: 'Stores', icon: Warehouse }] : []),
          ...(buyer
            ? [
                { id: 'rfqs' as Tab, label: 'Quotes (RFQs)', icon: FileQuestion },
                { id: 'subcontracts' as Tab, label: 'Subcontracts', icon: HardHat },
                { id: 'suppliers' as Tab, label: 'Suppliers', icon: Building2, count: suppliers.data?.length },
                { id: 'bbbee' as Tab, label: 'B-BBEE spend', icon: Award },
              ]
            : []),
          ...(role === 'owner' || role === 'admin' ? [{ id: 'settings' as Tab, label: 'Approval limits', icon: Settings }] : []),
        ]}
      />
      {suppliers.error && <Alert>{suppliers.error}</Alert>}
      {tab === '' && <ProcurementOverview buyer={buyer} />}
      {tab === 'orders' && <Orders me={me} suppliers={suppliers.data ?? []} projects={projects.data ?? []} accounts={accounts.data ?? []} />}
      {tab === 'stores' && <Stores me={me} projects={projects.data ?? []} />}
      {tab === 'rfqs' &&<Rfqs suppliers={suppliers.data ?? []} projects={projects.data ?? []} accounts={accounts.data ?? []} />}
      {tab === 'subcontracts' && <Subcontracts me={me} suppliers={suppliers.data ?? []} projects={projects.data ?? []} />}
      {tab === 'suppliers' && (
        <>
          <PartyTable title="Suppliers" parties={suppliers.data} onAdd={() => setParty('new')} onEdit={setParty} />
          <SupplierCompliance suppliers={suppliers.data ?? []} />
        </>
      )}
      {tab === 'bbbee' && <Bbbee />}
      {tab === 'settings' && <ApprovalSettings />}
      <PartyDialog kind="supplier" via="procurement" party={party === 'new' ? null : party} open={party !== null} onClose={() => setParty(null)} onSaved={() => void suppliers.reload()} />
    </div>
  );
}

const when = <T,>(allowed: boolean, load: () => Promise<T>): Promise<T | undefined> => (allowed ? load() : Promise.resolve(undefined));

/** The procurement dashboard: orders, deliveries, stores and, for buyers, spend and B-BBEE. */
function ProcurementOverview({ buyer }: { buyer: boolean }) {
  const yearAgo = `${Number(today().slice(0, 4)) - 1}${today().slice(4)}`;
  const orders = useAsync(() => api.procurement.orders(), []);
  const valuation = useAsync(() => api.inventory.valuation(), []);
  const reorder = useAsync(() => api.inventory.reorder(), []);
  const spend = useAsync(() => when(buyer, () => api.procurement.bbbee(yearAgo, today())), [buyer]);
  const alerts = useAsync(() => api.analytics.alerts(), []);
  const list = orders.data ?? [];
  const awaiting = list.filter((o) => o.status === 'submitted');
  const open = list.filter((o) => o.status === 'approved' && o.delivery !== 'received');
  const late = open.filter((o) => o.requiredBy && o.requiredBy < today());
  const sum = (xs: { subtotal: string }[]) => xs.reduce((s, o) => s + Number(o.subtotal), 0);
  const byStore = new Map<string, number>();
  for (const r of valuation.data?.rows ?? []) byStore.set(`${r.code} · ${r.name}`, (byStore.get(`${r.code} · ${r.name}`) ?? 0) + Number(r.value));
  const sk = <Skeleton className="h-7 w-20" />;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Awaiting approval" icon={Clock} value={orders.data ? String(awaiting.length) : sk} hint={orders.data ? `${zarCompact(sum(awaiting))} excl. VAT` : ''} />
        <Stat label="Open orders" icon={ShoppingCart} value={orders.data ? String(open.length) : sk} hint={orders.data ? `${zarCompact(sum(open))} approved, not fully delivered` : ''} />
        <Stat label="Late deliveries" icon={Truck} value={orders.data ? String(late.length) : sk} hint="past the required-by date" />
        <Stat label="Stock on hand" icon={Warehouse} value={valuation.data ? zarCompact(valuation.data.total) : sk} hint={reorder.data ? `${reorder.data.length} item${reorder.data.length === 1 ? '' : 's'} to reorder` : ''} />
      </div>
      {buyer && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Spend, last 12 months" icon={Wallet} value={spend.data ? zarCompact(spend.data.totalSpend) : sk} hint="approved supplier invoices, excl. VAT" />
          <Stat label="B-BBEE recognised spend" icon={Award} value={spend.data?.recognisedPct ? `${spend.data.recognisedPct}%` : spend.data ? '—' : sk} hint={spend.data ? `${zarCompact(spend.data.recognisedSpend)} recognised` : ''} />
          <Stat label="Active suppliers" icon={Building2} value={spend.data ? String(spend.data.suppliers.length) : sk} hint="with spend in the period" />
          <Stat label="Non-compliant spend" icon={ShieldAlert} value={spend.data ? zarCompact(spend.data.suppliers.filter((s) => !s.recognitionPct).reduce((x, s) => x + Number(s.spend), 0)) : sk} hint="suppliers without a valid certificate" />
        </div>
      )}
      <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
        {buyer && (
          <ChartCard
            title="Spend by supplier"
            subtitle="Last 12 months, excl. VAT"
            table={{ columns: ['Supplier', 'B-BBEE', 'Spend'], rows: (spend.data?.suppliers ?? []).map((s) => [s.supplierName, s.recognitionPct ? `Level ${s.level}` : 'Not recognised', zar(s.spend)]) }}
          >
            {!spend.data ? <Skeleton className="h-40" /> : spend.data.suppliers.length === 0 ? <p className="text-sm text-ink-2">No approved supplier invoices yet.</p> : (
              <BarList
                rows={[...spend.data.suppliers].sort((a, b) => Number(b.spend) - Number(a.spend)).slice(0, 8).map((s) => ({ label: s.supplierName, value: Number(s.spend), note: s.recognitionPct ? `B-BBEE level ${s.level}` : 'not B-BBEE recognised' }))}
                format={(v) => zar(v)}
              />
            )}
          </ChartCard>
        )}
        <ChartCard title="Stock value by store" subtitle="Weighted average cost" table={{ columns: ['Store', 'Value'], rows: [...byStore].map(([k, v]) => [k, zar(v)]) }}>
          {!valuation.data ? <Skeleton className="h-40" /> : byStore.size === 0 ? <p className="text-sm text-ink-2">Nothing in stores yet.</p> : (
            <BarList rows={[...byStore].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }))} format={(v) => zar(v)} />
          )}
        </ChartCard>
        {!buyer && <ReorderCard rows={reorder.data} />}
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr] xl:items-start">
        <ActionCentreCard data={alerts.data} error={alerts.error} modules={['procurement', 'stores']} title="Needs attention" />
        {buyer && <ReorderCard rows={reorder.data} />}
      </div>
    </div>
  );
}

function ReorderCard({ rows }: { rows?: Awaited<ReturnType<typeof api.inventory.reorder>> }) {
  return (
    <Card>
      <CardHeader title="Reorder" subtitle="At or below the reorder level, across all stores" />
      {!rows ? <Skeleton className="mt-3 h-16" /> : rows.length === 0 ? <p className="mt-3 text-sm text-ink-2">Everything is above its reorder level.</p> : (
        <ul className="mt-3 space-y-2 text-sm">
          {rows.map((r) => (
            <li key={r.itemId} className="flex items-center justify-between gap-3">
              <span><span className="font-medium">{r.name}</span> <span className="text-ink-3">· {Number(r.onHand)} of {Number(r.reorderLevel)} {r.unit}</span></span>
              <Badge tone="warning">Order {Number(r.suggestedOrder)}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Suppliers whose B-BBEE certificate has lapsed or lapses within 60 days. */
function SupplierCompliance({ suppliers }: { suppliers: Party[] }) {
  const soon = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const due = suppliers.filter((s) => s.isActive && s.bbbeeLevel && s.bbbeeExpiry && s.bbbeeExpiry <= soon);
  if (due.length === 0) return null;
  return (
    <Card className="mt-6">
      <CardHeader title="B-BBEE certificates to renew" subtitle="Spend with a supplier only counts at their level while the certificate is valid." />
      <ul className="mt-3 space-y-2 text-sm">
        {due.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3">
            <span>{s.name} · Level {s.bbbeeLevel}</span>
            <StatusPill status={s.bbbeeExpiry! < today() ? 'critical' : 'warning'}>{s.bbbeeExpiry! < today() ? 'Expired' : 'Expires'} {date(s.bbbeeExpiry!)}</StatusPill>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Bbbee() {
  const [range, setRange] = useState({ from: `${Number(today().slice(0, 4)) - 1}${today().slice(4)}`, to: today() });
  const report = useAsync(() => api.procurement.bbbee(range.from, range.to), [range.from, range.to]);
  const r = report.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
        <Field label="To"><Input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
      </div>
      {report.error && <Alert>{report.error}</Alert>}
      {!r ? <Skeleton className="h-48" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Stat label="Measured procurement spend" value={zar(r.totalSpend)} hint="approved supplier invoices, excl. VAT" />
            <Stat label="B-BBEE recognised spend" value={zar(r.recognisedSpend)} hint="weighted by each supplier's level" />
            <Stat label="Recognised as % of spend" value={r.recognisedPct ? `${r.recognisedPct}%` : '—'} hint="above 100% means more Level 1–3 spend" />
          </div>
          <div className="grid gap-6 xl:grid-cols-[1fr_1.4fr]">
            <ChartCard title="Spend by B-BBEE level" table={{ columns: ['Level', 'Spend', 'Recognised'], rows: r.byLevel.map((l) => [l.level, zar(l.spend), zar(l.recognised)]) }}>
              <BarList
                rows={[...r.byLevel].sort((a, b) => a.level.localeCompare(b.level)).map((l) => ({ label: l.level, value: Number(l.spend), note: `recognised ${zar(l.recognised)}` }))}
                format={(v) => zar(v)}
                colorFor={(i) => ORDINAL[Math.min(i, ORDINAL.length - 1)]!}
              />
            </ChartCard>
            <Card padded={false}>
              <div className="p-5 pb-4"><CardHeader title="By supplier" subtitle="Recognition: L1 135%, L2 125%, L3 110%, L4 100%, L5 80%, L6 60%, L7 50%, L8 10%, otherwise 0%" /></div>
              <Table>
                <thead><tr><Th>Supplier</Th><Th>Level</Th><Th right>Spend</Th><Th right>Recognised</Th></tr></thead>
                <tbody>
                  {r.suppliers.map((s) => (
                    <Tr key={s.supplierId}>
                      <Td className="font-medium">{s.supplierName}</Td>
                      <Td>{s.recognitionPct ? `Level ${s.level} (${s.recognitionPct}%)` : <span className="text-critical-ink">{s.level ? 'Certificate expired' : 'Non-compliant'}</span>}</Td>
                      <Td right>{zar(s.spend)}</Td>
                      <Td right>{zar(s.recognised)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function ApprovalSettings() {
  const [form, setForm] = useState({ pmApprovalLimit: '', priceTolerancePct: '' });
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  useEffect(() => { void api.procurement.settings().then((s) => setForm({ pmApprovalLimit: s.pmApprovalLimit, priceTolerancePct: s.priceTolerancePct })); }, []);
  const save = async () => {
    setMsg(null);
    try {
      const s = await api.procurement.updateSettings(form);
      setForm({ pmApprovalLimit: s.pmApprovalLimit, priceTolerancePct: s.priceTolerancePct });
      setMsg({ tone: 'good', text: 'Saved.' });
    } catch (err) {
      setMsg({ tone: 'critical', text: (err as Error).message });
    }
  };
  return (
    <Card className="max-w-2xl space-y-4">
      <CardHeader title="Approval limits and matching" subtitle="Finance, administrators and owners can approve any order. Nobody but an owner can approve an order they raised." />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Project managers may approve up to (R, excl. VAT)"><AmountInput value={form.pmApprovalLimit} onChange={(pmApprovalLimit) => setForm({ ...form, pmApprovalLimit })} required /></Field>
        <Field label="Invoice price tolerance (%)" hint="How far above the order price an invoice may be before it is a mismatch"><Input inputMode="decimal" value={form.priceTolerancePct} onChange={(e) => setForm({ ...form, priceTolerancePct: e.target.value })} pattern="\d{1,2}(\.\d{1,2})?" /></Field>
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <div className="flex justify-end"><Button onClick={() => void save()}>Save</Button></div>
    </Card>
  );
}
