import { useEffect, useState } from 'react';
import { FileUp, Plus, Trash2, Users } from 'lucide-react';
import type { Me } from '../../../api';
import { holds, planApi, workApi, type Crew, type Person, type WorkSite, type WorkUnit } from '../../../api-work';
import { FormDialog } from '../../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

/** People on site and their crews: one crew per person, a lead per crew. */
export function Crews({ me }: { me: Me }) {
  const [sites, setSites] = useState<WorkSite[]>([]);
  const [siteId, setSiteId] = useState('');
  const [people, setPeople] = useState<Person[]>();
  const [crews, setCrews] = useState<Crew[]>([]);
  const [units, setUnits] = useState<WorkUnit[]>([]);
  const [adding, setAdding] = useState<'person' | 'crew' | null>(null);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical'; text: string; list?: string[] } | null>(null);
  const [version, setVersion] = useState(0);
  const can = holds(me, 'workforce.manage', ['owner', 'admin', 'project_manager', 'site_foreman']);
  useEffect(() => {
    void workApi.sites().then((s) => { setSites(s); setSiteId((x) => x || s[0]?.id || ''); }, () => undefined);
  }, []);
  useEffect(() => {
    if (!siteId) return;
    void planApi.people(siteId).then(setPeople, () => setPeople([]));
    void planApi.crews(siteId).then(setCrews, () => setCrews([]));
    void workApi.units(siteId).then(setUnits, () => setUnits([]));
  }, [siteId, version]);
  const changed = () => setVersion((v) => v + 1);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setMsg(null);
      changed();
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e) });
    }
  };
  const upload = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    const csv = await f.text();
    try {
      const check = await planApi.importPeople(siteId, csv, true);
      if (check.errors.length) return setMsg({ tone: 'critical', text: 'Nothing was loaded:', list: check.errors });
      if (!window.confirm(`Add ${check.added} and update ${check.updated} people?`)) return;
      const r = await planApi.importPeople(siteId, csv, false);
      setMsg({ tone: 'good', text: `Added ${r.added}, updated ${r.updated}.` });
      changed();
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e) });
    }
  };
  const unassigned = (people ?? []).filter((p) => p.isActive && !p.crewId);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={siteId} onChange={(e) => setSiteId(e.target.value)} className="w-48" aria-label="Site">{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        {can && (
          <>
            <Button size="sm" icon={Plus} onClick={() => setAdding('crew')}>Crew</Button>
            <Button size="sm" variant="secondary" icon={Plus} onClick={() => setAdding('person')}>Person</Button>
            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] font-medium text-ink-2 hover:bg-surface-3" title="CSV: employee no, first name, last name, ID number, badge, trade">
              <FileUp className="size-4" /> Upload people<input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void upload(e.currentTarget)} />
            </label>
          </>
        )}
      </div>
      {msg && <Alert tone={msg.tone}>{msg.text}{msg.list && <ul className="mt-1 list-disc pl-5 text-xs">{msg.list.slice(0, 12).map((x) => <li key={x}>{x}</li>)}</ul>}</Alert>}
      {!people ? <Skeleton className="h-48" /> : (
        <div className="grid gap-4 lg:grid-cols-3 xl:grid-cols-4">
          {crews.map((c) => {
            const members = Array.isArray(c.members) ? c.members : [];
            return (
              <Card key={c.id} padded={false}>
                <div className="p-4 pb-2">
                  <CardHeader title={c.name} subtitle={`${c.unitNumber ? `Unit ${c.unitNumber} · ` : ''}${c.workType} · ${c.cards ?? 0} cards`} actions={can && <Button size="sm" variant="ghost" icon={Trash2} aria-label="Remove crew" onClick={() => window.confirm(`Remove ${c.name}? Its people become unassigned.`) && void act(() => planApi.removeCrew(c.id))} />} />
                </div>
                <ul className="divide-y divide-line border-t border-line text-sm">
                  {members.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-2 px-4 py-2">
                      <span>{m.firstName} {m.lastName}{m.role === 'lead' && <Badge tone="brand" className="ml-1.5">Lead</Badge>}<span className="block text-xs text-ink-3">{m.trade}</span></span>
                      {can && m.role !== 'lead' && <button className="text-xs text-ink-3 hover:text-critical-ink" onClick={() => void act(() => planApi.movePerson(m.id, null))}>remove</button>}
                    </li>
                  ))}
                </ul>
                {can && unassigned.length > 0 && (
                  <div className="p-3">
                    <Select value="" onChange={(e) => e.target.value && void act(() => planApi.movePerson(e.target.value, c.id))} aria-label={`Add to ${c.name}`}>
                      <option value="">Add someone…</option>
                      {unassigned.map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName} · {p.trade}</option>)}
                    </Select>
                  </div>
                )}
              </Card>
            );
          })}
          {crews.length === 0 && <Card className="lg:col-span-2"><EmptyState icon={Users} title="No crews yet">Create crews to plan work onto them on the board.</EmptyState></Card>}
        </div>
      )}
      <Card padded={false}>
        <div className="p-5 pb-3"><CardHeader title={`People (${people?.length ?? 0})`} subtitle="The ID number and badge number connect a person to time-and-attendance and gate records." /></div>
        {people && people.length > 0 && (
          <Table>
            <thead><tr><Th>Name</Th><Th>Trade</Th><Th>Employee no.</Th><Th>ID number</Th><Th>Badge</Th><Th>Crew</Th></tr></thead>
            <tbody>{people.map((p) => <Tr key={p.id}><Td>{p.firstName} {p.lastName}{!p.isActive && <Badge className="ml-1.5">Inactive</Badge>}</Td><Td className="text-ink-2">{p.trade || '—'}</Td><Td mono>{p.employeeNo || '—'}</Td><Td mono>{p.nationalId || '—'}</Td><Td mono>{p.badgeNo || '—'}</Td><Td className="text-ink-2">{p.crewName ?? <span className="text-ink-3">Unassigned</span>}</Td></Tr>)}</tbody>
          </Table>
        )}
      </Card>
      <PersonDialog open={adding === 'person'} siteId={siteId} onClose={() => setAdding(null)} onSaved={changed} />
      <CrewDialog open={adding === 'crew'} siteId={siteId} units={units} people={unassigned} onClose={() => setAdding(null)} onSaved={changed} />
    </div>
  );
}

