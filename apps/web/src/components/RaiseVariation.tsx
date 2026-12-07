import { useEffect, useState } from 'react';
import { FileSignature } from 'lucide-react';
import { api, type LinkedVariation, type Me, type VariationSourceKind } from '../api';
import { FormDialog, AmountInput } from './forms';
import { Badge, Button, Field, Input } from './ui';

/** Who can raise variations: the controls (Finance & CVR) module, and a commercial role. */
export function canRaiseVariations(me: Me) {
  if (!me.modules.includes('mod_finance')) return false;
  return me.permissions ? me.permissions.includes('controls.edit') : ['owner', 'admin', 'project_manager', 'finance'].includes(me.user.role);
}

export interface VariationSource {
  kind: VariationSourceKind;
  id: string;
  ref: string;
  subject: string;
  projectId: string;
}

/**
 * One click from an RFI, site instruction or issue to a draft variation. The
 * title, description, notice date and time impact come from the source; the
 * money can be added now or later on the variation.
 */
export function RaiseVariationDialog({ source, onClose, onDone }: { source: VariationSource | null; onClose: () => void; onDone: (ref: string) => void }) {
  const [f, setF] = useState({ ref: '', valueClaimed: '', costEstimate: '', timeBarDays: '' });
  useEffect(() => { if (source) setF({ ref: '', valueClaimed: '', costEstimate: '', timeBarDays: '' }); }, [source]);
  return (
    <FormDialog
      open={source !== null}
      onClose={onClose}
      title={source ? `Raise a variation from ${source.ref}` : 'Raise a variation'}
      description={source ? `“${source.subject}” becomes a draft variation, dated and described from the ${source.kind === 'issue' ? 'issue' : source.kind === 'rfi' ? 'RFI' : 'instruction'}, and linked back to it.` : undefined}
      submitLabel="Raise variation"
      onSubmit={async () => {
        const r = await api.variationFromSource(source!.projectId, {
          kind: source!.kind,
          sourceId: source!.id,
          ref: f.ref.trim() || undefined,
          valueClaimed: f.valueClaimed || undefined,
          costEstimate: f.costEstimate || undefined,
          timeBarDays: f.timeBarDays ? Number(f.timeBarDays) : null,
        });
        onDone(r.created.ref);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Reference" hint="Leave blank for the next VO number"><Input value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} maxLength={30} placeholder="VO-…" /></Field>
        <Field label="Notice period (days)" hint="Contractual time bar, e.g. 56 under NEC"><Input type="number" min={1} max={365} value={f.timeBarDays} onChange={(e) => setF({ ...f, timeBarDays: e.target.value })} /></Field>
        <Field label="Value claimed" hint="Optional: price it later"><AmountInput value={f.valueClaimed} onChange={(v) => setF({ ...f, valueClaimed: v })} allowNegative /></Field>
        <Field label="Our cost estimate" hint="Optional"><AmountInput value={f.costEstimate} onChange={(v) => setF({ ...f, costEstimate: v })} allowNegative /></Field>
      </div>
    </FormDialog>
  );
}

/** The variation a source became, or the button to raise one. */
export function VariationLink({ variation, canRaise, onRaise }: { variation: LinkedVariation | null; canRaise: boolean; onRaise: () => void }) {
  if (variation) return <Badge tone={variation.status === 'approved' ? 'good' : variation.status === 'rejected' ? 'neutral' : 'brand'}>{variation.ref} · {variation.status}</Badge>;
  if (!canRaise) return null;
  return <Button size="sm" variant="ghost" icon={FileSignature} onClick={onRaise}>Raise variation</Button>;
}
