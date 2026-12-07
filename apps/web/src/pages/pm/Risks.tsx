import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { api, type PmRisk, type RiskCategory } from '../../api';
import { RaiseVariationDialog, VariationLink, canRaiseVariations, type VariationSource } from '../../components/RaiseVariation';
import { date, sentence } from '../../lib/format';
import { FormDialog } from '../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select, Skeleton, StatusPill, Table, Td, Textarea, Th, Tr, cx, errorMessage } from '../../components/ui';
import { Empty, today, type PmCtx } from './shared';

const CATEGORIES: RiskCategory[] = ['safety', 'commercial', 'programme', 'technical', 'client', 'supply_chain', 'environmental', 'other'];
const LIKELIHOOD = ['Rare', 'Unlikely', 'Possible', 'Likely', 'Almost certain'];
const IMPACT = ['Negligible', 'Minor', 'Moderate', 'Major', 'Severe'];
const BAND = { high: ['critical', 'High'], medium: ['warning', 'Medium'], low: ['good', 'Low'] } as const;
const bandOf = (score: number) => (score >= 15 ? 'high' : score >= 8 ? 'medium' : 'low');

/** Open risks on a 5×5 grid: likelihood up the side (most likely at the top), impact along the bottom. */
export function HeatMap({ grid, compact, selected, onSelect }: { grid: number[][]; compact?: boolean; selected?: [number, number] | null; onSelect?: (l: number, i: number) => void }) {
  return (
    <div className="flex gap-2">
      {!compact && <div className="flex w-5 items-center justify-center"><span className="-rotate-90 whitespace-nowrap text-[11px] text-ink-3">Likelihood</span></div>}
      <div className="flex-1">
        <div className="grid grid-cols-5 gap-1" role="grid" aria-label="Risk heat map">
          {grid.map((row, r) =>
            row.map((n, c) => {
              const likelihood = 5 - r;
              const impact = c + 1;
              const band = bandOf(likelihood * impact);
              const on = selected?.[0] === likelihood && selected?.[1] === impact;
              return (
                <button
                  key={`${r}-${c}`}
                  type="button"
                  disabled={!onSelect}
                  onClick={() => onSelect?.(likelihood, impact)}
                  title={`${LIKELIHOOD[likelihood - 1]} × ${IMPACT[impact - 1]}: score ${likelihood * impact}, ${n} open`}
                  className={cx(
                    'grid place-items-center rounded-md text-xs font-semibold transition',
                    compact ? 'h-8' : 'h-12',
                    band === 'high' ? 'bg-critical-soft text-critical-ink' : band === 'medium' ? 'bg-warning-soft text-warning-ink' : 'bg-good-soft text-good-ink',
                    n === 0 && 'opacity-45',
                    on && 'ring-2 ring-brand',
                    onSelect && 'hover:ring-2 hover:ring-brand/50',
                  )}
                >
                  {n || ''}
                </button>
              );
            }),
          )}
        </div>
        {!compact && (
          <div className="mt-1 grid grid-cols-5 gap-1 text-center text-[10px] text-ink-3">{IMPACT.map((x) => <span key={x}>{x}</span>)}</div>
        )}
        <div className="mt-1 text-center text-[11px] text-ink-3">{compact ? 'Likelihood (up) × impact (across)' : 'Impact'}</div>
      </div>
    </div>
  );
}

