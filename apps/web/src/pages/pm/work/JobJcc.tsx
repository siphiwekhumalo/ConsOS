import { useEffect, useState } from 'react';
import { FileUp, Stamp } from 'lucide-react';
import { formatZar, type Me } from '../../../api';
import { holds, invApi, type Jcc, type JobDetail } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Button, Card, CardHeader, Input, Skeleton, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

/** The job completion certificate: the client's lines, what we claim against each (capped to the order), and issuing it. */
export function JobJcc({ me, job, onChanged }: { me: Me; job: JobDetail; onChanged: () => void }) {
  const [jccs, setJccs] = useState<Jcc[]>();
  const [edits, setEdits] = useState<Record<string, { deliveredQty: string; deliveredValue: string }>>({});
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'warning'; text: string; list?: string[] } | null>(null);
  const can = holds(me, 'invoicing.edit', ['owner', 'admin', 'project_manager']);
  const load = () => void invApi.jccs(job.id).then(setJccs, (e) => setMsg({ tone: 'critical', text: errorMessage(e) }));
  useEffect(load, [job.id, job.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      setMsg(ok ? { tone: 'good', text: ok } : null);
      setEdits({});
      load();
      onChanged();
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e), list: (e as { errors?: string[] }).errors });
    }
  };
  const upload = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = '';
    if (f) await run(async () => invApi.newJcc(job.id, { csv: await f.text() }), 'Certificate read: check the delivered figures, then issue it.');
  };
  if (!jccs) return <Skeleton className="h-40" />;
  const current = jccs[0];
  const invoiced = ['invoice_approved', 'jcc_created'].includes(job.status);
  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}{msg.list && <ul className="mt-1 list-disc pl-5 text-xs">{msg.list.slice(0, 10).map((x) => <li key={x}>{x}</li>)}</ul>}</Alert>}
      {can && (
        <div className="flex flex-wrap items-center gap-2">
          <label className={`inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] font-medium ${invoiced ? 'cursor-pointer text-ink-2 hover:bg-surface-3' : 'cursor-not-allowed text-ink-3'}`} title="CSV with the certificate's lines: item, service number, description, order qty, unit cost, line value">
            <FileUp className="size-4" /> {current ? 'New version from the client’s certificate' : 'Start from the client’s certificate'}
            <input type="file" accept=".csv,text/csv" className="hidden" disabled={!invoiced} onChange={(e) => void upload(e.currentTarget)} />
          </label>
          {!invoiced && <span className="text-xs text-ink-3">The JCC is filled once the invoice is approved.</span>}
        </div>
      )}
      {!current ? <Card><p className="text-sm text-ink-3">No JCC yet.</p></Card> : (
        <Card padded={false}>
          <div className="p-5 pb-3">
            <CardHeader
              title={`JCC version ${current.version}`}
              subtitle={`Claimed ${formatZar(current.claimedTotal)}${Number(current.strandedValue) > 0 ? ` · ${formatZar(current.strandedValue)} invoiced work the certificate does not cover (a scope change may be needed)` : ''}${current.signedAt ? ` · signed by ${current.signedByName} on ${date(current.signedAt.slice(0, 10))}` : ''}`}
              actions={
                <>
                  <Badge tone={current.status === 'accepted' ? 'good' : current.status === 'rejected' ? 'critical' : current.status === 'issued' ? 'brand' : 'neutral'}>{current.status}</Badge>
                  {can && current.status === 'draft' && Object.keys(edits).length > 0 && <Button size="sm" variant="secondary" onClick={() => void run(() => invApi.editJcc(current.id, { lines: Object.entries(edits).map(([item, e]) => ({ item, ...e })) }), 'Saved')}>Save figures</Button>}
                  {can && current.status === 'draft' && <Button size="sm" icon={Stamp} onClick={() => window.confirm('Sign and issue this JCC? It cannot change afterwards (a correction is a new version).') && void run(() => invApi.issueJcc(current.id), 'Issued and signed')}>Sign and issue</Button>}
                  {can && current.status === 'issued' && (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => void run(() => invApi.decideJcc(current.id, true), 'Accepted by the client')}>Client accepted</Button>
                      <Button size="sm" variant="ghost" onClick={() => { const note = window.prompt('Why did the client reject it?'); if (note) void run(() => invApi.decideJcc(current.id, false, note), 'Rejected: the job is back at invoice approved for a new version'); }}>Client rejected</Button>
                    </>
                  )}
                </>
              }
            />
          </div>
          <Table>
            <thead><tr><Th>Item</Th><Th>Code</Th><Th>Description</Th><Th className="text-right">Order qty</Th><Th className="text-right">Unit cost</Th><Th className="text-right">Line value</Th><Th className="text-right">Delivered qty</Th><Th className="text-right">Delivered value</Th></tr></thead>
            <tbody>
              {current.lines.map((l) => {
                const e = edits[l.item] ?? { deliveredQty: l.deliveredQty, deliveredValue: l.deliveredValue };
                const editable = can && current.status === 'draft';
                return (
                  <Tr key={l.item}>
                    <Td>{l.item}</Td>
                    <Td mono>{l.code}</Td>
                    <Td>{l.description}{l.source === 'none' && <span className="ml-1 text-xs text-ink-3">(nothing priced)</span>}</Td>
                    <Td className="text-right tabular-nums">{Number(l.orderQty)}</Td>
                    <Td className="text-right tabular-nums">{Number(l.unitCost).toFixed(2)}</Td>
                    <Td className="text-right tabular-nums">{formatZar(l.lineValue)}</Td>
                    <Td className="text-right">{editable ? <Input className="w-24 text-right" value={e.deliveredQty} onChange={(ev) => setEdits({ ...edits, [l.item]: { ...e, deliveredQty: ev.target.value } })} /> : Number(l.deliveredQty)}{l.qtyCapped && <Badge tone="warning" className="ml-1">capped</Badge>}</Td>
                    <Td className="text-right">{editable ? <Input className="w-28 text-right" value={e.deliveredValue} onChange={(ev) => setEdits({ ...edits, [l.item]: { ...e, deliveredValue: ev.target.value } })} /> : formatZar(l.deliveredValue)}{l.valueCapped && <Badge tone="warning" className="ml-1">capped</Badge>}</Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
          {current.unclaimable.length > 0 && (
            <div className="border-t border-line p-5 text-sm">
              <div className="font-medium">Invoiced but not on the certificate</div>
              <ul className="mt-1 text-xs text-ink-2">{current.unclaimable.map((u) => <li key={u.code}>{u.code} · {u.description} · {formatZar(u.total)}</li>)}</ul>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
