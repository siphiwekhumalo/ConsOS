import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Lock, Plus, RotateCcw, Save, ShieldCheck, Trash2, Users as UsersIcon } from 'lucide-react';
import { api, type Me, type RolesOverview, type Role } from '../../api';
import { useAsync } from '../../lib/useAsync';
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Skeleton, Textarea, errorMessage } from '../../components/ui';

type Selected = { kind: 'builtin'; role: Role } | { kind: 'custom'; id: string };

/**
 * Settings › Roles & permissions. Built-in roles can be adjusted (except owner
 * and client, which are fixed); custom roles hold exactly what they are given
 * and are assigned on Users & access. You can only grant what you hold.
 */
export function Roles({ me }: { me: Me }) {
  const { data, error, reload } = useAsync(() => api.roles());
  const [selected, setSelected] = useState<Selected>({ kind: 'builtin', role: 'project_manager' });
  const [creating, setCreating] = useState(false);

  return (
    <div>
      <PageHeader
        title="Roles & permissions"
        description={`What each role in ${me.tenant.name} may do. Changes apply to everyone with the role within a minute, and are recorded in the audit trail.`}
        actions={<Button icon={Plus} onClick={() => setCreating(true)}>New role</Button>}
      />
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <Card padded={false} className="h-fit">
          <RoleList data={data} selected={selected} onSelect={setSelected} />
        </Card>
        {data ? (
          <RoleEditor key={selected.kind === 'builtin' ? selected.role : selected.id} data={data} selected={selected} onSaved={reload} onDeleted={() => { setSelected({ kind: 'builtin', role: 'project_manager' }); void reload(); }} />
        ) : (
          <Card><Skeleton className="h-96 w-full" /></Card>
        )}
      </div>

      <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-3">
        <ShieldCheck className="size-3.5" /> Owners always have every permission, so an organisation can never lock itself out.
      </p>

      {creating && data && (
        <NewRoleDialog
          data={data}
          onClose={() => setCreating(false)}
          onCreated={(id) => { setCreating(false); setSelected({ kind: 'custom', id }); void reload(); }}
        />
      )}
    </div>
  );
}

