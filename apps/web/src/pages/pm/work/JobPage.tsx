import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Calculator, ClipboardList, Clock, FileText, History, ListChecks, PauseCircle, Stamp, PlayCircle, RefreshCw, Trash2 } from 'lucide-react';
import { formatZar, type Me } from '../../../api';
import { holds, jobsApi, workApi, type JobAction, type JobDetail, type JobPricing, type WorkSite } from '../../../api-work';
import { date } from '../../../lib/format';
import { FormDialog } from '../../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, Field, Select, Skeleton, Table, Tabs, Td, Textarea, Th, Tr, errorMessage } from '../../../components/ui';
import { JobHeaderFields, PHASE_LABEL, blankHeader, headerBody, type HeaderForm } from './Jobs';
import { ScopeEditors } from './ScopeEditors';
import { ApprovalDialog } from './Approvals';
import { JobActivities } from './JobActivities';
import { LabourActuals } from './LabourActuals';
import { JobJcc } from './JobJcc';
import { OUTGOING_LABEL, invApi, type Outgoing } from '../../../api-work';

type Tab = 'scope' | 'pricing' | 'activities' | 'labour' | 'jcc' | 'pos' | 'history';
const MANAGER = ['owner', 'admin', 'project_manager'];

export function JobPage({ me, id, onBack, onOpen }: { me: Me; id: string; onBack: () => void; onOpen: (id: string) => void }) {
  const [job, setJob] = useState<JobDetail>();
  const [tab, setTab] = useState<Tab>('scope');
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<JobAction | 'hold' | null>(null);
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [outgoing, setOutgoing] = useState<Outgoing>('new_calc');
  const load = useCallback(() => void jobsApi.get(id).then((j) => { setJob(j); setError(null); }, (e) => setError(errorMessage(e))), [id]);
  useEffect(load, [load]);
  const canWork = holds(me, 'jobs.workflow', MANAGER);
  const canEdit = holds(me, 'jobs.edit', [...MANAGER, 'site_foreman']);

  const run = async (fn: () => Promise<JobDetail | unknown>) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'ref' in r) setJob(r as JobDetail);
      else load();
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!job) return error ? <div className="space-y-4"><Button variant="ghost" icon={ArrowLeft} onClick={onBack}>All jobs</Button><Alert>{error}</Alert></div> : <Skeleton className="h-96" />;
  const openApprovals = job.approvals.filter((a) => a.status === 'pending' || a.status === 'in_progress');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>All jobs</Button>
        <h2 className="text-lg font-semibold text-ink">{job.ref}</h2>
        <Badge tone="brand">{job.statusLabel}</Badge>
        <span className="text-xs text-ink-3">{PHASE_LABEL[job.phase]} · since {date(job.statusChangedAt.slice(0, 10))}</span>
        {job.onHold && <Badge tone="warning">On hold: {job.onHoldReason}</Badge>}
      </div>
      {error && <Alert>{error}</Alert>}
      {openApprovals.map((a) => (
        <Alert key={a.id} tone="info">
          {a.kind === 'scope' ? 'Scope approval' : a.kind === 'po_cancellation' ? 'PO cancellation approval' : `${a.kind === 'invoice' ? 'Invoice' : 'Financial'} approval`} is waiting{a.total ? ` on ${formatZar(a.total)}` : ''}.{' '}
          <button className="font-medium underline" onClick={() => setApprovalId(a.id)}>Open it</button>
        </Alert>
      ))}
      <div className="grid gap-6 xl:grid-cols-[1fr_20rem] xl:items-start">
        <Card>
          <CardHeader title="Job" subtitle={job.scopeOfWork || 'No scope of work written yet'} actions={canEdit && <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>Edit</Button>} />
          <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <Item label="Client and site">{job.place ? `${job.place.customerName} · ${job.place.siteName}` : <span className="text-warning-ink">No unit yet</span>}</Item>
            <Item label="Unit">{job.place ? `${job.place.unitNumber}${job.place.complexity ? ` (class ${job.place.complexity})` : ''}` : '—'}</Item>
            <Item label="Work order / operation">{job.workOrder || '—'}{job.operation ? ` / ${job.operation}` : ''}</Item>
            <Item label="Work type">{job.workType ? job.workType[0]!.toUpperCase() + job.workType.slice(1) : '—'}</Item>
            <Item label="Priority">{job.priority || 'Not set'}{[job.smop && 'SMOP', job.overtime && 'Overtime', job.standby && 'Standby'].filter(Boolean).map((x) => <Badge key={String(x)} className="ml-1.5">{x}</Badge>)}</Item>
            <Item label="Scope type">{job.scopeType ?? '—'}</Item>
            <Item label="Functional location">{job.functionalLocation || '—'}</Item>
            <Item label="PR number">{job.prNumber || '—'}</Item>
            <Item label="Client PO">{job.pos.map((p) => p.poNumber).join(', ') || '—'}</Item>
          </dl>
          {job.missing.pricing.length > 0 && <p className="mt-4 text-xs text-warning-ink">Before pricing: {job.missing.pricing.join(', ')}.</p>}
        </Card>
        <Card>
          <CardHeader title="Next steps" />
          <div className="mt-3 flex flex-col gap-2">
            {canWork && job.actions.map((a) => (
              <Button key={a.id} variant={a.id === job.actions[0]?.id ? 'primary' : 'secondary'} disabled={busy} onClick={() => (a.id === 'mark_ready_for_transmittal' ? setChoosing(true) : a.needsReason ? setAsking(a) : void run(() => jobsApi.act(job.id, a.id)))}>{a.label}</Button>
            ))}
            {canWork && job.actions.length === 0 && !job.onHold && <p className="text-sm text-ink-3">Nothing to do here: the job moves on by itself (approvals, POs, progress).</p>}
            {!canWork && <p className="text-sm text-ink-3">You can see this job; moving it on is for project managers.</p>}
            {canWork && (job.onHold ? <Button variant="ghost" icon={PlayCircle} onClick={() => void run(() => jobsApi.hold(job.id, false))}>Take off hold</Button> : <Button variant="ghost" icon={PauseCircle} onClick={() => setAsking('hold')}>Put on hold</Button>)}
            {canWork && job.hasScope && <Button variant="ghost" onClick={() => void run(async () => { const r = await jobsApi.scopeApproval(job.id); setApprovalId(r.id); })}>Ask for scope approval</Button>}
            {holds(me, 'jobs.delete') && <Button variant="ghost" icon={Trash2} onClick={() => window.confirm(`Delete ${job.ref}?`) && void jobsApi.remove(job.id).then(onBack, (e) => setError(errorMessage(e)))}>Delete job</Button>}
          </div>
          {job.latest && (
            <div className="mt-4 border-t border-line pt-4 text-sm">
              <div className="flex items-center justify-between"><span className="text-ink-2">Latest price (v{job.latest.version})</span><span className="font-semibold tabular-nums">{formatZar(job.latest.total)}</span></div>
              {job.latest.errors.length > 0 && <p className="mt-1 text-xs text-critical-ink">{job.latest.errors.length} missing rate{job.latest.errors.length === 1 ? '' : 's'}</p>}
              {job.latest.scopeChanged && <p className="mt-1 text-xs text-warning-ink">The scope has changed since this price.</p>}
            </div>
          )}
        </Card>
      </div>

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'scope', label: 'Scope', icon: ClipboardList },
          { id: 'pricing', label: `Pricing${job.versions.length ? ` (${job.versions.length})` : ''}`, icon: Calculator },
          { id: 'activities', label: 'Activities & SA/SNA', icon: ListChecks },
          { id: 'labour', label: 'Labour actuals', icon: Clock },
          { id: 'jcc', label: 'JCC', icon: Stamp },
          { id: 'pos', label: 'POs & approvals', icon: FileText },
          { id: 'history', label: 'History', icon: History },
        ]}
      />
      {tab === 'scope' && <ScopeEditors me={me} job={job} onChanged={load} onOpenJob={onOpen} />}
      {tab === 'pricing' && <PricingPanel me={me} job={job} onChanged={load} />}
      {tab === 'activities' && <JobActivities me={me} job={job} onChanged={load} />}
      {tab === 'labour' && <LabourActuals me={me} job={job} onChanged={load} />}
      {tab === 'jcc' && <JobJcc me={me} job={job} onChanged={load} />}
      {tab === 'pos' && <PosAndApprovals job={job} onApproval={setApprovalId} />}
      {tab === 'history' && (
        <Card padded={false}>
          <Table>
            <thead><tr><Th>When</Th><Th>From</Th><Th>To</Th><Th>Why</Th><Th>Who</Th></tr></thead>
            <tbody>
              {job.history.map((h) => (
                <Tr key={h.id}>
                  <Td className="whitespace-nowrap text-ink-2">{new Date(h.at).toLocaleString('en-ZA')}</Td>
                  <Td className="text-ink-2">{h.fromLabel ?? '—'}</Td>
                  <Td>{h.toLabel}</Td>
                  <Td className="text-ink-2">{h.action.replace(/_/g, ' ')}{h.reason ? `: ${h.reason}` : ''}</Td>
                  <Td className="text-ink-2">{h.actorName ?? 'System'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      <EditHeader job={job} open={editing} onClose={() => setEditing(false)} onSaved={setJob} />
      <ReasonDialog
        title={asking === 'hold' ? 'Put the job on hold' : asking ? asking.label : ''}
        open={asking !== null}
        onClose={() => setAsking(null)}
        onSubmit={async (reason) => {
          const r = asking === 'hold' ? await jobsApi.hold(job.id, true, reason) : await jobsApi.act(job.id, (asking as JobAction).id, reason);
          setJob(r);
        }}
      />
      <FormDialog open={choosing} onClose={() => setChoosing(false)} title="Ready for transmittal" description="What the job goes out to the client as. Its value is frozen at today's invoice." submitLabel="Mark ready" onSubmit={async () => { await invApi.ready(job.id, outgoing); setChoosing(false); load(); }}>
        <Field label="Goes out as"><Select value={outgoing} onChange={(e) => setOutgoing(e.target.value as Outgoing)}>{(Object.keys(OUTGOING_LABEL) as Outgoing[]).map((k) => <option key={k} value={k}>{OUTGOING_LABEL[k]}</option>)}</Select></Field>
      </FormDialog>
      <ApprovalDialog id={approvalId} onClose={() => { setApprovalId(null); load(); }} />
    </div>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="mt-0.5 text-ink">{children}</dd>
    </div>
  );
}

function EditHeader({ job, open, onClose, onSaved }: { job: JobDetail; open: boolean; onClose: () => void; onSaved: (j: JobDetail) => void }) {
  const [f, setF] = useState<HeaderForm>(blankHeader);
  const [sites, setSites] = useState<WorkSite[]>([]);
  useEffect(() => {
    if (!open) return;
    void workApi.sites().then(setSites, () => undefined);
    setF({ number: job.number ?? '', workOrder: job.workOrder, operation: job.operation, prNumber: job.prNumber, siteId: job.place?.siteId ?? '', unitId: job.unitId ?? '', workType: job.workType ?? '', priority: String(job.priority), scopeType: job.scopeType ?? '', functionalLocation: job.functionalLocation, scopeOfWork: job.scopeOfWork, smop: job.smop, overtime: job.overtime, standby: job.standby });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog open={open} onClose={onClose} title={`Edit ${job.ref}`} submitLabel="Save" wide onSubmit={async () => { onSaved(await jobsApi.update(job.id, headerBody(f))); onClose(); }}>
      <JobHeaderFields f={f} setF={setF} sites={sites} />
    </FormDialog>
  );
}

export function ReasonDialog({ title, open, onClose, onSubmit, label = 'Reason' }: { title: string; open: boolean; onClose: () => void; onSubmit: (reason: string) => Promise<void>; label?: string }) {
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [open]);
  return (
    <FormDialog open={open} onClose={onClose} title={title} submitLabel="Confirm" onSubmit={async () => { await onSubmit(reason.trim()); onClose(); }}>
      <Field label={label}><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} /></Field>
    </FormDialog>
  );
}

// ============================================================================ pricing

function PricingPanel({ me, job, onChanged }: { me: Me; job: JobDetail; onChanged: () => void }) {
  const [version, setVersion] = useState<number | undefined>();
  const [data, setData] = useState<JobPricing>();
  const [view, setView] = useState<'document' | 'lines' | 'changes'>('document');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void jobsApi.pricing(job.id, version).then(setData, (e) => setError(errorMessage(e)));
  }, [job.id, version, job.versions.length]);
  const canPrice = holds(me, 'jobs.price', MANAGER);
  const recalc = async () => {
    try {
      const r = await jobsApi.price(job.id, 'Recalculated');
      setData(r);
      setVersion(undefined);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const v = data?.version;
  return (
    <Card padded={false}>
      <div className="p-5 pb-4">
        <CardHeader
          title={v ? `Version ${v.version} · ${v.kind === 'invoice' ? 'Invoice' : v.kind === 'admin' ? 'Admin edit' : 'Quote'}` : 'Not priced yet'}
          subtitle={v ? `${formatZar(v.total)} charged${v.grossTotal !== v.total ? ` (${formatZar(v.grossTotal)} including phases not invoiced)` : ''} · by ${v.createdByName} on ${date(v.createdAt.slice(0, 10))}${v.reason ? ` · ${v.reason}` : ''}` : 'Pricing runs when the scope is complete, or here.'}
          actions={
            <>
              {data && data.versions.length > 1 && (
                <Select value={String(v?.version ?? '')} onChange={(e) => setVersion(Number(e.target.value))} className="w-32" aria-label="Version">
                  {data.versions.map((x) => <option key={x.version} value={x.version}>v{x.version}</option>)}
                </Select>
              )}
              {v && (
                <Select value={view} onChange={(e) => setView(e.target.value as typeof view)} className="w-40" aria-label="View">
                  <option value="document">Document</option><option value="lines">Every line</option><option value="changes">Changes from v{data?.previous ?? '–'}</option>
                </Select>
              )}
              {canPrice && <Button size="sm" icon={RefreshCw} onClick={() => void recalc()}>Price now</Button>}
            </>
          }
        />
        {error && <div className="mt-3"><Alert>{error}</Alert></div>}
        {v && v.errors.length > 0 && (
          <div className="mt-3">
            <Alert tone="warning" title="Missing rates">
              <ul className="list-disc pl-5 text-xs">{v.errors.map((e) => <li key={e}>{e}</li>)}</ul>
              <span className="text-xs">Add them to the client’s rate catalogue and price again. The estimate cannot be completed until they are priced.</span>
            </Alert>
          </div>
        )}
      </div>
      {!data ? <Skeleton className="m-5 h-40" /> : !v ? null : view === 'document' ? (
        <Table>
          <thead><tr><Th>Code</Th><Th>Description</Th><Th className="text-right">Quantity</Th><Th>Unit</Th><Th className="text-right">Rate</Th><Th className="text-right">Total</Th></tr></thead>
          <tbody>
            {data.rows.map((r, i) => (
              <Tr key={i}><Td mono>{r.code || '—'}</Td><Td>{r.description}</Td><Td className="text-right tabular-nums">{Number(r.qty).toLocaleString('en-ZA', { maximumFractionDigits: 3 })}</Td><Td className="text-ink-2">{r.unit}</Td><Td className="text-right tabular-nums">{r.unitPrice}</Td><Td className="text-right tabular-nums">{formatZar(r.total)}</Td></Tr>
            ))}
            <Tr><Td /><Td className="font-semibold">Total excl. VAT</Td><Td /><Td /><Td /><Td className="text-right font-semibold tabular-nums">{formatZar(v.total)}</Td></Tr>
          </tbody>
        </Table>
      ) : view === 'lines' ? (
        <Table>
          <thead><tr><Th>#</Th><Th>Discipline</Th><Th>Rate</Th><Th>Phase</Th><Th className="text-right">Quantity</Th><Th className="text-right">Rate</Th><Th className="text-right">Total</Th></tr></thead>
          <tbody>
            {data.lines.map((l) => (
              <Tr key={l.id}>
                <Td className="text-ink-3">{l.lineNo}</Td>
                <Td className="capitalize text-ink-2">{l.discipline}</Td>
                <Td><span className="font-mono text-xs">{l.rateKey}</span>{l.category && <span className="ml-1 text-xs text-ink-3">({l.category})</span>}</Td>
                <Td className="text-ink-2">{l.phase ?? '—'}{!l.included && <Badge className="ml-1.5">Not invoiced</Badge>}</Td>
                <Td className="text-right tabular-nums">{Number(l.qty).toLocaleString('en-ZA', { maximumFractionDigits: 3 })}</Td>
                <Td className="text-right tabular-nums">{l.unitPrice}</Td>
                <Td className="text-right tabular-nums">{formatZar(l.total)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : data.diff.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">{data.previous ? 'No differences from the version before.' : 'This is the first version.'}</p> : (
        <Table>
          <thead><tr><Th>Line</Th><Th className="text-right">v{data.previous}</Th><Th className="text-right">v{v.version}</Th></tr></thead>
          <tbody>
            {data.diff.map((d) => <Tr key={d.key}><Td>{d.description}</Td><Td className="text-right tabular-nums">{d.before ? formatZar(d.before) : '—'}</Td><Td className="text-right tabular-nums">{d.after ? formatZar(d.after) : '—'}</Td></Tr>)}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function PosAndApprovals({ job, onApproval }: { job: JobDetail; onApproval: (id: string) => void }) {
  const KIND = { scope: 'Scope approval', financial: 'Financial approval', invoice: 'Invoice approval', po_cancellation: 'PO cancellation' } as const;
  const TONE = { pending: 'warning', in_progress: 'warning', approved: 'good', rejected: 'critical', cancelled: 'neutral' } as const;
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Card padded={false}>
        <div className="p-5 pb-3"><CardHeader title="Client purchase orders" subtitle="Captured under Client POs; matched by PR number or work order." /></div>
        {job.pos.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">No PO yet.</p> : (
          <Table>
            <thead><tr><Th>PO</Th><Th>Type</Th><Th className="text-right">Value</Th><Th>Planned</Th></tr></thead>
            <tbody>{job.pos.map((p) => <Tr key={p.id}><Td mono>{p.poNumber}</Td><Td className="capitalize">{p.poType} · v{p.poVersion}</Td><Td className="text-right tabular-nums">{formatZar(p.total)}</Td><Td className="text-ink-2">{p.plannedStart ? `${date(p.plannedStart)} – ${p.plannedEnd ? date(p.plannedEnd) : '?'}` : '—'}</Td></Tr>)}</tbody>
          </Table>
        )}
      </Card>
      <Card padded={false}>
        <div className="p-5 pb-3"><CardHeader title="Approvals" /></div>
        {job.approvals.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">No approvals yet.</p> : (
          <Table>
            <thead><tr><Th>Approval</Th><Th>Status</Th><Th className="text-right">Value</Th><Th>Raised</Th></tr></thead>
            <tbody>{job.approvals.map((a) => <Tr key={a.id} onClick={() => onApproval(a.id)}><Td>{KIND[a.kind]}</Td><Td><Badge tone={TONE[a.status]}>{a.status.replace('_', ' ')}</Badge></Td><Td className="text-right tabular-nums">{a.total ? formatZar(a.total) : '—'}</Td><Td className="text-ink-2">{date(a.submittedAt.slice(0, 10))}</Td></Tr>)}</tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
