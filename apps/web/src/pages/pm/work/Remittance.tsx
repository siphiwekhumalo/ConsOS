import { useEffect, useState } from 'react';
import { FileUp } from 'lucide-react';
import { formatZar, type Me } from '../../../api';
import { holds, invApi } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Card, CardHeader, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

/** The client's payment advice: each paid PO's total becomes the remitted value (excl. VAT) and its job is marked paid. */
export function Remittance({ me }: { me: Me }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof invApi.remittances>>>([]);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'warning'; text: string; list?: string[] } | null>(null);
  const [version, setVersion] = useState(0);
  const can = holds(me, 'invoicing.remittance', ['owner', 'admin', 'finance']);
  useEffect(() => {
    void invApi.remittances().then(setRows, () => undefined);
  }, [version]);
  const upload = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    const csv = await f.text();
    try {
      const check = await invApi.importRemittance(csv, true);
      if (!window.confirm(`${check.lines} lines: ${check.new} new (${check.matched} match a PO), ${check.duplicate} already loaded.\n\nLoad them? Paid POs take the remitted value and their jobs are marked paid.`)) return;
      const r = await invApi.importRemittance(csv, false);
      setMsg({ tone: 'good', text: `Loaded ${r.new} lines${r.paidJobs?.length ? `; paid: ${r.paidJobs.join(', ')}` : ''}.`, list: r.errors });
      setVersion((v) => v + 1);
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e), list: (e as { errors?: string[] }).errors });
    }
  };
  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}{msg.list && msg.list.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{msg.list.slice(0, 10).map((x) => <li key={x}>{x}</li>)}</ul>}</Alert>}
      <Card padded={false}>
        <div className="p-5 pb-3">
          <CardHeader
            title="Remittances"
            subtitle="CSV columns: document, clearing document, PO number, reference, amount (incl. VAT), payment date. Letter suffixes on PO numbers are ignored."
            actions={can && <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-brand px-3 text-[13px] font-medium text-white hover:opacity-90"><FileUp className="size-4" /> Load remittance<input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void upload(e.currentTarget)} /></label>}
          />
        </div>
        <Table>
          <thead><tr><Th>Document</Th><Th>Clearing</Th><Th>PO</Th><Th className="text-right">Amount incl. VAT</Th><Th>Paid</Th><Th>Status</Th></tr></thead>
          <tbody>{rows.map((r) => <Tr key={r.id}><Td mono>{r.document}</Td><Td mono>{r.clearingDocument}</Td><Td mono>{r.poNumber || '—'}</Td><Td className="text-right tabular-nums">{formatZar(r.amountInclVat)}</Td><Td>{r.paymentDate ? date(r.paymentDate) : '—'}</Td><Td><Badge tone={r.status === 'applied' ? 'good' : 'warning'}>{r.status}</Badge></Td></Tr>)}</tbody>
        </Table>
      </Card>
    </div>
  );
}
