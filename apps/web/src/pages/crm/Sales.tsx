import { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, Bookmark, CheckCircle2, Copy, Flame, Megaphone, Phone, Plus, Route, Save, Trash2, Upload, Users as UsersIcon, X } from 'lucide-react';
import {
  api,
  type AssignmentRule,
  type CampaignDetail,
  type ContactRole,
  type CrmActivity,
  type Duplicate,
  type ForecastCell,
  type Lead,
  type LeadDetail,
  type LeadStatus,
  type Me,
  type OppInsights,
  type SavedView,
  type ViewFilters,
  type WinLossRow,
} from '../../api';
import { useAsync } from '../../lib/useAsync';
import { BarList, ChartCard, ORDINAL } from '../../components/charts';
import { date, plural, sentence, zar } from '../../lib/format';
import { AmountInput, FormPanel, useAction } from '../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, Select, Skeleton, Stat, StatusPill, Table, Td, Textarea, Th, Tr, cx } from '../../components/ui';

export const SECTORS = ['mining', 'petrochemical', 'power', 'manufacturing', 'infrastructure', 'government', 'commercial', 'other'];
export const PROVINCES = ['EC', 'FS', 'GP', 'KZN', 'LP', 'MP', 'NC', 'NW', 'WC'];
const LEAD_SOURCES = ['client_rfq', 'tender_bulletin', 'etender_portal', 'referral', 'repeat_client', 'website', 'trade_show', 'cold_call', 'campaign', 'other'];
const LEAD_STATUS_TONE: Record<LeadStatus, 'neutral' | 'brand' | 'warning' | 'good' | 'critical'> = { new: 'brand', working: 'warning', nurturing: 'neutral', unqualified: 'critical', converted: 'good' };
const GRADE_TONE = { A: 'good', B: 'brand', C: 'warning', D: 'neutral' } as const;
const ROLE_LABEL: Record<ContactRole['role'], string> = {
  decision_maker: 'Decision maker',
  economic_buyer: 'Economic buyer',
  technical_evaluator: 'Technical evaluator',
  influencer: 'Influencer',
  procurement: 'Procurement',
  site_contact: 'Site contact',
  other: 'Other',
};
const CATEGORY_LABEL: Record<string, string> = { pipeline: 'Pipeline', best_case: 'Best case', commit: 'Commit', omitted: 'Omitted', closed: 'Closed' };
const today = () => new Date().toISOString().slice(0, 10);
const can = (me: Me, key: string) => me.permissions?.includes(key) ?? false;

/** Staff who can own leads and opportunities (the quota list doubles as the owner picker). */
function usePeople() {
  return useAsync(() => api.crm.quotas().then((q) => q.people), []);
}

// =========================================================================== saved views

function ViewsBar({ object, filters, onApply, me }: { object: SavedView['object']; filters: ViewFilters; onApply: (f: ViewFilters, viewId: string | null) => void; me: Me }) {
  const views = useAsync(() => api.crm.views(object), [object]);
  const [active, setActive] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const action = useAction();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Bookmark className="size-4 text-ink-3" aria-hidden />
      <button className={cx('rounded-md px-2 py-1 text-xs', active === null ? 'bg-brand-soft text-brand-ink' : 'text-ink-2 hover:bg-surface-3')} onClick={() => { setActive(null); onApply({}, null); }}>
        All
      </button>
      {views.data?.map((v) => (
        <span key={v.id} className={cx('group inline-flex items-center rounded-md text-xs', active === v.id ? 'bg-brand-soft text-brand-ink' : 'text-ink-2 hover:bg-surface-3')}>
          <button className="px-2 py-1" title={v.isShared ? `Shared by ${v.ownerName}` : 'Only you'} onClick={() => { setActive(v.id); onApply(v.filters, v.id); }}>
            {v.name}{v.isShared && !v.mine ? <span className="text-ink-3"> (shared)</span> : null}
          </button>
          {v.mine && (
            <button className="hidden pr-1.5 group-hover:inline" aria-label={`Delete view ${v.name}`} onClick={() => void action.run(async () => { await api.crm.deleteView(v.id); if (active === v.id) onApply({}, null); await views.reload(); })}>
              <X className="size-3" />
            </button>
          )}
        </span>
      ))}
      {can(me, 'crm.edit') && Object.keys(filters).length > 0 && (
        <Button size="sm" variant="ghost" icon={Save} onClick={() => setSaving(true)}>Save view</Button>
      )}
      {action.error && <span className="text-xs text-critical-ink">{action.error}</span>}
      <FormPanel open={saving} title="Save this view" description="Saves the current filters so you can come back to this list in one click." fields={{ name: '', shared: '' }} onClose={() => setSaving(false)}
        submit={async (f) => { const v = await api.crm.addView({ object, name: f.name, filters, isShared: f.shared === 'yes' }); await views.reload(); setActive(v.id); }}
        render={(f, set) => (
          <>
            <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} required maxLength={80} placeholder="e.g. Hot mining leads" /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.shared === 'yes'} onChange={(e) => set({ shared: e.target.checked ? 'yes' : '' })} /> Share with everyone in the organisation</label>
          </>
        )} />
    </div>
  );
}

function MultiChips({ options, value, onChange, labelFor = sentence }: { options: string[]; value: string[] | undefined; onChange: (v: string[] | undefined) => void; labelFor?: (s: string) => string }) {
  const set = new Set(value ?? []);
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          onClick={() => { const n = new Set(set); if (n.has(o)) n.delete(o); else n.add(o); onChange(n.size ? [...n] : undefined); }}
          className={cx('rounded-full border px-2 py-0.5 text-xs', set.has(o) ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line text-ink-2 hover:border-line-strong')}
        >
          {labelFor(o)}
        </button>
      ))}
    </div>
  );
}

// =========================================================================== leads

