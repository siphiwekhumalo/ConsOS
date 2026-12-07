import { useEffect, useMemo, useState } from 'react';
import { Building2, FileUp, KeyRound, Plus, Scale, Settings2, Users, Wrench } from 'lucide-react';
import { api, formatZar, request, type Me, type Party } from '../../../api';
import { execApi, invApi, jobsApi, holds, workApi, type AccessRow, type Catalogue, type Delegation, type RateItem, type TimeSystem, type UnitRole, type WorkSettings, type WorkSite, type WorkUnit } from '../../../api-work';
import { date } from '../../../lib/format';
import { FormDialog } from '../../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, Table, Tabs, Td, Textarea, Th, Tr, errorMessage } from '../../../components/ui';

type Tab = 'sites' | 'access' | 'approvals' | 'rates' | 'settings' | 'maintenance';
const UNIT_ROLES: { id: UnitRole; label: string }[] = [
  { id: 'supervisor', label: 'Supervisor' },
  { id: 'requestor', label: 'Client requestor' },
  { id: 'planner', label: 'Planner' },
  { id: 'budget_owner', label: 'Budget owner' },
];
const TIME_SYSTEMS: Record<TimeSystem, string> = { manual: 'Typed in', gate: 'Gate access times', import: 'Time and attendance import' };
const today = () => new Date().toISOString().slice(0, 10);

/** Read a chosen file as text (CSV uploads). */
async function fileText(input: HTMLInputElement) {
  const f = input.files?.[0];
  input.value = '';
  return f ? f.text() : null;
}

/**
 * Work management set-up: the sites and units work happens on, who works on
 * which site and signs for which unit, approval limits and stand-ins, signing
 * PINs, rate catalogues, and the factors and rules the calculations use.
 */
export function WorkSetup({ me }: { me: Me }) {
  const [tab, setTab] = useState<Tab>('sites');
  const canSetup = holds(me, 'pm.setup');
  const canApprovals = holds(me, 'pm.approval_setup');
  return (
    <div className="space-y-6">
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'sites', label: 'Sites & units', icon: Building2 },
          ...(canSetup ? [{ id: 'access' as Tab, label: 'Site access & unit roles', icon: Users }] : []),
          ...(canApprovals ? [{ id: 'approvals' as Tab, label: 'Approvals & PINs', icon: Scale }] : []),
          { id: 'rates', label: 'Rate catalogues', icon: FileUp },
          { id: 'settings', label: 'Factors & rules', icon: Settings2 },
          ...(canSetup ? [{ id: 'maintenance' as Tab, label: 'Holidays & maintenance', icon: Wrench }] : []),
        ]}
      />
      {tab === 'maintenance' && canSetup && <Maintenance me={me} />}
      {tab === 'sites' && <Sites me={me} />}
      {tab === 'access' && canSetup && <Access />}
      {tab === 'approvals' && canApprovals && <Approvals />}
      {tab === 'rates' && <Rates me={me} />}
      {tab === 'settings' && <SettingsTab me={me} />}
    </div>
  );
}

// ============================================================================ sites and units

