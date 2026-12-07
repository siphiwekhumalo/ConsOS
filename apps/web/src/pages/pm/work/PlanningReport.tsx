import { useEffect, useState } from 'react';
import { planApi, workApi, type WorkSite } from '../../../api-work';
import { date } from '../../../lib/format';
import { Card, CardHeader, Input, Select, Skeleton, Table, Td, Th, Tr } from '../../../components/ui';

/** The weeks ahead: hours and people per discipline, and the material each week's work needs. */
export function PlanningReport() {
  const [from, setFrom] = useState(new Date().toISOString().slice(0, 10));
  const [weeks, setWeeks] = useState(6);
  const [sites, setSites] = useState<WorkSite[]>([]);
  const [siteId, setSiteId] = useState('');
  const [data, setData] = useState<Awaited<ReturnType<typeof planApi.report>>>();
  useEffect(() => {
    void workApi.sites().then(setSites, () => undefined);
  }, []);
  useEffect(() => {
    setData(undefined);
    void planApi.report(from, weeks, siteId || undefined).then(setData, () => undefined);
  }, [from, weeks, siteId]);
  const n = (v: number | undefined) => (v ? v.toLocaleString('en-ZA', { maximumFractionDigits: 1 }) : '—');
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" aria-label="From" />
        <Select value={String(weeks)} onChange={(e) => setWeeks(Number(e.target.value))} className="w-32" aria-label="Weeks">{[4, 6, 8, 12].map((w) => <option key={w} value={w}>{w} weeks</option>)}</Select>
        <Select value={siteId} onChange={(e) => setSiteId(e.target.value)} className="w-44" aria-label="Site"><option value="">All my sites</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      </div>
      {!data ? <Skeleton className="h-64" /> : (
        <>
          <Card padded={false}>
            <div className="p-5 pb-3"><CardHeader title="Hours and people per week" subtitle="Planned work by its start week; people = hours ÷ a person-week (settings)." /></div>
            <Table>
              <thead><tr><Th>Discipline</Th>{data.weeks.map((w) => <Th key={w} className="text-right">{date(w)}</Th>)}</tr></thead>
              <tbody>
                {data.hours.map((h) => (
                  <Tr key={h.discipline}>
                    <Td className="capitalize">{h.discipline}</Td>
                    {data.weeks.map((w) => <Td key={w} className="text-right tabular-nums">{n(h.weeks[w])} h<div className="text-xs text-ink-3">{n(h.people[w])} people</div></Td>)}
                  </Tr>
                ))}
                {!data.hours.length && <Tr><Td className="text-ink-3">Nothing planned in these weeks.</Td></Tr>}
              </tbody>
            </Table>
          </Card>
          <Card padded={false}>
            <div className="p-5 pb-3"><CardHeader title="Material demand" subtitle="Each placed in the week of the phase that uses it." /></div>
            <Table>
              <thead><tr><Th>Material</Th>{data.weeks.map((w) => <Th key={w} className="text-right">{date(w)}</Th>)}</tr></thead>
              <tbody>{data.materials.map((m) => <Tr key={m.label}><Td>{m.label}</Td>{data.weeks.map((w) => <Td key={w} className="text-right tabular-nums">{m.weeks[w] ? `${n(m.weeks[w])} ${m.unit}` : '—'}</Td>)}</Tr>)}</tbody>
            </Table>
          </Card>
        </>
      )}
    </div>
  );
}