export function Risks({ ctx }: { ctx: PmCtx }) {
  const [data, setData] = useState<{ risks: PmRisk[]; heatMap: number[][] }>();
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('live');
  const [cell, setCell] = useState<[number, number] | null>(null);
  const [editing, setEditing] = useState<PmRisk | 'new' | null>(null);
  const [toVariation, setToVariation] = useState<VariationSource | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const raiser = canRaiseVariations(ctx.me);
  useEffect(() => {
    void api.pm.risks(ctx.projectId || undefined).then(setData, (e) => setError(errorMessage(e)));
  }, [ctx.projectId, ctx.version]);

  const list = (data?.risks ?? []).filter(
    (r) =>
      (!kind || r.kind === kind) &&
      (status === 'all' || (status === 'live' ? r.status !== 'closed' : r.status === status)) &&
      (!cell || (r.likelihood === cell[0] && r.impact === cell[1])),
  );

  return (
    <div className="space-y-6">
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="good">{notice}</Alert>}
      <div className="grid gap-6 xl:grid-cols-[22rem_1fr] xl:items-start">
        <Card>
          <CardHeader title="Heat map" subtitle="Open risks and issues. Select a cell to filter the register." />
          <div className="mt-4">{data ? <HeatMap grid={data.heatMap} selected={cell} onSelect={(l, i) => setCell(cell?.[0] === l && cell?.[1] === i ? null : [l, i])} /> : <Skeleton className="h-64" />}</div>
          <div className="mt-4 flex flex-wrap gap-1.5 text-xs">
            <StatusPill status="critical">High 15–25</StatusPill>
            <StatusPill status="warning">Medium 8–14</StatusPill>
            <StatusPill status="good">Low 1–7</StatusPill>
          </div>
        </Card>
        <Card padded={false}>
          <div className="p-5 pb-4">
            <CardHeader
              title="Risk and issue register"
              subtitle="A risk might happen; an issue already has. Score = likelihood × impact."
              actions={
                <>
                  <Select value={kind} onChange={(e) => setKind(e.target.value)} className="w-32" aria-label="Type"><option value="">All types</option><option value="risk">Risks</option><option value="issue">Issues</option></Select>
                  <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-48" aria-label="Status"><option value="live">Open and mitigating</option><option value="open">Open</option><option value="mitigating">Mitigating</option><option value="closed">Closed</option><option value="all">All</option></Select>
                  <Button size="sm" icon={Plus} disabled={!ctx.projects.length} onClick={() => setEditing('new')}>Raise</Button>
                </>
              }
            />
            {cell && <p className="mt-2 text-xs text-ink-2">Showing {LIKELIHOOD[cell[0] - 1]} × {IMPACT[cell[1] - 1]} only. <button className="font-medium text-brand hover:underline" onClick={() => setCell(null)}>Clear</button></p>}
          </div>
          {!data ? <Skeleton className="m-5 h-40" /> : list.length === 0 ? <Empty>Nothing in the register for this selection.</Empty> : (
            <Table>
              <thead><tr><Th>Ref</Th><Th>Risk or issue</Th><Th>Score</Th><Th>Owner</Th><Th>Status</Th><Th>Review</Th><Th>Variation</Th></tr></thead>
              <tbody>
                {list.map((r) => (
                  <Tr key={r.id} onClick={() => setEditing(r)}>
                    <Td mono>{r.ref}</Td>
                    <Td>
                      <div className="flex items-center gap-1.5"><Badge tone={r.kind === 'issue' ? 'serious' : 'neutral'}>{r.kind === 'issue' ? 'Issue' : 'Risk'}</Badge><span className="font-medium">{r.title}</span></div>
                      <div className="mt-0.5 text-xs text-ink-3">{r.projectCode} · {sentence(r.category)}{r.mitigation ? ` · ${r.mitigation.slice(0, 90)}${r.mitigation.length > 90 ? '…' : ''}` : ' · no mitigation recorded'}</div>
                    </Td>
                    <Td><StatusPill status={BAND[r.band][0]}>{r.likelihood} × {r.impact} = {r.score}</StatusPill></Td>
                    <Td className="text-ink-2">{r.ownerName ?? '—'}</Td>
                    <Td className="capitalize text-ink-2">{r.status}</Td>
                    <Td className={r.reviewDue ? 'font-medium text-critical-ink' : 'text-ink-2'}>{r.reviewOn ? `${r.reviewDue ? 'Due ' : ''}${date(r.reviewOn)}` : '—'}</Td>
                    <Td><span onClick={(e) => e.stopPropagation()}>{r.kind === 'issue' && <VariationLink variation={r.variation} canRaise={raiser} onRaise={() => setToVariation({ kind: 'issue', id: r.id, ref: r.ref, subject: r.title, projectId: r.projectId })} />}</span></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      </div>
      <RiskDialog ctx={ctx} risk={editing} onClose={() => setEditing(null)} />
      <RaiseVariationDialog source={toVariation} onClose={() => setToVariation(null)} onDone={(ref) => { setNotice(`${toVariation?.ref} raised as variation ${ref}.`); setToVariation(null); ctx.changed(); }} />
    </div>
  );
}

function RiskDialog({ ctx, risk, onClose }: { ctx: PmCtx; risk: PmRisk | 'new' | null; onClose: () => void }) {
  const existing = risk && risk !== 'new' ? risk : null;
  const blank = { projectId: ctx.projectId || ctx.projects[0]?.id || '', kind: 'risk', title: '', description: '', category: 'programme', likelihood: '3', impact: '3', ownerId: '', mitigation: '', reviewOn: '', status: 'open' };
  const [f, setF] = useState(blank);
  useEffect(() => {
    if (!risk) return;
    setF(existing ? { projectId: existing.projectId, kind: existing.kind, title: existing.title, description: existing.description, category: existing.category, likelihood: String(existing.likelihood), impact: String(existing.impact), ownerId: existing.ownerId ?? '', mitigation: existing.mitigation, reviewOn: existing.reviewOn ?? '', status: existing.status } : blank);
  }, [risk]); // eslint-disable-line react-hooks/exhaustive-deps
  const score = Number(f.likelihood) * Number(f.impact);
  return (
    <FormDialog
      open={risk !== null}
      onClose={onClose}
      title={existing ? `${existing.ref} · ${existing.title}` : 'Raise a risk or issue'}
      submitLabel={existing ? 'Save' : 'Raise'}
      wide
      onSubmit={async () => {
        const body = { kind: f.kind as 'risk' | 'issue', title: f.title, description: f.description, category: f.category as RiskCategory, likelihood: Number(f.likelihood), impact: Number(f.impact), ownerId: f.ownerId || null, mitigation: f.mitigation, reviewOn: f.reviewOn || null };
        if (existing) await api.pm.updateRisk(existing.id, { ...body, status: f.status as PmRisk['status'] });
        else await api.pm.addRisk({ ...body, projectId: f.projectId });
        ctx.changed();
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-6">
        <Field label="Title" className="sm:col-span-4"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={300} /></Field>
        <Field label="Type" className="sm:col-span-2"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="risk">Risk (may happen)</option><option value="issue">Issue (has happened)</option></Select></Field>
        {!existing && (
          <Field label="Project" className="sm:col-span-3"><Select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} required>{ctx.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</Select></Field>
        )}
        <Field label="Category" className={existing ? 'sm:col-span-2' : 'sm:col-span-3'}><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c} value={c}>{sentence(c)}</option>)}</Select></Field>
        <Field label="Likelihood" className="sm:col-span-2"><Select value={f.likelihood} onChange={(e) => setF({ ...f, likelihood: e.target.value })}>{LIKELIHOOD.map((x, i) => <option key={x} value={i + 1}>{i + 1} · {x}</option>)}</Select></Field>
        <Field label="Impact" className="sm:col-span-2"><Select value={f.impact} onChange={(e) => setF({ ...f, impact: e.target.value })}>{IMPACT.map((x, i) => <option key={x} value={i + 1}>{i + 1} · {x}</option>)}</Select></Field>
        <div className="flex items-end sm:col-span-2"><StatusPill status={BAND[bandOf(score)][0]}>Score {score} · {BAND[bandOf(score)][1]}</StatusPill></div>
        <Field label="Owner" className="sm:col-span-2"><Select value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}><option value="">Nobody yet</option>{ctx.people.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</Select></Field>
        <Field label="Next review" className="sm:col-span-2"><Input type="date" value={f.reviewOn} min={today()} onChange={(e) => setF({ ...f, reviewOn: e.target.value })} /></Field>
        {existing && (
          <Field label="Status" className="sm:col-span-2">
            <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="open">Open</option><option value="mitigating">Mitigating</option>
              {(ctx.manager || f.status === 'closed') && <option value="closed">Closed</option>}
            </Select>
          </Field>
        )}
        <Field label="Description" className="sm:col-span-6"><Textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={4000} /></Field>
        <Field label="Mitigation and actions" className="sm:col-span-6"><Textarea rows={3} value={f.mitigation} onChange={(e) => setF({ ...f, mitigation: e.target.value })} maxLength={4000} placeholder="What reduces the likelihood or the impact, and who does it" /></Field>
      </div>
    </FormDialog>
  );
}
