import { useEffect, useState } from 'react';
import { CheckCircle2, MessageSquareQuote, Plus } from 'lucide-react';
import { api, type FieldQuery, type Me, type Project } from '../../api';
import { date } from '../../lib/format';
import { FormDialog, useAction } from '../../components/forms';
import { RaiseVariationDialog, VariationLink, canRaiseVariations, type VariationSource } from '../../components/RaiseVariation';
import { Alert, Badge, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, Select, Skeleton, StatusPill, Table, Td, Textarea, Th, Tr, errorMessage } from '../../components/ui';

const WORKERS = ['owner', 'admin', 'project_manager', 'site_foreman'];
const MANAGERS = ['owner', 'admin', 'project_manager'];
const today = () => new Date().toISOString().slice(0, 10);

/** RFIs to the engineer or client, and site instructions from them, per project. */
export function Queries({ me, projects }: { me: Me; projects: Project[] }) {
  const [list, setList] = useState<FieldQuery[]>();
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<'' | 'rfi' | 'si'>('');
  const [status, setStatus] = useState('live');
  const [raising, setRaising] = useState<'rfi' | 'si' | null>(null);
  const [open, setOpen] = useState<FieldQuery | null>(null);
  const [toVariation, setToVariation] = useState<VariationSource | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const raiser = canRaiseVariations(me);
  const raise = (q: FieldQuery) => setToVariation({ kind: q.kind, id: q.id, ref: q.ref, subject: q.subject, projectId: q.projectId });
  const load = () => api.field.queries().then(setList, (e) => setError(errorMessage(e)));
  useEffect(() => { void load(); }, []);
  const canWork = WORKERS.includes(me.user.role);
  const shown = (list ?? []).filter((q) => (!kind || q.kind === kind) && (status === 'all' || (status === 'live' ? q.status !== 'closed' : q.status === status)));
  const openRfis = (list ?? []).filter((q) => q.kind === 'rfi' && q.status === 'open');

  return (
    <div className="space-y-4">
      {notice && <Alert tone="good">{notice}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="w-60" aria-label="Type">
          <option value="">RFIs and instructions</option><option value="rfi">RFIs only</option><option value="si">Site instructions only</option>
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-56" aria-label="Status">
          <option value="live">Open and answered</option><option value="open">Open</option><option value="answered">Answered</option><option value="closed">Closed</option><option value="all">All</option>
        </Select>
        {list && <span className="text-[13px] text-ink-2">{openRfis.length} RFIs awaiting a response · {openRfis.filter((q) => q.overdue).length} overdue</span>}
        {canWork && (
          <span className="ml-auto flex gap-2">
            <Button variant="secondary" icon={Plus} disabled={!projects.length} onClick={() => setRaising('si')}>Record site instruction</Button>
            <Button icon={Plus} disabled={!projects.length} onClick={() => setRaising('rfi')}>Raise RFI</Button>
          </span>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        <div className="p-5 pb-4"><CardHeader title="Requests for information and site instructions" subtitle="An RFI asks the engineer or client a question; a site instruction is their direction to us. Either may change cost or time, which is the start of a variation." /></div>
        {!list ? <Skeleton className="m-5 h-40" /> : shown.length === 0 ? <EmptyState icon={MessageSquareQuote} title="Nothing here">Raise an RFI when the drawings or specification leave a question open.</EmptyState> : (
          <Table>
            <thead><tr><Th>Ref</Th><Th>Subject</Th><Th>Project</Th><Th>Party</Th><Th>Raised</Th><Th>Required by</Th><Th>Status</Th><Th>Impact</Th><Th>Variation</Th></tr></thead>
            <tbody>
              {shown.map((q) => (
                <Tr key={q.id} onClick={() => setOpen(q)}>
                  <Td mono>{q.ref}</Td>
                  <Td className="font-medium">{q.subject}</Td>
                  <Td className="text-ink-2">{q.projectCode}</Td>
                  <Td className="text-ink-2">{q.party}</Td>
                  <Td className="whitespace-nowrap text-ink-2">{date(q.raisedOn)}</Td>
                  <Td className={q.overdue ? 'whitespace-nowrap font-medium text-critical-ink' : 'whitespace-nowrap text-ink-2'}>{q.requiredBy ? date(q.requiredBy) : '—'}</Td>
                  <Td>{q.status === 'open' ? (q.overdue ? <StatusPill status="critical">Overdue</StatusPill> : <Badge tone="brand" dot>Open · {q.daysOpen} d</Badge>) : q.status === 'answered' ? <Badge tone="warning" dot>Answered</Badge> : <StatusPill status="good">Closed</StatusPill>}</Td>
                  <Td className="text-xs text-ink-2">{[q.costImpact && 'Cost', q.timeImpactDays > 0 && `${q.timeImpactDays} days`].filter(Boolean).join(' · ') || '—'}</Td>
                  <Td><span onClick={(e) => e.stopPropagation()}><VariationLink variation={q.variation} canRaise={raiser && (q.costImpact || q.timeImpactDays > 0)} onRaise={() => raise(q)} /></span></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <RaiseDialog kind={raising} projects={projects} onClose={() => setRaising(null)} onDone={() => { setRaising(null); void load(); }} />
      <QueryDialog query={open} me={me} onClose={() => setOpen(null)} onChanged={(q) => { setOpen(q); void load(); }} onRaise={raiser ? (q) => { setOpen(null); raise(q); } : undefined} />
      <RaiseVariationDialog source={toVariation} onClose={() => setToVariation(null)} onDone={(ref) => { setNotice(`${toVariation?.ref} raised as variation ${ref}. Price and submit it under the project’s controls.`); setToVariation(null); void load(); }} />
    </div>
  );
}

function RaiseDialog({ kind, projects, onClose, onDone }: { kind: 'rfi' | 'si' | null; projects: Project[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ projectId: '', subject: '', detail: '', party: '', raisedOn: today(), requiredBy: '' });
  useEffect(() => { if (kind) setF({ projectId: projects[0]?.id ?? '', subject: '', detail: '', party: '', raisedOn: today(), requiredBy: '' }); }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog
      open={kind !== null}
      onClose={onClose}
      title={kind === 'rfi' ? 'Raise a request for information' : 'Record a site instruction'}
      submitLabel={kind === 'rfi' ? 'Raise RFI' : 'Record'}
      wide
      onSubmit={async () => { await api.field.raise({ kind: kind!, ...f, detail: f.detail || undefined, requiredBy: f.requiredBy || null }); onDone(); }}
    >
      <div className="grid gap-4 sm:grid-cols-6">
        <Field label="Subject" className="sm:col-span-6"><Input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} required maxLength={300} placeholder={kind === 'rfi' ? 'e.g. Insulation thickness on line 2-118 not shown on the isometric' : 'e.g. Add trace heating to the PR3 drain lines'} /></Field>
        <Field label="Project" className="sm:col-span-3"><Select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} required>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</Select></Field>
        <Field label={kind === 'rfi' ? 'Addressed to' : 'Issued by'} className="sm:col-span-3"><Input value={f.party} onChange={(e) => setF({ ...f, party: e.target.value })} required maxLength={200} placeholder="e.g. Client project engineer" /></Field>
        <Field label={kind === 'rfi' ? 'Raised on' : 'Received on'} className="sm:col-span-3"><Input type="date" value={f.raisedOn} max={today()} onChange={(e) => setF({ ...f, raisedOn: e.target.value })} required /></Field>
        {kind === 'rfi' && <Field label="Response required by" className="sm:col-span-3"><Input type="date" value={f.requiredBy} min={f.raisedOn} onChange={(e) => setF({ ...f, requiredBy: e.target.value })} /></Field>}
        <Field label={kind === 'rfi' ? 'Question' : 'Instruction'} className="sm:col-span-6"><Textarea rows={4} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} maxLength={10000} /></Field>
      </div>
    </FormDialog>
  );
}

function QueryDialog({ query: q, me, onClose, onChanged, onRaise }: { query: FieldQuery | null; me: Me; onClose: () => void; onChanged: (q: FieldQuery) => void; onRaise?: (q: FieldQuery) => void }) {
  const [a, setA] = useState({ response: '', respondedOn: today(), costImpact: false, timeImpactDays: '0' });
  const action = useAction();
  useEffect(() => { if (q) setA({ response: q.response ?? '', respondedOn: q.respondedOn ?? today(), costImpact: q.costImpact, timeImpactDays: String(q.timeImpactDays) }); action.setError(null); }, [q?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const canWork = WORKERS.includes(me.user.role) && q?.status !== 'closed';
  return (
    <Dialog open={q !== null} onClose={onClose} title={q ? `${q.ref} · ${q.subject}` : 'Query'} description={q ? `${q.projectCode} · ${q.kind === 'rfi' ? 'to' : 'from'} ${q.party} · raised ${date(q.raisedOn)}` : undefined} wide>
      {q && (
        <div className="space-y-4 text-sm">
          {q.detail ? <p className="whitespace-pre-wrap text-ink">{q.detail}</p> : <p className="text-ink-3">No further detail recorded.</p>}
          {action.error && <Alert>{action.error}</Alert>}
          <div className="space-y-3 rounded-lg border border-line p-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">{q.kind === 'rfi' ? 'Response' : 'Our assessment'}</div>
            <Textarea rows={3} value={a.response} disabled={!canWork} onChange={(e) => setA({ ...a, response: e.target.value })} maxLength={10000} placeholder={q.kind === 'rfi' ? 'The answer as received' : 'What the instruction means for the work'} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Date"><Input type="date" value={a.respondedOn} disabled={!canWork} min={q.raisedOn} max={today()} onChange={(e) => setA({ ...a, respondedOn: e.target.value })} /></Field>
              <Field label="Time impact (days)"><Input inputMode="numeric" value={a.timeImpactDays} disabled={!canWork} onChange={(e) => setA({ ...a, timeImpactDays: e.target.value })} pattern="\d{1,4}" /></Field>
              <label className="flex items-end gap-2 pb-2"><input type="checkbox" checked={a.costImpact} disabled={!canWork} onChange={(e) => setA({ ...a, costImpact: e.target.checked })} /> Changes the cost</label>
            </div>
            {q.variation ? (
              <p className="text-xs text-ink-2">Raised as variation <span className="font-medium">{q.variation.ref}</span> ({q.variation.status}).</p>
            ) : (q.costImpact || q.timeImpactDays > 0) ? (
              <div className="flex items-center justify-between gap-3"><p className="text-xs text-warning-ink">This changes cost or time: notify it as a variation before the contractual time bar runs out.</p>{onRaise && <Button size="sm" variant="secondary" onClick={() => onRaise(q)}>Raise variation</Button>}</div>
            ) : (a.costImpact || Number(a.timeImpactDays) > 0) && <p className="text-xs text-warning-ink">This changes cost or time: record the response, then raise it as a variation.</p>}
            {canWork && (
              <div className="flex justify-end gap-2">
                {q.status === 'answered' && MANAGERS.includes(me.user.role) && <Button variant="secondary" icon={CheckCircle2} onClick={() => void action.run(async () => onChanged(await api.field.close(q.id)))}>Close</Button>}
                <Button disabled={!a.response.trim()} loading={action.busy} onClick={() => void action.run(async () => onChanged(await api.field.answer(q.id, { response: a.response.trim(), respondedOn: a.respondedOn, costImpact: a.costImpact, timeImpactDays: Number(a.timeImpactDays) || 0 })))}>
                  {q.status === 'open' ? 'Record response' : 'Update response'}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
