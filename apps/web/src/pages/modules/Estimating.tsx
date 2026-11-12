import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Calculator, CheckCircle2, LayoutDashboard, Plus, Ruler, Settings, Sparkles, Trash2 } from 'lucide-react';
import { api, type EstimateHeader, type EstimatingSettings, type Me, type RateCategory, type RateItem, type RateItemInput, type Takeoff, type TakeoffSummary } from '../../api';
import { useSection } from '../../lib/section';
import { date, sentence, zar } from '../../lib/format';
import { FormDialog, useAction } from '../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, PageHeader, Select, Skeleton, Stat, StatusPill, Table, Tabs, Td, Textarea, Th, Tr, errorMessage } from '../../components/ui';

type Section = 'takeoffs' | 'settings';
const CATEGORIES: RateCategory[] = ['insulation', 'cladding', 'scaffolding', 'access', 'refractory', 'preliminaries', 'other'];
const MANAGERS = ['owner', 'admin', 'project_manager'];

/** Estimating: the unit-rate library and its build-ups, and takeoffs priced into estimates. */
export function Estimating({ me }: { me: Me }) {
  const [tab, setTab] = useSection<Section>('/estimating', me);
  const manager = MANAGERS.includes(me.user.role);
  return (
    <div>
      <PageHeader
        title="Estimating & takeoff"
        description="Build up unit rates from labour, materials, plant and subcontract, load them for the region, and price measured quantities straight into an estimate."
        eyebrow={<Badge tone="brand">Module 4</Badge>}
      />
      <Tabs<Section | ''>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: '', label: 'Rate library', icon: Calculator },
          { id: 'takeoffs', label: 'Takeoffs', icon: Ruler },
          ...(manager ? [{ id: 'settings' as Section, label: 'Labour, overhead & regions', icon: Settings }] : []),
        ]}
      />
      {tab === '' && <RateLibrary />}
      {tab === 'takeoffs' && <Takeoffs />}
      {tab === 'settings' && manager && <EstimatingSettingsCard />}
    </div>
  );
}

// ---------------------------------------------------------------- rate library

