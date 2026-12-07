import { useEffect, useState } from 'react';
import { CheckCircle2, Inbox } from 'lucide-react';
import { formatZar } from '../../../api';
import { jobsApi, type ApprovalInboxRow, type ApprovalStep } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, Skeleton, Table, Td, Textarea, Th, Tr, errorMessage } from '../../../components/ui';

const KIND = { scope: 'Scope', financial: 'Financial', invoice: 'Invoice', po_cancellation: 'PO cancellation' } as const;
const ROLE: Record<string, string> = { tier1: 'Tier 1 approver', tier2: 'Tier 2 approver', supervisor: 'Supervisor', requestor: 'Client requestor', planner: 'Planner', budget_owner: 'Budget owner' };
const TRIGGER: Record<string, string> = { threshold: 'Over the site’s approval limit', decrease: 'Price dropped from the previous version', po_shortfall: 'Invoice is short of the PO', po_cancellation: 'The client cancelled the PO', requested: 'Requested' };

/** Approvals waiting on me (or someone I stand in for), and what I decided recently. */
export function Approvals() {
  const [rows, setRows] = useState<ApprovalInboxRow[]>();
  const [openId, setOpenId] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    void jobsApi.approvals().then(setRows, () => setRows([]));
  }, [version]);
  const pending = (rows ?? []).filter((r) => r.step.status === 'pending' && ['pending', 'in_progress'].includes(r.request.status));
  const done = (rows ?? []).filter((r) => !pending.includes(r));
  return (
    <div className="space-y-6">
      <Card padded={false}>
        <div className="p-5 pb-4"><CardHeader title="Waiting for you" subtitle="Including steps you are standing in for. Whoever priced a version cannot approve it." /></div>
        {!rows ? <Skeleton className="m-5 h-32" /> : pending.length === 0 ? <EmptyState icon={Inbox} title="Nothing waiting">Approvals assigned to you appear here.</EmptyState> : (
          <Table>
            <thead><tr><Th>Job</Th><Th>Approval</Th><Th>Your step</Th><Th className="text-right">Value</Th><Th>Raised</Th></tr></thead>
            <tbody>
              {pending.map((r) => (
                <Tr key={r.step.id} onClick={() => setOpenId(r.request.id)}>
                  <Td><div className="font-medium">{r.job.ref}</div><div className="text-xs text-ink-3">{r.job.workOrder}</div></Td>
                  <Td>{KIND[r.request.kind]}<div className="text-xs text-ink-3">{TRIGGER[r.request.triggerReason] ?? ''}</div></Td>
                  <Td>{ROLE[r.step.role]}{r.standingIn && <Badge tone="warning" className="ml-1.5">Standing in for {r.approverName}</Badge>}</Td>
                  <Td className="text-right tabular-nums">{r.request.total ? formatZar(r.request.total) : '—'}</Td>
                  <Td className="text-ink-2">{date(r.request.submittedAt.slice(0, 10))}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {done.length > 0 && (
        <Card padded={false}>
          <div className="p-5 pb-4"><CardHeader title="Recently decided" /></div>
          <Table>
            <thead><tr><Th>Job</Th><Th>Approval</Th><Th>Step</Th><Th>Outcome</Th></tr></thead>
            <tbody>{done.map((r) => <Tr key={r.step.id} onClick={() => setOpenId(r.request.id)}><Td>{r.job.ref}</Td><Td>{KIND[r.request.kind]}</Td><Td>{ROLE[r.step.role]} · {r.step.status}</Td><Td className="capitalize">{r.request.status.replace('_', ' ')}</Td></Tr>)}</tbody>
          </Table>
        </Card>
      )}
      <ApprovalDialog id={openId} onClose={() => { setOpenId(null); setVersion((v) => v + 1); }} />
    </div>
  );
}

/** One approval: what is being approved, each step, and signing (with a PIN for client approvers). */
export function ApprovalDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof jobsApi.approval>>>();
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [notes, setNotes] = useState('');
  const [override, setOverride] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => id && void jobsApi.approval(id).then(setData, (e) => setError(errorMessage(e)));
  useEffect(() => {
    setData(undefined);
    setError(null);
    setPin('');
    setNotes('');
    setOverride('');
    load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = data?.steps.find((s) => s.canAct.ok);
  const decide = async (step: ApprovalStep, decision: 'sign' | 'reject') => {
    setBusy(true);
    try {
      if (decision === 'sign') await jobsApi.sign(step.id, { notes: notes || undefined, pin: step.verification === 'pin' && pin ? pin : undefined, overrideReason: override || undefined });
      else await jobsApi.reject(step.id, notes);
      setError(null);
      load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={id !== null} onClose={onClose} title={data ? `${KIND[data.request.kind]} approval · ${data.job.ref}` : 'Approval'} wide>
      {!data ? <Skeleton className="h-40" /> : (
        <div className="space-y-4">
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <span>Status: <strong className="capitalize">{data.request.status.replace('_', ' ')}</strong></span>
            {data.request.total && <span>Value: <strong>{formatZar(data.request.total)}</strong></span>}
            {data.request.triggerReason && <span className="text-ink-2">{TRIGGER[data.request.triggerReason]}</span>}
          </div>
          <ol className="space-y-2">
            {data.steps.map((s) => (
              <li key={s.id} className="flex items-start gap-3 rounded-lg border border-line p-3">
                <span className="mt-0.5">{s.status === 'signed' ? <CheckCircle2 className="size-4 text-good-ink" /> : <span className="inline-block size-4 rounded-full border-2 border-line-strong" />}</span>
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium">{ROLE[s.role]} · {s.approverName ?? 'nobody named'}</div>
                  <div className="text-xs text-ink-3">
                    {s.status === 'pending' ? 'Waiting' : `${s.status === 'signed' ? 'Signed' : s.status === 'rejected' ? 'Rejected' : 'Cancelled'}${s.actedByName ? ` by ${s.actedByName}` : ''}${s.actedAt ? ` on ${new Date(s.actedAt).toLocaleString('en-ZA')}` : ''}${s.viaDelegation ? ' (standing in)' : ''}${s.verificationOk === false ? ' · signed without PIN' : s.verificationOk ? ' · PIN checked' : ''}`}
                    {s.notes && ` · “${s.notes}”`}
                  </div>
                  {s.conflictReason && s.status === 'pending' && <div className="mt-1 text-xs text-warning-ink">{s.conflictReason}</div>}
                  {s.status === 'pending' && !s.canAct.ok && s.canAct.why && <div className="mt-1 text-xs text-ink-3">{s.canAct.why}</div>}
                </div>
              </li>
            ))}
          </ol>
          {mine && (
            <div className="space-y-3 rounded-lg bg-surface-2 p-4">
              <div className="text-sm font-medium">Your decision · {ROLE[mine.role]}</div>
              {mine.verification === 'pin' && <Field label="Signing PIN"><Input type="password" inputMode="numeric" autoComplete="off" maxLength={5} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} className="w-32" /></Field>}
              {mine.verification === 'pin' && /tries|reason/.test(error ?? '') && <Field label="Reason to sign without the PIN" hint="Only after too many wrong PINs; it is recorded"><Input value={override} onChange={(e) => setOverride(e.target.value)} maxLength={500} /></Field>}
              <Field label="Notes" hint="Required to reject"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
              <div className="flex gap-2">
                <Button disabled={busy} onClick={() => void decide(mine, 'sign')}>Approve</Button>
                <Button variant="danger" disabled={busy || !notes.trim()} onClick={() => void decide(mine, 'reject')}>Reject</Button>
              </div>
            </div>
          )}
          {data.pricing?.version && (
            <div>
              <div className="mb-2 text-sm font-medium">What is being approved: version {data.pricing.version.version}</div>
              <Table>
                <thead><tr><Th>Description</Th><Th className="text-right">Qty</Th><Th className="text-right">Total</Th></tr></thead>
                <tbody>
                  {data.pricing.rows.slice(0, 40).map((r, i) => <Tr key={i}><Td>{r.description}</Td><Td className="text-right tabular-nums">{Number(r.qty).toLocaleString('en-ZA', { maximumFractionDigits: 3 })} {r.unit}</Td><Td className="text-right tabular-nums">{formatZar(r.total)}</Td></Tr>)}
                </tbody>
              </Table>
              {data.pricing.diff.length > 0 && <p className="mt-2 text-xs text-ink-3">{data.pricing.diff.length} line{data.pricing.diff.length === 1 ? '' : 's'} changed from version {data.pricing.previous}.</p>}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
