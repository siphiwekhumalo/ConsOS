import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { AlertTriangle, ClipboardList, Plus, Search } from 'lucide-react';
import { formatZar, type Me } from '../../../api';
import { holds, jobsApi, workApi, type JobRow, type JobWorkType, type ScopeType, type WorkSite, type WorkUnit } from '../../../api-work';
import { date } from '../../../lib/format';
import { FormDialog } from '../../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, Table, Td, Textarea, Th, Tr, errorMessage } from '../../../components/ui';
import { JobPage } from './JobPage';

export const PHASE_LABEL: Record<string, string> = { scoping: 'Scoping', estimation: 'Estimation', planning: 'Planning', execution: 'Execution', handover: 'Handover', invoicing: 'Invoicing', transmission: 'Transmission', payment: 'Payment' };
const SCOPE_LABEL: Record<ScopeType, string> = { scaffolding: 'Scaffolding', insulation: 'Insulation', coatings: 'Coatings' };
const ageDays = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);

/** The job register and scoping dashboard; `?job=<id>` opens a job. */
export function Jobs({ me, phase = 'scoping' }: { me: Me; phase?: string }) {
  const [params, setParams] = useSearchParams();
  const jobId = params.get('job');
  const open = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('job', id); else n.delete('job'); return n; });
  if (jobId) return <JobPage me={me} id={jobId} onBack={() => open(null)} onOpen={open} />;
  return <Register me={me} phase={phase} onOpen={open} />;
}

