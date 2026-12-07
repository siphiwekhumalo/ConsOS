import { useEffect, useState } from 'react';
import { Copy, Link2, Plus, Trash2, Unlink } from 'lucide-react';
import type { Me } from '../../../api';
import { holds, jobsApi, type CoatingHeader, type InsulationHeader, type JobDetail, type JobRow, type JobScope, type LabourBlock, type Scaffold } from '../../../api-work';
import { date } from '../../../lib/format';
import { FormDialog } from '../../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select, Skeleton, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

const EDITABLE = ['draft', 'created', 'scoping_in_progress', 'estimate_in_progress', 'estimate_ready', 'validate_actual_scope', 'invoice_in_progress'];
const n3 = (v: string | number) => Number(v).toLocaleString('en-ZA', { maximumFractionDigits: 3 });
const INVOICE_TYPES = { bhd: 'Build, hire, dismantle', bh: 'Build and hire', hd: 'Hire and dismantle', h: 'Hire only' };

/** Everything captured on a job, with the editors for each kind of scope. */
export function ScopeEditors({ me, job, onChanged, onOpenJob }: { me: Me; job: JobDetail; onChanged: () => void; onOpenJob: (id: string) => void }) {
  const [scope, setScope] = useState<JobScope>();
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | { kind: 'scaffold'; item: Scaffold | null } | { kind: 'labour'; item: LabourBlock | null } | { kind: 'insulation'; item: InsulationHeader | null } | { kind: 'coating'; item: CoatingHeader | null } | { kind: 'copy' }>(null);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    void jobsApi.scope(job.id).then(setScope, (e) => setError(errorMessage(e)));
  }, [job.id, job.status]);
  const editable = holds(me, 'jobs.edit', ['owner', 'admin', 'project_manager', 'site_foreman']) && EDITABLE.includes(job.status);
  const update = (s: JobScope) => {
    setScope(s);
    onChanged();
  };
  const act = async (fn: () => Promise<JobScope>) => {
    try {
      update(await fn());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  if (!scope) return error ? <Alert>{error}</Alert> : <Skeleton className="h-48" />;
  const t = scope.totals;

  return (
    <div className="space-y-6">
      {error && <Alert>{error}</Alert>}
      {!editable && <Alert tone="info">The scope is read-only {EDITABLE.includes(job.status) ? 'for you' : `while the job is ${job.statusLabel.toLowerCase()}`}.</Alert>}
      <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <Total label="Scaffold volume" value={`${n3(t.volumeM3!)} m³`} />
        <Total label="Platform area" value={`${n3(t.areaM2!)} m²`} />
        <Total label="Tonnage" value={`${n3(t.tons!)} t`} />
        <Total label="Erect / dismantle" value={`${n3(t.erectManhours!)} / ${n3(t.dismantleManhours!)} h`} />
        <Total label="Insulation / coatings" value={`${n3(t.insulationAreaM2!)} / ${n3(t.coatingAreaM2!)} m²`} />
        <Total label="Labour" value={`${n3(t.labourHours!)} h`} />
      </div>
      {editable && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={Plus} onClick={() => setDialog({ kind: 'scaffold', item: null })}>Scaffold</Button>
          <Button size="sm" icon={Plus} variant="secondary" onClick={() => setDialog({ kind: 'labour', item: null })}>Labour</Button>
          <Button size="sm" icon={Plus} variant="secondary" onClick={() => setDialog({ kind: 'insulation', item: null })}>Insulation</Button>
          <Button size="sm" icon={Plus} variant="secondary" onClick={() => setDialog({ kind: 'coating', item: null })}>Coatings</Button>
          {holds(me, 'jobs.copy_scope', ['owner', 'admin', 'project_manager']) && <Button size="sm" icon={Copy} variant="ghost" onClick={() => setDialog({ kind: 'copy' })}>Copy from another job</Button>}
          {job.hasScope && <Button size="sm" icon={Trash2} variant="ghost" onClick={() => window.confirm('Remove all scope from this job?') && void act(() => jobsApi.clearScope(job.id))}>Clear scope</Button>}
        </div>
      )}

      {scope.scaffolds.length > 0 && (
        <Card padded={false}>
          <div className="p-5 pb-3">
            <CardHeader
              title={`Scaffolds (${scope.scaffolds.length})`}
              subtitle="Linked scaffolds are priced as one structure. Type, volume, tonnage, hire and manhours are worked out from the dimensions."
              actions={editable && picked.length > 0 && (
                <>
                  <Button size="sm" variant="secondary" icon={Link2} disabled={picked.length < 2} onClick={() => void act(() => jobsApi.linkScaffolds(job.id, picked, true)).then(() => setPicked([]))}>Link</Button>
                  <Button size="sm" variant="ghost" icon={Unlink} onClick={() => void act(() => jobsApi.linkScaffolds(job.id, picked, false)).then(() => setPicked([]))}>Unlink</Button>
                </>
              )}
            />
          </div>
          <Table>
            <thead><tr>{editable && <Th />}<Th>#</Th><Th>Type</Th><Th>L × W × H (m)</Th><Th className="text-right">m³</Th><Th className="text-right">m²</Th><Th className="text-right">t</Th><Th>Erect – dismantle</Th><Th>Invoice</Th><Th className="text-right">Manhours</Th></tr></thead>
            <tbody>
              {scope.scaffolds.map((s) => (
                <Tr key={s.id} onClick={editable ? () => setDialog({ kind: 'scaffold', item: s }) : undefined}>
                  {editable && <Td><input type="checkbox" aria-label={`Select scaffold ${s.idx}`} checked={picked.includes(s.id)} onClick={(e) => e.stopPropagation()} onChange={() => setPicked((p) => (p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id]))} /></Td>}
                  <Td>{s.idx}{s.linkedGroup && <Badge tone="brand" className="ml-1.5">Linked</Badge>}</Td>
                  <Td className="capitalize">{s.scaffoldType}{[s.confinedSpace && 'confined', s.cleaning && 'cleaning', s.corrosionProtection && 'corrosion'].filter(Boolean).map((x) => <Badge key={String(x)} className="ml-1">{x}</Badge>)}</Td>
                  <Td className="tabular-nums">{n3(s.length)} × {n3(s.width)} × {n3(s.height)}{Number(s.agl) > 0 && <span className="text-ink-3"> +{n3(s.agl)}</span>}</Td>
                  <Td className="text-right tabular-nums">{n3(s.volumeM3)}</Td>
                  <Td className="text-right tabular-nums">{n3(s.areaM2)}</Td>
                  <Td className="text-right tabular-nums">{n3(s.tons)}</Td>
                  <Td className="text-ink-2">{s.erectDate ? date(s.erectDate) : '—'} – {s.dismantleDate ? date(s.dismantleDate) : '—'} <span className="text-ink-3">({s.hireDays}d)</span></Td>
                  <Td className="text-ink-2">{s.invoiceType.toUpperCase()}</Td>
                  <Td className="text-right tabular-nums">{n3(s.budgetedManhours)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}

      {scope.labour.map((b) => (
        <Card key={b.id} padded={false}>
          <div className="p-5 pb-3">
            <CardHeader title={`Labour block ${b.idx}`} subtitle={`${date(b.startDate)} – ${date(b.endDate)}`} actions={editable && <><Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'labour', item: b })}>Edit</Button><Button size="sm" variant="ghost" icon={Trash2} onClick={() => void act(() => jobsApi.removeLabour(b.id))} aria-label="Remove block" /></>} />
          </div>
          <Table>
            <thead><tr><Th>Trade</Th><Th>Shift</Th><Th className="text-right">Headcount</Th><Th className="text-right">Days</Th><Th className="text-right">Hours per head</Th></tr></thead>
            <tbody>{b.slots.map((s) => <Tr key={s.id}><Td>{s.trade}</Td><Td className="capitalize">{s.shift}</Td><Td className="text-right">{s.qty}</Td><Td className="text-right">{s.days.length}</Td><Td className="text-right tabular-nums">{n3(s.days.reduce((a, d) => a + Number(d.hours), 0))}</Td></Tr>)}</tbody>
          </Table>
        </Card>
      ))}

      {scope.insulation.map((h) => (
        <Card key={h.id} padded={false}>
          <div className="p-5 pb-3">
            <CardHeader title={`Insulation · ${h.insulationSpec} ${h.thicknessMm} mm`} subtitle={[h.claddingSpec && `cladding ${h.claddingSpec}`, h.wrappingSpec && `wrapping ${h.wrappingSpec}`, h.scopeAction.replace(/_/g, ' '), h.service, h.isConfined && 'confined'].filter(Boolean).join(' · ')} actions={editable && <><Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'insulation', item: h })}>Edit</Button><Button size="sm" variant="ghost" icon={Trash2} onClick={() => void act(() => jobsApi.removeInsulation(h.id))} aria-label="Remove" /></>} />
          </div>
          <Table>
            <thead><tr><Th>Item</Th><Th>Section</Th><Th className="text-right">Qty</Th><Th className="text-right">m²</Th><Th className="text-right">m³</Th><Th className="text-right">Manhours</Th></tr></thead>
            <tbody>{h.items.map((i) => <Tr key={i.id}><Td>{i.description || (i.kind === 'equipment' ? i.shape : i.nominalSize) || i.kind}</Td><Td className="text-ink-2">{i.kind === 'equipment' ? i.shape : i.sectionType}</Td><Td className="text-right">{n3(i.qty)}</Td><Td className="text-right tabular-nums">{n3(i.areaM2)}</Td><Td className="text-right tabular-nums">{n3(i.volumeM3)}</Td><Td className="text-right tabular-nums">{n3(i.budgetedManhours)}</Td></Tr>)}</tbody>
          </Table>
        </Card>
      ))}

      {scope.coatings.map((h) => (
        <Card key={h.id} padded={false}>
          <div className="p-5 pb-3">
            <CardHeader title={`Coatings · ${h.cleaningTypes.join(', ') || 'no cleaning'}${h.pricingType === 'blast_and_paint' && h.paintSystem ? ` · ${h.paintSystem} × ${h.coats}` : ''}`} subtitle={[h.application, h.clientAir && 'client air', h.isConfined && 'confined', h.isFacility && 'facility'].filter(Boolean).join(' · ')} actions={editable && <><Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'coating', item: h })}>Edit</Button><Button size="sm" variant="ghost" icon={Trash2} onClick={() => void act(() => jobsApi.removeCoating(h.id))} aria-label="Remove" /></>} />
          </div>
          <Table>
            <thead><tr><Th>Item</Th><Th>Kind</Th><Th className="text-right">Qty</Th><Th className="text-right">m²</Th><Th className="text-right">Clean h</Th><Th className="text-right">Coat h</Th></tr></thead>
            <tbody>{h.items.map((i) => <Tr key={i.id}><Td>{i.description || i.section}</Td><Td className="capitalize text-ink-2">{i.kind} · {i.section.replace(/_/g, ' ')}</Td><Td className="text-right">{n3(i.qty)}</Td><Td className="text-right tabular-nums">{n3(i.areaM2)}</Td><Td className="text-right tabular-nums">{n3(i.cleanManhours)}</Td><Td className="text-right tabular-nums">{n3(i.coatManhours)}</Td></Tr>)}</tbody>
          </Table>
        </Card>
      ))}

      {!job.hasScope && scope.scaffolds.length === 0 && scope.labour.length === 0 && scope.insulation.length === 0 && scope.coatings.length === 0 && <Card><p className="text-sm text-ink-3">No scope captured yet.</p></Card>}

      <ScaffoldDialog job={job} item={dialog?.kind === 'scaffold' ? dialog.item : undefined} onClose={() => setDialog(null)} onSaved={update} />
      <LabourDialog job={job} item={dialog?.kind === 'labour' ? dialog.item : undefined} onClose={() => setDialog(null)} onSaved={update} />
      <InsulationDialog job={job} item={dialog?.kind === 'insulation' ? dialog.item : undefined} onClose={() => setDialog(null)} onSaved={update} />
      <CoatingDialog job={job} item={dialog?.kind === 'coating' ? dialog.item : undefined} onClose={() => setDialog(null)} onSaved={update} />
      <CopyDialog job={job} open={dialog?.kind === 'copy'} onClose={() => setDialog(null)} onSaved={update} onOpenJob={onOpenJob} />
    </div>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3 shadow-card">
      <div className="text-xs text-ink-3">{label}</div>
      <div className="mt-0.5 font-semibold tabular-nums text-ink">{value}</div>
    </div>
  );
}

