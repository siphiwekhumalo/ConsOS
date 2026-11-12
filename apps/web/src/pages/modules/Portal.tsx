import { useEffect, useState } from 'react';
import { CalendarClock, CheckCircle2, Eye, EyeOff, PenLine, Plus, ShieldCheck, Target, Trash2, UserCog, XCircle } from 'lucide-react';
import { api, type Me, type PortalClient, type PortalMilestone, type PortalProject, type Project } from '../../api';
import { useSection } from '../../lib/section';
import { date, relative, sentence, zar } from '../../lib/format';
import { FormDialog, useAction } from '../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, PageHeader, Progress, Select, Skeleton, Stat, StatusPill, Table, Tabs, Td, Textarea, Th, Tr, errorMessage } from '../../components/ui';

type Section = 'access';
const MANAGERS = ['owner', 'admin', 'project_manager'];
const STATE = { complete: ['good', 'Complete'], late: ['critical', 'Late'], at_risk: ['warning', 'At risk'], on_track: ['good', 'On track'] } as const;

/** The client portal. Clients see their projects; staff see exactly what clients see and manage access. */
export function Portal({ me }: { me: Me }) {
  const client = me.user.role === 'client';
  const [tab, setTab] = useSection<Section>('/portal', me);
  return (
    <div>
      <PageHeader
        title={client ? `${me.tenant.name}: project portal` : 'Client portal'}
        description={client ? 'Progress, programme, safety, certificates and variations on your projects, and milestones waiting for your sign-off.' : 'What your clients see: read-only progress, programme, safety, certificates and variations. Internal costs, margins, cost codes and supplier prices are never shown.'}
        eyebrow={client ? undefined : <Badge tone="brand">Module 9</Badge>}
      />
      {!client && (
        <Tabs<Section | ''> value={tab} onChange={setTab} tabs={[{ id: '', label: 'Projects', icon: Eye }, { id: 'access', label: 'Client access', icon: UserCog }]} />
      )}
      {tab === '' && <ClientView me={me} />}
      {tab === 'access' && !client && <Access />}
    </div>
  );
}