function Sites({ me }: { me: Me }) {
  const can = holds(me, 'pm.setup');
  const [sites, setSites] = useState<WorkSite[]>();
  const [clients, setClients] = useState<Party[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<WorkSite | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    void workApi.sites(true).then((s) => {
      setSites(s);
      setSelected((cur) => cur ?? s[0]?.id ?? null);
    }, (e) => setError(errorMessage(e)));
  }, [version]);
  useEffect(() => {
    if (can) void api.finance.customers().then(setClients, () => undefined);
  }, [can]);
  const site = sites?.find((s) => s.id === selected) ?? null;

  return (
    <div className="grid gap-6 xl:grid-cols-[24rem_1fr] xl:items-start">
      <Card padded={false}>
        <div className="p-5 pb-3">
          <CardHeader title="Sites" subtitle="Each site belongs to a client. People see only the sites they are allocated to." actions={can && <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>Site</Button>} />
        </div>
        {error && <div className="px-5"><Alert>{error}</Alert></div>}
        {!sites ? <Skeleton className="m-5 h-32" /> : sites.length === 0 ? (
          <EmptyState icon={Building2} title="No sites yet">{can ? 'Add the client sites your teams work on.' : 'You are not allocated to any site yet.'}</EmptyState>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {sites.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => setSelected(s.id)} className={`flex w-full items-center gap-3 px-5 py-3 text-left transition-colors ${s.id === selected ? 'bg-brand-soft' : 'hover:bg-surface-3'}`}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-ink">{s.name}{s.code ? <span className="ml-1.5 text-xs text-ink-3">{s.code}</span> : null}</div>
                    <div className="truncate text-xs text-ink-3">{s.customerName} · {s.units} unit{s.units === 1 ? '' : 's'}</div>
                  </div>
                  {!s.isActive && <Badge>Inactive</Badge>}
                  {s.isActive && !s.limits && <Badge tone="warning">No approval limits</Badge>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {site ? <Units site={site} can={can} onEdit={() => setEditing(site)} /> : <Card><p className="text-sm text-ink-3">Choose a site to see its units.</p></Card>}
      <SiteDialog site={editing} clients={clients} onClose={() => setEditing(null)} onSaved={() => setVersion((v) => v + 1)} />
    </div>
  );
}

function SiteDialog({ site, clients, onClose, onSaved }: { site: WorkSite | 'new' | null; clients: Party[]; onClose: () => void; onSaved: () => void }) {
  const existing = site && site !== 'new' ? site : null;
  const blank = { customerId: '', name: '', code: '', latitude: '', longitude: '', timeSystem: 'manual' as TimeSystem, isActive: true };
  const [f, setF] = useState(blank);
  useEffect(() => {
    if (site) setF(existing ? { customerId: existing.customerId, name: existing.name, code: existing.code ?? '', latitude: existing.latitude ?? '', longitude: existing.longitude ?? '', timeSystem: existing.timeSystem, isActive: existing.isActive } : { ...blank, customerId: clients[0]?.id ?? '' });
  }, [site]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog
      open={site !== null}
      onClose={onClose}
      title={existing ? existing.name : 'Add a site'}
      submitLabel={existing ? 'Save' : 'Add site'}
      onSubmit={async () => {
        const body = { customerId: f.customerId, name: f.name, code: f.code || null, latitude: f.latitude || null, longitude: f.longitude || null, timeSystem: f.timeSystem };
        if (existing) await workApi.updateSite(existing.id, { ...body, isActive: f.isActive });
        else await workApi.addSite(body);
        onSaved();
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Client" className="sm:col-span-2">
          <Select value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })} required>
            <option value="" disabled>Choose a client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Site name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={160} /></Field>
        <Field label="Short code" hint="Optional"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} maxLength={20} /></Field>
        <Field label="Latitude" hint="For maps, e.g. -26.5"><Input value={f.latitude} onChange={(e) => setF({ ...f, latitude: e.target.value })} inputMode="decimal" /></Field>
        <Field label="Longitude"><Input value={f.longitude} onChange={(e) => setF({ ...f, longitude: e.target.value })} inputMode="decimal" /></Field>
        <Field label="Worked hours come from" className="sm:col-span-2" hint="The default source when populating labour actuals">
          <Select value={f.timeSystem} onChange={(e) => setF({ ...f, timeSystem: e.target.value as TimeSystem })}>
            {Object.entries(TIME_SYSTEMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        {existing && (
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active (inactive sites are hidden from new work)</label>
        )}
      </div>
    </FormDialog>
  );
}

function Units({ site, can, onEdit }: { site: WorkSite; can: boolean; onEdit: () => void }) {
  const [units, setUnits] = useState<WorkUnit[]>();
  const [classes, setClasses] = useState<string[]>([]);
  const [editing, setEditing] = useState<WorkUnit | 'new' | null>(null);
  const [importMsg, setImportMsg] = useState<{ tone: 'good' | 'critical' | 'info'; text: string; errors?: string[] } | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    setUnits(undefined);
    void workApi.units(site.id).then(setUnits, () => setUnits([]));
  }, [site.id, version]);
  useEffect(() => {
    void workApi.settings().then((s) => setClasses(s.settings.complexityClasses.map((c) => c.code)), () => undefined);
  }, []);
  const upload = async (input: HTMLInputElement) => {
    const csv = await fileText(input);
    if (!csv) return;
    try {
      const check = await workApi.importUnits(site.id, csv, true);
      if (check.errors.length) return setImportMsg({ tone: 'critical', text: `Nothing was loaded: ${check.errors.length} problem${check.errors.length === 1 ? '' : 's'}.`, errors: check.errors });
      if (!window.confirm(`Add ${check.added} and update ${check.updated} unit${check.added + check.updated === 1 ? '' : 's'} on ${site.name}?`)) return;
      const done = await workApi.importUnits(site.id, csv, false);
      setImportMsg({ tone: 'good', text: `Added ${done.added}, updated ${done.updated}.` });
      setVersion((v) => v + 1);
    } catch (e) {
      setImportMsg({ tone: 'critical', text: errorMessage(e) });
    }
  };
  return (
    <Card padded={false}>
      <div className="p-5 pb-4">
        <CardHeader
          title={`${site.name} · units`}
          subtitle={`${site.customerName} · hours from ${TIME_SYSTEMS[site.timeSystem].toLowerCase()}${site.limits ? ` · approvals from ${formatZar(site.limits.tier1Limit)}` : ''}`}
          actions={can && (
            <>
              <Button size="sm" variant="secondary" onClick={onEdit}>Edit site</Button>
              <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] font-medium text-ink-2 hover:bg-surface-3" title="CSV columns: number, name, group, planner group, complexity">
                <FileUp className="size-4" /> Upload units
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void upload(e.currentTarget)} />
              </label>
              <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>Unit</Button>
            </>
          )}
        />
        {importMsg && (
          <div className="mt-3">
            <Alert tone={importMsg.tone}>
              {importMsg.text}
              {importMsg.errors && <ul className="mt-1 list-disc pl-5 text-xs">{importMsg.errors.slice(0, 12).map((e) => <li key={e}>{e}</li>)}</ul>}
            </Alert>
          </div>
        )}
      </div>
      {!units ? <Skeleton className="m-5 h-40" /> : units.length === 0 ? <EmptyState icon={Building2} title="No units on this site">Units are the plant areas work is scoped against. Add them one by one or upload a CSV.</EmptyState> : (
        <Table>
          <thead><tr><Th>Unit</Th><Th>Group</Th><Th>Planner group</Th><Th>Complexity</Th><Th>Accountable people</Th></tr></thead>
          <tbody>
            {units.map((u) => (
              <Tr key={u.id} onClick={can ? () => setEditing(u) : undefined}>
                <Td><span className="font-medium">{u.number}</span>{u.name && <span className="ml-1.5 text-ink-3">{u.name}</span>}{!u.isActive && <Badge className="ml-1.5">Inactive</Badge>}</Td>
                <Td className="text-ink-2">{u.groupLabel || '—'}</Td>
                <Td className="text-ink-2">{u.plannerGroup || '—'}</Td>
                <Td>{u.complexityClass ? <Badge tone="brand">{u.complexityClass}</Badge> : <span className="text-ink-3">—</span>}</Td>
                <Td className="text-xs text-ink-2">{u.roles.length ? u.roles.map((r) => `${r.fullName} (${UNIT_ROLES.find((x) => x.id === r.role)?.label})`).join(', ') : <span className="text-ink-3">Nobody assigned</span>}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      <UnitDialog siteId={site.id} unit={editing} classes={classes} onClose={() => setEditing(null)} onSaved={() => setVersion((v) => v + 1)} />
    </Card>
  );
}

function UnitDialog({ siteId, unit, classes, onClose, onSaved }: { siteId: string; unit: WorkUnit | 'new' | null; classes: string[]; onClose: () => void; onSaved: () => void }) {
  const existing = unit && unit !== 'new' ? unit : null;
  const blank = { number: '', name: '', groupLabel: '', plannerGroup: '', complexityClass: '', isActive: true };
  const [f, setF] = useState(blank);
  useEffect(() => {
    if (unit) setF(existing ? { number: existing.number, name: existing.name, groupLabel: existing.groupLabel, plannerGroup: existing.plannerGroup, complexityClass: existing.complexityClass, isActive: existing.isActive } : blank);
  }, [unit]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog
      open={unit !== null}
      onClose={onClose}
      title={existing ? `Unit ${existing.number}` : 'Add a unit'}
      submitLabel={existing ? 'Save' : 'Add unit'}
      onSubmit={async () => {
        if (existing) await workApi.updateUnit(existing.id, f);
        else await workApi.addUnit({ ...f, siteId });
        onSaved();
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Unit number"><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} required maxLength={60} /></Field>
        <Field label="Name" hint="Optional"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={160} /></Field>
        <Field label="Group"><Input value={f.groupLabel} onChange={(e) => setF({ ...f, groupLabel: e.target.value })} maxLength={60} /></Field>
        <Field label="Planner group"><Input value={f.plannerGroup} onChange={(e) => setF({ ...f, plannerGroup: e.target.value })} maxLength={60} /></Field>
        <Field label="Complexity class" hint="Raises scaffold manhour allowances (see Factors & rules)">
          <Select value={f.complexityClass} onChange={(e) => setF({ ...f, complexityClass: e.target.value })}>
            <option value="">None</option>
            {classes.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </Field>
        {existing && <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label>}
      </div>
    </FormDialog>
  );
}

// ============================================================================ access

function Access() {
  const [rows, setRows] = useState<AccessRow[]>();
  const [sites, setSites] = useState<WorkSite[]>([]);
  const [editing, setEditing] = useState<AccessRow | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    void workApi.access().then(setRows, () => setRows([]));
    void workApi.sites(true).then(setSites, () => undefined);
  }, [version]);
  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? '?';
  return (
    <Card padded={false}>
      <div className="p-5 pb-4">
        <CardHeader title="Who works where" subtitle="Site allocation decides which sites' work a person sees (people with “See work on every site” see all). Unit roles decide who signs scope approvals." />
      </div>
      {!rows ? <Skeleton className="m-5 h-40" /> : (
        <Table>
          <thead><tr><Th>Person</Th><Th>Sites</Th><Th>Unit roles</Th><Th>Signing PIN</Th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <Tr key={r.id} onClick={() => setEditing(r)}>
                <Td><div className="font-medium">{r.fullName}</div><div className="text-xs capitalize text-ink-3">{r.role.replace(/_/g, ' ')}</div></Td>
                <Td className="text-ink-2">{r.siteIds.length ? r.siteIds.map(siteName).join(', ') : <span className="text-warning-ink">No site</span>}</Td>
                <Td className="text-ink-2">{r.unitRoles.length || '—'}</Td>
                <Td>{r.pinSetAt ? <Badge tone="good">Set {date(r.pinSetAt.slice(0, 10))}</Badge> : <span className="text-ink-3">—</span>}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      <AccessDialog row={editing} sites={sites} onClose={() => setEditing(null)} onSaved={() => setVersion((v) => v + 1)} />
    </Card>
  );
}

function AccessDialog({ row, sites, onClose, onSaved }: { row: AccessRow | null; sites: WorkSite[]; onClose: () => void; onSaved: () => void }) {
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [roles, setRoles] = useState<{ unitId: string; role: UnitRole }[]>([]);
  const [units, setUnits] = useState<Record<string, WorkUnit[]>>({});
  useEffect(() => {
    if (!row) return;
    setSiteIds(row.siteIds);
    setRoles(row.unitRoles);
  }, [row]);
  useEffect(() => {
    for (const id of siteIds) if (!units[id]) void workApi.units(id).then((u) => setUnits((m) => ({ ...m, [id]: u })), () => undefined);
  }, [siteIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleSite = (id: string) => setSiteIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const hasRole = (unitId: string, role: UnitRole) => roles.some((r) => r.unitId === unitId && r.role === role);
  const toggleRole = (unitId: string, role: UnitRole) => setRoles((rs) => (hasRole(unitId, role) ? rs.filter((r) => !(r.unitId === unitId && r.role === role)) : [...rs, { unitId, role }]));
  return (
    <FormDialog
      open={row !== null}
      onClose={onClose}
      title={row ? `${row.fullName}: sites and unit roles` : ''}
      submitLabel="Save"
      wide
      onSubmit={async () => {
        const allowed = new Set(siteIds.flatMap((s) => (units[s] ?? []).map((u) => u.id)));
        await workApi.setAccess(row!.id, { siteIds, unitRoles: roles.filter((r) => allowed.has(r.unitId)) });
        onSaved();
        onClose();
      }}
    >
      <div className="space-y-4">
        <div>
          <div className="mb-1.5 text-[13px] font-medium text-ink">Sites</div>
          <div className="flex flex-wrap gap-2">
            {sites.map((s) => (
              <label key={s.id} className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-sm">
                <input type="checkbox" checked={siteIds.includes(s.id)} onChange={() => toggleSite(s.id)} /> {s.name} <span className="text-xs text-ink-3">{s.customerName}</span>
              </label>
            ))}
          </div>
        </div>
        {siteIds.map((sid) => (
          <div key={sid}>
            <div className="mb-1.5 text-[13px] font-medium text-ink">Unit roles on {sites.find((s) => s.id === sid)?.name}</div>
            {!units[sid] ? <Skeleton className="h-16" /> : units[sid]!.length === 0 ? <p className="text-xs text-ink-3">No units on this site.</p> : (
              <div className="max-h-64 overflow-auto rounded-lg border border-line">
                <table className="w-full text-sm">
                  <thead><tr className="bg-surface-2 text-xs text-ink-3"><th className="px-2 py-1.5 text-left font-medium">Unit</th>{UNIT_ROLES.map((r) => <th key={r.id} className="px-2 py-1.5 font-medium">{r.label}</th>)}</tr></thead>
                  <tbody>
                    {units[sid]!.map((u) => (
                      <tr key={u.id} className="border-t border-line">
                        <td className="px-2 py-1">{u.number}</td>
                        {UNIT_ROLES.map((r) => <td key={r.id} className="px-2 py-1 text-center"><input type="checkbox" aria-label={`${r.label} on ${u.number}`} checked={hasRole(u.id, r.id)} onChange={() => toggleRole(u.id, r.id)} /></td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}
      </div>
    </FormDialog>
  );
}

// ============================================================================ approvals, stand-ins and PINs

function Approvals() {
  const [sites, setSites] = useState<WorkSite[]>();
  const [people, setPeople] = useState<AccessRow[]>([]);
  const [delegations, setDelegations] = useState<Delegation[]>([]);
  const [limitsFor, setLimitsFor] = useState<WorkSite | null>(null);
  const [addingCover, setAddingCover] = useState(false);
  const [pinFor, setPinFor] = useState<AccessRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);
  useEffect(() => {
    void workApi.sites().then(setSites, (e) => setError(errorMessage(e)));
    void workApi.access().then(setPeople, () => undefined);
    void workApi.delegations().then(setDelegations, () => undefined);
  }, [version]);
  const name = (id: string) => people.find((p) => p.id === id)?.fullName ?? '—';
  return (
    <div className="space-y-6">
      {error && <Alert>{error}</Alert>}
      <Card padded={false}>
        <div className="p-5 pb-4">
          <CardHeader title="Approval limits" subtitle="Values excl. VAT. Below tier 1 nobody needs to approve; from tier 1 the tier-1 approver signs; from tier 2 both sign. A site without limits cannot have priced work approved." />
        </div>
        {!sites ? <Skeleton className="m-5 h-32" /> : (
          <Table>
            <thead><tr><Th>Site</Th><Th>Tier 1</Th><Th>Tier 2</Th></tr></thead>
            <tbody>
              {sites.map((s) => (
                <Tr key={s.id} onClick={() => setLimitsFor(s)}>
                  <Td><div className="font-medium">{s.name}</div><div className="text-xs text-ink-3">{s.customerName}</div></Td>
                  {s.limits ? (
                    <>
                      <Td>{formatZar(s.limits.tier1Limit)} · {name(s.limits.tier1UserId)}</Td>
                      <Td>{formatZar(s.limits.tier2Limit)} · {name(s.limits.tier2UserId)}</Td>
                    </>
                  ) : (
                    <>
                      <Td className="text-warning-ink">Not set</Td>
                      <Td className="text-warning-ink">Priced work on this site cannot be approved</Td>
                    </>
                  )}
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card padded={false}>
          <div className="p-5 pb-4">
            <CardHeader title="Stand-ins" subtitle="Dated cover for an approver who is away or conflicted." actions={<Button size="sm" icon={Plus} onClick={() => setAddingCover(true)}>Stand-in</Button>} />
          </div>
          {delegations.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">No current or upcoming stand-ins.</p> : (
            <Table>
              <thead><tr><Th>Approver</Th><Th>Covered by</Th><Th>Dates</Th><Th /></tr></thead>
              <tbody>
                {delegations.map((d) => (
                  <Tr key={d.id}>
                    <Td>{d.fromName}</Td>
                    <Td>{d.toName}<div className="text-xs capitalize text-ink-3">{d.reason}{d.note ? ` · ${d.note}` : ''}</div></Td>
                    <Td className="text-ink-2">{date(d.startsOn)} – {date(d.endsOn)}</Td>
                    <Td><Button size="sm" variant="ghost" onClick={async () => { await workApi.endDelegation(d.id); changed(); }}>End</Button></Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        <Card padded={false}>
          <div className="p-5 pb-4">
            <CardHeader title="Signing PINs" subtitle="Client approvers sign scope approvals with a five-digit PIN. Only an administrator sets or clears one; nobody can read it back." />
          </div>
          <Table>
            <thead><tr><Th>Person</Th><Th>PIN</Th><Th /></tr></thead>
            <tbody>
              {people.map((p) => (
                <Tr key={p.id}>
                  <Td>{p.fullName}</Td>
                  <Td>{p.pinSetAt ? <Badge tone="good">Set {date(p.pinSetAt.slice(0, 10))}</Badge> : <span className="text-ink-3">Not set</span>}</Td>
                  <Td className="whitespace-nowrap text-right">
                    <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => setPinFor(p)}>{p.pinSetAt ? 'Change' : 'Set'}</Button>
                    {p.pinSetAt && <Button size="sm" variant="ghost" onClick={async () => { await workApi.clearPin(p.id); changed(); }}>Clear</Button>}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </div>
      <LimitsDialog site={limitsFor} people={people} onClose={() => setLimitsFor(null)} onSaved={changed} />
      <CoverDialog open={addingCover} people={people} onClose={() => setAddingCover(false)} onSaved={changed} />
      <PinDialog person={pinFor} onClose={() => setPinFor(null)} onSaved={changed} />
    </div>
  );
}

function LimitsDialog({ site, people, onClose, onSaved }: { site: WorkSite | null; people: AccessRow[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ tier1UserId: '', tier1Limit: '', tier2UserId: '', tier2Limit: '' });
  useEffect(() => {
    if (site) setF(site.limits ? { tier1UserId: site.limits.tier1UserId, tier1Limit: site.limits.tier1Limit, tier2UserId: site.limits.tier2UserId, tier2Limit: site.limits.tier2Limit } : { tier1UserId: '', tier1Limit: '', tier2UserId: '', tier2Limit: '' });
  }, [site]);
  const pick = (v: string, k: 'tier1UserId' | 'tier2UserId') => (
    <Select value={v} onChange={(e) => setF({ ...f, [k]: e.target.value })} required>
      <option value="" disabled>Choose</option>
      {people.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
    </Select>
  );
  return (
    <FormDialog
      open={site !== null}
      onClose={onClose}
      title={site ? `Approval limits · ${site.name}` : ''}
      submitLabel="Save limits"
      onSubmit={async () => {
        await workApi.setLimits(site!.id, f);
        onSaved();
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Tier 1 from (R)"><Input value={f.tier1Limit} onChange={(e) => setF({ ...f, tier1Limit: e.target.value })} inputMode="decimal" required /></Field>
        <Field label="Tier 1 approver">{pick(f.tier1UserId, 'tier1UserId')}</Field>
        <Field label="Tier 2 from (R)" hint="Above tier 1; both sign from here"><Input value={f.tier2Limit} onChange={(e) => setF({ ...f, tier2Limit: e.target.value })} inputMode="decimal" required /></Field>
        <Field label="Tier 2 approver" hint="Someone other than tier 1">{pick(f.tier2UserId, 'tier2UserId')}</Field>
      </div>
    </FormDialog>
  );
}

function CoverDialog({ open, people, onClose, onSaved }: { open: boolean; people: AccessRow[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ fromUserId: '', toUserId: '', startsOn: today(), endsOn: today(), reason: 'absence' as Delegation['reason'], note: '' });
  return (
    <FormDialog open={open} onClose={onClose} title="Add a stand-in" submitLabel="Add" onSubmit={async () => { await workApi.addDelegation(f); onSaved(); onClose(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Approver"><Select value={f.fromUserId} onChange={(e) => setF({ ...f, fromUserId: e.target.value })} required><option value="" disabled>Choose</option>{people.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}</Select></Field>
        <Field label="Covered by"><Select value={f.toUserId} onChange={(e) => setF({ ...f, toUserId: e.target.value })} required><option value="" disabled>Choose</option>{people.filter((p) => p.id !== f.fromUserId).map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}</Select></Field>
        <Field label="From"><Input type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} required /></Field>
        <Field label="Until"><Input type="date" value={f.endsOn} min={f.startsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} required /></Field>
        <Field label="Reason"><Select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value as Delegation['reason'] })}><option value="absence">Away</option><option value="conflict">Conflict of interest</option><option value="other">Other</option></Select></Field>
        <Field label="Note"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={500} /></Field>
      </div>
    </FormDialog>
  );
}

function PinDialog({ person, onClose, onSaved }: { person: AccessRow | null; onClose: () => void; onSaved: () => void }) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  useEffect(() => {
    setPin('');
    setAgain('');
  }, [person]);
  return (
    <FormDialog
      open={person !== null}
      onClose={onClose}
      title={person ? `Signing PIN · ${person.fullName}` : ''}
      description="Tell the person their PIN privately. It is stored only as a salted hash."
      submitLabel="Set PIN"
      onSubmit={async () => {
        if (!/^\d{5}$/.test(pin)) throw new Error('A PIN is five digits');
        if (pin !== again) throw new Error('The two PINs do not match');
        await workApi.setPin(person!.id, pin);
        onSaved();
        onClose();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="PIN"><Input type="password" inputMode="numeric" autoComplete="new-password" maxLength={5} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} required /></Field>
        <Field label="PIN again"><Input type="password" inputMode="numeric" autoComplete="new-password" maxLength={5} value={again} onChange={(e) => setAgain(e.target.value.replace(/\D/g, ''))} required /></Field>
      </div>
    </FormDialog>
  );
}

// ============================================================================ rate catalogues

const STATUS_TONE = { draft: 'neutral', active: 'good', retired: 'neutral' } as const;

function Rates({ me }: { me: Me }) {
  const can = holds(me, 'pm.rates');
  const [list, setList] = useState<Catalogue[]>();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [version, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);
  useEffect(() => {
    void workApi.catalogues().then((l) => {
      setList(l);
      setOpenId((cur) => cur ?? l.find((c) => c.status === 'active')?.id ?? l[0]?.id ?? null);
    }, () => setList([]));
  }, [version]);
  return (
    <div className="grid gap-6 xl:grid-cols-[22rem_1fr] xl:items-start">
      <Card padded={false}>
        <div className="p-5 pb-3">
          <CardHeader title="Rate catalogues" subtitle="The unit rates and surcharge factors pricing reads. A live catalogue is frozen; copy it to change rates." actions={can && <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>Catalogue</Button>} />
        </div>
        {!list ? <Skeleton className="m-5 h-24" /> : list.length === 0 ? <EmptyState icon={FileUp} title="No rates yet">Create a catalogue and upload its rates from CSV.</EmptyState> : (
          <ul className="divide-y divide-line border-t border-line">
            {list.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => setOpenId(c.id)} className={`flex w-full items-center gap-3 px-5 py-3 text-left ${c.id === openId ? 'bg-brand-soft' : 'hover:bg-surface-3'}`}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{c.name}</div>
                    <div className="truncate text-xs text-ink-3">{c.customerName ?? 'Standard rates (any client)'} · from {date(c.effectiveFrom)} · {c.rates} rates</div>
                  </div>
                  <Badge tone={STATUS_TONE[c.status]}>{c.status === 'active' ? 'Live' : c.status === 'draft' ? 'Draft' : 'Retired'}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {openId ? <CatalogueDetail id={openId} can={can} version={version} onChanged={changed} onGone={() => { setOpenId(null); changed(); }} /> : <Card><p className="text-sm text-ink-3">Choose a catalogue.</p></Card>}
      <NewCatalogueDialog open={adding} onClose={() => setAdding(false)} onSaved={(c) => { setOpenId(c.id); changed(); }} />
    </div>
  );
}

function NewCatalogueDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: (c: Catalogue) => void }) {
  const [clients, setClients] = useState<Party[]>([]);
  const [f, setF] = useState({ name: '', customerId: '', effectiveFrom: today() });
  useEffect(() => {
    if (open) void api.finance.customers().then(setClients, () => undefined);
  }, [open]);
  return (
    <FormDialog open={open} onClose={onClose} title="New rate catalogue" submitLabel="Create draft" onSubmit={async () => { const c = await workApi.addCatalogue({ ...f, customerId: f.customerId || null }); onSaved(c); onClose(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={160} placeholder="e.g. 2027 maintenance rates" /></Field>
        <Field label="Client"><Select value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })}><option value="">Standard rates (any client)</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Effective from"><Input type="date" value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} required /></Field>
      </div>
    </FormDialog>
  );
}

function CatalogueDetail({ id, can, version, onChanged, onGone }: { id: string; can: boolean; version: number; onChanged: () => void; onGone: () => void }) {
  const [c, setC] = useState<Catalogue & { items: RateItem[] }>();
  const [filter, setFilter] = useState('');
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string; errors?: string[] } | null>(null);
  useEffect(() => {
    setMsg(null);
    void workApi.catalogue(id).then(setC, () => setC(undefined));
  }, [id, version]);
  const items = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (c?.items ?? []).filter((i) => !q || `${i.code} ${i.rateKey} ${i.category} ${i.description}`.toLowerCase().includes(q));
  }, [c, filter]);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg({ tone: 'good', text: ok });
      onChanged();
    } catch (e) {
      const err = e as Error & { errors?: string[] };
      setMsg({ tone: 'critical', text: errorMessage(e), errors: err.errors });
    }
  };
  const upload = async (input: HTMLInputElement, mode: 'replace' | 'add') => {
    const csv = await fileText(input);
    if (csv) await act(async () => { const r = await workApi.importRates(id, csv, mode); setMsg({ tone: 'good', text: `Loaded ${r.loaded} rates; the catalogue now has ${r.total}.` }); }, 'Rates loaded');
  };
  if (!c) return <Card><Skeleton className="h-40" /></Card>;
  const draft = c.status === 'draft';
  return (
    <Card padded={false}>
      <div className="p-5 pb-4">
        <CardHeader
          title={c.name}
          subtitle={`${c.customerName ?? 'Standard rates (any client)'} · effective ${date(c.effectiveFrom)} · ${c.items.length} rates`}
          actions={can && (
            <>
              {draft && (
                <>
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] font-medium text-ink-2 hover:bg-surface-3" title="Replaces every rate in this draft">
                    <FileUp className="size-4" /> Upload (replace)
                    <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void upload(e.currentTarget, 'replace')} />
                  </label>
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] font-medium text-ink-2 hover:bg-surface-3" title="Adds new rates and updates matching ones">
                    Upload (add)
                    <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void upload(e.currentTarget, 'add')} />
                  </label>
                  <Button size="sm" disabled={!c.items.length} onClick={() => window.confirm('Put this catalogue live? Its rates are then frozen, and the client’s current live catalogue is retired.') && void act(() => workApi.activate(id), 'The catalogue is live')}>Put live</Button>
                  <Button size="sm" variant="ghost" onClick={() => window.confirm('Delete this draft?') && void workApi.deleteCatalogue(id).then(onGone)}>Delete</Button>
                </>
              )}
              {!draft && <Button size="sm" variant="secondary" onClick={() => void act(() => workApi.copyCatalogue(id), 'Copied to a new draft')}>Copy to new draft</Button>}
              {c.status === 'active' && <Button size="sm" variant="ghost" onClick={() => window.confirm('Retire this catalogue? Pricing will have no live rates for this client until another goes live.') && void act(() => workApi.retire(id), 'Retired')}>Retire</Button>}
            </>
          )}
        />
        {draft && can && <p className="mt-2 text-xs text-ink-3">CSV headings: code, rate key, category, work type, discipline, description, unit, unit price, type (“factor” for surcharges). Common alternatives (activity number, UoM, unit rate, event) are recognised.</p>}
        {msg && (
          <div className="mt-3">
            <Alert tone={msg.tone}>
              {msg.text}
              {msg.errors && <ul className="mt-1 list-disc pl-5 text-xs">{msg.errors.slice(0, 15).map((e) => <li key={e}>{e}</li>)}</ul>}
            </Alert>
          </div>
        )}
        <Input className="mt-3 w-72" placeholder="Filter rates" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {items.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">{c.items.length ? 'No rates match.' : 'No rates yet.'}</p> : (
        <Table>
          <thead><tr><Th>Code</Th><Th>Rate key</Th><Th>Category</Th><Th>Work type</Th><Th>Description</Th><Th className="text-right">Rate</Th></tr></thead>
          <tbody>
            {items.slice(0, 500).map((i) => (
              <Tr key={i.id}>
                <Td mono>{i.code || '—'}</Td>
                <Td mono>{i.rateKey}</Td>
                <Td className="text-ink-2">{i.category || 'any'}</Td>
                <Td className="capitalize text-ink-2">{i.workType || 'any'}</Td>
                <Td className="text-ink-2">{i.description}</Td>
                <Td className="whitespace-nowrap text-right tabular-nums">{i.isFactor ? `× ${Number(i.unitPrice)}` : `${formatZar(i.unitPrice)} / ${i.unit}`}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {items.length > 500 && <p className="px-5 py-3 text-xs text-ink-3">Showing the first 500; filter to find others.</p>}
    </Card>
  );
}

// ============================================================================ factors and rules

function SettingsTab({ me }: { me: Me }) {
  const can = holds(me, 'pm.rates');
  const [data, setData] = useState<{ settings: WorkSettings; overrides: Record<string, unknown> }>();
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string; errors?: string[] } | null>(null);
  const load = () => void workApi.settings().then((d) => { setData(d); setText(JSON.stringify(d.settings, null, 2)); }, () => undefined);
  useEffect(load, []);
  if (!data) return <Card><Skeleton className="h-64" /></Card>;
  const changedSections = Object.keys(data.overrides);
  const save = async () => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return setMsg({ tone: 'critical', text: 'That is not valid JSON' });
    }
    try {
      await workApi.changeSettings(parsed);
      setMsg({ tone: 'good', text: 'Saved' });
      load();
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e), errors: (e as { errors?: string[] }).errors });
    }
  };
  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_22rem] xl:items-start">
      <Card>
        <CardHeader
          title="Factors and rules"
          subtitle="Everything the scope, pricing, labour and planning calculations use: manhour factors, complexity classes, the overtime calendar, gate-time rules, crew capacity, approval thresholds and hindrance reasons."
          actions={can && <Button size="sm" onClick={() => void save()}>Save</Button>}
        />
        {msg && (
          <div className="mt-3">
            <Alert tone={msg.tone}>
              {msg.text}
              {msg.errors && <ul className="mt-1 list-disc pl-5 text-xs">{msg.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
            </Alert>
          </div>
        )}
        <Textarea className="mt-4 font-mono text-xs" rows={30} value={text} onChange={(e) => setText(e.target.value)} readOnly={!can} spellCheck={false} />
      </Card>
      <Card>
        <CardHeader title="Changed from the defaults" />
        {changedSections.length === 0 ? <p className="mt-2 text-sm text-ink-3">Nothing: every value is the standard default.</p> : (
          <ul className="mt-3 space-y-2">
            {changedSections.map((k) => (
              <li key={k} className="flex items-center justify-between gap-2 text-sm">
                <span className="font-mono">{k}</span>
                {can && <Button size="sm" variant="ghost" onClick={() => void workApi.changeSettings({ [k]: null }).then(load)}>Reset</Button>}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-5 border-t border-line pt-4">
          <div className="text-[13px] font-medium text-ink">Complexity classes</div>
          <div className="mt-2 flex flex-wrap gap-1.5">{data.settings.complexityClasses.map((c) => <Badge key={c.code} tone="brand">{c.code} +{Math.round(c.uplift * 100)}%</Badge>)}</div>
        </div>
      </Card>
    </div>
  );
}

// ============================================================================ holidays and maintenance

/**
 * Public holidays (double time in the labour calendar) and the maintenance
 * tasks an administrator runs now and then.
 */
function Maintenance({ me }: { me: Me }) {
  const [days, setDays] = useState<{ day: string; name: string }[]>();
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'info'; text: string } | null>(null);
  const canRates = holds(me, 'pm.rates');
  useEffect(() => {
    void request<{ day: string; name: string }[]>('/api/v1/pm/work/holidays').then((d) => { setDays(d); setText(d.map((x) => `${x.day} ${x.name}`.trim()).join('\n')); }, () => setDays([]));
  }, []);
  const run = async (label: string, fn: () => Promise<Record<string, unknown>>) => {
    try {
      const r = await fn();
      setMsg({ tone: 'good', text: `${label}: ${Object.entries(r).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${v} ${k}`).join(', ') || 'done'}.` });
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e) });
    }
  };
  const saveHolidays = async () => {
    const parsed = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => ({ day: l.slice(0, 10), name: l.slice(10).trim() }));
    const bad = parsed.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d.day));
    if (bad) return setMsg({ tone: 'critical', text: `"${bad.day}" is not a date (YYYY-MM-DD)` });
    try {
      setDays(await request<{ day: string; name: string }[]>('/api/v1/pm/work/holidays', { method: 'PUT', body: JSON.stringify({ days: parsed }) }));
      setMsg({ tone: 'good', text: `${parsed.length} public holidays saved.` });
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e) });
    }
  };
  return (
    <div className="grid gap-6 xl:grid-cols-2 xl:items-start">
      {msg && <div className="xl:col-span-2"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Card>
        <CardHeader title="Public holidays" subtitle="One per line: date and name. Hours on these days are double time." actions={canRates && <Button size="sm" onClick={() => void saveHolidays()}>Save</Button>} />
        {!days ? <Skeleton className="mt-4 h-40" /> : <Textarea className="mt-4 font-mono text-xs" rows={14} value={text} readOnly={!canRates} onChange={(e) => setText(e.target.value)} placeholder="2027-01-01 New Year's Day" />}
      </Card>
      <Card>
        <CardHeader title="Maintenance" subtitle="Tasks to run after loading data or changing settings. Each is safe to run more than once." />
        <ul className="mt-4 space-y-3 text-sm">
          <li className="flex items-center justify-between gap-3"><span><span className="font-medium">Match client POs to jobs</span><span className="block text-xs text-ink-3">Every unmatched PO, by PR number then work order.</span></span><Button size="sm" variant="secondary" onClick={() => void run('PO matching', () => jobsApi.automatch())}>Run</Button></li>
          <li className="flex items-center justify-between gap-3"><span><span className="font-medium">Match gate badges again</span><span className="block text-xs text-ink-3">After adding people or badge numbers.</span></span><Button size="sm" variant="secondary" onClick={() => void run('Gate matching', () => execApi.relink())}>Run</Button></li>
          <li className="flex items-center justify-between gap-3"><span><span className="font-medium">Rebuild activities</span><span className="block text-xs text-ink-3">Bring every priced job's board cards in line with its scope.</span></span><Button size="sm" variant="secondary" onClick={() => void run('Activities', () => invApi.maintenance('rebuild-activities'))}>Run</Button></li>
          <li className="flex items-center justify-between gap-3"><span><span className="font-medium">Re-measure scope</span><span className="block text-xs text-ink-3">Work out measures and manhours again with today's factors, for jobs whose scope can still change.</span></span><Button size="sm" variant="secondary" onClick={() => void run('Scope', () => invApi.maintenance('remeasure-scope'))}>Run</Button></li>
        </ul>
      </Card>
    </div>
  );
}