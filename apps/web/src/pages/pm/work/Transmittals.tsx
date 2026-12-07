import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { formatZar, type Me } from '../../../api';
import { INCOMING_LABEL, OUTGOING_LABEL, holds, invApi, type Incoming, type Transmittal, type TransmittalLine } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Button, Card, CardHeader, Dialog, EmptyState, Input, Select, Skeleton, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

/** Batches of jobs sent to the client, the register, and what comes back. */
export function Transmittals({ me }: { me: Me }) {
  const [ready, setReady] = useState<Awaited<ReturnType<typeof invApi.readyJobs>>>();
  const [list, setList] = useState<Transmittal[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [recipient, setRecipient] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  const [version, setVersion] = useState(0);
  const can = holds(me, 'invoicing.edit', ['owner', 'admin', 'project_manager']);
  useEffect(() => {
    void invApi.readyJobs().then(setReady, () => setReady([]));
    void invApi.transmittals().then(setList, () => undefined);
  }, [version]);
  const create = async () => {
    try {
      const t = await invApi.createTransmittal({ jobIds: picked, recipient });
      setPicked([]);
      setMsg({ tone: 'good', text: `${t.reference} drafted.` });
      setOpenId(t.id);
      setVersion((v) => v + 1);
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e) });
    }
  };
  return (
    <div className="space-y-6">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Card padded={false}>
        <div className="p-5 pb-3">
          <CardHeader
            title="Ready to transmit"
            subtitle="Jobs whose JCC is done and that have been marked ready, valued at what was frozen then."
            actions={can && picked.length > 0 && (
              <>
                <Input className="w-56" placeholder="Recipient" value={recipient} onChange={(e) => setRecipient(e.target.value)} />
                <Button size="sm" onClick={() => void create()}>Draft transmittal ({picked.length})</Button>
              </>
            )}
          />
        </div>
        {!ready ? <Skeleton className="m-5 h-24" /> : ready.length === 0 ? <EmptyState icon={Send} title="Nothing ready">Mark jobs ready for transmittal from their page once the JCC is created.</EmptyState> : (
          <Table>
            <thead><tr>{can && <Th />}<Th>Job</Th><Th>Work order</Th><Th>Unit</Th><Th>Goes out as</Th><Th className="text-right">Value</Th></tr></thead>
            <tbody>{ready.map((j) => <Tr key={j.id}>{can && <Td><input type="checkbox" aria-label={`Select ${j.ref}`} checked={picked.includes(j.id)} onChange={() => setPicked((p) => (p.includes(j.id) ? p.filter((x) => x !== j.id) : [...p, j.id]))} /></Td>}<Td>{j.ref}</Td><Td mono>{j.workOrder}/{j.operation}</Td><Td>{j.unitNumber ?? '—'}</Td><Td>{j.outgoing ? OUTGOING_LABEL[j.outgoing] : '—'}</Td><Td className="text-right tabular-nums">{j.amount ? formatZar(j.amount) : '—'}</Td></Tr>)}</tbody>
          </Table>
        )}
      </Card>
      <Card padded={false}>
        <div className="p-5 pb-3"><CardHeader title="Transmittals" /></div>
        <Table>
          <thead><tr><Th>Reference</Th><Th>Date</Th><Th>Recipient</Th><Th className="text-right">Jobs</Th><Th className="text-right">Value</Th><Th>Status</Th></tr></thead>
          <tbody>{list.map((t) => <Tr key={t.id} onClick={() => setOpenId(t.id)}><Td mono>{t.reference}</Td><Td>{date(t.transmittalDate)}</Td><Td>{t.recipient || '—'}</Td><Td className="text-right">{typeof t.lines === 'number' ? t.lines : t.lines.length}{t.returned ? <span className="text-xs text-ink-3"> ({t.returned} back)</span> : null}</Td><Td className="text-right tabular-nums">{formatZar(t.total ?? '0')}</Td><Td><Badge tone={t.status === 'returned' ? 'good' : t.status === 'sent' ? 'brand' : 'neutral'}>{t.status}</Badge></Td></Tr>)}</tbody>
        </Table>
      </Card>
      <TransmittalDialog id={openId} can={can} onClose={() => { setOpenId(null); setVersion((v) => v + 1); }} />
    </div>
  );
}

function TransmittalDialog({ id, can, onClose }: { id: string | null; can: boolean; onClose: () => void }) {
  const [t, setT] = useState<Transmittal & { lines: TransmittalLine[] }>();
  const [incoming, setIncoming] = useState<Record<string, Incoming | ''>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setT(undefined);
    setIncoming({});
    setError(null);
    if (id) void invApi.transmittal(id).then(setT, (e) => setError(errorMessage(e)));
  }, [id]);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setT(await invApi.transmittal(id!));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  if (!id) return null;
  const total = (t?.lines ?? []).reduce((s, l) => s + Number(l.amount), 0);
  return (
    <Dialog open onClose={onClose} title={t ? `${t.reference} · ${t.status}` : 'Transmittal'} wide>
      {!t ? <Skeleton className="h-40" /> : (
        <div className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <div className="text-sm text-ink-2">{date(t.transmittalDate)} · to {t.recipient || 'the client'} · {t.lines.length} jobs · {formatZar(total.toFixed(2))} excl. VAT</div>
          <Table>
            <thead><tr><Th>No</Th><Th>Work order</Th><Th>PO</Th><Th>Description</Th><Th>Unit</Th><Th>Goes out as</Th><Th className="text-right">Amount</Th>{t.status !== 'draft' && <Th>Came back as</Th>}{t.status === 'draft' && can && <Th />}</tr></thead>
            <tbody>
              {t.lines.map((l, i) => (
                <Tr key={l.id}>
                  <Td>{i + 1}</Td><Td mono>{l.workOrder}</Td><Td mono>{l.poNumber || '—'}</Td><Td className="max-w-[16rem] truncate">{l.description || l.ref}</Td><Td>{l.unitNumber}</Td><Td>{OUTGOING_LABEL[l.outgoing]}</Td>
                  <Td className="text-right tabular-nums">{formatZar(l.amount)}</Td>
                  {t.status !== 'draft' && (
                    <Td>
                      {l.incoming ? <Badge tone="good">{INCOMING_LABEL[l.incoming]}</Badge> : can && t.status === 'sent' ? (
                        <Select value={incoming[l.jobId] ?? ''} onChange={(e) => setIncoming({ ...incoming, [l.jobId]: e.target.value as Incoming })} className="w-44" aria-label="Came back as"><option value="">Not back yet</option>{(Object.keys(INCOMING_LABEL) as Incoming[]).map((k) => <option key={k} value={k}>{INCOMING_LABEL[k]}</option>)}</Select>
                      ) : '—'}
                    </Td>
                  )}
                  {t.status === 'draft' && can && <Td><button className="text-xs text-ink-3 hover:text-critical-ink" onClick={() => void run(() => invApi.removeLine(t.id, l.jobId))}>remove</button></Td>}
                </Tr>
              ))}
            </tbody>
          </Table>
          <div className="flex gap-2">
            {can && t.status === 'draft' && <Button icon={Send} onClick={() => void run(() => invApi.finalise(t.id))}>Send (finalise)</Button>}
            {can && t.status === 'sent' && Object.values(incoming).some(Boolean) && <Button onClick={() => void run(() => invApi.returns(t.id, Object.entries(incoming).filter(([, v]) => v).map(([jobId, v]) => ({ jobId, incoming: v as Incoming }))))}>Record returns</Button>}
            <Button variant="ghost" onClick={() => window.print()}>Print register</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