function ClientView({ me }: { me: Me }) {
  const client = me.user.role === 'client';
  const [projects, setProjects] = useState<Awaited<ReturnType<typeof api.portal.projects>>>();
  const [projectId, setProjectId] = useState('');
  const [p, setP] = useState<PortalProject>();
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState<{ m: PortalMilestone; decision: 'accepted' | 'rejected' } | null>(null);
  const action = useAction();
  useEffect(() => { void api.portal.projects().then((xs) => { setProjects(xs); setProjectId((cur) => cur || xs[0]?.id || ''); }, (e) => setError(errorMessage(e))); }, []);
  const load = () => projectId && api.portal.project(projectId).then(setP, (e) => setError(errorMessage(e)));
  useEffect(() => { setP(undefined); void load(); }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <Alert>{error}</Alert>;
  if (!projects) return <Skeleton className="h-96" />;
  if (projects.length === 0) return <Card><EmptyState icon={Eye} title={client ? 'No projects shared with you yet' : 'No projects'}>{client ? 'Your contractor will share your projects here.' : 'Create a project first.'}</EmptyState></Card>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-80" aria-label="Project">
          {projects.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}{x.awaitingSignoff ? ` · ${x.awaitingSignoff} to sign` : ''}</option>)}
        </Select>
        {!client && <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-3"><EyeOff className="size-4" />This is exactly what a client with access to this project sees.</span>}
      </div>
      {action.error && <Alert>{action.error}</Alert>}
      {!p ? <Skeleton className="h-96" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Progress (by value)" icon={Target} value={`${p.progressPct}%`} hint={`${zar(p.certifiedToDate)} certified of ${zar(p.contractValue)}`}>
              <div className="mt-3"><Progress value={p.progressPct} /></div>
            </Stat>
            <Stat label="Milestones" icon={CalendarClock} value={`${p.milestonesDone} of ${p.milestonesTotal}`} hint={p.milestonesLate ? `${p.milestonesLate} late` : 'none late'} />
            <Stat label="Safety" icon={ShieldCheck} value={p.safety.daysSinceLostTimeInjury === null ? 'No lost-time injury' : `${p.safety.daysSinceLostTimeInjury} days`} hint={p.safety.daysSinceLostTimeInjury === null ? `${p.safety.recordable12m} recordable incidents in 12 months` : 'since the last lost-time injury'} />
            <Stat label={client ? 'Waiting for your sign-off' : 'Waiting for client sign-off'} icon={PenLine} value={String(p.awaitingSignoff)} hint="completed milestones" />
          </div>

          <Card padded={false}>
            <div className="p-5 pb-4"><CardHeader title="Milestones" subtitle={client ? 'Accept a milestone once you are satisfied it is complete, or say what is outstanding.' : 'Request the client\'s sign-off once a milestone is complete.'} /></div>
            {p.milestones.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">No milestones yet.</p> : (
              <Table>
                <thead><tr><Th>Milestone</Th><Th>Planned</Th><Th>Completed</Th><Th className="w-48">Progress</Th><Th>Status</Th><Th>Sign-off</Th></tr></thead>
                <tbody>
                  {p.milestones.map((m) => (
                    <Tr key={m.id}>
                      <Td className="font-medium">{m.name}{m.history[0] && <div className="text-xs font-normal text-ink-3">{m.history[0].decision === 'accepted' ? 'Accepted' : 'Not accepted'} by {m.history[0].signedName} {relative(m.history[0].signedAt)}{m.history[0].comment ? `: “${m.history[0].comment}”` : ''}</div>}</Td>
                      <Td className="text-ink-2">{date(m.dueOn)}</Td>
                      <Td className="text-ink-2">{m.completedOn ? date(m.completedOn) : '—'}</Td>
                      <Td><div className="flex items-center gap-2"><Progress value={m.progress} tone={m.progress === 100 ? 'good' : 'brand'} /><span className="num w-9 text-right text-xs text-ink-2">{m.progress}%</span></div></Td>
                      <Td><StatusPill status={STATE[m.state][0]}>{STATE[m.state][1]}</StatusPill></Td>
                      <Td>
                        {m.signoff === 'accepted' ? <StatusPill status="good">Signed off</StatusPill>
                          : m.signoff === 'requested' ? (client ? (
                            <span className="flex gap-1.5">
                              <Button size="sm" icon={CheckCircle2} onClick={() => setSigning({ m, decision: 'accepted' })}>Accept</Button>
                              <Button size="sm" variant="secondary" icon={XCircle} onClick={() => setSigning({ m, decision: 'rejected' })}>Not yet</Button>
                            </span>
                          ) : <Badge tone="warning" dot>With the client</Badge>)
                          : !client && m.completedOn && MANAGERS.includes(me.user.role) ? <Button size="sm" variant="secondary" icon={PenLine} loading={action.busy} onClick={() => void action.run(async () => { await api.portal.requestSignoff(m.id); await load(); })}>{m.signoff === 'rejected' ? 'Ask again' : 'Request sign-off'}</Button>
                          : <span className="text-xs text-ink-3">{m.signoff === 'rejected' ? 'Not accepted' : 'Not due'}</span>}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <div className="grid gap-6">
            <Card padded={false}>
              <div className="p-5 pb-4"><CardHeader title="Payment certificates" subtitle="Valuations submitted and certified" /></div>
              {p.valuations.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">None yet.</p> : (
                <Table>
                  <thead><tr><Th>No.</Th><Th>Period to</Th><Th>Status</Th><Th right>Gross to date</Th><Th right>Retention</Th><Th right>Due</Th></tr></thead>
                  <tbody>{p.valuations.map((v) => <Tr key={v.no}><Td mono>{v.no}</Td><Td className="text-ink-2">{date(v.periodEnd)}</Td><Td className="capitalize">{v.status}</Td><Td right>{zar(v.grossToDate, true)}</Td><Td right className="text-ink-2">{zar(v.retentionToDate, true)}</Td><Td right className="font-medium">{zar(v.amountDue, true)}</Td></Tr>)}</tbody>
                </Table>
              )}
            </Card>
            <Card padded={false}>
              <div className="p-5 pb-4"><CardHeader title="Variations" subtitle="Submitted for your approval, approved and rejected" /></div>
              {p.variations.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">None.</p> : (
                <Table>
                  <thead><tr><Th>Ref</Th><Th>Variation</Th><Th>Status</Th><Th right>Claimed</Th><Th right>Approved</Th></tr></thead>
                  <tbody>{p.variations.map((v) => <Tr key={v.ref}><Td mono>{v.ref}</Td><Td>{v.title}{v.timeImpactDays ? <div className="text-xs text-ink-3">{v.timeImpactDays} days</div> : null}</Td><Td>{sentence(v.status)}</Td><Td right>{zar(v.valueClaimed, true)}</Td><Td right>{v.valueApproved ? zar(v.valueApproved, true) : '—'}</Td></Tr>)}</tbody>
                </Table>
              )}
            </Card>
          </div>

          <Card>
            <CardHeader title="Recent site progress" subtitle="From the daily site diary" />
            {p.siteProgress.length === 0 ? <p className="mt-3 text-sm text-ink-3">No entries yet.</p> : (
              <ul className="mt-3 space-y-3 text-sm">
                {p.siteProgress.map((d) => <li key={d.entryDate}><div className="text-xs text-ink-3">{date(d.entryDate)}{d.workforceCount ? ` · ${d.workforceCount} people on site` : ''}{d.weather ? ` · ${d.weather}` : ''}</div><p className="text-ink">{d.workCompleted}</p></li>)}
              </ul>
            )}
          </Card>
        </>
      )}
      <SignDialog signing={signing} onClose={() => setSigning(null)} onDone={() => { setSigning(null); void load(); void api.portal.projects().then(setProjects); }} />
    </div>
  );
}

