import { useEffect, useState } from 'react';
import { formatZar } from '../../../api';
import { invApi } from '../../../api-work';
import { Card, CardHeader, Input, Skeleton, Table, Tabs, Td, Th, Tr } from '../../../components/ui';

type Tab = 'value' | 'kpi' | 'scope';
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));
const n1 = (v: number) => v.toLocaleString('en-ZA', { maximumFractionDigits: 1 });

/** Value by status between two dates, admin throughput, and total scope per job. */
export function WorkReports() {
  const [tab, setTab] = useState<Tab>('value');
  return (
    <div className="space-y-4">
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'value', label: 'Earned value by status' }, { id: 'kpi', label: 'Admin throughput' }, { id: 'scope', label: 'Total scope' }]} />
      {tab === 'value' && <ValueReport />}
      {tab === 'kpi' && <KpiReport />}
      {tab === 'scope' && <ScopeReport />}
    </div>
  );
}

function ValueReport() {
  const [start, setStart] = useState(daysAgo(7));
  const [end, setEnd] = useState(iso(new Date()));
  const [data, setData] = useState<Awaited<ReturnType<typeof invApi.earnedValue>>>();
  useEffect(() => {
    setData(undefined);
    void invApi.earnedValue(start, end).then(setData, () => undefined);
  }, [start, end]);
  return (
    <Card padded={false}>
      <div className="p-5 pb-3"><CardHeader title="Where the work and its value sit" subtitle="Each job's value is its PO total, else its latest price; its status at a date is its last change on or before it." actions={<><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-40" aria-label="From" /><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-40" aria-label="To" /></>} /></div>
      {!data ? <Skeleton className="m-5 h-32" /> : (
        <Table>
          <thead><tr><Th>Status</Th><Th className="text-right">Jobs at start</Th><Th className="text-right">Value at start</Th><Th className="text-right">Jobs at end</Th><Th className="text-right">Value at end</Th><Th className="text-right">Change</Th></tr></thead>
          <tbody>
            {data.rows.map((r) => <Tr key={r.status}><Td>{r.label}<span className="ml-1 text-xs text-ink-3">{r.phase}</span></Td><Td className="text-right">{r.startCount}</Td><Td className="text-right tabular-nums">{formatZar(String(r.startValue))}</Td><Td className="text-right">{r.endCount}</Td><Td className="text-right tabular-nums">{formatZar(String(r.endValue))}</Td><Td className={`text-right tabular-nums ${r.valueChange > 0 ? 'text-good-ink' : r.valueChange < 0 ? 'text-critical-ink' : ''}`}>{formatZar(String(r.valueChange))}</Td></Tr>)}
            {!data.rows.length && <Tr><Td className="text-ink-3">No jobs in this period.</Td></Tr>}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function KpiReport() {
  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(iso(new Date()));
  const [data, setData] = useState<Awaited<ReturnType<typeof invApi.adminKpi>>>();
  useEffect(() => {
    void invApi.adminKpi(from, to).then(setData, () => undefined);
  }, [from, to]);
  const people = [...new Set((data?.throughput ?? []).map((t) => t.actor ?? 'System'))];
  const actions = [...new Set((data?.throughput ?? []).map((t) => t.action))];
  return (
    <div className="space-y-4">
      <Card padded={false}>
        <div className="p-5 pb-3"><CardHeader title="Throughput" subtitle="Key steps each person took in the period." actions={<><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" aria-label="From" /><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" aria-label="To" /></>} /></div>
        {!data ? <Skeleton className="m-5 h-24" /> : (
          <Table>
            <thead><tr><Th>Person</Th>{actions.map((a) => <Th key={a} className="text-right">{a.replace(/_/g, ' ')}</Th>)}</tr></thead>
            <tbody>{people.map((p) => <Tr key={p}><Td>{p}</Td>{actions.map((a) => <Td key={a} className="text-right">{data.throughput.find((t) => (t.actor ?? 'System') === p && t.action === a)?.n ?? '—'}</Td>)}</Tr>)}</tbody>
          </Table>
        )}
      </Card>
      {data && (
        <Card padded={false}>
          <div className="p-5 pb-3"><CardHeader title="Open work by status" subtitle="How long jobs have sat where they are." /></div>
          <Table>
            <thead><tr><Th>Status</Th><Th className="text-right">Jobs</Th><Th className="text-right">Average days</Th><Th>Oldest since</Th></tr></thead>
            <tbody>{data.open.map((o) => <Tr key={o.status}><Td>{o.label}</Td><Td className="text-right">{o.n}</Td><Td className="text-right">{o.avg_days}</Td><Td>{o.oldest}</Td></Tr>)}</tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}

function ScopeReport() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof invApi.totalScope>>>();
  useEffect(() => {
    void invApi.totalScope().then(setRows, () => setRows([]));
  }, []);
  return (
    <Card padded={false}>
      <div className="p-5 pb-3"><CardHeader title="Total scope" subtitle="Squares (scaffold platforms, insulation, coatings), cubes (scaffold, insulation), tonnage and manhours by phase." /></div>
      {!rows ? <Skeleton className="m-5 h-32" /> : (
        <Table>
          <thead><tr><Th>Job</Th><Th>Work order</Th><Th>PO</Th><Th>Scope</Th><Th className="text-right">Squares</Th><Th className="text-right">Cubes</Th><Th className="text-right">Tons</Th><Th className="text-right">Erect</Th><Th className="text-right">Dismantle</Th><Th className="text-right">Blast</Th><Th className="text-right">Paint</Th><Th className="text-right">Remove</Th><Th className="text-right">Replace</Th></tr></thead>
          <tbody>{rows.map((r) => <Tr key={r.id}><Td>{r.ref}</Td><Td mono>{r.workOrder}</Td><Td>{r.po ?? '—'}</Td><Td className="capitalize">{r.scopeType ?? '—'}</Td>{[r.squares, r.cubes, r.tons, r.erectMh, r.dismantleMh, r.blastMh, r.paintMh, r.removeMh, r.replaceMh].map((v, i) => <Td key={i} className="text-right tabular-nums">{v ? n1(v) : '—'}</Td>)}</Tr>)}</tbody>
        </Table>
      )}
    </Card>
  );
}