// ============================================================================ scaffold

function ScaffoldDialog({ job, item, onClose, onSaved }: { job: JobDetail; item: Scaffold | null | undefined; onClose: () => void; onSaved: (s: JobScope) => void }) {
  const blank = { description: '', length: '', width: '', height: '', agl: '0', pfNumber: '1', platformLength: '', platformWidth: '', erectDate: '', dismantleDate: '', greenTagDate: '', invoiceType: 'bhd', dismantlePriority: '', cleaning: false, confinedSpace: false, corrosionProtection: false, dryRate: false, bonusDryRate: false, copies: '1' };
  const [f, setF] = useState(blank);
  useEffect(() => {
    if (item === undefined) return;
    setF(item ? { description: item.description, length: item.length, width: item.width, height: item.height, agl: item.agl, pfNumber: String(item.pfNumber), platformLength: item.platformLength ?? '', platformWidth: item.platformWidth ?? '', erectDate: item.erectDate ?? '', dismantleDate: item.dismantleDate ?? '', greenTagDate: item.greenTagDate ?? '', invoiceType: item.invoiceType, dismantlePriority: item.dismantlePriority ? String(item.dismantlePriority) : '', cleaning: item.cleaning, confinedSpace: item.confinedSpace, corrosionProtection: item.corrosionProtection, dryRate: item.dryRate, bonusDryRate: item.bonusDryRate, copies: '1' } : blank);
  }, [item]); // eslint-disable-line react-hooks/exhaustive-deps
  const invoicing = ['validate_actual_scope', 'invoice_in_progress'].includes(job.status);
  const body = () => ({
    description: f.description,
    length: f.length || '0',
    width: f.width || '0',
    height: f.height || '0',
    agl: f.agl || '0',
    pfNumber: Number(f.pfNumber || 1),
    platformLength: f.platformLength || null,
    platformWidth: f.platformWidth || null,
    erectDate: f.erectDate || null,
    dismantleDate: f.dismantleDate || null,
    greenTagDate: f.greenTagDate || null,
    invoiceType: f.invoiceType,
    cleaning: f.cleaning,
    confinedSpace: f.confinedSpace,
    corrosionProtection: f.corrosionProtection,
    dryRate: f.dryRate,
    bonusDryRate: f.bonusDryRate,
    ...(invoicing ? { dismantlePriority: f.dismantlePriority ? Number(f.dismantlePriority) : null } : {}),
  });
  const num = (k: keyof typeof f, label: string, hint?: string) => <Field label={label} hint={hint}><Input inputMode="decimal" value={String(f[k])} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>;
  return (
    <FormDialog
      open={item !== undefined}
      onClose={onClose}
      title={item ? `Scaffold ${item.idx}` : 'Add a scaffold'}
      description="Leave the dates blank to use the default lead time and hire period."
      submitLabel={item ? 'Save' : 'Add'}
      wide
      onSubmit={async () => {
        onSaved(item ? await jobsApi.updateScaffold(item.id, body()) : await jobsApi.addScaffold(job.id, { ...body(), copies: Number(f.copies || 1) }));
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Description" className="sm:col-span-4"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={300} placeholder="e.g. Access to valve V-101" /></Field>
        {num('length', 'Length (m)')}
        {num('width', 'Width (m)')}
        {num('height', 'Height (m)')}
        {num('agl', 'Above ground (m)', 'Base height')}
        {num('platformLength', 'Platform length', 'Blank = length')}
        {num('platformWidth', 'Platform width', 'Blank = width')}
        {num('pfNumber', 'Platforms')}
        {!item && num('copies', 'How many', 'Identical scaffolds, up to 50')}
        <Field label="Erect"><Input type="date" value={f.erectDate} onChange={(e) => setF({ ...f, erectDate: e.target.value })} /></Field>
        <Field label="Dismantle"><Input type="date" value={f.dismantleDate} min={f.erectDate || undefined} onChange={(e) => setF({ ...f, dismantleDate: e.target.value })} /></Field>
        <Field label="Green tag"><Input type="date" value={f.greenTagDate} min={f.erectDate || undefined} onChange={(e) => setF({ ...f, greenTagDate: e.target.value })} /></Field>
        <Field label="Invoice"><Select value={f.invoiceType} onChange={(e) => setF({ ...f, invoiceType: e.target.value })}>{Object.entries(INVOICE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        {invoicing && <Field label="Dismantle priority" hint="Override, invoicing only"><Select value={f.dismantlePriority} onChange={(e) => setF({ ...f, dismantlePriority: e.target.value })}><option value="">Worked out</option><option value="1">P1</option><option value="2">P2</option><option value="3">P3</option></Select></Field>}
        <div className="flex flex-wrap gap-4 text-sm sm:col-span-4">
          {(['confinedSpace', 'cleaning', 'corrosionProtection', 'dryRate', 'bonusDryRate'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5"><input type="checkbox" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} /> {({ confinedSpace: 'Confined space', cleaning: 'Cleaning', corrosionProtection: 'Corrosion protection', dryRate: 'Dry rate', bonusDryRate: 'Bonus dry rate' })[k]}</label>
          ))}
        </div>
      </div>
    </FormDialog>
  );
}

// ============================================================================ labour

function LabourDialog({ job, item, onClose, onSaved }: { job: JobDetail; item: LabourBlock | null | undefined; onClose: () => void; onSaved: (s: JobScope) => void }) {
  const [f, setF] = useState({ startDate: '', endDate: '', slots: [{ trade: '', shift: 'day', qty: '1', hoursPerDay: '8' }] });
  useEffect(() => {
    if (item === undefined) return;
    setF(item ? { startDate: item.startDate, endDate: item.endDate, slots: item.slots.map((s) => ({ trade: s.trade, shift: s.shift, qty: String(s.qty), hoursPerDay: s.days[0]?.hours ?? '8' })) } : { startDate: '', endDate: '', slots: [{ trade: '', shift: 'day', qty: '1', hoursPerDay: '8' }] });
  }, [item]);
  const setSlot = (i: number, k: string, v: string) => setF({ ...f, slots: f.slots.map((s, j) => (j === i ? { ...s, [k]: v } : s)) });
  return (
    <FormDialog
      open={item !== undefined}
      onClose={onClose}
      title={item ? `Labour block ${item.idx}` : 'Add labour'}
      description="Hours go on every weekday of the block; the overtime calendar splits them into normal, overtime and double time when priced."
      submitLabel="Save"
      wide
      onSubmit={async () => {
        const body = { startDate: f.startDate, endDate: f.endDate, slots: f.slots.filter((s) => s.trade.trim()).map((s) => ({ trade: s.trade.trim(), shift: s.shift, qty: Number(s.qty), hoursPerDay: Number(s.hoursPerDay) })) };
        onSaved(item ? await jobsApi.replaceLabour(item.id, body) : await jobsApi.addLabour(job.id, body));
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From"><Input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} required /></Field>
        <Field label="To"><Input type="date" value={f.endDate} min={f.startDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} required /></Field>
      </div>
      <div className="mt-4 space-y-2">
        {f.slots.map((s, i) => (
          <div key={i} className="grid grid-cols-[1fr_7rem_5rem_6rem_2rem] items-end gap-2">
            <Field label={i === 0 ? 'Trade' : ''}><Input value={s.trade} onChange={(e) => setSlot(i, 'trade', e.target.value)} placeholder="e.g. Scaffolder" /></Field>
            <Field label={i === 0 ? 'Shift' : ''}><Select value={s.shift} onChange={(e) => setSlot(i, 'shift', e.target.value)}><option value="day">Day</option><option value="night">Night</option></Select></Field>
            <Field label={i === 0 ? 'Heads' : ''}><Input inputMode="numeric" value={s.qty} onChange={(e) => setSlot(i, 'qty', e.target.value)} /></Field>
            <Field label={i === 0 ? 'Hours/day' : ''}><Input inputMode="decimal" value={s.hoursPerDay} onChange={(e) => setSlot(i, 'hoursPerDay', e.target.value)} /></Field>
            <button type="button" className="mb-2 text-ink-3 hover:text-critical-ink" aria-label="Remove trade" onClick={() => setF({ ...f, slots: f.slots.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></button>
          </div>
        ))}
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => setF({ ...f, slots: [...f.slots, { trade: '', shift: 'day', qty: '1', hoursPerDay: '8' }] })}>Trade</Button>
      </div>
    </FormDialog>
  );
}

// ============================================================================ insulation

type InsItem = { kind: 'piping' | 'equipment'; description: string; sectionType: string; nominalSize: string; shape: string; qty: string; lengthM: string; areaPerUnit: string; dimA: string; dimB: string; dimC: string };
const SHAPE_DIMS: Record<string, [string, string, string]> = { plate: ['length', 'width', ''], box: ['length', 'width', 'height'], shell: ['circ', 'height', ''], dome: ['radius', '', ''], cone: ['slantHeight', 'circLarge', 'circSmall'], end_cover: ['circ', 'width', ''], pump: ['', '', ''] };

function InsulationDialog({ job, item, onClose, onSaved }: { job: JobDetail; item: InsulationHeader | null | undefined; onClose: () => void; onSaved: (s: JobScope) => void }) {
  const blankItem: InsItem = { kind: 'piping', description: '', sectionType: 'straight', nominalSize: '', shape: 'plate', qty: '1', lengthM: '', areaPerUnit: '', dimA: '', dimB: '', dimC: '' };
  const [h, setH] = useState({ insulationSpec: '', claddingSpec: '', wrappingSpec: '', wrapQty: '0', thicknessMm: '50', service: 'hot', scopeAction: 'remove_and_install', isConfined: false, doubleTime: false });
  const [items, setItems] = useState<InsItem[]>([blankItem]);
  useEffect(() => {
    if (item === undefined) return;
    if (!item) {
      setH({ insulationSpec: '', claddingSpec: '', wrappingSpec: '', wrapQty: '0', thicknessMm: '50', service: 'hot', scopeAction: 'remove_and_install', isConfined: false, doubleTime: false });
      setItems([blankItem]);
      return;
    }
    setH({ insulationSpec: item.insulationSpec, claddingSpec: item.claddingSpec ?? '', wrappingSpec: item.wrappingSpec ?? '', wrapQty: String(item.wrapQty), thicknessMm: String(item.thicknessMm), service: item.service, scopeAction: item.scopeAction, isConfined: item.isConfined, doubleTime: item.doubleTime });
    setItems(item.items.map((i) => { const dims = SHAPE_DIMS[i.shape ?? ''] ?? ['', '', '']; return { kind: i.kind, description: i.description, sectionType: i.sectionType, nominalSize: i.nominalSize, shape: i.shape ?? 'plate', qty: i.qty, lengthM: i.lengthM ?? '', areaPerUnit: i.areaPerUnit ?? '', dimA: dims[0] ? (i.dims[dims[0]] ?? '') : '', dimB: dims[1] ? (i.dims[dims[1]] ?? '') : '', dimC: dims[2] ? (i.dims[dims[2]] ?? '') : '' }; }));
  }, [item]); // eslint-disable-line react-hooks/exhaustive-deps
  const setItem = (i: number, k: keyof InsItem, v: string) => setItems(items.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const body = () => ({
    insulationSpec: h.insulationSpec,
    claddingSpec: h.claddingSpec || null,
    wrappingSpec: h.wrappingSpec || null,
    wrapQty: Number(h.wrapQty),
    thicknessMm: Number(h.thicknessMm),
    service: h.service,
    scopeAction: h.scopeAction,
    isConfined: h.isConfined,
    doubleTime: h.doubleTime,
    items: items.map((i) => {
      const dims = SHAPE_DIMS[i.shape] ?? ['', '', ''];
      const d: Record<string, string> = {};
      if (dims[0] && i.dimA) d[dims[0]] = i.dimA;
      if (dims[1] && i.dimB) d[dims[1]] = i.dimB;
      if (dims[2] && i.dimC) d[dims[2]] = i.dimC;
      return i.kind === 'piping'
        ? { kind: 'piping', description: i.description, sectionType: i.sectionType, nominalSize: i.nominalSize, qty: i.qty || '0', lengthM: i.lengthM || null, areaPerUnit: i.areaPerUnit || null }
        : { kind: 'equipment', description: i.description, sectionType: 'straight', shape: i.shape, qty: i.qty || '0', dims: d };
    }),
  });
  return (
    <FormDialog open={item !== undefined} onClose={onClose} title={item ? 'Insulation' : 'Add insulation'} submitLabel="Save" wide onSubmit={async () => { onSaved(item ? await jobsApi.replaceInsulation(item.id, body()) : await jobsApi.addInsulation(job.id, body())); onClose(); }}>
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Insulation"><Input value={h.insulationSpec} onChange={(e) => setH({ ...h, insulationSpec: e.target.value })} required placeholder="e.g. Mineral wool" /></Field>
        <Field label="Thickness (mm)"><Input inputMode="numeric" value={h.thicknessMm} onChange={(e) => setH({ ...h, thicknessMm: e.target.value })} /></Field>
        <Field label="Cladding"><Input value={h.claddingSpec} onChange={(e) => setH({ ...h, claddingSpec: e.target.value })} placeholder="Optional" /></Field>
        <Field label="Wrapping"><Input value={h.wrappingSpec} onChange={(e) => setH({ ...h, wrappingSpec: e.target.value })} placeholder="Optional" /></Field>
        <Field label="Work"><Select value={h.scopeAction} onChange={(e) => setH({ ...h, scopeAction: e.target.value })}><option value="remove_and_install">Remove and install</option><option value="install_only">Install only</option><option value="remove_only">Remove only</option></Select></Field>
        <Field label="Service"><Select value={h.service} onChange={(e) => setH({ ...h, service: e.target.value })}><option value="hot">Hot</option><option value="cold">Cold</option></Select></Field>
        <Field label="Wraps"><Input inputMode="numeric" value={h.wrapQty} onChange={(e) => setH({ ...h, wrapQty: e.target.value })} /></Field>
        <div className="flex items-end gap-4 pb-2 text-sm"><label className="flex items-center gap-1.5"><input type="checkbox" checked={h.isConfined} onChange={(e) => setH({ ...h, isConfined: e.target.checked })} /> Confined</label><label className="flex items-center gap-1.5"><input type="checkbox" checked={h.doubleTime} onChange={(e) => setH({ ...h, doubleTime: e.target.checked })} /> Double time</label></div>
      </div>
      <div className="mt-4 space-y-2">
        {items.map((i, n) => (
          <div key={n} className="grid grid-cols-[7rem_1fr_6rem_5rem_6rem_6rem_2rem] items-end gap-2">
            <Field label={n === 0 ? 'Kind' : ''}><Select value={i.kind} onChange={(e) => setItem(n, 'kind', e.target.value)}><option value="piping">Piping</option><option value="equipment">Equipment</option></Select></Field>
            <Field label={n === 0 ? 'Description' : ''}><Input value={i.description} onChange={(e) => setItem(n, 'description', e.target.value)} /></Field>
            {i.kind === 'piping' ? (
              <>
                <Field label={n === 0 ? 'Section' : ''}><Select value={i.sectionType} onChange={(e) => setItem(n, 'sectionType', e.target.value)}>{['straight', 'elbow', 'tee', 'reducer', 'valve', 'flange', 'end_cap'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Select></Field>
                <Field label={n === 0 ? 'Qty' : ''}><Input inputMode="decimal" value={i.qty} onChange={(e) => setItem(n, 'qty', e.target.value)} /></Field>
                <Field label={n === 0 ? 'Length m' : ''}><Input inputMode="decimal" value={i.lengthM} disabled={i.sectionType !== 'straight'} onChange={(e) => setItem(n, 'lengthM', e.target.value)} /></Field>
                <Field label={n === 0 ? 'm² per m/ea' : ''}><Input inputMode="decimal" value={i.areaPerUnit} onChange={(e) => setItem(n, 'areaPerUnit', e.target.value)} /></Field>
              </>
            ) : (
              <>
                <Field label={n === 0 ? 'Shape' : ''}><Select value={i.shape} onChange={(e) => setItem(n, 'shape', e.target.value)}>{Object.keys(SHAPE_DIMS).map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Select></Field>
                <Field label={n === 0 ? 'Qty' : ''}><Input inputMode="decimal" value={i.qty} onChange={(e) => setItem(n, 'qty', e.target.value)} /></Field>
                <Field label={n === 0 ? 'Dimensions' : ''}><Input placeholder={SHAPE_DIMS[i.shape]?.[0] || '—'} disabled={!SHAPE_DIMS[i.shape]?.[0]} value={i.dimA} onChange={(e) => setItem(n, 'dimA', e.target.value)} /></Field>
                <Field label=""><Input placeholder={SHAPE_DIMS[i.shape]?.[1] || '—'} disabled={!SHAPE_DIMS[i.shape]?.[1]} value={i.dimB} onChange={(e) => setItem(n, 'dimB', e.target.value)} /></Field>
              </>
            )}
            <button type="button" className="mb-2 text-ink-3 hover:text-critical-ink" aria-label="Remove item" onClick={() => setItems(items.filter((_, j) => j !== n))}><Trash2 className="size-4" /></button>
          </div>
        ))}
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => setItems([...items, blankItem])}>Item</Button>
      </div>
    </FormDialog>
  );
}

// ============================================================================ coatings

type CoatItem = { kind: 'piping' | 'structural' | 'vessel'; section: string; description: string; qty: string; lengthM: string; diameterInch: string; areaPerMetre: string; heightM: string; widthM: string; manualArea: string };
const CLEANING = ['st2', 'st3', 'sa25', 'sa3', 'aluminium', 'glass', 'flush', 'chem_wash', 'degreasing'];
const SECTIONS = { piping: ['pipe', 'valve', 'flange', 'blind_flange'], structural: ['beam', 'channel', 'angle', 'handrail', 'cat_ladder'], vessel: ['plate', 'plate_both_sides', 'manual'] };

function CoatingDialog({ job, item, onClose, onSaved }: { job: JobDetail; item: CoatingHeader | null | undefined; onClose: () => void; onSaved: (s: JobScope) => void }) {
  const blankItem: CoatItem = { kind: 'piping', section: 'pipe', description: '', qty: '1', lengthM: '', diameterInch: '', areaPerMetre: '', heightM: '', widthM: '', manualArea: '' };
  const blankHeader = { cleaningTypes: ['sa25'], pricingType: 'blast_and_paint', application: 'spray', paintSystem: '', coats: '3', qtyBlast: '1', qtyPaint: '1', clientAir: false, isConfined: false, isFacility: false };
  const [h, setH] = useState(blankHeader);
  const [items, setItems] = useState<CoatItem[]>([blankItem]);
  useEffect(() => {
    if (item === undefined) return;
    if (!item) {
      setH(blankHeader);
      setItems([blankItem]);
      return;
    }
    setH({ cleaningTypes: item.cleaningTypes, pricingType: item.pricingType, application: item.application ?? '', paintSystem: item.paintSystem ?? '', coats: String(item.coats), qtyBlast: String(item.qtyBlast), qtyPaint: String(item.qtyPaint), clientAir: item.clientAir, isConfined: item.isConfined, isFacility: item.isFacility });
    setItems(item.items.map((i) => ({ kind: i.kind, section: i.section, description: i.description, qty: i.qty, lengthM: i.lengthM ?? '', diameterInch: i.diameterInch ?? '', areaPerMetre: i.areaPerMetre ?? '', heightM: i.heightM ?? '', widthM: i.widthM ?? '', manualArea: i.manualArea ?? '' })));
  }, [item]); // eslint-disable-line react-hooks/exhaustive-deps
  const setItem = (i: number, k: keyof CoatItem, v: string) => setItems(items.map((x, j) => (j === i ? { ...x, [k]: v, ...(k === 'kind' ? { section: SECTIONS[v as CoatItem['kind']][0]! } : {}) } : x)));
  const nul = (v: string) => v || null;
  const body = () => ({
    cleaningTypes: h.cleaningTypes,
    pricingType: h.pricingType,
    application: h.application || null,
    paintSystem: h.paintSystem || null,
    coats: Number(h.coats),
    qtyBlast: Number(h.qtyBlast),
    qtyPaint: Number(h.qtyPaint),
    clientAir: h.clientAir,
    isConfined: h.isConfined,
    isFacility: h.isFacility,
    items: items.map((i) => ({ kind: i.kind, section: i.section, description: i.description, qty: i.qty || '0', lengthM: nul(i.lengthM), diameterInch: nul(i.diameterInch), areaPerMetre: nul(i.areaPerMetre), heightM: nul(i.heightM), widthM: nul(i.widthM), manualArea: nul(i.manualArea), dims: i.section.startsWith('plate') && i.heightM && i.widthM ? { length: i.heightM, width: i.widthM } : {} })),
  });
  return (
    <FormDialog open={item !== undefined} onClose={onClose} title={item ? 'Coatings' : 'Add coatings'} submitLabel="Save" wide onSubmit={async () => { onSaved(item ? await jobsApi.replaceCoating(item.id, body()) : await jobsApi.addCoating(job.id, body())); onClose(); }}>
      <div className="grid gap-4 sm:grid-cols-4">
        <div className="sm:col-span-4">
          <div className="mb-1.5 text-[13px] font-medium text-ink">Cleaning</div>
          <div className="flex flex-wrap gap-2">{CLEANING.map((c) => <label key={c} className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-sm"><input type="checkbox" checked={h.cleaningTypes.includes(c)} onChange={() => setH({ ...h, cleaningTypes: h.cleaningTypes.includes(c) ? h.cleaningTypes.filter((x) => x !== c) : [...h.cleaningTypes, c] })} /> {c.toUpperCase().replace('_', ' ').replace('SA25', 'SA2.5')}</label>)}</div>
        </div>
        <Field label="Pricing"><Select value={h.pricingType} onChange={(e) => setH({ ...h, pricingType: e.target.value })}><option value="blast_and_paint">Blast and paint</option><option value="blast_only">Blast only</option></Select></Field>
        <Field label="Paint system"><Input value={h.paintSystem} onChange={(e) => setH({ ...h, paintSystem: e.target.value })} disabled={h.pricingType === 'blast_only'} /></Field>
        <Field label="Coats"><Input inputMode="numeric" value={h.coats} onChange={(e) => setH({ ...h, coats: e.target.value })} disabled={h.pricingType === 'blast_only'} /></Field>
        <Field label="Application"><Select value={h.application} onChange={(e) => setH({ ...h, application: e.target.value })}><option value="">—</option><option value="brush">Brush</option><option value="roller">Roller</option><option value="spray">Spray</option></Select></Field>
        <div className="flex items-end gap-4 pb-2 text-sm sm:col-span-4"><label className="flex items-center gap-1.5"><input type="checkbox" checked={h.clientAir} onChange={(e) => setH({ ...h, clientAir: e.target.checked })} /> Client air</label><label className="flex items-center gap-1.5"><input type="checkbox" checked={h.isConfined} onChange={(e) => setH({ ...h, isConfined: e.target.checked })} /> Confined</label><label className="flex items-center gap-1.5"><input type="checkbox" checked={h.isFacility} onChange={(e) => setH({ ...h, isFacility: e.target.checked })} /> Facility</label></div>
      </div>
      <div className="mt-4 space-y-2">
        {items.map((i, n) => (
          <div key={n} className="grid grid-cols-[7rem_7rem_1fr_5rem_5rem_5rem_5rem_2rem] items-end gap-2">
            <Field label={n === 0 ? 'Kind' : ''}><Select value={i.kind} onChange={(e) => setItem(n, 'kind', e.target.value)}><option value="piping">Piping</option><option value="structural">Structural</option><option value="vessel">Vessel</option></Select></Field>
            <Field label={n === 0 ? 'Section' : ''}><Select value={i.section} onChange={(e) => setItem(n, 'section', e.target.value)}>{SECTIONS[i.kind].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</Select></Field>
            <Field label={n === 0 ? 'Description' : ''}><Input value={i.description} onChange={(e) => setItem(n, 'description', e.target.value)} /></Field>
            <Field label={n === 0 ? 'Qty' : ''}><Input inputMode="decimal" value={i.qty} onChange={(e) => setItem(n, 'qty', e.target.value)} /></Field>
            {i.kind === 'vessel' ? (
              i.section === 'manual' ? <Field label={n === 0 ? 'm² each' : ''} className="col-span-3"><Input inputMode="decimal" value={i.manualArea} onChange={(e) => setItem(n, 'manualArea', e.target.value)} /></Field> : (
                <>
                  <Field label={n === 0 ? 'Length' : ''}><Input inputMode="decimal" value={i.heightM} onChange={(e) => setItem(n, 'heightM', e.target.value)} /></Field>
                  <Field label={n === 0 ? 'Width' : ''}><Input inputMode="decimal" value={i.widthM} onChange={(e) => setItem(n, 'widthM', e.target.value)} /></Field>
                  <span />
                </>
              )
            ) : (
              <>
                <Field label={n === 0 ? 'Length m' : ''}><Input inputMode="decimal" value={i.lengthM} onChange={(e) => setItem(n, 'lengthM', e.target.value)} /></Field>
                <Field label={n === 0 ? (i.kind === 'piping' ? 'Dia (in)' : 'H (m)') : ''}><Input inputMode="decimal" value={i.kind === 'piping' ? i.diameterInch : i.heightM} onChange={(e) => setItem(n, i.kind === 'piping' ? 'diameterInch' : 'heightM', e.target.value)} /></Field>
                <Field label={n === 0 ? (i.kind === 'piping' ? 'm²/m' : 'W (m)') : ''}><Input inputMode="decimal" value={i.kind === 'piping' ? i.areaPerMetre : i.widthM} onChange={(e) => setItem(n, i.kind === 'piping' ? 'areaPerMetre' : 'widthM', e.target.value)} /></Field>
              </>
            )}
            <button type="button" className="mb-2 text-ink-3 hover:text-critical-ink" aria-label="Remove item" onClick={() => setItems(items.filter((_, j) => j !== n))}><Trash2 className="size-4" /></button>
          </div>
        ))}
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => setItems([...items, blankItem])}>Item</Button>
      </div>
    </FormDialog>
  );
}

// ============================================================================ copy

function CopyDialog({ job, open, onClose, onSaved, onOpenJob }: { job: JobDetail; open: boolean; onClose: () => void; onSaved: (s: JobScope) => void; onOpenJob: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<JobRow[]>([]);
  const [from, setFrom] = useState('');
  const [mode, setMode] = useState<'add' | 'replace'>('add');
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void jobsApi.list({ q: q || undefined, siteId: job.place?.siteId }).then((r) => setFound(r.filter((x) => x.id !== job.id)), () => setFound([])), 250);
    return () => clearTimeout(t);
  }, [q, open, job.id, job.place?.siteId]);
  void onOpenJob;
  return (
    <FormDialog open={open} onClose={onClose} title="Copy scope from another job" description="Only from jobs on the same site. Measures are worked out again for this job; scaffold dates restart and links are dropped." submitLabel="Copy" onSubmit={async () => { if (!from) throw new Error('Choose a job to copy from'); onSaved(await jobsApi.copyScope(job.id, from, mode)); onClose(); }}>
      <div className="space-y-4">
        <Field label="Find a job"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job, work order…" /></Field>
        <Field label="Copy from"><Select value={from} onChange={(e) => setFrom(e.target.value)} required><option value="" disabled>Choose</option>{found.map((j) => <option key={j.id} value={j.id}>{j.ref} · {j.workOrder} · {j.statusLabel}</option>)}</Select></Field>
        <Field label="This job’s own scope"><Select value={mode} onChange={(e) => setMode(e.target.value as 'add' | 'replace')}><option value="add">Keep it and add the copy</option><option value="replace">Replace it with the copy</option></Select></Field>
      </div>
    </FormDialog>
  );
}