function RateLibrary() {
  const [region, setRegion] = useState('Gauteng');
  const [data, setData] = useState<{ region: string; settings: EstimatingSettings; items: RateItem[] }>();
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RateItem | 'new' | null>(null);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const load = () => api.estimating.rates(region).then(setData, (e) => setError(errorMessage(e)));
  useEffect(() => { void load(); }, [region]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = (data?.items ?? []).filter((i) => (!category || i.category === category) && (!q || `${i.code} ${i.description}`.toLowerCase().includes(q.toLowerCase())));
  const s = data?.settings;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Rates in the library" icon={Calculator} value={data ? String(data.items.filter((i) => i.isActive).length) : '…'} hint={data ? `${data.items.filter((i) => i.usedIn > 0).length} used in takeoffs` : ''} />
        <Stat label="Labour rate" icon={LayoutDashboard} value={s ? zar(s.labourRate, true) : '…'} hint="per hour, all-in" />
        <Stat label="Overhead and profit" icon={Settings} value={s ? `${Number(s.overheadPct)}% + ${Number(s.profitPct)}%` : '…'} hint="on cost, then on cost plus overhead" />
        <Stat label={`Loading for ${region}`} icon={Ruler} value={s ? `${s.regionLoadings[region] ?? 0}%` : '…'} hint="transport and logistics" />
      </div>
      <Card className="flex flex-wrap items-center gap-4">
        <span className="grid size-10 place-items-center rounded-lg bg-brand-soft text-brand-ink"><Sparkles className="size-5" /></span>
        <div className="min-w-60 flex-1">
          <div className="text-sm font-semibold text-ink">Tender BOQ from a PDF</div>
          <div className="text-[13px] text-ink-2">The AI agent extracts a client BOQ into an estimate's client lines; price our side from this library with a takeoff.</div>
        </div>
        <Link to="/agent/boq"><Button variant="secondary">BOQ extraction</Button></Link>
      </Card>
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        <div className="p-5 pb-4">
          <CardHeader
            title="Unit-rate library"
            subtitle="Cost rate = (labour + materials with waste + plant + subcontract) × regional loading × overhead. Sell rate adds profit."
            actions={
              <>
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search code or item" className="w-48" aria-label="Search" />
                <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-40" aria-label="Category"><option value="">All categories</option>{CATEGORIES.map((c) => <option key={c} value={c}>{sentence(c)}</option>)}</Select>
                <Select value={region} onChange={(e) => setRegion(e.target.value)} className="w-40" aria-label="Region">{Object.keys(s?.regionLoadings ?? { Gauteng: 0 }).map((r) => <option key={r} value={r}>{r}</option>)}</Select>
                <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>New rate</Button>
              </>
            }
          />
        </div>
        {!data ? <Skeleton className="m-5 h-48" /> : items.length === 0 ? <EmptyState icon={Calculator} title="No rates">Add the items you price most often: lagging per square metre, cladding, scaffold per cubic metre.</EmptyState> : (
          <div className="overflow-x-auto">
            <Table>
              <thead><tr><Th>Code</Th><Th>Item</Th><Th>Unit</Th><Th right>Labour h</Th><Th right>Materials</Th><Th right>Plant</Th><Th right>Subcontract</Th><Th right>Cost rate</Th><Th right>Sell rate</Th></tr></thead>
              <tbody>
                {items.map((i) => (
                  <Tr key={i.id} onClick={() => setEditing(i)} className={i.isActive ? undefined : 'opacity-50'}>
                    <Td mono>{i.code}</Td>
                    <Td><span className="font-medium">{i.description}</span><div className="text-xs text-ink-3">{sentence(i.category)}{i.usedIn ? ` · in ${i.usedIn} takeoff line${i.usedIn === 1 ? '' : 's'}` : ''}</div></Td>
                    <Td className="text-ink-2">{i.unit}</Td>
                    <Td right className="text-ink-2">{Number(i.labourHours)}</Td>
                    <Td right className="text-ink-2">{zar(i.buildUp.material, true)}</Td>
                    <Td right className="text-ink-2">{zar(i.plantCost, true)}</Td>
                    <Td right className="text-ink-2">{zar(i.subcontractCost, true)}</Td>
                    <Td right>{zar(i.buildUp.costRate, true)}</Td>
                    <Td right className="font-semibold">{zar(i.buildUp.sellRate, true)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </Card>
      <RateDialog rate={editing} region={region} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />
    </div>
  );
}

function RateDialog({ rate, region, onClose, onSaved }: { rate: RateItem | 'new' | null; region: string; onClose: () => void; onSaved: () => void }) {
  const existing = rate && rate !== 'new' ? rate : null;
  const blank: RateItemInput = { code: '', description: '', unit: 'm2', category: 'insulation', labourHours: '0', materialCost: '0', wastePct: '5', plantCost: '0', subcontractCost: '0', notes: '', isActive: true };
  const [f, setF] = useState<RateItemInput>(blank);
  useEffect(() => {
    if (!rate) return;
    setF(existing ? { code: existing.code, description: existing.description, unit: existing.unit, category: existing.category, labourHours: String(Number(existing.labourHours)), materialCost: existing.materialCost, wastePct: String(Number(existing.wastePct)), plantCost: existing.plantCost, subcontractCost: existing.subcontractCost, notes: existing.notes, isActive: existing.isActive } : blank);
  }, [rate]); // eslint-disable-line react-hooks/exhaustive-deps
  const num = (k: keyof RateItemInput, label: string, hint?: string) => (
    <Field label={label} hint={hint}><Input inputMode="decimal" value={String(f[k] ?? '')} onChange={(e) => setF({ ...f, [k]: e.target.value })} required pattern="\d{1,12}(\.\d{1,3})?" /></Field>
  );
  return (
    <FormDialog
      open={rate !== null}
      onClose={onClose}
      title={existing ? `${existing.code} · ${existing.description}` : 'New unit rate'}
      description={existing ? `Built up for ${region}: direct ${zar(existing.buildUp.direct, true)} → cost ${zar(existing.buildUp.costRate, true)} → sell ${zar(existing.buildUp.sellRate, true)} per ${existing.unit}` : 'Inputs are per unit. The build-up uses the labour rate, overhead, profit and regional loading under Labour, overhead & regions.'}
      submitLabel="Save"
      wide
      onSubmit={async () => {
        if (existing) await api.estimating.updateRate(existing.id, f);
        else await api.estimating.addRate(f);
        onSaved();
      }}
    >
      {existing && (
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3 text-[13px] sm:grid-cols-4">
          {(['labour', 'material', 'plant', 'subcontract'] as const).map((k) => <div key={k}><div className="text-xs capitalize text-ink-3">{k}</div><div className="num">{zar(existing.buildUp[k], true)}</div></div>)}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-6">
        <Field label="Code" className="sm:col-span-1"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required maxLength={30} /></Field>
        <Field label="Item" className="sm:col-span-3"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required maxLength={300} /></Field>
        <Field label="Unit" className="sm:col-span-1"><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} required maxLength={20} /></Field>
        <Field label="Category" className="sm:col-span-1"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as RateCategory })}>{CATEGORIES.map((c) => <option key={c} value={c}>{sentence(c)}</option>)}</Select></Field>
        <div className="sm:col-span-2">{num('labourHours', 'Labour hours', 'per unit')}</div>
        <div className="sm:col-span-2">{num('materialCost', 'Materials (R)', 'per unit, before waste')}</div>
        <div className="sm:col-span-2">{num('wastePct', 'Waste %')}</div>
        <div className="sm:col-span-3">{num('plantCost', 'Plant (R)', 'per unit')}</div>
        <div className="sm:col-span-3">{num('subcontractCost', 'Subcontract (R)', 'per unit')}</div>
        <Field label="Notes" className="sm:col-span-6"><Textarea rows={2} value={f.notes ?? ''} onChange={(e) => setF({ ...f, notes: e.target.value })} maxLength={2000} /></Field>
        {existing && <label className="flex items-center gap-2 text-sm sm:col-span-6"><input type="checkbox" checked={f.isActive ?? true} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active (inactive rates are kept for history but not offered in new takeoffs)</label>}
      </div>
    </FormDialog>
  );
}

// ---------------------------------------------------------------- takeoffs

function Takeoffs() {
  const [list, setList] = useState<TakeoffSummary[]>();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => api.estimating.takeoffs().then(setList, (e) => setError(errorMessage(e)));
  useEffect(() => { void load(); }, []);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-ink-2">Measure quantities from a drawing against the rate library, then price them into the estimate as lines with our tender rate and cost.</p>
        <Button className="shrink-0" icon={Plus} onClick={() => setAdding(true)}>New takeoff</Button>
      </div>
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        {!list ? <Skeleton className="m-5 h-40" /> : list.length === 0 ? <EmptyState icon={Ruler} title="No takeoffs yet">Start one for an estimate that is in intake or technical review.</EmptyState> : (
          <Table>
            <thead><tr><Th>Takeoff</Th><Th>Estimate</Th><Th>Region</Th><Th>Status</Th><Th right>Items</Th><Th right>Tender value</Th><Th right>Margin</Th></tr></thead>
            <tbody>
              {list.map((t) => (
                <Tr key={t.id} onClick={() => setOpen(t.id)}>
                  <Td className="font-medium">{t.title}{t.drawingRef && <div className="font-mono text-xs font-normal text-ink-3">{t.drawingRef}</div>}</Td>
                  <Td className="text-ink-2">{t.estimateRef} · {t.estimateTitle}</Td>
                  <Td className="text-ink-2">{t.region}</Td>
                  <Td>{t.status === 'priced' ? <StatusPill status="good">Priced {t.pricedAt ? date(t.pricedAt) : ''}</StatusPill> : <Badge tone="brand" dot>Measuring</Badge>}</Td>
                  <Td right>{t.lines}</Td>
                  <Td right>{zar(t.sell, true)}</Td>
                  <Td right className="text-ink-2">{t.marginPct ? `${t.marginPct}%` : '—'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <NewTakeoff open={adding} onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); void load(); setOpen(id); }} />
      <TakeoffDialog id={open} onClose={() => setOpen(null)} onChanged={() => void load()} />
    </div>
  );
}

function NewTakeoff({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [estimates, setEstimates] = useState<EstimateHeader[]>([]);
  const [regions, setRegions] = useState<string[]>(['Gauteng']);
  const [f, setF] = useState({ estimateId: '', title: '', drawingRef: '', region: 'Gauteng' });
  useEffect(() => {
    if (!open) return;
    void api.estimates().then((xs) => { const live = xs.filter((e) => e.stage === 'intake' || e.stage === 'technical_review'); setEstimates(live); setF({ estimateId: live[0]?.id ?? '', title: '', drawingRef: '', region: 'Gauteng' }); });
    void api.estimating.settings().then((s) => setRegions(Object.keys(s.regionLoadings)));
  }, [open]);
  return (
    <FormDialog open={open} onClose={onClose} title="New takeoff" description="Only estimates still in intake or technical review can take new lines." submitLabel="Start measuring" onSubmit={async () => { const t = await api.estimating.addTakeoff({ ...f, drawingRef: f.drawingRef || undefined }); onCreated(t.id); }}>
      {estimates.length === 0 ? <Alert tone="info">No estimate is in intake or technical review. Create one under Project Management › Estimates & baselines first.</Alert> : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Estimate" className="sm:col-span-2"><Select value={f.estimateId} onChange={(e) => setF({ ...f, estimateId: e.target.value })} required>{estimates.map((e) => <option key={e.id} value={e.id}>{e.ref} · {e.title}</option>)}</Select></Field>
          <Field label="Takeoff" className="sm:col-span-2"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={200} placeholder="e.g. Pipe rack 3 insulation" /></Field>
          <Field label="Drawing reference"><Input value={f.drawingRef} onChange={(e) => setF({ ...f, drawingRef: e.target.value })} maxLength={100} placeholder="e.g. ISO-3-118 rev C" /></Field>
          <Field label="Region (site location)"><Select value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })}>{regions.map((r) => <option key={r} value={r}>{r}</option>)}</Select></Field>
        </div>
      )}
    </FormDialog>
  );
}

function TakeoffDialog({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
  const [t, setT] = useState<Takeoff>();
  const [rates, setRates] = useState<RateItem[]>([]);
  const [line, setLine] = useState({ rateItemId: '', location: '', quantity: '' });
  const action = useAction();
  useEffect(() => {
    setT(undefined);
    action.setError(null);
    if (!id) return;
    void api.estimating.takeoff(id).then((x) => { setT(x); void api.estimating.rates(x.region).then((r) => { const active = r.items.filter((i) => i.isActive); setRates(active); setLine({ rateItemId: active[0]?.id ?? '', location: '', quantity: '' }); }); });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = (p: Promise<Takeoff>) => action.run(async () => { setT(await p); onChanged(); });
  const editable = t?.status === 'measuring';
  return (
    <Dialog open={id !== null} onClose={onClose} title={t ? t.title : 'Takeoff'} description={t ? `${t.estimateRef} · ${t.estimateTitle} · ${t.region}${t.drawingRef ? ` · ${t.drawingRef}` : ''}` : undefined} wide>
      {!t ? <Skeleton className="h-48" /> : (
        <div className="space-y-4 text-sm">
          {action.error && <Alert>{action.error}</Alert>}
          {editable && (
            <form className="grid gap-2 sm:grid-cols-[1fr_10rem_7rem_auto]" onSubmit={(e) => { e.preventDefault(); void apply(api.estimating.addLine(t.id, { rateItemId: line.rateItemId, location: line.location || undefined, quantity: line.quantity })).then(() => setLine({ ...line, location: '', quantity: '' })); }}>
              <Select value={line.rateItemId} onChange={(e) => setLine({ ...line, rateItemId: e.target.value })} aria-label="Rate" required>{rates.map((r) => <option key={r.id} value={r.id}>{r.code} · {r.description} ({r.unit}) {zar(r.buildUp.sellRate, true)}</option>)}</Select>
              <Input value={line.location} onChange={(e) => setLine({ ...line, location: e.target.value })} placeholder="Location" maxLength={200} aria-label="Location" />
              <Input value={line.quantity} onChange={(e) => setLine({ ...line, quantity: e.target.value })} placeholder="Qty" inputMode="decimal" pattern="\d{1,11}(\.\d{1,3})?" required aria-label="Quantity" />
              <Button type="submit" variant="secondary" icon={Plus}>Add</Button>
            </form>
          )}
          <div className="overflow-hidden rounded-lg border border-line">
            <Table>
              <thead><tr><Th>Item</Th><Th>Location</Th><Th right>Qty</Th><Th right>Cost rate</Th><Th right>Sell rate</Th><Th right>Tender value</Th>{editable && <Th />}</tr></thead>
              <tbody>
                {t.items.length === 0 && <tr><td colSpan={7} className="px-5 py-6 text-center text-ink-3">Nothing measured yet.</td></tr>}
                {t.items.map((i) => (
                  <Tr key={i.id}>
                    <Td><span className="font-mono text-xs text-ink-3">{i.code}</span> {i.description}</Td>
                    <Td className="text-ink-2">{i.location || '—'}</Td>
                    <Td right>{Number(i.quantity)} <span className="text-xs text-ink-3">{i.unit}</span></Td>
                    <Td right className="text-ink-2">{zar(i.costRate, true)}</Td>
                    <Td right>{zar(i.sellRate, true)}</Td>
                    <Td right className="font-medium">{zar(i.sell, true)}</Td>
                    {editable && <Td right><Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove line" onClick={() => void apply(api.estimating.removeLine(t.id, i.id))} /></Td>}
                  </Tr>
                ))}
                {t.items.length > 0 && <Tr className="font-semibold"><Td>Total</Td><Td /><Td /><Td right className="text-ink-2">{zar(t.totals.cost, true)}</Td><Td /><Td right>{zar(t.totals.sell, true)}</Td>{editable && <Td />}</Tr>}
              </tbody>
            </Table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-ink-2">Margin {zar(t.totals.margin, true)}{t.totals.marginPct ? ` (${t.totals.marginPct}% of tender)` : ''}</span>
            {editable ? (
              <Button icon={CheckCircle2} disabled={!t.items.length} loading={action.busy} onClick={() => void apply(api.estimating.price(t.id))}>Price into {t.estimateRef}</Button>
            ) : (
              <StatusPill status="good">Priced into {t.estimateRef}{t.pricedAt ? ` on ${date(t.pricedAt)}` : ''}</StatusPill>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- settings

function EstimatingSettingsCard() {
  const [s, setS] = useState<EstimatingSettings>();
  const [regions, setRegions] = useState<[string, string][]>([]);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string } | null>(null);
  useEffect(() => { void api.estimating.settings().then((x) => { setS(x); setRegions(Object.entries(x.regionLoadings).map(([k, v]) => [k, String(v)])); }); }, []);
  if (!s) return <Skeleton className="h-64" />;
  const save = async () => {
    setMsg(null);
    try {
      const next = await api.estimating.updateSettings({ labourRate: s.labourRate, overheadPct: s.overheadPct, profitPct: s.profitPct, regionLoadings: Object.fromEntries(regions.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), Number(v) || 0])) });
      setS(next);
      setMsg({ tone: 'good', text: 'Saved. Every rate in the library is rebuilt with these figures.' });
    } catch (err) {
      setMsg({ tone: 'critical', text: errorMessage(err) });
    }
  };
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Card className="space-y-4">
        <CardHeader title="Labour, overhead and profit" subtitle="Applied to every rate's build-up" />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Labour rate (R/h)" hint="all-in: wages, leave, PPE, supervision"><Input inputMode="decimal" value={s.labourRate} onChange={(e) => setS({ ...s, labourRate: e.target.value })} /></Field>
          <Field label="Overhead %"><Input inputMode="decimal" value={s.overheadPct} onChange={(e) => setS({ ...s, overheadPct: e.target.value })} /></Field>
          <Field label="Profit %"><Input inputMode="decimal" value={s.profitPct} onChange={(e) => setS({ ...s, profitPct: e.target.value })} /></Field>
        </div>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <div className="flex justify-end"><Button onClick={() => void save()}>Save</Button></div>
      </Card>
      <Card>
        <CardHeader title="Regional loadings" subtitle="% added to direct cost for transport, accommodation and logistics to site" actions={<Button size="sm" variant="ghost" icon={Plus} onClick={() => setRegions([...regions, ['', '0']])}>Region</Button>} />
        <div className="mt-3 space-y-2">
          {regions.map(([k, v], i) => (
            <div key={i} className="grid grid-cols-[1fr_7rem_auto] gap-2">
              <Input value={k} onChange={(e) => setRegions(regions.map((r, n) => (n === i ? [e.target.value, r[1]] : r)))} aria-label="Region" />
              <Input value={v} inputMode="decimal" onChange={(e) => setRegions(regions.map((r, n) => (n === i ? [r[0], e.target.value] : r)))} aria-label="Loading %" />
              <Button variant="ghost" icon={Trash2} aria-label="Remove region" onClick={() => setRegions(regions.filter((_, n) => n !== i))} />
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-ink-3">Saved with the button on the left.</p>
      </Card>
    </div>
  );
}
