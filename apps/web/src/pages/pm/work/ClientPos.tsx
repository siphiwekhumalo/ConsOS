import { useEffect, useState } from 'react';
import { FileText, Plus, Search, Wand2 } from 'lucide-react';
import { formatZar, type Me } from '../../../api';
import { holds, jobsApi, type ClientPo, type JobRow } from '../../../api-work';
import { date } from '../../../lib/format';
import { FormDialog } from '../../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, Table, Td, Textarea, Th, Tr, errorMessage } from '../../../components/ui';

const WHY: Record<string, string> = { pr: 'by PR number', location: 'by work order, unit and location', work_order: 'by work order', manual: 'by hand', no_job: 'no job with that work order', ambiguous_pr: 'more than one job has that PR', ambiguous_location: 'more than one job matches', ambiguous_work_order: 'more than one job has that work order', missing_work_order: 'no work order on the PO', missing_operation: 'no operation on the PO' };

/** The client's purchase orders: capture, automatic matching to jobs, and the unmatched queue. */
export function ClientPos({ me }: { me: Me }) {
  const [rows, setRows] = useState<ClientPo[]>();
  const [q, setQ] = useState('');
  const [unmatched, setUnmatched] = useState(false);
  const [editing, setEditing] = useState<ClientPo | 'new' | null>(null);
  const [linking, setLinking] = useState<ClientPo | null>(null);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'info'; text: string } | null>(null);
  const [version, setVersion] = useState(0);
  const can = holds(me, 'pos.edit', ['owner', 'admin', 'project_manager', 'finance']);
  useEffect(() => {
    const t = setTimeout(() => void jobsApi.pos({ unmatched, q: q || undefined }).then(setRows, (e) => setMsg({ tone: 'critical', text: errorMessage(e) })), 250);
    return () => clearTimeout(t);
  }, [q, unmatched, version]);
  return (
    <Card padded={false}>
      <div className="p-5 pb-4">
        <CardHeader
          title="Client purchase orders"
          subtitle="A PO links to its job by PR number, or by work order and operation. A cancelled PO, or one set to zero, needs both approvers to sign."
          actions={
            <>
              <div className="relative"><Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-ink-3" /><Input className="w-56 pl-8" placeholder="PO, work order, PR" value={q} onChange={(e) => setQ(e.target.value)} /></div>
              <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={unmatched} onChange={(e) => setUnmatched(e.target.checked)} /> Unmatched only</label>
              {can && <Button size="sm" variant="secondary" icon={Wand2} onClick={async () => { const r = await jobsApi.automatch(); setMsg({ tone: 'info', text: `Matched ${r.matched}; ${r.unmatched} still unmatched${Object.keys(r.reasons).length ? ` (${Object.entries(r.reasons).map(([k, v]) => `${v} ${WHY[k] ?? k}`).join(', ')})` : ''}.` }); setVersion((v) => v + 1); }}>Match all</Button>}
              {can && <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>PO</Button>}
            </>
          }
        />
        {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      </div>
      {!rows ? <Skeleton className="m-5 h-40" /> : rows.length === 0 ? <EmptyState icon={FileText} title="No purchase orders">Capture the client’s POs here; they match to jobs automatically.</EmptyState> : (
        <Table>
          <thead><tr><Th>PO</Th><Th>Work order</Th><Th>Unit</Th><Th>Type</Th><Th className="text-right">Value</Th><Th>Planned</Th><Th>Job</Th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <Tr key={p.id} onClick={can ? () => setEditing(p) : undefined}>
                <Td mono>{p.poNumber}{p.prNumber && <div className="text-xs text-ink-3">PR {p.prNumber}</div>}</Td>
                <Td mono>{p.workOrder}{p.operation ? `/${p.operation}` : ''}</Td>
                <Td className="text-ink-2">{p.unitNumber ? `${p.unitNumber} · ${p.siteName}` : '—'}</Td>
                <Td><Badge tone={p.poType === 'cancelled' ? 'critical' : p.poType === 'changed' ? 'warning' : 'neutral'}>{p.poType} v{p.poVersion}</Badge></Td>
                <Td className="text-right tabular-nums">{formatZar(p.total)}</Td>
                <Td className="text-ink-2">{p.plannedStart ? `${date(p.plannedStart)}${p.plannedEnd ? ` – ${date(p.plannedEnd)}` : ''}` : '—'}</Td>
                <Td>{p.job ? <span>{p.job.ref}</span> : can ? <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setLinking(p); }}>Link to a job</Button> : <span className="text-warning-ink">Unmatched</span>}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      <PoDialog po={editing} onClose={() => setEditing(null)} onSaved={(p) => { setMsg(p.matchedBy ? { tone: p.jobId ? 'good' : 'info', text: p.jobId ? `PO ${p.poNumber} linked ${WHY[p.matchedBy] ?? ''}.` : `PO ${p.poNumber} not matched: ${WHY[p.matchedBy] ?? p.matchedBy}.` } : null); setVersion((v) => v + 1); }} />
      <LinkDialog po={linking} onClose={() => setLinking(null)} onSaved={() => setVersion((v) => v + 1)} />
    </Card>
  );
}

