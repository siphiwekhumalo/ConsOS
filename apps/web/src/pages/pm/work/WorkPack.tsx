import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileUp, Info } from 'lucide-react';
import type { Me } from '../../../api';
import { PHASE_LABEL, holds, planApi, workApi, type PackReviewRow, type PackUpload, type WorkPhase, type WorkSite } from '../../../api-work';
import { date } from '../../../lib/format';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, Table, Tabs, Td, Th, Tr, errorMessage } from '../../../components/ui';

const KINDS = ['new', 'changed', 'deleted', 'unchanged', 'all'] as const;
type Kind = (typeof KINDS)[number];
const GAP: Record<string, string> = { NO_JOB: 'No job', JOB_UNCONFIRMED: 'Job not confirmed', NO_SCOPE: 'No scope', NO_PO: 'No PO' };
const SEV = { block: 'critical', review: 'warning', info: 'neutral' } as const;

/** The client's work pack: upload, what changed, what is missing, and the planner's SA/SNA per line. */
export function WorkPack({ me }: { me: Me }) {
  const [sites, setSites] = useState<WorkSite[]>([]);
  const [siteId, setSiteId] = useState('');
  const [packs, setPacks] = useState<PackUpload[]>();
  const [packId, setPackId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'info' | 'warning'; text: string; list?: string[] } | null>(null);
  const [version, setVersion] = useState(0);
  const [packDate, setPackDate] = useState(new Date().toISOString().slice(0, 10));
  const canUpload = holds(me, 'planning.packs', ['owner', 'admin', 'project_manager']);
  useEffect(() => {
    void workApi.sites().then((s) => { setSites(s); setSiteId((x) => x || s[0]?.id || ''); }, () => undefined);
  }, []);
  useEffect(() => {
    if (!siteId) return;
    void planApi.packs(siteId).then((p) => { setPacks(p); setPackId((cur) => (cur && p.some((x) => x.id === cur) ? cur : p[0]?.id ?? null)); }, () => setPacks([]));
  }, [siteId, version]);
  const upload = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      const r = await planApi.upload({ siteId, filename: f.name, csv: await f.text(), packDate });
      setMsg({ tone: r.warnings.length ? 'warning' : 'good', text: `Pack loaded: ${Object.entries(r.summary).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ')}; ${r.findings} new finding${r.findings === 1 ? '' : 's'}.`, list: r.warnings });
      setPackId(r.upload.id);
      setVersion((v) => v + 1);
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e), list: (e as { errors?: string[] }).errors });
    }
  };
  const pack = packs?.find((p) => p.id === packId) ?? null;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Work pack"
          subtitle="Upload the client’s planning file (CSV). Columns are read by the headings set under Factors & rules. Each pack is compared with the last: what is new, changed or gone, and what each line still needs."
          actions={
            <>
              <Select value={siteId} onChange={(e) => setSiteId(e.target.value)} className="w-48" aria-label="Site">{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
              {canUpload && (
                <>
                  <Input type="date" value={packDate} onChange={(e) => setPackDate(e.target.value)} className="w-40" aria-label="Pack date" />
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-brand px-3 text-[13px] font-medium text-white hover:opacity-90">
                    <FileUp className="size-4" /> Upload pack
                    <input type="file" accept=".csv,text/csv" className="hidden" disabled={!siteId} onChange={(e) => void upload(e.currentTarget)} />
                  </label>
                </>
              )}
            </>
          }
        />
        {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}{msg.list && msg.list.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{msg.list.slice(0, 10).map((w) => <li key={w}>{w}</li>)}</ul>}</Alert></div>}
        {packs && packs.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {packs.slice(0, 8).map((p) => (
              <button key={p.id} type="button" onClick={() => setPackId(p.id)} className={`rounded-lg border px-3 py-1.5 text-left text-xs ${p.id === packId ? 'border-brand bg-brand-soft' : 'border-line hover:bg-surface-3'}`}>
                <div className="font-medium">{date(p.packDate)} {p.status === 'analysed' ? <Badge tone="warning">Not committed</Badge> : <Badge tone="good">Committed</Badge>}</div>
                <div className="text-ink-3">{p.rowsTotal} lines · T0 {date(p.t0Monday)}</div>
              </button>
            ))}
          </div>
        )}
      </Card>
      {!packs ? <Skeleton className="h-40" /> : !pack ? <Card><EmptyState icon={FileUp} title="No pack yet">Upload the client’s work pack to start.</EmptyState></Card> : <Review me={me} pack={pack} onCommitted={() => setVersion((v) => v + 1)} />}
    </div>
  );
}