function SignDialog({ signing, onClose, onDone }: { signing: { m: PortalMilestone; decision: 'accepted' | 'rejected' } | null; onClose: () => void; onDone: () => void }) {
  const [comment, setComment] = useState('');
  useEffect(() => setComment(''), [signing]);
  const accept = signing?.decision === 'accepted';
  return (
    <FormDialog
      open={signing !== null}
      onClose={onClose}
      title={signing ? `${accept ? 'Accept' : 'Do not accept'}: ${signing.m.name}` : ''}
      description={accept ? 'Your acceptance is recorded with your name and the time, and cannot be changed afterwards.' : 'Say what is outstanding. The contractor is notified and can ask again once it is resolved.'}
      submitLabel={accept ? 'Accept milestone' : 'Record as not accepted'}
      danger={!accept}
      onSubmit={async () => { await api.portal.signoff(signing!.m.id, { decision: signing!.decision, comment: comment.trim() || undefined }); onDone(); }}
    >
      <Field label={accept ? 'Comment (optional)' : 'What is outstanding'}><Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} required={!accept} maxLength={2000} /></Field>
    </FormDialog>
  );
}

function Access() {
  const [clients, setClients] = useState<PortalClient[]>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [granting, setGranting] = useState<PortalClient | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.portal.access().then(setClients, (e) => setError(errorMessage(e)));
  useEffect(() => { void load(); void api.projects().then(setProjects); }, []);
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-ink-2">Invite a client under Administration › Users &amp; access with the <span className="font-medium text-ink">Client</span> role, then choose the projects they can see here. Client accounts can open nothing else in ConstructOS.</p>
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        {!clients ? <Skeleton className="m-5 h-32" /> : clients.length === 0 ? <EmptyState icon={UserCog} title="No client accounts yet">Invite one under Administration › Users &amp; access with the Client role.</EmptyState> : (
          <Table>
            <thead><tr><Th>Client</Th><Th>Projects they can see</Th><Th /></tr></thead>
            <tbody>
              {clients.map((c) => (
                <Tr key={c.id}>
                  <Td><span className="font-medium">{c.fullName}</span><div className="text-xs text-ink-3">{c.email}{c.isActive ? '' : ' · invitation not yet accepted'}</div></Td>
                  <Td>
                    {c.projects.length === 0 ? <span className="text-xs text-ink-3">None</span> : (
                      <div className="flex flex-wrap gap-1.5">
                        {c.projects.map((p) => (
                          <span key={p.projectId} className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-xs">
                            {p.code}
                            <button aria-label={`Remove ${p.code}`} className="text-ink-3 hover:text-critical-ink" onClick={() => void api.portal.revoke(c.id, p.projectId).then(load)}><Trash2 className="size-3" /></button>
                          </span>
                        ))}
                      </div>
                    )}
                  </Td>
                  <Td right><Button size="sm" variant="secondary" icon={Plus} onClick={() => setGranting(c)}>Share a project</Button></Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <GrantDialog client={granting} projects={projects} onClose={() => setGranting(null)} onDone={() => { setGranting(null); void load(); }} />
    </div>
  );
}

function GrantDialog({ client, projects, onClose, onDone }: { client: PortalClient | null; projects: Project[]; onClose: () => void; onDone: () => void }) {
  const available = projects.filter((p) => !client?.projects.some((x) => x.projectId === p.id));
  const [projectId, setProjectId] = useState('');
  useEffect(() => setProjectId(available[0]?.id ?? ''), [client]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog open={client !== null} onClose={onClose} title={client ? `Share a project with ${client.fullName}` : ''} description="They will see its progress, milestones, safety, certificates and variations in the portal." submitLabel="Share" onSubmit={async () => { await api.portal.grant(client!.id, projectId); onDone(); }}>
      {available.length === 0 ? <Alert tone="info">Every project is already shared with this client.</Alert> : (
        <Field label="Project"><Select value={projectId} onChange={(e) => setProjectId(e.target.value)} required>{available.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</Select></Field>
      )}
    </FormDialog>
  );
}