function Register({ me, phase, onOpen }: { me: Me; phase: string; onOpen: (id: string) => void }) {
  const [dash, setDash] = useState<Awaited<ReturnType<typeof jobsApi.dashboard>>>();
  const [rows, setRows] = useState<JobRow[]>();
  const [filter, setFilter] = useState<{ status: string; q: string; lost: boolean }>({ status: '', q: '', lost: false });
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void jobsApi.dashboard(phase === 'all' ? undefined : phase).then(setDash, (e) => setError(errorMessage(e)));
  }, [phase]);
  useEffect(() => {
    const t = setTimeout(() => void jobsApi.list({ status: filter.status || undefined, phase: !filter.status && phase !== 'all' && !filter.q ? phase : undefined, q: filter.q || undefined, lost: filter.lost }).then(setRows, (e) => setError(errorMessage(e))), 250);
    return () => clearTimeout(t);
  }, [filter, phase]);

  return (
    <div className="space-y-6">
      {error && <Alert>{error}</Alert>}
      {dash && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {dash.cards.map((c) => (
            <button key={c.status} type="button" onClick={() => setFilter({ ...filter, status: filter.status === c.status ? '' : c.status, lost: false })} className={`rounded-xl border bg-surface p-4 text-left shadow-card transition hover:border-line-strong ${filter.status === c.status ? 'border-brand ring-1 ring-brand' : 'border-line'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-ink-2">{c.label}</span>
                {c.overdue > 0 && <Badge tone="critical">{c.overdue} late</Badge>}
              </div>
              <div className="mt-1 text-2xl font-semibold tabular-nums text-ink">{c.count}</div>
              <ul className="mt-2 space-y-0.5 text-xs text-ink-3">
                {c.oldest.slice(0, 3).map((j) => <li key={j.id} className="truncate">{j.ref} · {ageDays(j.statusChangedAt)}d</li>)}
              </ul>
            </button>
          ))}
          {dash.lost > 0 && (
            <button type="button" onClick={() => setFilter({ status: '', q: '', lost: !filter.lost })} className={`rounded-xl border bg-warning-soft p-4 text-left ${filter.lost ? 'border-warning' : 'border-transparent'}`}>
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-warning-ink"><AlertTriangle className="size-4" /> Jobs with no unit</div>
              <div className="mt-1 text-2xl font-semibold text-warning-ink">{dash.lost}</div>
              <div className="mt-2 text-xs text-warning-ink">Give them a unit so the right site sees them.</div>
            </button>
          )}
        </div>
      )}
      <Card padded={false}>
        <div className="p-5 pb-4">
          <CardHeader
            title={filter.lost ? 'Jobs with no unit' : filter.status ? (dash?.cards.find((c) => c.status === filter.status)?.label ?? 'Jobs') : `Jobs · ${phase === 'all' ? 'all' : phase.split(',').map((x) => PHASE_LABEL[x] ?? x).join(', ')}`}
            subtitle="Jobs on the sites you work on. Search finds a job by its number, work order, location or PO in any status."
            actions={
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-ink-3" />
                  <Input className="w-64 pl-8" placeholder="Job, work order, PO…" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
                </div>
                {holds(me, 'jobs.edit', ['owner', 'admin', 'project_manager', 'site_foreman']) && <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>New job</Button>}
              </>
            }
          />
        </div>
        {!rows ? <Skeleton className="m-5 h-40" /> : rows.length === 0 ? <EmptyState icon={ClipboardList} title="No jobs here">Create a job for a client work order, or change the filter.</EmptyState> : (
          <Table>
            <thead><tr><Th>Job</Th><Th>Work order</Th><Th>Unit</Th><Th>Scope</Th><Th>Status</Th><Th>PO</Th><Th className="text-right">Latest price</Th><Th>Next step</Th></tr></thead>
            <tbody>
              {rows.map((j) => (
                <Tr key={j.id} onClick={() => onOpen(j.id)}>
                  <Td>
                    <div className="font-medium">{j.ref}{j.onHold && <Badge tone="warning" className="ml-1.5">On hold</Badge>}</div>
                    <div className="max-w-[18rem] truncate text-xs text-ink-3">{j.scopeOfWork || j.functionalLocation || '—'}</div>
                  </Td>
                  <Td mono>{j.workOrder}{j.operation ? `/${j.operation}` : ''}</Td>
                  <Td className="text-ink-2">{j.unitNumber ? `${j.unitNumber} · ${j.siteName}` : <span className="text-warning-ink">No unit</span>}</Td>
                  <Td className="text-ink-2">{j.scopeType ? SCOPE_LABEL[j.scopeType] : '—'}{j.priority ? <Badge tone={j.priority <= 2 ? 'serious' : 'neutral'} className="ml-1.5">P{j.priority}</Badge> : null}</Td>
                  <Td><span className="text-ink">{j.statusLabel}</span><div className="text-xs text-ink-3">{ageDays(j.statusChangedAt)} days · {date(j.statusChangedAt.slice(0, 10))}</div></Td>
                  <Td className="text-ink-2">{j.poNumbers ?? '—'}</Td>
                  <Td className="text-right tabular-nums">{j.latestTotal ? formatZar(j.latestTotal) : '—'}</Td>
                  <Td className="text-xs text-ink-2">{j.next ?? '—'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <NewJobDialog open={adding} onClose={() => setAdding(false)} onCreated={(id) => onOpen(id)} />
    </div>
  );
}

/** The header fields of a job, for creating and editing. */
export function JobHeaderFields({ f, setF, sites }: { f: HeaderForm; setF: (f: HeaderForm) => void; sites: WorkSite[] }) {
  const [units, setUnits] = useState<WorkUnit[]>([]);
  useEffect(() => {
    if (f.siteId) void workApi.units(f.siteId).then((u) => setUnits(u.filter((x) => x.isActive)), () => setUnits([]));
    else setUnits([]);
  }, [f.siteId]);
  const shutdown = f.workType === 'shutdown';
  return (
    <div className="grid gap-4 sm:grid-cols-6">
      <Field label="Job number" hint="The client's number; needed before pricing" className="sm:col-span-2"><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} maxLength={30} /></Field>
      <Field label="Work order" className="sm:col-span-2"><Input value={f.workOrder} onChange={(e) => setF({ ...f, workOrder: e.target.value })} maxLength={30} /></Field>
      <Field label="Operation" className="sm:col-span-1"><Input value={f.operation} onChange={(e) => setF({ ...f, operation: e.target.value })} maxLength={30} /></Field>
      <Field label="PR number" className="sm:col-span-1"><Input value={f.prNumber} onChange={(e) => setF({ ...f, prNumber: e.target.value })} maxLength={30} /></Field>
      <Field label="Site" className="sm:col-span-3"><Select value={f.siteId} onChange={(e) => setF({ ...f, siteId: e.target.value, unitId: '' })}><option value="">Choose a site</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.customerName}</option>)}</Select></Field>
      <Field label="Unit" className="sm:col-span-3"><Select value={f.unitId} onChange={(e) => setF({ ...f, unitId: e.target.value })} disabled={!f.siteId}><option value="">{f.siteId ? 'Choose a unit' : 'Choose a site first'}</option>{units.map((u) => <option key={u.id} value={u.id}>{u.number}{u.name ? ` · ${u.name}` : ''}</option>)}</Select></Field>
      <Field label="Work type" className="sm:col-span-2">
        <Select value={f.workType} onChange={(e) => { const w = e.target.value as JobWorkType | ''; setF({ ...f, workType: w, ...(w === 'shutdown' ? { priority: '3', smop: false, overtime: false } : {}) }); }}>
          <option value="">Choose</option><option value="maintenance">Maintenance</option><option value="shutdown">Shutdown</option><option value="project">Project</option>
        </Select>
      </Field>
      <Field label="Priority" className="sm:col-span-2"><Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} disabled={shutdown}><option value="0">Not set</option><option value="1">1 · Urgent</option><option value="2">2 · High</option><option value="3">3 · Planned</option></Select></Field>
      <Field label="Scope type" className="sm:col-span-2"><Select value={f.scopeType} onChange={(e) => setF({ ...f, scopeType: e.target.value as ScopeType | '' })}><option value="">Choose</option><option value="scaffolding">Scaffolding</option><option value="insulation">Insulation</option><option value="coatings">Coatings</option></Select></Field>
      <Field label="Functional location" className="sm:col-span-3"><Input value={f.functionalLocation} onChange={(e) => setF({ ...f, functionalLocation: e.target.value })} maxLength={120} /></Field>
      <div className="flex flex-wrap items-end gap-4 pb-2 text-sm sm:col-span-3">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.smop} disabled={shutdown} onChange={(e) => setF({ ...f, smop: e.target.checked })} /> SMOP</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.overtime} disabled={shutdown} onChange={(e) => setF({ ...f, overtime: e.target.checked })} /> Overtime</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={f.standby} onChange={(e) => setF({ ...f, standby: e.target.checked })} /> Standby</label>
      </div>
      <Field label="Scope of work" className="sm:col-span-6"><Textarea rows={2} value={f.scopeOfWork} onChange={(e) => setF({ ...f, scopeOfWork: e.target.value })} maxLength={4000} /></Field>
      <p className="text-xs text-ink-3 sm:col-span-6">A shutdown job is priority 3 with no SMOP or overtime; only one of shutdown, priority 1 or 2, overtime and SMOP can apply.</p>
    </div>
  );
}

export interface HeaderForm {
  number: string;
  workOrder: string;
  operation: string;
  prNumber: string;
  siteId: string;
  unitId: string;
  workType: JobWorkType | '';
  priority: string;
  scopeType: ScopeType | '';
  functionalLocation: string;
  scopeOfWork: string;
  smop: boolean;
  overtime: boolean;
  standby: boolean;
}
export const blankHeader: HeaderForm = { number: '', workOrder: '', operation: '', prNumber: '', siteId: '', unitId: '', workType: '', priority: '0', scopeType: '', functionalLocation: '', scopeOfWork: '', smop: false, overtime: false, standby: false };
export const headerBody = (f: HeaderForm) => ({
  number: f.number.trim() || null,
  workOrder: f.workOrder,
  operation: f.operation,
  prNumber: f.prNumber,
  unitId: f.unitId || null,
  workType: f.workType || null,
  priority: Number(f.priority),
  scopeType: f.scopeType || null,
  functionalLocation: f.functionalLocation,
  scopeOfWork: f.scopeOfWork,
  smop: f.smop,
  overtime: f.overtime,
  standby: f.standby,
});

function NewJobDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState<HeaderForm>(blankHeader);
  const [sites, setSites] = useState<WorkSite[]>([]);
  useEffect(() => {
    if (!open) return;
    setF(blankHeader);
    void workApi.sites().then((s) => { setSites(s); if (s.length === 1) setF((x) => ({ ...x, siteId: s[0]!.id })); }, () => undefined);
  }, [open]);
  return (
    <FormDialog open={open} onClose={onClose} title="New job" description="Work order and site are enough to start; the job is a draft until its header is complete." submitLabel="Create job" wide onSubmit={async () => { const j = await jobsApi.create(headerBody(f)); onClose(); onCreated(j.id); }}>
      <JobHeaderFields f={f} setF={setF} sites={sites} />
    </FormDialog>
  );
}