function RoleList({ data, selected, onSelect }: { data: RolesOverview | null | undefined;selected: Selected; onSelect: (s: Selected) => void }) {
  if (!data) return <div className="space-y-2 p-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>;
  const item = (key: string, active: boolean, onClick: () => void, name: string, meta: string, badge?: React.ReactNode) => (
    <button
      key={key}
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm transition-colors ${active ? 'bg-brand-soft text-brand-ink' : 'hover:bg-surface-3'}`}
    >
      <span className="flex-1">
        <span className="block font-medium">{name}</span>
        <span className="block text-xs text-ink-3">{meta}</span>
      </span>
      {badge}
    </button>
  );
  return (
    <div className="divide-y divide-line">
      <div className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Built-in</div>
      {data.builtIn.map((r) =>
        item(
          r.role,
          selected.kind === 'builtin' && selected.role === r.role,
          () => onSelect({ kind: 'builtin', role: r.role }),
          r.name,
          `${r.users} ${r.users === 1 ? 'person' : 'people'} · ${r.permissions.length} permissions`,
          !r.configurable ? <Lock className="size-3.5 text-ink-3" /> : r.customised ? <Badge tone="brand">Changed</Badge> : undefined,
        ),
      )}
      <div className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Custom</div>
      {data.custom.length === 0 && <p className="px-4 py-3 text-xs text-ink-3">None yet. A custom role replaces a person’s built-in permissions.</p>}
      {data.custom.map((r) =>
        item(r.id, selected.kind === 'custom' && selected.id === r.id, () => onSelect({ kind: 'custom', id: r.id }), r.name, `${r.users} ${r.users === 1 ? 'person' : 'people'} · ${r.permissions.length} permissions`),
      )}
    </div>
  );
}

function RoleEditor({ data, selected, onSaved, onDeleted }: { data: RolesOverview; selected: Selected; onSaved: () => void; onDeleted: () => void }) {
  const builtIn = selected.kind === 'builtin' ? data.builtIn.find((r) => r.role === selected.role) : undefined;
  const custom = selected.kind === 'custom' ? data.custom.find((r) => r.id === selected.id) : undefined;
  const original = builtIn?.permissions ?? custom?.permissions ?? [];
  const editable = builtIn ? builtIn.configurable : !!custom;

  const [perms, setPerms] = useState(() => new Set(original));
  const [name, setName] = useState(custom?.name ?? '');
  const [description, setDescription] = useState(custom?.description ?? '');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => setSaved(false), [perms, name, description]);

  const grantable = data.grantable ? new Set(data.grantable) : null;
  const canToggle = (key: string) => editable && (!grantable || grantable.has(key));

  const areas = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const m = new Map<string, RolesOverview['catalogue']>();
    for (const p of data.catalogue) {
      if (q && !`${p.label} ${p.description} ${p.key} ${p.area}`.toLowerCase().includes(q)) continue;
      m.set(p.area, [...(m.get(p.area) ?? []), p]);
    }
    return [...m.entries()];
  }, [data.catalogue, filter]);

  const dirty = perms.size !== original.length || original.some((k) => !perms.has(k)) || (custom && (name !== custom.name || description !== custom.description));
  const defaults = builtIn ? new Set(builtIn.defaults) : null;

  const toggle = (key: string, on: boolean) => setPerms((s) => { const n = new Set(s); if (on) n.add(key); else n.delete(key); return n; });
  const toggleArea = (keys: string[], on: boolean) => setPerms((s) => { const n = new Set(s); for (const k of keys) if (canToggle(k)) { if (on) n.add(k); else n.delete(k); } return n; });

  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      after();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(
      () => (builtIn ? api.setBuiltInRole(builtIn.role, [...perms]) : api.updateRole(custom!.id, { name, description, permissions: [...perms] })),
      () => { setSaved(true); onSaved(); },
    );

  const title = builtIn?.name ?? custom?.name ?? 'Role';
  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="flex-1">
          {custom ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
              <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
            </div>
          ) : (
            <>
              <h2 className="text-lg font-semibold">{title}</h2>
              <p className="text-sm text-ink-3">
                {builtIn && !builtIn.configurable
                  ? builtIn.role === 'owner' ? 'Owners always hold every permission. This cannot be changed.' : 'Client accounts only ever see the client portal. This cannot be changed.'
                  : builtIn?.customised ? 'Changed from the defaults for your organisation. Ticks marked “default” show the original set.' : 'Using the standard defaults.'}
              </p>
            </>
          )}
        </div>
        <div className="flex gap-2">
          {builtIn?.customised && (
            <Button variant="secondary" icon={RotateCcw} loading={busy} onClick={() => void run(() => api.resetBuiltInRole(builtIn.role), onSaved)}>Reset to defaults</Button>
          )}
          {custom && (
            <Button
              variant="ghost"
              icon={Trash2}
              disabled={busy}
              title={custom.users ? 'Move its people to another role first' : undefined}
              onClick={() => { if (window.confirm(`Delete the role “${custom.name}”?`)) void run(() => api.deleteRole(custom.id), onDeleted); }}
            >
              Delete
            </Button>
          )}
          {editable && <Button icon={Save} loading={busy} disabled={!dirty} onClick={() => void save()}>{saved ? 'Saved' : 'Save'}</Button>}
        </div>
      </div>

      {err && <div className="mb-4"><Alert>{err}</Alert></div>}
      {grantable && editable && (
        <div className="mb-4"><Alert tone="info">Greyed-out permissions are ones you do not hold yourself, so you cannot hand them out.</Alert></div>
      )}

      <div className="mb-3 flex items-center gap-3">
        <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a permission" className="w-72" />
        <span className="text-xs text-ink-3">{perms.size} of {data.catalogue.length} selected</span>
      </div>

      <div className="space-y-5">
        {areas.map(([area, list]) => {
          const keys = list.map((p) => p.key);
          const all = keys.every((k) => perms.has(k));
          return (
            <section key={area}>
              <div className="mb-1.5 flex items-center gap-2 border-b border-line pb-1">
                <h3 className="text-sm font-semibold">{area}</h3>
                {editable && (
                  <button className="ml-auto text-xs text-brand-ink hover:underline" onClick={() => toggleArea(keys, !all)}>
                    {all ? 'Clear all' : 'Select all'}
                  </button>
                )}
              </div>
              <div className="grid gap-x-6 gap-y-1 md:grid-cols-2">
                {list.map((p) => (
                  <label key={p.key} className={`flex items-start gap-2 rounded-md px-1.5 py-1 text-sm ${canToggle(p.key) ? 'cursor-pointer hover:bg-surface-3' : 'opacity-60'}`}>
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 accent-[var(--brand)]"
                      checked={perms.has(p.key)}
                      disabled={!canToggle(p.key)}
                      onChange={(e) => toggle(p.key, e.target.checked)}
                    />
                    <span>
                      <span className="block">
                        {p.label}
                        {defaults && builtIn?.customised && defaults.has(p.key) && <span className="ml-1.5 text-[10px] uppercase text-ink-3">default</span>}
                      </span>
                      {p.description && <span className="block text-xs text-ink-3">{p.description}</span>}
                    </span>
                  </label>
                ))}
              </div>
            </section>
          );
        })}
        {areas.length === 0 && <EmptyState icon={UsersIcon} title="No permission matches that search" />}
      </div>
    </Card>
  );
}

function NewRoleDialog({ data, onClose, onCreated }: { data: RolesOverview; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [copyFrom, setCopyFrom] = useState('viewer');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const source = data.builtIn.find((r) => r.role === copyFrom)?.permissions ?? data.custom.find((r) => r.id === copyFrom)?.permissions ?? [];
    const grantable = data.grantable ? new Set(data.grantable) : null;
    try {
      const role = await api.createRole({ name, description, permissions: source.filter((k) => !grantable || grantable.has(k)) });
      onCreated(role.id);
    } catch (e2) {
      setErr(errorMessage(e2));
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title="New role" description="Start from an existing role, then tick and untick permissions.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="e.g. Quantity surveyor" /></Field>
        <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} rows={2} /></Field>
        <Field label="Start from">
          <Select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
            <option value="">Nothing (empty role)</option>
            {data.builtIn.filter((r) => r.role !== 'client' && r.role !== 'owner').map((r) => <option key={r.role} value={r.role}>{r.name}</option>)}
            {data.custom.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" icon={Plus} loading={busy}>Create role</Button>
        </div>
      </form>
    </Dialog>
  );
}
