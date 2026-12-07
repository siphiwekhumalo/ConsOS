import { useEffect, useState } from 'react';
import { FileUp, Plus, RefreshCw } from 'lucide-react';
import type { Me } from '../../../api';
import { execApi, holds } from '../../../api-work';
import { date } from '../../../lib/format';
import { FormDialog } from '../../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select, Table, Td, Th, Tr, errorMessage } from '../../../components/ui';

/** Gate access and time-and-attendance files, read through the column mappings in Factors & rules; and the equipment register. */
export function TimeImports({ me }: { me: Me }) {
  const [uploads, setUploads] = useState<Awaited<ReturnType<typeof execApi.gateUploads>>>([]);
  const [equipment, setEquipment] = useState<Awaited<ReturnType<typeof execApi.equipment>>>([]);
  const [msg, setMsg] = useState<{ tone: 'good' | 'critical' | 'warning' | 'info'; text: string; list?: string[] } | null>(null);
  const [adding, setAdding] = useState(false);
  const [version, setVersion] = useState(0);
  const canImport = holds(me, 'actuals.import', ['owner', 'admin', 'project_manager', 'finance', 'site_foreman']);
  const canEquip = holds(me, 'equipment.manage', ['owner', 'admin', 'project_manager', 'site_foreman']);
  useEffect(() => {
    void execApi.gateUploads().then(setUploads, () => undefined);
    void execApi.equipment().then(setEquipment, () => undefined);
  }, [version]);
  const read = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = '';
    return f ? { name: f.name, text: await f.text() } : null;
  };
  const gate = async (input: HTMLInputElement) => {
    const f = await read(input);
    if (!f) return;
    try {
      const check = await execApi.gateUpload(f.name, f.text, true);
      if (!window.confirm(`${check.rows} rows: ${check.new} new, ${check.duplicate} already loaded, ${check.noPerson} with an unknown badge${check.ambiguous ? `, ${check.ambiguous} ambiguous` : ''}.${check.warning ? `\n${check.warning}` : ''}${check.errors.length ? `\n${check.errors.length} lines not read.` : ''}\n\nLoad the new rows?`)) return;
      const r = await execApi.gateUpload(f.name, f.text, false);
      setMsg({ tone: r.noPerson ? 'warning' : 'good', text: `Loaded ${r.new} gate events${r.noPerson ? `; ${r.noPerson} have a badge no person carries yet (add it to the person, then match again)` : ''}.`, list: r.errors });
      setVersion((v) => v + 1);
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e), list: (e as { errors?: string[] }).errors });
    }
  };
  const hours = async (input: HTMLInputElement) => {
    const f = await read(input);
    if (!f) return;
    try {
      const check = await execApi.hoursImport(f.text, true);
      if (!window.confirm(`${check.rows} rows; ${check.matched} match a person${check.unknownPeople.length ? `, ${check.unknownPeople.length} people not found` : ''}.\n\nLoad them?`)) return;
      const r = await execApi.hoursImport(f.text, false);
      setMsg({ tone: r.unknownPeople.length ? 'warning' : 'good', text: `Loaded ${r.matched} days of hours. They show beside the labour actuals as a cross-check; fill billed hours from them on each job.`, list: r.unknownPeople.length ? [`Not found: ${r.unknownPeople.join(', ')}`] : r.errors });
    } catch (e) {
      setMsg({ tone: 'critical', text: errorMessage(e), list: (e as { errors?: string[] }).errors });
    }
  };
  const fileButton = (label: string, onPick: (i: HTMLInputElement) => void) => (
    <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] font-medium text-ink-2 hover:bg-surface-3">
      <FileUp className="size-4" /> {label}<input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => onPick(e.currentTarget)} />
    </label>
  );
  return (
    <div className="space-y-6">
      {msg && <Alert tone={msg.tone}>{msg.text}{msg.list && msg.list.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{msg.list.slice(0, 10).map((x) => <li key={x}>{x}</li>)}</ul>}</Alert>}
      <Card padded={false}>
        <div className="p-5 pb-3">
          <CardHeader
            title="Gate times and time and attendance"
            subtitle="Gate events pair each entry with the next exit; worked hours take off lunch over the threshold and round down (settings). People are found by badge (gate) or by the key set for the time-and-attendance file."
            actions={canImport && (
              <>
                {fileButton('Gate file', (i) => void gate(i))}
                {fileButton('Time and attendance', (i) => void hours(i))}
                <Button size="sm" variant="ghost" icon={RefreshCw} onClick={async () => { const r = await execApi.relink(); setMsg({ tone: 'info', text: `${r.relinked} gate events matched to people.` }); }}>Match badges again</Button>
              </>
            )}
          />
        </div>
        <Table>
          <thead><tr><Th>Gate file</Th><Th>Loaded</Th><Th className="text-right">Rows</Th><Th className="text-right">New</Th><Th className="text-right">Duplicates</Th><Th className="text-right">Unknown badge</Th></tr></thead>
          <tbody>{uploads.map((u) => <Tr key={u.id}><Td>{u.filename}</Td><Td className="text-ink-2">{date(u.createdAt.slice(0, 10))}</Td><Td className="text-right">{u.rowsTotal}</Td><Td className="text-right">{u.rowsCreated}</Td><Td className="text-right">{u.rowsDuplicate}</Td><Td className="text-right">{u.rowsNoPerson ? <Badge tone="warning">{u.rowsNoPerson}</Badge> : 0}</Td></Tr>)}</tbody>
        </Table>
      </Card>
      <Card padded={false}>
        <div className="p-5 pb-3"><CardHeader title="Equipment" subtitle="A register of tools, plant and safety equipment." actions={canEquip && <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>Equipment</Button>} /></div>
        <Table>
          <thead><tr><Th>Code</Th><Th>Name</Th><Th>Kind</Th><Th>Status</Th></tr></thead>
          <tbody>
            {equipment.map((e) => (
              <Tr key={e.id}>
                <Td mono>{e.code}</Td><Td>{e.name}</Td><Td className="capitalize text-ink-2">{e.kind}</Td>
                <Td>{canEquip ? <Select value={e.status} onChange={async (ev) => { await execApi.updateEquipment(e.id, { status: ev.target.value }); setVersion((v) => v + 1); }} className="w-36" aria-label="Status">{['available', 'in_use', 'maintenance', 'retired'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Select> : e.status}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>
      <EquipmentDialog open={adding} onClose={() => setAdding(false)} onSaved={() => setVersion((v) => v + 1)} />
    </div>
  );
}

function EquipmentDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: '', name: '', kind: 'tool' });
  useEffect(() => setF({ code: '', name: '', kind: 'tool' }), [open]);
  return (
    <FormDialog open={open} onClose={onClose} title="Add equipment" submitLabel="Add" onSubmit={async () => { await execApi.addEquipment(f); onSaved(); onClose(); }}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Code"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required maxLength={40} /></Field>
        <Field label="Name" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={120} /></Field>
        <Field label="Kind"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{['scaffolding', 'vehicle', 'tool', 'machinery', 'safety', 'other'].map((k) => <option key={k} value={k}>{k}</option>)}</Select></Field>
      </div>
    </FormDialog>
  );
}
