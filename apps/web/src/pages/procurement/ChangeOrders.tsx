import { useEffect, useState } from 'react';
import { Check, FileDiff, Plus, Send, Trash2, Undo2, X } from 'lucide-react';
import { api, type ChangeOrder, type ChangeOrderInput, type ChangeOrders, type CostCategory, type Me, type OrderLine, type VariationView } from '../../api';
import { zar } from '../../lib/format';
import { AmountInput, FormDialog, useAction } from '../../components/forms';
import { Alert, Badge, Button, EmptyState, Field, Input, Select, Skeleton, Table, Td, Textarea, Th, Tr } from '../../components/ui';
import { CATEGORIES, StatusBadge, useCostCodes } from './shared';

export type ChangeTarget =
  | { kind: 'subcontract'; id: string; projectId: string; live: boolean }
  | { kind: 'po'; id: string; projectId: string; live: boolean; lines: OrderLine[] };

const DECIDERS = ['owner', 'admin', 'finance', 'project_manager'];

/**
 * The change orders on one subcontract or order: the value story (original,
 * approved, pending, revised), the register, and raising and deciding them.
 * Approval applies the change; `onApplied` lets the parent reload.
 */
export function ChangeOrdersPanel({ target, me, onApplied }: { target: ChangeTarget; me: Me; onApplied: () => void }) {
  const [data, setData] = useState<ChangeOrders>();
  const [raising, setRaising] = useState(false);
  const [deciding, setDecidingState] = useState<{ co: ChangeOrder; to: 'approved' | 'rejected' } | null>(null);
  const [note, setNote] = useState('');
  const setDeciding = (d: typeof deciding) => { setNote(''); setDecidingState(d); };
  const action = useAction();
  const filter = target.kind === 'subcontract' ? { subcontractId: target.id } : { poId: target.id };
  useEffect(() => { setData(undefined); void api.procurement.changeOrders(filter).then(setData); }, [target.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = (d: ChangeOrders, applied = false) => { setData(d); if (applied) onApplied(); };
  const canDecide = DECIDERS.includes(me.user.role);

  if (!data) return <Skeleton className="h-24" />;
  const s = data.story;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <div className="text-sm font-semibold">Change orders</div>
          <div className="text-xs text-ink-3">{target.kind === 'subcontract' ? 'The value of an active subcontract changes only through an approved change order.' : 'An approved order changes only through an approved change order.'}</div>
        </div>
        {s && (
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
            <Fig label="Original" value={s.originalValue} />
            <Fig label="Approved changes" value={s.approvedChanges} signed />
            <Fig label="Revised" value={s.revisedValue} strong />
            {s.pendingChanges !== '0.00' && <Fig label="Pending" value={s.pendingChanges} signed tone="text-warning" />}
          </dl>
        )}
        {target.live && <Button className="ml-auto" size="sm" variant="secondary" icon={Plus} onClick={() => setRaising(true)}>New change order</Button>}
      </div>
      {action.error && <Alert>{action.error}</Alert>}
      {data.changes.length === 0 ? (
        <EmptyState icon={FileDiff} title="No change orders" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <Table>
            <thead><tr><Th>Ref</Th><Th>Change</Th><Th>Status</Th><Th right>Amount</Th><Th /></tr></thead>
            <tbody>
              {data.changes.map((co) => (
                <Tr key={co.id}>
                  <Td mono>{co.ref}</Td>
                  <Td>
                    <div className="font-medium">{co.description}</div>
                    {co.lines.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-xs text-ink-3">
                        {co.lines.map((l) => (
                          <li key={l.id}>{l.lineNo ? `Line ${l.lineNo}` : 'New line'}: {l.description} · {Number(l.quantity)} {l.unit ?? ''} @ {zar(l.unitPrice, true)}{l.costCode ? ` · ${l.costCode}` : ''}</li>
                        ))}
                      </ul>
                    )}
                    {co.variation && <div className="mt-1"><Badge tone="brand">for {co.variation.ref}</Badge></div>}
                    {co.decisionNote && <div className="mt-1 text-xs text-ink-3">“{co.decisionNote}”</div>}
                  </Td>
                  <Td><StatusBadge status={co.status} /></Td>
                  <Td right className={Number(co.amount) < 0 ? 'text-critical' : ''}>{signed(co.amount)}</Td>
                  <Td className="text-right">
                    <div className="flex justify-end gap-1">
                      {co.status === 'draft' && (
                        <>
                          <Button size="sm" variant="ghost" icon={Trash2} aria-label="Delete" onClick={() => void action.run(async () => done(await api.procurement.deleteChangeOrder(co.id)))} />
                          <Button size="sm" variant="secondary" icon={Send} onClick={() => void action.run(async () => done(await api.procurement.transitionChangeOrder(co.id, { to: 'submitted' })))}>Submit</Button>
                        </>
                      )}
                      {co.status === 'submitted' && (
                        <>
                          <Button size="sm" variant="ghost" icon={Undo2} aria-label="Back to draft" title="Back to draft" onClick={() => void action.run(async () => done(await api.procurement.transitionChangeOrder(co.id, { to: 'draft' })))} />
                          {canDecide && co.createdBy !== me.user.id && (
                            <>
                              <Button size="sm" variant="ghost" icon={X} onClick={() => setDeciding({ co, to: 'rejected' })}>Reject</Button>
                              <Button size="sm" icon={Check} onClick={() => setDeciding({ co, to: 'approved' })}>Approve</Button>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      <RaiseChangeOrder target={target} me={me} open={raising} onClose={() => setRaising(false)} onDone={(d) => done(d)} />
      <FormDialog
        open={deciding !== null}
        onClose={() => setDeciding(null)}
        title={deciding ? `${deciding.to === 'approved' ? 'Approve' : 'Reject'} ${deciding.co.ref}` : ''}
        description={deciding?.to === 'approved' ? `${signed(deciding.co.amount)} excl. VAT is applied to the ${target.kind === 'subcontract' ? 'subcontract value' : 'order lines and totals'} straight away. This cannot be undone; raise another change order to reverse it.` : 'Rejected change orders stay on record.'}
        submitLabel={deciding?.to === 'approved' ? 'Approve and apply' : 'Reject'}
        onSubmit={async () => {
          const d = await api.procurement.transitionChangeOrder(deciding!.co.id, { to: deciding!.to, note: note.trim() || undefined });
          done(d, deciding!.to === 'approved');
        }}
      >
        <Field label={deciding?.to === 'rejected' ? 'Reason' : 'Note (optional)'}>
          <Textarea rows={2} value={note} required={deciding?.to === 'rejected'} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </FormDialog>
    </div>
  );
}

function Fig({ label, value, signed: s, strong, tone }: { label: string; value: string; signed?: boolean; strong?: boolean; tone?: string }) {
  return (
    <div>
      <dt className="text-ink-3">{label}</dt>
      <dd className={`num ${strong ? 'font-semibold text-ink' : 'text-ink-2'} ${tone ?? ''}`}>{s ? signed(value) : zar(value, true)}</dd>
    </div>
  );
}

const signed = (v: string) => (Number(v) > 0 ? `+${zar(v, true)}` : zar(v, true));

type LineDraft = { poLineId: string | null; description: string; unit: string; quantity: string; unitPrice: string; costCodeId: string; category: CostCategory; vatRate: '0' | '15' };

function RaiseChangeOrder({ target, me, open, onClose, onDone }: { target: ChangeTarget; me: Me; open: boolean; onClose: () => void; onDone: (d: ChangeOrders) => void }) {
  const { codes, ensure } = useCostCodes();
  const [f, setF] = useState({ description: '', amount: '', variationId: '' });
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [variations, setVariations] = useState<VariationView[]>([]);
  useEffect(() => {
    if (!open) return;
    setF({ description: '', amount: '', variationId: '' });
    setLines([]);
    ensure(target.projectId);
    // Tie the change to a client variation when Finance & CVR is on.
    if (me.modules.includes('mod_finance')) void api.controls(target.projectId).then((c) => setVariations(c.variations.filter((v) => v.status !== 'rejected'))).catch(() => setVariations([]));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const poLines = target.kind === 'po' ? target.lines : [];
  const setLine = (i: number, patch: Partial<LineDraft>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const delta = lines.reduce((t, l) => {
    const now = Number(l.quantity || 0) * Number(l.unitPrice || 0);
    const cur = poLines.find((x) => x.id === l.poLineId);
    return t + now - (cur ? Number(cur.quantity) * Number(cur.unitPrice) : 0);
  }, 0);

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      wide={target.kind === 'po'}
      title="New change order"
      description={target.kind === 'subcontract' ? 'A change in the subcontract value, excl. VAT. Negative for an omission.' : 'Change the quantity or price of existing lines, or add lines. Quantities cannot go below what has been received.'}
      submitLabel="Save draft"
      onSubmit={async () => {
        const body: ChangeOrderInput = { description: f.description, variationId: f.variationId || null };
        if (target.kind === 'subcontract') Object.assign(body, { subcontractId: target.id, amount: f.amount });
        else
          Object.assign(body, {
            poId: target.id,
            lines: lines.map((l) => (l.poLineId ? { poLineId: l.poLineId, quantity: l.quantity, unitPrice: l.unitPrice } : { description: l.description, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice, vatRate: l.vatRate, costCodeId: l.costCodeId, category: l.category })),
          });
        onDone(await api.procurement.addChangeOrder(body));
      }}
    >
      <Field label="What is changing and why"><Textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required maxLength={2000} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {target.kind === 'subcontract' && <Field label="Change in value (R, excl. VAT)"><AmountInput value={f.amount} onChange={(amount) => setF({ ...f, amount })} allowNegative required /></Field>}
        {variations.length > 0 && (
          <Field label="For variation" hint="Optional: the client change this passes on">
            <Select value={f.variationId} onChange={(e) => setF({ ...f, variationId: e.target.value })}>
              <option value="">None</option>
              {variations.map((v) => <option key={v.id} value={v.id}>{v.ref} · {v.title} ({v.status})</option>)}
            </Select>
          </Field>
        )}
      </div>
      {target.kind === 'po' && (
        <div className="space-y-2">
          {lines.map((l, i) => {
            const cur = poLines.find((x) => x.id === l.poLineId);
            return (
              <div key={i} className="grid items-end gap-2 rounded-lg border border-line p-2 sm:grid-cols-[1.8fr_0.7fr_0.9fr_auto]">
                {cur ? (
                  <div className="text-sm"><div className="font-medium">Line {cur.lineNo}: {cur.description}</div><div className="text-xs text-ink-3">Now {Number(cur.quantity)} {cur.unit} @ {zar(cur.unitPrice, true)} · {Number(cur.received)} received</div></div>
                ) : (
                  <div className="grid grid-cols-[1fr_4.5rem] gap-2">
                    <Field label="New line"><Input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} required maxLength={300} placeholder="Description" /></Field>
                    <Field label="Unit"><Input value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} required maxLength={20} /></Field>
                  </div>
                )}
                <Field label="Quantity"><Input inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} required pattern="\d{1,15}(\.\d{1,3})?" /></Field>
                <Field label="Unit price"><AmountInput value={l.unitPrice} onChange={(unitPrice) => setLine(i, { unitPrice })} required /></Field>
                <Button type="button" size="sm" variant="ghost" icon={Trash2} aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))} />
                {!cur && (
                  <div className="grid grid-cols-2 gap-2 sm:col-span-3">
                    <Field label="Cost code">
                      <Select value={l.costCodeId} onChange={(e) => setLine(i, { costCodeId: e.target.value })} required>
                        <option value="">Choose…</option>
                        {(codes[target.projectId] ?? []).map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
                      </Select>
                    </Field>
                    <Field label="Category">
                      <Select value={l.category} onChange={(e) => setLine(i, { category: e.target.value as CostCategory })}>
                        {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                      </Select>
                    </Field>
                  </div>
                )}
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2">
            <Select className="w-auto" value="" onChange={(e) => {
              const cur = poLines.find((x) => x.id === e.target.value);
              if (cur) setLines([...lines, { poLineId: cur.id, description: '', unit: cur.unit, quantity: String(Number(cur.quantity)), unitPrice: cur.unitPrice, costCodeId: '', category: 'material', vatRate: '15' }]);
            }}>
              <option value="">Change a line…</option>
              {poLines.filter((x) => !lines.some((l) => l.poLineId === x.id)).map((x) => <option key={x.id} value={x.id}>Line {x.lineNo}: {x.description}</option>)}
            </Select>
            <Button type="button" size="sm" variant="ghost" icon={Plus} onClick={() => setLines([...lines, { poLineId: null, description: '', unit: 'ea', quantity: '', unitPrice: '', costCodeId: '', category: 'material', vatRate: '15' }])}>Add a new line</Button>
            <span className="ml-auto text-sm">Change <span className="num font-semibold">{signed(delta.toFixed(2))}</span> excl. VAT</span>
          </div>
        </div>
      )}
    </FormDialog>
  );
}