function PoDialog({ po, onClose, onSaved }: { po: ClientPo | 'new' | null; onClose: () => void; onSaved: (p: ClientPo) => void }) {
  const existing = po && po !== 'new' ? po : null;
  const blank = { poNumber: '', prNumber: '', workOrder: '', operation: '', functionalLocation: '', scopeOfWork: '', total: '', poType: 'new', poVersion: '1', plannedStart: '', plannedEnd: '' };
  const [f, setF] = useState(blank);
  useEffect(() => {
    if (po) setF(existing ? { poNumber: existing.poNumber, prNumber: existing.prNumber, workOrder: existing.workOrder, operation: existing.operation, functionalLocation: existing.functionalLocation, scopeOfWork: existing.scopeOfWork, total: existing.total, poType: existing.poType, poVersion: String(existing.poVersion), plannedStart: existing.plannedStart ?? '', plannedEnd: existing.plannedEnd ?? '' } : blank);
  }, [po]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog
      open={po !== null}
      onClose={onClose}
      title={existing ? `PO ${existing.poNumber}` : 'Capture a PO'}
      submitLabel="Save"
      wide
      onSubmit={async () => {
        const body = { poNumber: f.poNumber, prNumber: f.prNumber, workOrder: f.workOrder, operation: f.operation, functionalLocation: f.functionalLocation, scopeOfWork: f.scopeOfWork, total: f.total || '0', poType: f.poType as ClientPo['poType'], poVersion: Number(f.poVersion || 1), plannedStart: f.plannedStart || null, plannedEnd: f.plannedEnd || null };
        onSaved(existing ? await jobsApi.updatePo(existing.id, body) : await jobsApi.addPo(body));
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="PO number"><Input value={f.poNumber} onChange={(e) => setF({ ...f, poNumber: e.target.value })} required maxLength={30} /></Field>
        <Field label="PR number"><Input value={f.prNumber} onChange={(e) => setF({ ...f, prNumber: e.target.value })} maxLength={30} /></Field>
        <Field label="Work order"><Input value={f.workOrder} onChange={(e) => setF({ ...f, workOrder: e.target.value })} maxLength={30} /></Field>
        <Field label="Operation"><Input value={f.operation} onChange={(e) => setF({ ...f, operation: e.target.value })} maxLength={30} /></Field>
        <Field label="Value excl. VAT (R)"><Input inputMode="decimal" value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></Field>
        <Field label="Type"><Select value={f.poType} onChange={(e) => setF({ ...f, poType: e.target.value })}><option value="new">New</option><option value="changed">Changed</option><option value="cancelled">Cancelled</option></Select></Field>
        <Field label="Version"><Input inputMode="numeric" value={f.poVersion} onChange={(e) => setF({ ...f, poVersion: e.target.value })} /></Field>
        <Field label="Functional location"><Input value={f.functionalLocation} onChange={(e) => setF({ ...f, functionalLocation: e.target.value })} maxLength={120} /></Field>
        <Field label="Planned start"><Input type="date" value={f.plannedStart} onChange={(e) => setF({ ...f, plannedStart: e.target.value })} /></Field>
        <Field label="Planned end"><Input type="date" value={f.plannedEnd} min={f.plannedStart || undefined} onChange={(e) => setF({ ...f, plannedEnd: e.target.value })} /></Field>
        <Field label="Scope of work" className="sm:col-span-4"><Textarea rows={2} value={f.scopeOfWork} onChange={(e) => setF({ ...f, scopeOfWork: e.target.value })} maxLength={4000} /></Field>
      </div>
    </FormDialog>
  );
}

function LinkDialog({ po, onClose, onSaved }: { po: ClientPo | null; onClose: () => void; onSaved: () => void }) {
  const [q, setQ] = useState('');
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [jobId, setJobId] = useState('');
  useEffect(() => {
    if (!po) return;
    setQ(po.workOrder);
  }, [po]);
  useEffect(() => {
    if (!po) return;
    const t = setTimeout(() => void jobsApi.list({ q: q || undefined }).then(setJobs, () => setJobs([])), 250);
    return () => clearTimeout(t);
  }, [q, po]);
  return (
    <FormDialog open={po !== null} onClose={onClose} title={po ? `Link PO ${po.poNumber}` : ''} submitLabel="Link" onSubmit={async () => { if (!jobId) throw new Error('Choose a job'); await jobsApi.linkPo(po!.id, jobId); onSaved(); onClose(); }}>
      <div className="space-y-4">
        <Field label="Find a job"><Input value={q} onChange={(e) => setQ(e.target.value)} /></Field>
        <Field label="Job"><Select value={jobId} onChange={(e) => setJobId(e.target.value)} required><option value="" disabled>Choose</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.ref} · {j.workOrder}/{j.operation} · {j.statusLabel}</option>)}</Select></Field>
      </div>
    </FormDialog>
  );
}