function PersonDialog({ open, siteId, onClose, onSaved }: { open: boolean; siteId: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ firstName: '', lastName: '', employeeNo: '', nationalId: '', badgeNo: '', trade: '' });
  useEffect(() => setF({ firstName: '', lastName: '', employeeNo: '', nationalId: '', badgeNo: '', trade: '' }), [open]);
  return (
    <FormDialog open={open} onClose={onClose} title="Add a person" submitLabel="Add" onSubmit={async () => { await planApi.addPerson({ siteId, ...f, nationalId: f.nationalId || null, badgeNo: f.badgeNo || null }); onSaved(); onClose(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="First name"><Input value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} required /></Field>
        <Field label="Last name"><Input value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} required /></Field>
        <Field label="Trade"><Input value={f.trade} onChange={(e) => setF({ ...f, trade: e.target.value })} /></Field>
        <Field label="Employee number"><Input value={f.employeeNo} onChange={(e) => setF({ ...f, employeeNo: e.target.value })} /></Field>
        <Field label="ID or passport number" hint="South African IDs are checked"><Input value={f.nationalId} onChange={(e) => setF({ ...f, nationalId: e.target.value })} /></Field>
        <Field label="Badge number" hint="For gate times"><Input value={f.badgeNo} onChange={(e) => setF({ ...f, badgeNo: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}

function CrewDialog({ open, siteId, units, people, onClose, onSaved }: { open: boolean; siteId: string; units: WorkUnit[]; people: Person[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: '', unitId: '', leadPersonId: '', workType: 'maintenance' });
  useEffect(() => setF({ name: '', unitId: '', leadPersonId: '', workType: 'maintenance' }), [open]);
  return (
    <FormDialog open={open} onClose={onClose} title="New crew" submitLabel="Create" onSubmit={async () => { await planApi.addCrew({ siteId, name: f.name, unitId: f.unitId || null, leadPersonId: f.leadPersonId || null, workType: f.workType }); onSaved(); onClose(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={100} /></Field>
        <Field label="Unit"><Select value={f.unitId} onChange={(e) => setF({ ...f, unitId: e.target.value })}><option value="">Any</option>{units.map((u) => <option key={u.id} value={u.id}>{u.number}</option>)}</Select></Field>
        <Field label="Lead"><Select value={f.leadPersonId} onChange={(e) => setF({ ...f, leadPersonId: e.target.value })}><option value="">Nobody yet</option>{people.map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName}</option>)}</Select></Field>
        <Field label="Work"><Select value={f.workType} onChange={(e) => setF({ ...f, workType: e.target.value })}><option value="maintenance">Maintenance</option><option value="shutdown">Shutdown</option><option value="project">Project</option></Select></Field>
      </div>
    </FormDialog>
  );
}