function Review({ me, pack, onCommitted }: { me: Me; pack: PackUpload; onCommitted: () => void }) {
  const [kind, setKind] = useState<Kind>('new');
  const [bucket, setBucket] = useState('');
  const [missing, setMissing] = useState('');
  const [decision, setDecision] = useState('');
  const [data, setData] = useState<Awaited<ReturnType<typeof planApi.review>>>();
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const canEdit = holds(me, 'planning.edit', ['owner', 'admin', 'project_manager']);
  useEffect(() => {
    setData(undefined);
    void planApi.review(pack.id, { kind: kind === 'all' ? undefined : kind, bucket: bucket || undefined, missing: missing || undefined, decision: decision || undefined }).then(setData, (e) => setError(errorMessage(e)));
  }, [pack.id, kind, bucket, missing, decision, version]);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setError(null);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const buckets = useMemo(() => [...new Set((data?.rows ?? []).map((r) => r.bucket))].sort(), [data]);
  return (
    <Card padded={false}>
      <div className="p-5 pb-3">
        <CardHeader
          title={`Pack of ${date(pack.packDate)}`}
          subtitle="SA means the line can run in its week: your decision, shown with what is still missing. A decision also agrees that job’s phase on the board."
          actions={pack.status === 'analysed' && holds(me, 'planning.packs', ['owner', 'admin', 'project_manager']) && <Button size="sm" onClick={() => void run(async () => { const r = await planApi.commit(pack.id); setError(null); onCommitted(); alert(`Committed: ${r.windows} phase windows updated, ${r.placed} cards placed${r.phasesWithoutActivities ? `; ${r.phasesWithoutActivities} phases have no activities yet` : ''}.`); })}>Commit as the baseline</Button>}
        />
        <div className="mt-3"><Tabs<Kind> value={kind} onChange={setKind} tabs={KINDS.map((k) => ({ id: k, label: `${k[0]!.toUpperCase()}${k.slice(1)}${data?.counts[k] !== undefined && k !== 'all' ? ` (${data.counts[k]})` : ''}` }))} /></div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select value={bucket} onChange={(e) => setBucket(e.target.value)} className="w-36" aria-label="Week"><option value="">Any week</option>{buckets.map((b) => <option key={b} value={b}>{b.toUpperCase()}</option>)}</Select>
          <Select value={missing} onChange={(e) => setMissing(e.target.value)} className="w-52" aria-label="Missing"><option value="">Anything missing</option>{Object.entries(GAP).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
          <Select value={decision} onChange={(e) => setDecision(e.target.value)} className="w-44" aria-label="Decision"><option value="">Any decision</option><option value="sa">SA</option><option value="sna">SNA</option><option value="undecided">Undecided</option></Select>
          {canEdit && picked.length > 0 && (
            <>
              <span className="text-xs text-ink-3">{picked.length} ticked</span>
              <Button size="sm" variant="secondary" onClick={() => void run(async () => { const r = await planApi.decideMany(picked, 'sa'); setPicked([]); if (r.skipped.length) setError(`${r.skipped.length} skipped: ${[...new Set(r.skipped)].join('; ')}`); })}>SA</Button>
              <Button size="sm" variant="secondary" onClick={() => void run(async () => { const r = await planApi.decideMany(picked, 'sna'); setPicked([]); if (r.skipped.length) setError(`${r.skipped.length} skipped: ${[...new Set(r.skipped)].join('; ')}`); })}>SNA</Button>
            </>
          )}
        </div>
        {error && <div className="mt-3"><Alert>{error}</Alert></div>}
      </div>
      {!data ? <Skeleton className="m-5 h-40" /> : data.rows.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">No lines for this selection.</p> : (
        <Table>
          <thead><tr>{canEdit && <Th />}<Th>WO / op</Th><Th>Job</Th><Th>Text</Th><Th>Week</Th><Th>Phase</Th><Th>PO</Th><Th>Missing</Th><Th>SA/SNA</Th></tr></thead>
          <tbody>
            {data.rows.map((r) => <Line key={r.diffKey} r={r} canEdit={canEdit} picked={r.lineId ? picked.includes(r.lineId) : false} onPick={() => r.lineId && setPicked((p) => (p.includes(r.lineId!) ? p.filter((x) => x !== r.lineId) : [...p, r.lineId!]))} run={run} />)}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function Line({ r, canEdit, picked, onPick, run }: { r: PackReviewRow; canEdit: boolean; picked: boolean; onPick: () => void; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const worst = r.findings.find((f) => f.severity === 'block') ?? r.findings.find((f) => f.severity === 'review') ?? r.findings[0];
  return (
    <Tr>
      {canEdit && <Td>{r.lineId && <input type="checkbox" aria-label={`Tick ${r.workOrder}/${r.operation}`} checked={picked} onChange={onPick} />}</Td>}
      <Td>
        <div className="flex items-center gap-1.5">
          {worst && <span title={r.findings.map((f) => `${f.code}: ${f.summary}`).join('\n')} className={worst.severity === 'block' ? 'text-critical-ink' : worst.severity === 'review' ? 'text-warning-ink' : 'text-ink-3'}>{worst.severity === 'info' ? <Info className="size-4" /> : <AlertTriangle className="size-4" />}</span>}
          <span className="font-mono text-xs">{r.workOrder}/{r.operation}</span>
        </div>
        {r.changes.length > 0 && <div className="text-xs text-ink-3">changed: {r.changes.join(', ')}</div>}
        {r.kind === 'deleted' && <div className="text-xs text-critical-ink">Gone from the pack{r.completionValidatedAt ? ' · confirmed complete' : ''}</div>}
      </Td>
      <Td>{r.job ? <span>{r.job.ref}{r.match === 'suggested' && <Badge tone="warning" className="ml-1">suggested</Badge>}</span> : <span className="text-ink-3">—</span>}</Td>
      <Td className="max-w-[18rem] truncate text-ink-2"><span title={r.shortText}>{r.shortText}</span></Td>
      <Td className="whitespace-nowrap text-ink-2">{r.bucket.toUpperCase()}{r.start ? <div className="text-xs text-ink-3">{date(r.start)}</div> : null}</Td>
      <Td>
        {canEdit && r.lineId ? (
          <Select value={r.phase ?? ''} onChange={(e) => void run(() => planApi.answer(r.lineId!, { phase: e.target.value || null }))} className="w-32" aria-label="Phase">
            <option value="">{r.phaseStatus === 'combined' ? 'Combined' : 'Choose'}</option>
            {(Object.keys(PHASE_LABEL) as WorkPhase[]).map((p) => <option key={p} value={p}>{PHASE_LABEL[p]}</option>)}
          </Select>
        ) : r.phase ? PHASE_LABEL[r.phase] : '—'}
      </Td>
      <Td className="font-mono text-xs">{r.poNumber || '—'}</Td>
      <Td>{r.gaps.length ? r.gaps.map((g) => <Badge key={g} tone="warning" className="mr-1">{GAP[g]}</Badge>) : <CheckCircle2 className="size-4 text-good-ink" aria-label="Nothing missing" />}</Td>
      <Td>
        {r.kind === 'deleted' ? (
          canEdit && r.lineId && !r.completionValidatedAt ? <Button size="sm" variant="ghost" onClick={() => void run(() => planApi.confirmComplete(r.lineId!))}>Confirm complete</Button> : null
        ) : canEdit && r.lineId ? (
          <div className="flex gap-1">
            {(['sa', 'sna'] as const).map((d) => (
              <button key={d} type="button" onClick={() => void run(() => planApi.answer(r.lineId!, { decision: r.decision === d ? 'undecided' : d }))} className={`h-7 rounded-md border px-2 text-xs font-semibold ${r.decision === d ? (d === 'sa' ? 'border-good bg-good-soft text-good-ink' : 'border-critical bg-critical-soft text-critical-ink') : 'border-line text-ink-3 hover:bg-surface-3'}`}>{d.toUpperCase()}</button>
            ))}
          </div>
        ) : <Badge tone={r.verdict === 'SA' ? 'good' : 'neutral'}>{r.verdict}</Badge>}
      </Td>
    </Tr>
  );
}