export function LeadsTab({ me, onOpenOpp, onOpenAccount }: { me: Me; onOpenOpp: (id: string) => void; onOpenAccount: (id: string) => void }) {
  const [filters, setFilters] = useState<ViewFilters>({});
  const [showFilters, setShowFilters] = useState(false);
  const leads = useAsync(() => api.crm.leads(filters), [JSON.stringify(filters)]);
  const people = usePeople();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const action = useAction();
  const editable = can(me, 'crm.edit');
  const patch = (p: Partial<ViewFilters>) => setFilters((f) => Object.fromEntries(Object.entries({ ...f, ...p }).filter(([, v]) => v !== undefined && v !== '')) as ViewFilters);
  const rows = leads.data ?? [];
  const allSelected = rows.length > 0 && rows.every((l) => selected.has(l.id));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <ViewsBar object="leads" filters={filters} me={me} onApply={(f) => { setFilters(f); setSelected(new Set()); }} />
        <div className="ml-auto flex gap-2">
          <Input value={filters.search ?? ''} onChange={(e) => patch({ search: e.target.value || undefined })} placeholder="Search leads" className="w-56" />
          <Button variant="secondary" onClick={() => setShowFilters((s) => !s)}>Filters{Object.keys(filters).filter((k) => k !== 'search').length ? ` (${Object.keys(filters).filter((k) => k !== 'search').length})` : ''}</Button>
          {editable && <Button variant="secondary" icon={Upload} onClick={() => setImporting(true)}>Import</Button>}
          {editable && <Button icon={Plus} onClick={() => setCreating(true)}>New lead</Button>}
        </div>
      </div>

      {showFilters && (
        <Card className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Field label="Status"><MultiChips options={['new', 'working', 'nurturing', 'unqualified', 'converted']} value={filters.status} onChange={(v) => patch({ status: v })} /></Field>
          <Field label="Rating"><MultiChips options={['hot', 'warm', 'cold']} value={filters.rating} onChange={(v) => patch({ rating: v })} /></Field>
          <Field label="Owner">
            <Select value={filters.owner ?? ''} onChange={(e) => patch({ owner: e.target.value || undefined })}>
              <option value="">Anyone</option>
              <option value="me">Me</option>
              {people.data?.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
            </Select>
          </Field>
          <Field label="Sector"><MultiChips options={SECTORS} value={filters.sector} onChange={(v) => patch({ sector: v })} /></Field>
          <Field label="Province"><MultiChips options={PROVINCES} value={filters.province} onChange={(v) => patch({ province: v })} labelFor={(s) => s} /></Field>
          <Field label="Source"><MultiChips options={LEAD_SOURCES} value={filters.source} onChange={(v) => patch({ source: v })} /></Field>
          <Field label="No activity for (days)"><Input type="number" min={1} value={filters.idleDays ?? ''} onChange={(e) => patch({ idleDays: e.target.value ? Number(e.target.value) : undefined })} /></Field>
          <Field label="Minimum value (R)"><AmountInput value={filters.minValue ?? ''} onChange={(v) => patch({ minValue: v || undefined })} /></Field>
          <div className="flex items-end"><Button variant="ghost" onClick={() => setFilters({})}>Clear filters</Button></div>
        </Card>
      )}

      {selected.size > 0 && editable && (
        <Card className="flex flex-wrap items-center gap-3 py-3">
          <span className="text-sm font-medium">{plural(selected.size, 'lead')} selected</span>
          <Select className="w-52" defaultValue="" onChange={(e) => { const ownerId = e.target.value; if (ownerId) void action.run(async () => { await api.crm.massUpdateLeads({ ids: [...selected], ownerId }); setSelected(new Set()); await leads.reload(); }); }}>
            <option value="">Reassign to…</option>
            {people.data?.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </Select>
          <Button size="sm" variant="secondary" onClick={() => void action.run(async () => { await api.crm.massUpdateLeads({ ids: [...selected], status: 'working' }); setSelected(new Set()); await leads.reload(); })}>Mark working</Button>
          <Button size="sm" variant="secondary" onClick={() => void action.run(async () => { await api.crm.massUpdateLeads({ ids: [...selected], status: 'nurturing' }); setSelected(new Set()); await leads.reload(); })}>Mark nurturing</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </Card>
      )}
      {(leads.error || action.error) && <Alert>{leads.error ?? action.error}</Alert>}

      <Card padded={false}>
        {!leads.data ? <div className="p-5"><Skeleton className="h-40" /></div> : rows.length === 0 ? (
          <EmptyState icon={Flame} title="No leads here">Add a lead, import a list, or change the filters. Converted and unqualified leads are hidden unless you filter for them.</EmptyState>
        ) : (
          <Table>
            <thead>
              <tr>
                {editable && <Th><input type="checkbox" aria-label="Select all" checked={allSelected} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((l) => l.id)) : new Set())} /></Th>}
                <Th>Lead</Th><Th>Company</Th><Th>Status</Th><Th>Score</Th><Th>Source</Th><Th right>Value</Th><Th>Owner</Th><Th>Last activity</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => (
                <Tr key={l.id} onClick={() => setOpen(l.id)}>
                  {editable && (
                    <Td>
                      <input type="checkbox" onClick={(e) => e.stopPropagation()} aria-label={`Select ${l.fullName}`} checked={selected.has(l.id)} onChange={(e) => setSelected((s) => { const n = new Set(s); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} />
                    </Td>
                  )}
                  <Td className="font-medium">{l.fullName}<div className="text-xs font-normal text-ink-3">{l.number}{l.jobTitle ? ` · ${l.jobTitle}` : ''}</div></Td>
                  <Td className="text-ink-2">{l.company}</Td>
                  <Td><Badge tone={LEAD_STATUS_TONE[l.status]} dot>{sentence(l.status)}</Badge>{l.rating === 'hot' && <Flame className="ml-1 inline size-3.5 text-critical-ink" aria-label="Hot" />}</Td>
                  <Td><Badge tone={GRADE_TONE[l.grade]}>{l.grade} · {l.score}</Badge></Td>
                  <Td className="text-ink-2">{sentence(l.source)}</Td>
                  <Td right>{l.estimatedValue ? zar(l.estimatedValue) : '—'}</Td>
                  <Td className="text-ink-2">{l.ownerName}</Td>
                  <Td className="text-ink-2">{l.lastActivity ? date(l.lastActivity) : 'Never'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <LeadDialog open={creating} onClose={() => setCreating(false)} onSaved={(l) => { void leads.reload(); setOpen(l.id); }} />
      <ImportDialog open={importing} onClose={() => setImporting(false)} onDone={() => void leads.reload()} />
      <LeadDetailDialog id={open} me={me} onClose={() => setOpen(null)} onChanged={() => void leads.reload()} onOpenOpp={onOpenOpp} onOpenAccount={onOpenAccount} />
    </div>
  );
}

function DuplicateList({ items }: { items: Duplicate[] }) {
  if (!items.length) return null;
  return (
    <Alert tone="warning" title="Possible duplicates">
      <ul className="mt-1 space-y-0.5">
        {items.slice(0, 5).map((d) => (
          <li key={`${d.kind}-${d.id}`}>
            <Badge>{sentence(d.kind)}</Badge> <span className="font-medium">{d.kind === 'account' ? d.name : `${d.name}${d.company ? ` (${d.company})` : ''}`}</span> · {d.why}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function LeadDialog({ open, existing, onClose, onSaved }: { open: boolean; existing?: LeadDetail; onClose: () => void; onSaved: (l: LeadDetail) => void }) {
  const campaigns = useAsync(() => (open ? api.crm.campaigns() : Promise.resolve([])), [open]);
  const [dupes, setDupes] = useState<Duplicate[]>([]);
  const fields = {
    fullName: existing?.fullName ?? '', company: existing?.company ?? '', jobTitle: existing?.jobTitle ?? '', email: existing?.email ?? '', phone: existing?.phone ?? '',
    website: existing?.website ?? '', sector: existing?.sector ?? '', province: existing?.province ?? '', source: existing?.source ?? 'other', rating: existing?.rating ?? '',
    estimatedValue: existing?.estimatedValue ?? '', description: existing?.description ?? '', campaignId: existing?.campaignId ?? '', marketingOptOut: existing?.marketingOptOut ? 'yes' : '',
  };
  useEffect(() => { if (open) setDupes([]); }, [open]);
  const check = (company: string, email: string) => {
    if (existing || company.trim().length < 3) return;
    void api.crm.checkDuplicates(company, email || null).then(setDupes).catch(() => undefined);
  };
  return (
    <FormPanel open={open} wide title={existing ? `Edit ${existing.number}` : 'New lead'} submitLabel={existing ? 'Save' : 'Add lead'} onClose={onClose} fields={fields}
      description={existing ? undefined : 'Leave the owner to the assignment rules, or it comes to you.'}
      submit={async (f) => {
        const body = {
          fullName: f.fullName, company: f.company, jobTitle: f.jobTitle || null, email: f.email || null, phone: f.phone || null, website: f.website || null,
          sector: f.sector || null, province: f.province || null, source: f.source, rating: (f.rating || null) as Lead['rating'], estimatedValue: f.estimatedValue || null,
          description: f.description, campaignId: f.campaignId || null, marketingOptOut: f.marketingOptOut === 'yes',
        };
        onSaved(existing ? await api.crm.updateLead(existing.id, body) : await api.crm.addLead(body));
      }}
      render={(f, set) => (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Name"><Input value={f.fullName} onChange={(e) => set({ fullName: e.target.value })} required maxLength={200} /></Field>
            <Field label="Company"><Input value={f.company} onChange={(e) => set({ company: e.target.value })} onBlur={() => check(f.company, f.email)} required maxLength={200} /></Field>
            <Field label="Job title"><Input value={f.jobTitle} onChange={(e) => set({ jobTitle: e.target.value })} maxLength={100} /></Field>
            <Field label="Email"><Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} onBlur={() => check(f.company, f.email)} /></Field>
            <Field label="Phone"><Input value={f.phone} onChange={(e) => set({ phone: e.target.value })} maxLength={40} /></Field>
            <Field label="Website"><Input value={f.website} onChange={(e) => set({ website: e.target.value })} maxLength={200} /></Field>
            <Field label="Sector"><Select value={f.sector} onChange={(e) => set({ sector: e.target.value })}><option value="">—</option>{SECTORS.map((s) => <option key={s} value={s}>{sentence(s)}</option>)}</Select></Field>
            <Field label="Province"><Select value={f.province} onChange={(e) => set({ province: e.target.value })}><option value="">—</option>{PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}</Select></Field>
            <Field label="Source"><Select value={f.source} onChange={(e) => set({ source: e.target.value })}>{LEAD_SOURCES.map((s) => <option key={s} value={s}>{sentence(s)}</option>)}</Select></Field>
            <Field label="Rating"><Select value={f.rating} onChange={(e) => set({ rating: e.target.value })}><option value="">Not rated</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cold">Cold</option></Select></Field>
            <Field label="Estimated value (R)"><AmountInput value={f.estimatedValue} onChange={(v) => set({ estimatedValue: v })} /></Field>
            <Field label="Campaign"><Select value={f.campaignId} onChange={(e) => set({ campaignId: e.target.value })}><option value="">None</option>{campaigns.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          </div>
          <Field label="Notes"><Textarea rows={2} value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={4000} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.marketingOptOut === 'yes'} onChange={(e) => set({ marketingOptOut: e.target.checked ? 'yes' : '' })} /> No marketing messages (POPIA opt-out)</label>
          <DuplicateList items={dupes} />
        </>
      )} />
  );
}

function ImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const campaigns = useAsync(() => (open ? api.crm.campaigns() : Promise.resolve([])), [open]);
  const [csv, setCsv] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [check, setCheck] = useState<Awaited<ReturnType<typeof api.crm.importLeads>> | null>(null);
  const action = useAction();
  useEffect(() => { if (open) { setCsv(''); setCheck(null); setCampaignId(''); } }, [open]);
  const readFile = (file: File | undefined) => file && void file.text().then((t) => { setCsv(t); setCheck(null); });
  return (
    <Dialog open={open} onClose={onClose} title="Import leads" description="A CSV with a header row. Name and Company are required; Email, Phone, Title, Sector, Province, Source and Value are optional. Every line is checked before anything is added." wide>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <input type="file" accept=".csv,text/csv" onChange={(e) => readFile(e.target.files?.[0])} />
          <Select className="w-60" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}><option value="">No campaign</option>{campaigns.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </div>
        <Textarea rows={6} value={csv} onChange={(e) => { setCsv(e.target.value); setCheck(null); }} placeholder={'Name,Company,Email,Sector,Province,Source,Value\nThandi M,Coal Co,thandi@coalco.co.za,mining,MP,trade show,1500000'} className="font-mono text-xs" />
        {action.error && <Alert>{action.error}</Alert>}
        {check && (
          check.applied ? <Alert tone="good">Added {plural(check.added, 'lead')}. Assignment rules chose the owners.</Alert> : (
            <>
              {check.errors.length > 0 ? (
                <Alert title={`${plural(check.errors.length, 'line')} to fix first`}><ul>{check.errors.slice(0, 15).map((e) => <li key={e}>{e}</li>)}</ul></Alert>
              ) : <Alert tone="good">{plural(check.rows, 'lead')} ready to import.</Alert>}
              {check.likelyDuplicates.length > 0 && <Alert tone="warning" title="Likely already in the CRM">{check.likelyDuplicates.slice(0, 10).join(' · ')}</Alert>}
            </>
          )
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose}>{check?.applied ? 'Done' : 'Cancel'}</Button>
          {!check?.applied && (
            !check || check.errors.length ? (
              <Button disabled={!csv.trim()} loading={action.busy} onClick={() => void action.run(async () => setCheck(await api.crm.importLeads(csv, true, campaignId || null)))}>Check file</Button>
            ) : (
              <Button icon={Upload} loading={action.busy} onClick={() => void action.run(async () => { setCheck(await api.crm.importLeads(csv, false, campaignId || null)); onDone(); })}>Import {plural(check.rows, 'lead')}</Button>
            )
          )}
        </div>
      </div>
    </Dialog>
  );
}

function LeadDetailDialog({ id, me, onClose, onChanged, onOpenOpp, onOpenAccount }: { id: string | null; me: Me; onClose: () => void; onChanged: () => void; onOpenOpp: (id: string) => void; onOpenAccount: (id: string) => void }) {
  const [l, setL] = useState<LeadDetail>();
  const [panel, setPanel] = useState<null | 'edit' | 'activity' | 'convert' | 'unqualify'>(null);
  const action = useAction();
  const load = () => id && api.crm.lead(id).then(setL);
  useEffect(() => { setL(undefined); void load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (next: LeadDetail) => { setL(next); onChanged(); };
  const editable = can(me, 'crm.edit') && l && l.status !== 'converted';
  return (
    <Dialog open={id !== null} onClose={onClose} title={l ? `${l.number} · ${l.fullName}` : 'Lead'} description={l ? [l.jobTitle, l.company, l.ownerName && `owner ${l.ownerName}`].filter(Boolean).join(' · ') : undefined} wide>
      {!l ? <Skeleton className="h-48" /> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={LEAD_STATUS_TONE[l.status]} dot>{sentence(l.status)}</Badge>
            <Badge tone={GRADE_TONE[l.score.grade]}>Score {l.score.score} · grade {l.score.grade}</Badge>
            {l.rating && <Badge>{sentence(l.rating)}</Badge>}
            {editable && (
              <div className="ml-auto flex flex-wrap gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setPanel('edit')}>Edit</Button>
                <Button size="sm" variant="ghost" icon={Phone} onClick={() => setPanel('activity')}>Log activity</Button>
                {l.status === 'new' && <Button size="sm" variant="secondary" onClick={() => void action.run(async () => update(await api.crm.leadStatus(l.id, 'working')))}>Start working</Button>}
                {l.status !== 'nurturing' && l.status !== 'unqualified' && <Button size="sm" variant="secondary" onClick={() => void action.run(async () => update(await api.crm.leadStatus(l.id, 'nurturing')))}>Nurture</Button>}
                {l.status === 'unqualified' ? (
                  <Button size="sm" variant="secondary" onClick={() => void action.run(async () => update(await api.crm.leadStatus(l.id, 'working')))}>Reopen</Button>
                ) : (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setPanel('unqualify')}>Unqualify</Button>
                    <Button size="sm" icon={ArrowRightLeft} onClick={() => setPanel('convert')}>Convert</Button>
                  </>
                )}
              </div>
            )}
          </div>
          {action.error && <Alert>{action.error}</Alert>}
          {l.status === 'converted' && (
            <Alert tone="good" title="Converted">
              On {date(l.convertedAt!)}.{' '}
              {l.convertedCustomerId && <button className="font-medium underline" onClick={() => { onClose(); onOpenAccount(l.convertedCustomerId!); }}>Open the account</button>}
              {l.convertedOpportunityId && <> · <button className="font-medium underline" onClick={() => { onClose(); onOpenOpp(l.convertedOpportunityId!); }}>Open the opportunity</button></>}
            </Alert>
          )}
          {l.status === 'unqualified' && l.unqualifiedReason && <Alert tone="info">Unqualified: {l.unqualifiedReason}</Alert>}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div><dt className="text-xs text-ink-3">Email</dt><dd className="break-all">{l.email ?? '—'}</dd></div>
            <div><dt className="text-xs text-ink-3">Phone</dt><dd>{l.phone ?? '—'}</dd></div>
            <div><dt className="text-xs text-ink-3">Sector · province</dt><dd>{[l.sector && sentence(l.sector), l.province].filter(Boolean).join(' · ') || '—'}</dd></div>
            <div><dt className="text-xs text-ink-3">Source</dt><dd>{sentence(l.source)}{l.campaign ? ` · ${l.campaign.name}` : ''}</dd></div>
            <div><dt className="text-xs text-ink-3">Estimated value</dt><dd>{l.estimatedValue ? zar(l.estimatedValue) : '—'}</dd></div>
            <div><dt className="text-xs text-ink-3">Marketing</dt><dd>{l.marketingOptOut ? 'Opted out' : 'Allowed'}</dd></div>
            <div><dt className="text-xs text-ink-3">Created</dt><dd>{date(l.createdAt)}</dd></div>
          </dl>
          {l.description && <p className="whitespace-pre-wrap text-ink-2">{l.description}</p>}
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">Why this score</h4>
              {l.score.reasons.length === 0 ? <p className="text-ink-3">Nothing to go on yet: add contact details, a value or log an activity.</p> : (
                <ul className="space-y-0.5">{l.score.reasons.map((r) => <li key={r.why} className="flex justify-between gap-2"><span>{r.why}</span><span className={cx('num', r.points < 0 ? 'text-critical-ink' : 'text-ink-2')}>{r.points > 0 ? '+' : ''}{r.points}</span></li>)}</ul>
              )}
            </div>
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">Activity</h4>
              {l.activities.length === 0 ? <p className="text-ink-3">Nothing logged yet.</p> : l.activities.slice(0, 8).map((a) => (
                <p key={a.id} className="py-0.5"><span className="text-ink-3">{date(a.occurredOn)} · {sentence(a.kind)} ·</span> {a.summary}{a.followUpOn && !a.followUpDone ? <span className="text-ink-3"> (follow up {date(a.followUpOn)})</span> : null}</p>
              ))}
            </div>
          </div>
          {l.status !== 'converted' && <DuplicateList items={l.duplicates} />}

          <LeadDialog open={panel === 'edit'} existing={l} onClose={() => setPanel(null)} onSaved={update} />
          <ActivityForm open={panel === 'activity'} target={{ leadId: l.id }} onClose={() => setPanel(null)} onSaved={() => { void load(); onChanged(); }} />
          <FormPanel open={panel === 'unqualify'} title="Unqualify lead" description="Unqualified leads drop out of the lists but stay searchable. You can reopen them later." fields={{ reason: '' }} onClose={() => setPanel(null)}
            submit={(f) => api.crm.leadStatus(l.id, 'unqualified', f.reason).then(update)}
            render={(f, set) => <Field label="Why"><Textarea rows={2} value={f.reason} onChange={(e) => set({ reason: e.target.value })} required maxLength={1000} placeholder="e.g. No budget this year; outside our regions" /></Field>} />
          <ConvertDialog open={panel === 'convert'} lead={l} onClose={() => setPanel(null)} onConverted={(r) => { onChanged(); onClose(); if (r.opportunityId) onOpenOpp(r.opportunityId); else onOpenAccount(r.accountId); }} />
        </div>
      )}
    </Dialog>
  );
}

function ConvertDialog({ open, lead, onClose, onConverted }: { open: boolean; lead: LeadDetail; onClose: () => void; onConverted: (r: { accountId: string; opportunityId: string | null }) => void }) {
  const accountDupes = lead.duplicates.filter((d) => d.kind === 'account');
  const [account, setAccount] = useState<string>('');
  const contacts = useAsync(() => (account ? api.crm.account(account).then((a) => (Array.isArray(a.contacts) ? a.contacts : [])) : Promise.resolve([])), [account]);
  return (
    <FormPanel open={open} wide title={`Convert ${lead.fullName}`} submitLabel="Convert" onClose={onClose}
      description="Creates (or reuses) the account and contact, and optionally opens an opportunity in qualifying. The lead's activities and campaign go with it."
      fields={{ contactId: '', createOpp: 'yes', title: `${lead.company}: `, estimatedValue: lead.estimatedValue ?? '', expectedAwardOn: '' }}
      submit={async (f) => {
        const r = await api.crm.convertLead(lead.id, {
          ...(account ? { accountId: account } : {}),
          ...(account && f.contactId ? { contactId: f.contactId } : {}),
          opportunity: f.createOpp === 'yes' ? { title: f.title, estimatedValue: f.estimatedValue || null, expectedAwardOn: f.expectedAwardOn || null } : null,
        });
        onConverted(r);
      }}
      render={(f, set) => (
        <>
          <Field label="Account" hint={accountDupes.length ? 'These existing accounts look like the same company.' : undefined}>
            <Select value={account} onChange={(e) => { setAccount(e.target.value); set({ contactId: '' }); }}>
              <option value="">Create a new account: {lead.company}</option>
              {accountDupes.map((d) => <option key={d.id} value={d.id}>Use existing: {d.name} ({d.why.toLowerCase()})</option>)}
            </Select>
          </Field>
          {account && (
            <Field label="Contact">
              <Select value={f.contactId} onChange={(e) => set({ contactId: e.target.value })}>
                <option value="">Create a new contact: {lead.fullName}</option>
                {contacts.data?.map((c) => <option key={c.id} value={c.id}>Use existing: {c.fullName}{c.jobTitle ? ` (${c.jobTitle})` : ''}</option>)}
              </Select>
            </Field>
          )}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.createOpp === 'yes'} onChange={(e) => set({ createOpp: e.target.checked ? 'yes' : '' })} /> Open an opportunity</label>
          {f.createOpp === 'yes' && (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Opportunity title" className="sm:col-span-3"><Input value={f.title} onChange={(e) => set({ title: e.target.value })} required maxLength={200} /></Field>
              <Field label="Estimated value (R)"><AmountInput value={f.estimatedValue} onChange={(v) => set({ estimatedValue: v })} /></Field>
              <Field label="Expected award"><Input type="date" value={f.expectedAwardOn} onChange={(e) => set({ expectedAwardOn: e.target.value })} /></Field>
            </div>
          )}
        </>
      )} />
  );
}

/** Log an activity against a client, opportunity or lead, optionally handing the follow-up to someone. */
export function ActivityForm({ open, target, onClose, onSaved }: { open: boolean; target: { customerId?: string; opportunityId?: string; leadId?: string }; onClose: () => void; onSaved: () => void }) {
  const people = useAsync(() => (open ? api.crm.quotas().then((q) => q.people) : Promise.resolve([])), [open]);
  return (
    <FormPanel open={open} title="Log activity" fields={{ kind: 'call', occurredOn: today(), summary: '', nextStep: '', followUpOn: '', assignedTo: '' }} onClose={onClose}
      submit={(f) =>
        api.crm
          .addActivity({ customerId: target.customerId ?? null, leadId: target.leadId ?? null, opportunityId: target.opportunityId ?? null, kind: f.kind as CrmActivity['kind'], occurredOn: f.occurredOn, summary: f.summary, nextStep: f.nextStep || null, followUpOn: f.followUpOn || null, assignedTo: f.followUpOn && f.assignedTo ? f.assignedTo : null })
          .then(onSaved)
      }
      render={(f, set) => (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Type"><Select value={f.kind} onChange={(e) => set({ kind: e.target.value })}>{['call', 'meeting', 'email', 'site_visit', 'note'].map((k) => <option key={k} value={k}>{sentence(k)}</option>)}</Select></Field>
            <Field label="Date"><Input type="date" value={f.occurredOn} max={today()} onChange={(e) => set({ occurredOn: e.target.value })} required /></Field>
          </div>
          <Field label="What happened"><Textarea rows={3} value={f.summary} onChange={(e) => set({ summary: e.target.value })} required maxLength={4000} /></Field>
          <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
            <Field label="Next step"><Input value={f.nextStep} onChange={(e) => set({ nextStep: e.target.value })} maxLength={500} /></Field>
            <Field label="Follow up by"><Input type="date" value={f.followUpOn} onChange={(e) => set({ followUpOn: e.target.value })} /></Field>
          </div>
          {f.followUpOn && (
            <Field label="Follow-up for" hint="Shows in their task list">
              <Select value={f.assignedTo} onChange={(e) => set({ assignedTo: e.target.value })}><option value="">Me</option>{people.data?.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}</Select>
            </Field>
          )}
        </>
      )} />
  );
}

// =========================================================================== tasks

export function TasksTab({ onOpenAccount }: { onOpenAccount: (id: string) => void }) {
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const tasks = useAsync(() => api.crm.tasks(scope === 'all' ? 'all' : undefined), [scope]);
  const action = useAction();
  const rows = tasks.data ?? [];
  const overdue = rows.filter((t) => t.overdue).length;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Select className="w-48" value={scope} onChange={(e) => setScope(e.target.value as 'mine' | 'all')}><option value="mine">My follow-ups</option><option value="all">Everyone’s</option></Select>
        {overdue > 0 && <StatusPill status="critical">{plural(overdue, 'overdue follow-up')}</StatusPill>}
      </div>
      {(tasks.error || action.error) && <Alert>{tasks.error ?? action.error}</Alert>}
      <Card padded={false}>
        {!tasks.data ? <div className="p-5"><Skeleton className="h-32" /></div> : rows.length === 0 ? <EmptyState icon={CheckCircle2} title="Nothing to follow up">Follow-ups appear here when an activity is logged with a follow-up date.</EmptyState> : (
          <Table>
            <thead><tr><Th>Due</Th><Th>For</Th><Th>Next step</Th>{scope === 'all' && <Th>Who</Th>}<Th /></tr></thead>
            <tbody>
              {rows.map((t) => (
                <Tr key={t.id}>
                  <Td>{t.overdue ? <StatusPill status="critical">{date(t.followUpOn!)}</StatusPill> : date(t.followUpOn!)}</Td>
                  <Td>{t.customerId ? <button className="font-medium text-brand hover:underline" onClick={() => onOpenAccount(t.customerId!)}>{t.customerName}</button> : <span className="font-medium">{t.leadLabel}</span>}</Td>
                  <Td className="text-ink-2">{t.nextStep ?? t.summary}</Td>
                  {scope === 'all' && <Td className="text-ink-2">{t.assignee}</Td>}
                  <Td right><Button size="sm" variant="secondary" icon={CheckCircle2} onClick={() => void action.run(async () => { await api.crm.followUpDone(t.id); await tasks.reload(); })}>Done</Button></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

// =========================================================================== opportunity extras

/** Contact roles, stage history, forecast category and next step, shown inside the opportunity. */
export function OppSalesPanel({ id, editable, onChanged }: { id: string; editable: boolean; onChanged: () => void }) {
  const ins = useAsync<OppInsights>(() => api.crm.insights(id), [id]);
  const [adding, setAdding] = useState(false);
  const action = useAction();
  const d = ins.data;
  if (!d) return <Skeleton className="h-24" />;
  // Won is fixed as closed; lost and no-bid are fixed as omitted (the history says which).
  const open = d.forecastCategory !== 'closed' && !d.history.some((h) => h.toStage === 'lost' || h.toStage === 'no_bid');
  const refresh = async () => { await ins.reload(); onChanged(); };
  return (
    <div className="space-y-4">
      {action.error && <Alert>{action.error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <div className="text-xs text-ink-3">Forecast category</div>
          {editable && open ? (
            <Select value={d.forecastCategory} onChange={(e) => void action.run(async () => { await api.crm.updateOpportunity(id, { forecastCategory: e.target.value as 'commit' }); await refresh(); })}>
              {['pipeline', 'best_case', 'commit', 'omitted'].map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            </Select>
          ) : <div>{CATEGORY_LABEL[d.forecastCategory]}</div>}
        </div>
        <div className="sm:col-span-2">
          <div className="text-xs text-ink-3">Next step</div>
          {editable ? (
            <Input
              defaultValue={d.nextStep ?? ''}
              maxLength={255}
              placeholder="What has to happen next?"
              onBlur={(e) => { const v = e.target.value.trim(); if (v !== (d.nextStep ?? '')) void action.run(async () => { await api.crm.updateOpportunity(id, { nextStep: v || null }); await refresh(); }); }}
            />
          ) : <div>{d.nextStep ?? '—'}</div>}
        </div>
      </div>
      <div>
        <div className="mb-1 flex items-center gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-3">Buying team</h4>
          {editable && <Button size="sm" variant="ghost" icon={Plus} onClick={() => setAdding(true)}>Add</Button>}
        </div>
        {d.contactRoles.length === 0 ? <p className="text-ink-3">Nobody yet. Add who decides, who signs and who evaluates.</p> : d.contactRoles.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-2 py-0.5">
            <span className="font-medium">{r.fullName}</span>
            <Badge tone={r.role === 'decision_maker' || r.role === 'economic_buyer' ? 'brand' : 'neutral'}>{ROLE_LABEL[r.role]}</Badge>
            {r.isPrimary && <Badge tone="good">Primary</Badge>}
            <span className="text-ink-3">{[r.jobTitle, r.email, r.phone].filter(Boolean).join(' · ')}</span>
            {editable && <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove ${r.fullName}`} className="ml-auto" onClick={() => void action.run(async () => { await api.crm.removeContactRole(r.id); await refresh(); })} />}
          </div>
        ))}
      </div>
      <div>
        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">Stage history · {plural(d.ageDays, 'day')} old</h4>
        <ol className="space-y-0.5">
          {d.history.map((h) => (
            <li key={h.id} className="flex flex-wrap gap-2">
              <span className="w-28 text-ink-3">{date(h.changedAt)}</span>
              <span>{h.fromStage ? `${sentence(h.fromStage)} → ` : 'Created in '}<span className="font-medium">{sentence(h.toStage)}</span></span>
              <span className="text-ink-3">{h.by ? `by ${h.by} · ` : ''}{plural(h.daysInStage, 'day')} in stage{h.amount ? ` · ${zar(h.amount)}` : ''}</span>
            </li>
          ))}
        </ol>
      </div>
      <FormPanel open={adding} title="Add to the buying team" fields={{ contactId: '', role: 'decision_maker', isPrimary: '' }} onClose={() => setAdding(false)}
        submit={async (f) => { await api.crm.addContactRole(id, { contactId: f.contactId, role: f.role as ContactRole['role'], isPrimary: f.isPrimary === 'yes' }); await refresh(); }}
        render={(f, set) => (
          <>
            <Field label="Contact" hint="Contacts at this account. Add new people on the account first.">
              <Select value={f.contactId} onChange={(e) => set({ contactId: e.target.value })} required>
                <option value="">Choose…</option>
                {d.accountContacts.filter((c) => !d.contactRoles.some((r) => r.contactId === c.id)).map((c) => <option key={c.id} value={c.id}>{c.fullName}{c.jobTitle ? ` (${c.jobTitle})` : ''}</option>)}
              </Select>
            </Field>
            <Field label="Role"><Select value={f.role} onChange={(e) => set({ role: e.target.value })}>{Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isPrimary === 'yes'} onChange={(e) => set({ isPrimary: e.target.checked ? 'yes' : '' })} /> Primary contact for this opportunity</label>
          </>
        )} />
    </div>
  );
}

// =========================================================================== campaigns

export function CampaignsTab({ me }: { me: Me }) {
  const list = useAsync(() => api.crm.campaigns(), []);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const editable = can(me, 'crm.edit');
  return (
    <div className="space-y-4">
      <div className="flex justify-end">{editable && <Button icon={Plus} onClick={() => setCreating(true)}>New campaign</Button>}</div>
      {list.error && <Alert>{list.error}</Alert>}
      <Card padded={false}>
        {!list.data ? <div className="p-5"><Skeleton className="h-32" /></div> : list.data.length === 0 ? <EmptyState icon={Megaphone} title="No campaigns yet">Track trade shows, mailers and site-visit days, and see the pipeline each one brings in.</EmptyState> : (
          <Table>
            <thead><tr><Th>Campaign</Th><Th>Status</Th><Th right>Members</Th><Th right>Responded</Th><Th right>Leads</Th><Th right>Pipeline</Th><Th right>Won</Th><Th right>Cost</Th><Th right>ROI</Th></tr></thead>
            <tbody>
              {list.data.map((c) => (
                <Tr key={c.id} onClick={() => setOpen(c.id)}>
                  <Td className="font-medium">{c.name}<div className="text-xs font-normal text-ink-3">{sentence(c.kind)}{c.startsOn ? ` · ${date(c.startsOn)}` : ''}</div></Td>
                  <Td><Badge tone={c.status === 'active' ? 'brand' : c.status === 'completed' ? 'good' : 'neutral'} dot>{sentence(c.status)}</Badge></Td>
                  <Td right>{c.results.members}</Td>
                  <Td right>{c.results.responded}{c.results.responseRate ? <span className="text-ink-3"> · {c.results.responseRate}%</span> : null}</Td>
                  <Td right>{c.results.leads}{c.results.convertedLeads ? <span className="text-ink-3"> · {c.results.convertedLeads} converted</span> : null}</Td>
                  <Td right>{zar(c.results.pipelineValue)}</Td>
                  <Td right>{zar(c.results.wonValue)}</Td>
                  <Td right>{zar(c.results.cost)}</Td>
                  <Td right className={cx(c.results.roi && Number(c.results.roi) < 0 && 'text-critical-ink')}>{c.results.roi ? `${c.results.roi}%` : '—'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <CampaignForm open={creating} onClose={() => setCreating(false)} onSaved={(c) => { void list.reload(); setOpen(c.id); }} />
      <CampaignDetailDialog id={open} editable={editable} onClose={() => setOpen(null)} onChanged={() => void list.reload()} />
    </div>
  );
}

function CampaignForm({ open, existing, onClose, onSaved }: { open: boolean; existing?: CampaignDetail; onClose: () => void; onSaved: (c: CampaignDetail) => void }) {
  return (
    <FormPanel open={open} wide title={existing ? `Edit ${existing.name}` : 'New campaign'} submitLabel={existing ? 'Save' : 'Add campaign'} onClose={onClose}
      fields={{ name: existing?.name ?? '', kind: existing?.kind ?? 'event', status: (existing?.status ?? 'planned') as string, startsOn: existing?.startsOn ?? '', endsOn: existing?.endsOn ?? '', budgetedCost: existing?.budgetedCost ?? '', actualCost: existing?.actualCost ?? '', expectedRevenue: existing?.expectedRevenue ?? '', description: existing?.description ?? '' }}
      submit={async (f) => {
        const body = { name: f.name, kind: f.kind, status: f.status as CampaignDetail['status'], startsOn: f.startsOn || null, endsOn: f.endsOn || null, budgetedCost: f.budgetedCost || null, actualCost: f.actualCost || null, expectedRevenue: f.expectedRevenue || null, description: f.description };
        onSaved(existing ? await api.crm.updateCampaign(existing.id, body) : await api.crm.addCampaign(body));
      }}
      render={(f, set) => (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Name" className="sm:col-span-3"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} required maxLength={200} /></Field>
            <Field label="Type"><Select value={f.kind} onChange={(e) => set({ kind: e.target.value })}>{['email', 'event', 'trade_show', 'webinar', 'advertising', 'referral', 'site_visit_day', 'other'].map((k) => <option key={k} value={k}>{sentence(k)}</option>)}</Select></Field>
            <Field label="Status"><Select value={f.status} onChange={(e) => set({ status: e.target.value })}>{['planned', 'active', 'completed', 'aborted'].map((k) => <option key={k} value={k}>{sentence(k)}</option>)}</Select></Field>
            <div />
            <Field label="Starts"><Input type="date" value={f.startsOn} onChange={(e) => set({ startsOn: e.target.value })} /></Field>
            <Field label="Ends"><Input type="date" value={f.endsOn} min={f.startsOn || undefined} onChange={(e) => set({ endsOn: e.target.value })} /></Field>
            <div />
            <Field label="Budget (R)"><AmountInput value={f.budgetedCost} onChange={(v) => set({ budgetedCost: v })} /></Field>
            <Field label="Actual cost (R)"><AmountInput value={f.actualCost} onChange={(v) => set({ actualCost: v })} /></Field>
            <Field label="Expected revenue (R)"><AmountInput value={f.expectedRevenue} onChange={(v) => set({ expectedRevenue: v })} /></Field>
          </div>
          <Field label="Description"><Textarea rows={2} value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={4000} /></Field>
        </>
      )} />
  );
}

function CampaignDetailDialog({ id, editable, onClose, onChanged }: { id: string | null; editable: boolean; onClose: () => void; onChanged: () => void }) {
  const [c, setC] = useState<CampaignDetail>();
  const [panel, setPanel] = useState<null | 'edit' | 'add'>(null);
  const action = useAction();
  const load = () => id && api.crm.campaign(id).then(setC);
  useEffect(() => { setC(undefined); void load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = async () => { await load(); onChanged(); };
  const r = c?.results;
  return (
    <Dialog open={id !== null} onClose={onClose} title={c?.name ?? 'Campaign'} description={c ? `${sentence(c.kind)} · ${sentence(c.status)} · owner ${c.ownerName}` : undefined} wide>
      {!c || !r ? <Skeleton className="h-48" /> : (
        <div className="space-y-4 text-sm">
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Members" icon={UsersIcon} value={String(r.members)} hint={r.responseRate ? `${r.responseRate}% responded` : 'no responses yet'} />
            <Stat label="Leads" icon={Flame} value={String(r.leads)} hint={`${r.convertedLeads} converted${r.costPerLead ? ` · ${zar(r.costPerLead)} each` : ''}`} />
            <Stat label="Pipeline" icon={Megaphone} value={zar(r.pipelineValue)} hint={plural(r.opportunities, 'opportunity', 'opportunities')} />
            <Stat label="Won" icon={CheckCircle2} value={zar(r.wonValue)} hint={r.roi ? `ROI ${r.roi}% on ${zar(r.cost)}` : `cost ${zar(r.cost)}`} />
          </div>
          {editable && (
            <div className="flex gap-1.5">
              <Button size="sm" variant="secondary" onClick={() => setPanel('edit')}>Edit</Button>
              <Button size="sm" variant="secondary" icon={Plus} onClick={() => setPanel('add')}>Add members</Button>
            </div>
          )}
          {action.error && <Alert>{action.error}</Alert>}
          {c.description && <p className="whitespace-pre-wrap text-ink-2">{c.description}</p>}
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">Members</h4>
            {c.members.length === 0 ? <p className="text-ink-3">None yet.</p> : (
              <div className="max-h-72 overflow-y-auto">
                {c.members.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-center gap-2 py-0.5">
                    <Badge>{m.kind === 'lead' ? 'Lead' : 'Contact'}</Badge>
                    <span className="font-medium">{m.name}</span>
                    <span className="text-ink-3">{m.company}</span>
                    <span className="ml-auto" />
                    {editable ? (
                      <Select className="w-32" value={m.status} onChange={(e) => void action.run(async () => { await api.crm.updateCampaignMember(m.id, e.target.value as typeof m.status); await refresh(); })}>
                        {['planned', 'sent', 'responded', 'attended'].map((s) => <option key={s} value={s}>{sentence(s)}</option>)}
                      </Select>
                    ) : <Badge>{sentence(m.status)}</Badge>}
                    {editable && <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Remove ${m.name}`} onClick={() => void action.run(async () => { await api.crm.removeCampaignMember(m.id); await refresh(); })} />}
                  </div>
                ))}
              </div>
            )}
          </div>
          {c.opportunities.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">Opportunities it sourced</h4>
              {c.opportunities.map((o) => <p key={o.id} className="py-0.5"><span className="font-mono text-xs text-ink-3">{o.number}</span> {o.title} · {sentence(o.stage)} · {zar(o.awardedValue ?? o.estimatedValue)}</p>)}
            </div>
          )}
          <CampaignForm open={panel === 'edit'} existing={c} onClose={() => setPanel(null)} onSaved={(n) => { setC(n); onChanged(); }} />
          <AddMembersDialog open={panel === 'add'} campaignId={c.id} onClose={() => setPanel(null)} onAdded={() => void refresh()} />
        </div>
      )}
    </Dialog>
  );
}

function AddMembersDialog({ open, campaignId, onClose, onAdded }: { open: boolean; campaignId: string; onClose: () => void; onAdded: () => void }) {
  const leads = useAsync(() => (open ? api.crm.leads() : Promise.resolve([] as Lead[])), [open]);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<string | null>(null);
  const action = useAction();
  useEffect(() => { if (open) { setPicked(new Set()); setResult(null); setQ(''); } }, [open]);
  const shown = (leads.data ?? []).filter((l) => `${l.fullName} ${l.company}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dialog open={open} onClose={onClose} title="Add leads to the campaign" description="People who opted out of marketing are skipped." wide>
      <div className="space-y-3 text-sm">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search open leads" />
        <div className="max-h-72 overflow-y-auto rounded-lg border border-line">
          {shown.map((l) => (
            <label key={l.id} className="flex items-center gap-2 border-b border-line px-3 py-1.5 last:border-0">
              <input type="checkbox" checked={picked.has(l.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(l.id); else n.delete(l.id); return n; })} />
              <span className="font-medium">{l.fullName}</span><span className="text-ink-3">{l.company}</span>
              {l.marketingOptOut && <Badge>Opted out</Badge>}
            </label>
          ))}
          {leads.data && shown.length === 0 && <p className="p-3 text-ink-3">No open leads match.</p>}
        </div>
        {action.error && <Alert>{action.error}</Alert>}
        {result && <Alert tone="good">{result}</Alert>}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button disabled={!picked.size} loading={action.busy} onClick={() => void action.run(async () => {
            const r = await api.crm.addCampaignMembers(campaignId, { leadIds: [...picked] });
            setResult(`Added ${r.added}${r.alreadyMembers ? `, ${r.alreadyMembers} already in` : ''}${r.optedOut ? `, ${r.optedOut} skipped (opted out)` : ''}.`);
            setPicked(new Set());
            onAdded();
          })}>Add {picked.size || ''}</Button>
        </div>
      </div>
    </Dialog>
  );
}

// =========================================================================== forecast

const monthLabel = (p: string) => new Date(`${p}T00:00:00`).toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' });

function ForecastRow({ label, cells, total }: { label: string; cells: ForecastCell[]; total: ForecastCell }) {
  const cell = (c: ForecastCell, k: string) => (
    <Td key={k} right className="align-top">
      <div className="num font-medium">{zar(c.closed)}</div>
      <div className="text-xs text-ink-3">commit {zar(c.commit)}</div>
      <div className="text-xs text-ink-3">best {zar(c.bestCase)} · pipe {zar(c.pipeline)}</div>
      {Number(c.quota) > 0 && (
        <div className={cx('mt-0.5 text-xs', Number(c.attainment) >= 100 ? 'text-good-ink' : 'text-ink-2')}>
          {c.attainment}% of {zar(c.quota)}
        </div>
      )}
    </Td>
  );
  return (
    <Tr>
      <Td className="font-medium align-top">{label}</Td>
      {cells.map((c, i) => cell(c, String(i)))}
      {cell(total, 'total')}
    </Tr>
  );
}

export function ForecastTab({ me }: { me: Me }) {
  const [from, setFrom] = useState(today().slice(0, 7));
  const [months, setMonths] = useState(3);
  const fc = useAsync(() => api.crm.forecast(from, months), [from, months]);
  const [quotas, setQuotas] = useState(false);
  const f = fc.data;
  const t = f?.team.total;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="month" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></Field>
        <Field label="Months"><Select value={String(months)} onChange={(e) => setMonths(Number(e.target.value))}>{[1, 3, 6, 12].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
        {can(me, 'crm.quotas') && <Button className="ml-auto" variant="secondary" onClick={() => setQuotas(true)}>Set quotas</Button>}
      </div>
      {fc.error && <Alert>{fc.error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Closed won" icon={CheckCircle2} value={t ? zar(t.closed) : '…'} hint={t && Number(t.quota) > 0 ? `${t.attainment}% of ${zar(t.quota)} quota` : 'no quota set'} />
        <Stat label="Commit" icon={Flame} value={t ? zar(t.commit) : '…'} hint="what the team says will close" />
        <Stat label="Best case" icon={Megaphone} value={t ? zar(t.bestCase) : '…'} hint="commit plus best case" />
        <Stat label="Gap to quota" icon={Route} value={t ? zar(t.gap) : '…'} hint={t ? `pipeline ${zar(t.pipeline)}` : undefined} />
      </div>
      <Card padded={false}>
        {!f ? <div className="p-5"><Skeleton className="h-40" /></div> : (
          <Table>
            <thead><tr><Th>Person</Th>{f.periods.map((p) => <Th key={p} right>{monthLabel(p)}</Th>)}<Th right>Total</Th></tr></thead>
            <tbody>
              <ForecastRow label="Team" cells={f.team.months} total={f.team.total} />
              {f.owners.map((o) => <ForecastRow key={o.ownerId} label={o.ownerName} cells={o.months} total={o.total} />)}
            </tbody>
          </Table>
        )}
      </Card>
      {f && f.undated.length > 0 && (
        <Alert tone="warning" title={`${plural(f.undated.length, 'open opportunity', 'open opportunities')} cannot be forecast`}>
          Give them an expected award or closing date: {f.undated.slice(0, 8).map((o) => `${o.number} ${o.title}`).join(' · ')}{f.undated.length > 8 ? ' …' : ''}
        </Alert>
      )}
      <p className="text-xs text-ink-3">Closed counts won deals in the month they closed. Open deals land in the month of their expected award (else the closing date). Best case includes commit; pipeline includes both. Set a deal’s category on the opportunity.</p>
      <QuotaDialog open={quotas} year={from.slice(0, 4)} onClose={() => setQuotas(false)} onSaved={() => void fc.reload()} />
    </div>
  );
}

function QuotaDialog({ open, year, onClose, onSaved }: { open: boolean; year: string; onClose: () => void; onSaved: () => void }) {
  const data = useAsync(() => (open ? api.crm.quotas(year) : Promise.resolve(null)), [open, year]);
  const [grid, setGrid] = useState<Record<string, string>>({});
  const action = useAction();
  const periods = useMemo(() => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}-01`), [year]);
  useEffect(() => {
    if (data.data) setGrid(Object.fromEntries(data.data.quotas.map((q) => [`${q.userId}|${q.period}`, q.amount])));
  }, [data.data]);
  const fillRow = (userId: string) => {
    const first = grid[`${userId}|${periods[0]}`];
    if (first) setGrid((g) => ({ ...g, ...Object.fromEntries(periods.map((p) => [`${userId}|${p}`, first])) }));
  };
  return (
    <Dialog open={open} onClose={onClose} title={`Sales quotas ${year}`} description="Monthly targets in Rand. Fill January and copy it across, then adjust." wide>
      {!data.data ? <Skeleton className="h-40" /> : (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <table className="text-xs">
              <thead><tr><th className="p-1 text-left">Person</th>{periods.map((p) => <th key={p} className="p-1">{monthLabel(p).split(' ')[0]}</th>)}<th /></tr></thead>
              <tbody>
                {data.data.people.map((u) => (
                  <tr key={u.id}>
                    <td className="whitespace-nowrap p-1 font-medium">{u.fullName}</td>
                    {periods.map((p) => (
                      <td key={p} className="p-0.5">
                        <input className="w-20 rounded border border-line bg-surface px-1 py-0.5 text-right" inputMode="decimal" value={grid[`${u.id}|${p}`] ?? ''} onChange={(e) => setGrid((g) => ({ ...g, [`${u.id}|${p}`]: e.target.value.replace(/[\sR,]/g, '') }))} />
                      </td>
                    ))}
                    <td><button className="p-1 text-ink-3 hover:text-ink" title="Copy January across" onClick={() => fillRow(u.id)}><Copy className="size-3.5" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {action.error && <Alert>{action.error}</Alert>}
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button icon={Save} loading={action.busy} onClick={() => void action.run(async () => {
              const quotas = Object.entries(grid).filter(([, v]) => v !== '').map(([k, amount]) => { const [userId, period] = k.split('|') as [string, string]; return { userId, period, amount }; });
              if (quotas.length) await api.crm.setQuotas(quotas);
              onSaved();
              onClose();
            })}>Save quotas</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

// =========================================================================== reports

function WinLossTable({ title, rows, names }: { title: string; rows: WinLossRow[]; names?: boolean }) {
  return (
    <Card padded={false}>
      <div className="px-5 pt-4"><CardHeader title={title} /></div>
      {rows.length === 0 ? <p className="px-5 pb-4 text-sm text-ink-3">Nothing closed in this period.</p> : (
        <Table>
          <thead><tr><Th /><Th right>Won</Th><Th right>Lost</Th><Th right>No bid</Th><Th right>Win %</Th><Th right>Won value</Th><Th right>Days</Th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Tr key={r.key}>
                <Td className="font-medium">{names ? r.key : sentence(r.key)}</Td>
                <Td right>{r.won}</Td><Td right>{r.lost}</Td><Td right>{r.noBid}</Td>
                <Td right>{r.winRate ? `${r.winRate}%` : '—'}</Td>
                <Td right>{zar(r.wonValue)}</Td>
                <Td right>{r.avgDaysToWin ?? '—'}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

export function ReportsTab() {
  const [from, setFrom] = useState(() => { const d = new Date(); d.setFullYear(d.getFullYear() - 1); return d.toISOString().slice(0, 10); });
  const rep = useAsync(() => api.crm.reports(from), [from]);
  const r = rep.data;
  return (
    <div className="space-y-6">
      <div className="flex items-end gap-3">
        <Field label="Since"><Input type="date" value={from} max={today()} onChange={(e) => e.target.value && setFrom(e.target.value)} /></Field>
      </div>
      {rep.error && <Alert>{rep.error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Sales velocity" icon={Route} value={r?.velocity.perMonth ? `${zar(r.velocity.perMonth)}/month` : '—'} hint="open deals × win rate × deal size ÷ cycle" />
        <Stat label="Win rate" icon={CheckCircle2} value={r?.velocity.winRate ? `${r.velocity.winRate}%` : '—'} hint="won ÷ (won + lost)" />
        <Stat label="Average won deal" icon={Megaphone} value={r?.velocity.avgWonValue ? zar(r.velocity.avgWonValue) : '—'} />
        <Stat label="Sales cycle" icon={Flame} value={r?.velocity.avgCycleDays ? plural(r.velocity.avgCycleDays, 'day') : '—'} hint="created to won, on average" />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Stage funnel" subtitle="Opportunities that reached each stage, and the share that moved on"
          table={{ columns: ['Stage', 'Reached', 'To next'], rows: (r?.funnel ?? []).map((s) => [sentence(s.stage), s.reached, s.toNext ? `${s.toNext}%` : '—']) }}>
          {!r ? <Skeleton className="h-32" /> : (
            <BarList rows={r.funnel.map((s) => ({ label: sentence(s.stage), value: s.reached, note: s.toNext ? `${s.toNext}% move on` : undefined }))} format={(v) => String(v)} colorFor={(i) => ORDINAL[Math.min(i, ORDINAL.length - 1)]!} />
          )}
        </ChartCard>
        <ChartCard title="Lead sources" subtitle="Leads created, and the share converted"
          table={{ columns: ['Source', 'Leads', 'Converted', 'Rate'], rows: (r?.leadSources ?? []).map((s) => [sentence(s.source), s.total, s.converted, s.conversionRate ? `${s.conversionRate}%` : '—']) }}>
          {!r ? <Skeleton className="h-32" /> : r.leadSources.length === 0 ? <p className="text-sm text-ink-3">No leads in this period.</p> : (
            <BarList rows={r.leadSources.map((s) => ({ label: sentence(s.source), value: s.total, note: `${s.converted} converted` }))} format={(v) => String(v)} />
          )}
        </ChartCard>
      </div>
      {r && (
        <>
          <div className="grid gap-6 xl:grid-cols-2">
            <WinLossTable title="Win/loss by source" rows={r.winLoss.source} />
            <WinLossTable title="Win/loss by sector" rows={r.winLoss.sector} />
            <WinLossTable title="Win/loss by owner" rows={r.winLoss.owner} names />
            <WinLossTable title="Losses by competitor" rows={r.winLoss.competitor} names />
          </div>
          {r.lossReasons.length > 0 && (
            <Card>
              <CardHeader title="Why we lose or do not bid" subtitle="Most common reasons recorded" />
              <BarList rows={r.lossReasons.map((x) => ({ label: x.reason, value: x.count }))} format={(v) => String(v)} />
            </Card>
          )}
        </>
      )}
    </div>
  );
}

// =========================================================================== lead routing

export function RoutingTab({ me }: { me: Me }) {
  const rules = useAsync(() => api.crm.rules(), []);
  const people = usePeople();
  const [editing, setEditing] = useState<AssignmentRule | 'new' | null>(null);
  const action = useAction();
  const editable = can(me, 'crm.settings');
  const name = (id: string) => people.data?.find((p) => p.id === id)?.fullName ?? 'Former user';
  const existing = editing && editing !== 'new' ? editing : undefined;
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <p className="max-w-3xl text-sm text-ink-2">New leads without an owner go to the first active rule that matches, lowest number first. Each rule shares its leads out in turn among its people. Leads no rule matches go to whoever created them.</p>
        {editable && <Button className="ml-auto shrink-0" icon={Plus} onClick={() => setEditing('new')}>New rule</Button>}
      </div>
      {(rules.error || action.error) && <Alert>{rules.error ?? action.error}</Alert>}
      <Card padded={false}>
        {!rules.data ? <div className="p-5"><Skeleton className="h-24" /></div> : rules.data.length === 0 ? <EmptyState icon={Route} title="No assignment rules">Every new lead goes to the person who adds it.</EmptyState> : (
          <Table>
            <thead><tr><Th right>#</Th><Th>Rule</Th><Th>When</Th><Th>Goes to</Th><Th>Active</Th>{editable && <Th />}</tr></thead>
            <tbody>
              {rules.data.map((r) => (
                <Tr key={r.id}>
                  <Td right>{r.priority}</Td>
                  <Td className="font-medium">{r.name}</Td>
                  <Td className="text-ink-2">{[r.sectors.length && `sector ${r.sectors.map(sentence).join(', ')}`, r.provinces.length && `province ${r.provinces.join(', ')}`, r.sources.length && `source ${r.sources.map(sentence).join(', ')}`].filter(Boolean).join('; ') || 'Any lead'}</Td>
                  <Td className="text-ink-2">{r.assignees.map(name).join(', ')}</Td>
                  <Td>{r.isActive ? <Badge tone="good" dot>On</Badge> : <Badge dot>Off</Badge>}</Td>
                  {editable && (
                    <Td right>
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>Edit</Button>
                        <Button size="sm" variant="ghost" icon={Trash2} aria-label={`Delete ${r.name}`} onClick={() => { if (window.confirm(`Delete the rule “${r.name}”?`)) void action.run(async () => { await api.crm.deleteRule(r.id); await rules.reload(); }); }} />
                      </div>
                    </Td>
                  )}
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <FormPanel open={editing !== null} wide title={existing ? `Edit ${existing.name}` : 'New assignment rule'} onClose={() => setEditing(null)}
        fields={{ name: existing?.name ?? '', priority: String(existing?.priority ?? 100), sectors: (existing?.sectors ?? []).join(','), provinces: (existing?.provinces ?? []).join(','), sources: (existing?.sources ?? []).join(','), assignees: (existing?.assignees ?? []).join(','), isActive: existing?.isActive === false ? '' : 'yes' }}
        submit={async (f) => {
          const split = (s: string) => s.split(',').filter(Boolean);
          const body = { name: f.name, priority: Number(f.priority) || 100, sectors: split(f.sectors), provinces: split(f.provinces), sources: split(f.sources), assignees: split(f.assignees), isActive: f.isActive === 'yes' };
          if (existing) await api.crm.updateRule(existing.id, body);
          else await api.crm.addRule(body);
          await rules.reload();
        }}
        render={(f, set) => {
          const list = (k: 'sectors' | 'provinces' | 'sources' | 'assignees') => (f[k] ? f[k].split(',') : []);
          const toggle = (k: 'sectors' | 'provinces' | 'sources' | 'assignees') => (v: string[] | undefined) => set({ [k]: (v ?? []).join(',') } as Partial<typeof f>);
          return (
            <>
              <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
                <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} required maxLength={120} placeholder="e.g. Mpumalanga mining" /></Field>
                <Field label="Order" hint="Lower runs first"><Input type="number" min={1} max={10000} value={f.priority} onChange={(e) => set({ priority: e.target.value })} /></Field>
              </div>
              <Field label="Sectors (none = any)"><MultiChips options={SECTORS} value={list('sectors')} onChange={toggle('sectors')} /></Field>
              <Field label="Provinces (none = any)"><MultiChips options={PROVINCES} value={list('provinces')} onChange={toggle('provinces')} labelFor={(s) => s} /></Field>
              <Field label="Sources (none = any)"><MultiChips options={LEAD_SOURCES} value={list('sources')} onChange={toggle('sources')} /></Field>
              <Field label="Share leads among"><MultiChips options={(people.data ?? []).map((p) => p.id)} value={list('assignees')} onChange={toggle('assignees')} labelFor={name} /></Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive === 'yes'} onChange={(e) => set({ isActive: e.target.checked ? 'yes' : '' })} /> Active</label>
            </>
          );
        }} />
    </div>
  );
}
