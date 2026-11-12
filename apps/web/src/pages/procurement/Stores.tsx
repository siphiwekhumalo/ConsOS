import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, ClipboardCheck, PackageMinus, PackagePlus, Plus, Trash2, Warehouse } from 'lucide-react';
import { api, type Me, type Project, type StockBalance, type StockCategory, type StockItem, type StoreRecord } from '../../api';
import { useAsync } from '../../lib/useAsync';
import { date, sentence, zar } from '../../lib/format';
import { FormDialog } from '../../components/forms';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton, Stat, Table, Td, Th, Tr } from '../../components/ui';
import { today, useCostCodes } from './shared';

const MANAGERS = ['owner', 'admin', 'project_manager', 'finance'];
const CATEGORIES: StockCategory[] = ['material', 'consumable', 'ppe', 'spares', 'tools'];
const KIND_LABEL: Record<string, string> = {
  receipt: 'Received',
  issue: 'Issued',
  return: 'Returned',
  transfer_out: 'Transfer out',
  transfer_in: 'Transfer in',
  adjustment: 'Count adjustment',
};
const qty = (v: string) => Number(v).toLocaleString('en-ZA', { maximumFractionDigits: 3 });
const QTY_PATTERN = '\\d{1,11}(\\.\\d{1,3})?';

type Move = 'issue' | 'return' | 'transfer';

export function Stores({ me, projects }: { me: Me; projects: Project[] }) {
  const manager = MANAGERS.includes(me.user.role);
  const [storeFilter, setStoreFilter] = useState('');
  const [itemFilter, setItemFilter] = useState('');
  const items = useAsync(() => api.inventory.items(), []);
  const stores = useAsync(() => api.inventory.stores(), []);
  const balances = useAsync(() => api.inventory.balances(storeFilter || undefined), [storeFilter]);
  const reorder = useAsync(() => api.inventory.reorder(), []);
  const movements = useAsync(() => api.inventory.movements({ storeId: storeFilter || undefined, itemId: itemFilter || undefined }), [storeFilter, itemFilter]);
  const [move, setMove] = useState<Move | null>(null);
  const [counting, setCounting] = useState(false);
  const [newItem, setNewItem] = useState(false);
  const [newStore, setNewStore] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const reload = (msg?: string) => {
    if (msg) setDone(msg);
    void Promise.all([items.reload(), stores.reload(), balances.reload(), reorder.reload(), movements.reload()]);
  };
  const activeStores = (stores.data ?? []).filter((s) => s.isActive);
  const totalValue = (stores.data ?? []).reduce((s, x) => s + Number(x.value), 0);
  const error = items.error ?? stores.error ?? balances.error;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Stock on hand" value={stores.data ? zar(totalValue.toFixed(2)) : '—'} hint="weighted average cost, all stores" />
        <Stat label="Stock items" value={items.data ? items.data.filter((i) => i.isActive).length : '—'} hint={`${items.data?.filter((i) => Number(i.onHand) > 0).length ?? 0} with stock`} />
        <Stat label="Stores" value={stores.data ? activeStores.length : '—'} hint={`${activeStores.filter((s) => s.kind === 'site').length} on site`} />
        <Stat label="Below reorder level" value={reorder.data ? reorder.data.length : '—'} hint="across all stores" />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button icon={PackageMinus} disabled={!activeStores.length} onClick={() => setMove('issue')}>Issue to project</Button>
        <Button variant="secondary" icon={PackagePlus} disabled={!activeStores.length} onClick={() => setMove('return')}>Return from site</Button>
        <Button variant="secondary" icon={ArrowLeftRight} disabled={activeStores.length < 2} onClick={() => setMove('transfer')}>Transfer</Button>
        {manager && <Button variant="secondary" icon={ClipboardCheck} disabled={!activeStores.length} onClick={() => setCounting(true)}>Stocktake</Button>}
        {manager && (
          <span className="ml-auto flex gap-2">
            <Button variant="ghost" icon={Plus} onClick={() => setNewItem(true)}>New item</Button>
            <Button variant="ghost" icon={Warehouse} onClick={() => setNewStore(true)}>New store</Button>
          </span>
        )}
      </div>
      {done && <Alert tone="good">{done}</Alert>}
      {error && <Alert>{error}</Alert>}

      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Card padded={false}>
          <div className="p-5 pb-4">
            <CardHeader
              title="Stock on hand"
              subtitle="Quantities and values per store. Goods received on purchase orders arrive here; issues cost the project at average cost."
              actions={
                <Select value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)} className="w-48" aria-label="Store">
                  <option value="">All stores</option>
                  {(stores.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
                </Select>
              }
            />
          </div>
          {!balances.data ? <Skeleton className="m-5 h-24" /> : balances.data.length === 0 ? (
            <EmptyState icon={Warehouse} title="Nothing in stock">Order stock items on a purchase order and receive them into a store.</EmptyState>
          ) : (
            <Table>
              <thead><tr><Th>Store</Th><Th>Item</Th><Th right>On hand</Th><Th right>Avg cost</Th><Th right>Value</Th></tr></thead>
              <tbody>
                {balances.data.map((b) => (
                  <Tr key={`${b.storeId}-${b.itemId}`} onClick={() => setItemFilter(b.itemId)}>
                    <Td mono>{b.storeCode}</Td>
                    <Td><span className="font-medium">{b.name}</span> <span className="text-xs text-ink-3">{b.sku}</span></Td>
                    <Td right>{qty(b.quantity)} <span className="text-xs text-ink-3">{b.unit}</span></Td>
                    <Td right className="text-ink-2">{zar(Number(b.avgCost).toFixed(2), true)}</Td>
                    <Td right>{zar(b.value, true)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Reorder" subtitle="Items at or below their reorder level, with the suggested order quantity." />
            {!reorder.data ? <Skeleton className="mt-3 h-16" /> : reorder.data.length === 0 ? (
              <p className="mt-3 text-sm text-ink-2">Everything is above its reorder level.</p>
            ) : (
              <ul className="mt-3 space-y-2 text-sm">
                {reorder.data.map((r) => (
                  <li key={r.itemId} className="flex items-center justify-between gap-3">
                    <span><span className="font-medium">{r.name}</span> <span className="text-ink-3">· {qty(r.onHand)} of {qty(r.reorderLevel)} {r.unit}</span></span>
                    <Badge tone="warning">Order {qty(r.suggestedOrder)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card padded={false}>
            <div className="p-5 pb-3"><CardHeader title="Stores" subtitle="A central yard, plus a store on each site that needs one." /></div>
            <Table>
              <thead><tr><Th>Store</Th><Th>Kind</Th><Th right>Lines</Th><Th right>Value</Th>{manager && <Th />}</tr></thead>
              <tbody>
                {(stores.data ?? []).map((s) => (
                  <Tr key={s.id} className={s.isActive ? undefined : 'opacity-60'}>
                    <Td><span className="font-mono text-[13px]">{s.code}</span> <span className="text-ink-2">{s.name}</span></Td>
                    <Td className="text-ink-2">{s.kind === 'site' ? `Site · ${s.projectCode}` : 'Central'}{!s.isActive && ' · closed'}</Td>
                    <Td right>{s.itemsInStock}</Td>
                    <Td right>{zar(s.value, true)}</Td>
                    {manager && <Td right>{s.isActive && <CloseStore store={s} onDone={() => reload(`${s.code} closed.`)} />}</Td>}
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </div>
      </div>

      <ItemsTable items={items.data} manager={manager} onSaved={() => reload()} />

      <Card padded={false}>
        <div className="p-5 pb-4">
          <CardHeader
            title="Stock movements"
            subtitle="Every receipt, issue, return, transfer and count adjustment. Movements cannot be edited; correct them with a further movement."
            actions={
              <Select value={itemFilter} onChange={(e) => setItemFilter(e.target.value)} className="w-56" aria-label="Item">
                <option value="">All items</option>
                {(items.data ?? []).map((i) => <option key={i.id} value={i.id}>{i.sku} · {i.name}</option>)}
              </Select>
            }
          />
        </div>
        {!movements.data ? <Skeleton className="m-5 h-24" /> : movements.data.length === 0 ? (
          <EmptyState icon={ArrowLeftRight} title="No movements">Nothing has moved in or out of this selection yet.</EmptyState>
        ) : (
          <Table>
            <thead><tr><Th>Date</Th><Th>Document</Th><Th>Movement</Th><Th>Store</Th><Th>Item</Th><Th right>Quantity</Th><Th right>Value</Th><Th>Project / reference</Th></tr></thead>
            <tbody>
              {movements.data.slice(0, 200).map((m) => (
                <Tr key={m.id}>
                  <Td className="text-ink-2">{date(m.movedOn)}</Td>
                  <Td mono>{m.document}</Td>
                  <Td>{KIND_LABEL[m.kind]}</Td>
                  <Td mono>{m.storeCode}</Td>
                  <Td>{m.name}</Td>
                  <Td right className={Number(m.quantity) < 0 ? 'text-critical-ink' : undefined}>{qty(m.quantity)} <span className="text-xs text-ink-3">{m.unit}</span></Td>
                  <Td right>{m.value ? zar(m.value, true) : '—'}</Td>
                  <Td className="text-ink-2">{[m.projectCode, m.reference].filter(Boolean).join(' · ') || '—'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <MoveDialog mode={move} onClose={() => setMove(null)} stores={activeStores} items={items.data ?? []} projects={projects} onDone={(msg) => { setMove(null); reload(msg); }} />
      <CountDialog open={counting} onClose={() => setCounting(false)} stores={activeStores} onDone={(msg) => { setCounting(false); reload(msg); }} />
      <ItemDialog item={newItem ? 'new' : null} onClose={() => setNewItem(false)} onSaved={() => { setNewItem(false); reload(); }} />
      <StoreDialog open={newStore} onClose={() => setNewStore(false)} projects={projects} onSaved={(s) => { setNewStore(false); reload(`Store ${s.code} added.`); }} />
    </div>
  );
}

function CloseStore({ store, onDone }: { store: StoreRecord; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <span title={err ?? undefined}>
      <Button
        size="sm"
        variant="ghost"
        disabled={store.itemsInStock > 0}
        title={store.itemsInStock > 0 ? 'Transfer or issue the remaining stock first' : 'Close this store'}
        onClick={(e) => { e.stopPropagation(); void api.inventory.closeStore(store.id).then(onDone, (x: Error) => setErr(x.message)); }}
      >
        Close
      </Button>
    </span>
  );
}

function ItemsTable({ items, manager, onSaved }: { items: StockItem[] | undefined; manager: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState<StockItem | null>(null);
  return (
    <Card padded={false}>
      <div className="p-5 pb-4"><CardHeader title="Stock items" subtitle="The catalogue of what the stores hold. Reorder levels drive the reorder list." /></div>
      {!items ? <Skeleton className="m-5 h-24" /> : items.length === 0 ? (
        <EmptyState icon={PackagePlus} title="No stock items">Add the materials, consumables and PPE your stores keep.</EmptyState>
      ) : (
        <Table>
          <thead><tr><Th>SKU</Th><Th>Item</Th><Th>Category</Th><Th right>On hand</Th><Th right>Reorder at</Th><Th right>Value</Th></tr></thead>
          <tbody>
            {items.map((i) => (
              <Tr key={i.id} onClick={manager ? () => setEditing(i) : undefined} className={i.isActive ? undefined : 'opacity-60'}>
                <Td mono>{i.sku}</Td>
                <Td className="font-medium">{i.name}{!i.isActive && <span className="ml-2 text-xs text-ink-3">inactive</span>}</Td>
                <Td className="text-ink-2">{sentence(i.category)}</Td>
                <Td right className={Number(i.reorderLevel) > 0 && Number(i.onHand) <= Number(i.reorderLevel) ? 'text-warning-ink' : undefined}>{qty(i.onHand)} <span className="text-xs text-ink-3">{i.unit}</span></Td>
                <Td right className="text-ink-2">{Number(i.reorderLevel) > 0 ? qty(i.reorderLevel) : '—'}</Td>
                <Td right>{zar(i.value, true)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      <ItemDialog item={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onSaved(); }} />
    </Card>
  );
}

function ItemDialog({ item, onClose, onSaved }: { item: StockItem | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const existing = item && item !== 'new' ? item : null;
  const blank = { sku: '', name: '', unit: 'ea', category: 'material' as StockCategory, reorderLevel: '0', reorderQty: '0', isActive: true };
  const [form, setForm] = useState(blank);
  useEffect(() => {
    if (!item) return;
    setForm(existing ? { sku: existing.sku, name: existing.name, unit: existing.unit, category: existing.category, reorderLevel: String(Number(existing.reorderLevel)), reorderQty: String(Number(existing.reorderQty)), isActive: existing.isActive } : blank);
  }, [item]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FormDialog
      open={item !== null}
      onClose={onClose}
      title={existing ? `Edit ${existing.sku}` : 'New stock item'}
      submitLabel="Save"
      onSubmit={async () => {
        const { sku, ...rest } = form;
        if (existing) await api.inventory.updateItem(existing.id, rest);
        else await api.inventory.addItem({ sku, ...rest });
        onSaved();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="SKU"><Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} required maxLength={40} disabled={Boolean(existing)} /></Field>
        <Field label="Name" className="sm:col-span-2"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={200} /></Field>
        <Field label="Unit"><Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} required maxLength={20} /></Field>
        <Field label="Category">
          <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as StockCategory })}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c === 'ppe' ? 'PPE' : sentence(c)}</option>)}
          </Select>
        </Field>
        {existing && (
          <Field label="Status">
            <Select value={form.isActive ? 'yes' : 'no'} onChange={(e) => setForm({ ...form, isActive: e.target.value === 'yes' })}>
              <option value="yes">Active</option>
              <option value="no">Inactive</option>
            </Select>
          </Field>
        )}
        <Field label="Reorder level" hint="0 = never flag"><Input inputMode="decimal" value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })} pattern={QTY_PATTERN} /></Field>
        <Field label="Usual order quantity"><Input inputMode="decimal" value={form.reorderQty} onChange={(e) => setForm({ ...form, reorderQty: e.target.value })} pattern={QTY_PATTERN} /></Field>
      </div>
    </FormDialog>
  );
}

function StoreDialog({ open, onClose, projects, onSaved }: { open: boolean; onClose: () => void; projects: Project[]; onSaved: (s: StoreRecord) => void }) {
  const [form, setForm] = useState({ code: '', name: '', kind: 'site' as 'central' | 'site', projectId: '' });
  useEffect(() => { if (open) setForm({ code: '', name: '', kind: 'site', projectId: '' }); }, [open]);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="New store"
      description="A site store belongs to one project and can only issue to that project."
      submitLabel="Add store"
      onSubmit={async () => onSaved(await api.inventory.addStore({ ...form, projectId: form.kind === 'site' ? form.projectId : null }))}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Code"><Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} required maxLength={20} /></Field>
        <Field label="Name" className="sm:col-span-2"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={200} /></Field>
        <Field label="Kind">
          <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as 'central' | 'site' })}>
            <option value="site">Site store</option>
            <option value="central">Central yard</option>
          </Select>
        </Field>
        {form.kind === 'site' && (
          <Field label="Project" className="sm:col-span-2">
            <Select value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })} required>
              <option value="">Choose…</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
            </Select>
          </Field>
        )}
      </div>
    </FormDialog>
  );
}

/** Issue to a project, return from a project, or transfer between stores. */
function MoveDialog({ mode, onClose, stores, items, projects, onDone }: { mode: Move | null; onClose: () => void; stores: StoreRecord[]; items: StockItem[]; projects: Project[]; onDone: (msg: string) => void }) {
  const [head, setHead] = useState({ storeId: '', toStoreId: '', projectId: '', costCodeId: '', movedOn: today(), issuedTo: '', note: '' });
  const [lines, setLines] = useState<{ itemId: string; quantity: string }[]>([{ itemId: '', quantity: '' }]);
  const [stock, setStock] = useState<StockBalance[]>([]);
  const { codes, ensure } = useCostCodes();

  useEffect(() => {
    if (!mode) return;
    setHead({ storeId: stores[0]?.id ?? '', toStoreId: '', projectId: '', costCodeId: '', movedOn: today(), issuedTo: '', note: '' });
    setLines([{ itemId: '', quantity: '' }]);
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const store = stores.find((s) => s.id === head.storeId);
  // A site store only deals with its own project.
  const projectId = store?.kind === 'site' ? store.projectId! : head.projectId;
  useEffect(() => { if (projectId) ensure(projectId); }, [projectId, ensure]);
  useEffect(() => {
    if (mode && head.storeId) void api.inventory.balances(head.storeId).then(setStock);
  }, [mode, head.storeId]);

  const outbound = mode === 'issue' || mode === 'transfer';
  const choices = useMemo(
    () => (outbound ? stock.map((b) => ({ id: b.itemId, label: `${b.sku} · ${b.name} (${qty(b.quantity)} ${b.unit} @ ${zar(Number(b.avgCost).toFixed(2), true)})` })) : items.filter((i) => i.isActive).map((i) => ({ id: i.id, label: `${i.sku} · ${i.name} (${i.unit})` }))),
    [outbound, stock, items],
  );
  const title = mode === 'issue' ? 'Issue stock to a project' : mode === 'return' ? 'Return unused stock from site' : 'Transfer between stores';
  const description =
    mode === 'issue'
      ? 'The project cost code is charged at the store’s weighted average cost, and the ledger moves the value from inventory to contract materials.'
      : mode === 'return'
        ? 'Stock comes back at the store’s current average cost, and the project is credited.'
        : 'Stock moves at exactly the value that left the sending store.';

  return (
    <FormDialog
      open={mode !== null}
      onClose={onClose}
      title={title}
      description={description}
      submitLabel={mode === 'issue' ? 'Issue' : mode === 'return' ? 'Record return' : 'Transfer'}
      wide
      onSubmit={async () => {
        const ls = lines.filter((l) => l.itemId && Number(l.quantity) > 0);
        if (!ls.length) throw new Error('Add at least one item with a quantity');
        if (mode === 'transfer') {
          const r = await api.inventory.transfer({ fromStoreId: head.storeId, toStoreId: head.toStoreId, movedOn: head.movedOn, note: head.note || undefined, lines: ls });
          onDone(`Transfer ${r.document} recorded.`);
        } else {
          const body = { storeId: head.storeId, projectId, costCodeId: head.costCodeId, movedOn: head.movedOn, note: head.note || undefined, lines: ls };
          const r = mode === 'issue' ? await api.inventory.issue({ ...body, issuedTo: head.issuedTo || undefined }) : await api.inventory.returnStock(body);
          onDone(`${r.document}: ${zar(r.total.replace('-', ''), true)} ${mode === 'issue' ? 'charged to' : 'credited to'} the project.`);
        }
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={mode === 'transfer' ? 'From store' : mode === 'return' ? 'Into store' : 'From store'}>
          <Select value={head.storeId} onChange={(e) => { setHead({ ...head, storeId: e.target.value, costCodeId: '' }); setLines([{ itemId: '', quantity: '' }]); }} required>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
          </Select>
        </Field>
        {mode === 'transfer' ? (
          <Field label="To store">
            <Select value={head.toStoreId} onChange={(e) => setHead({ ...head, toStoreId: e.target.value })} required>
              <option value="">Choose…</option>
              {stores.filter((s) => s.id !== head.storeId).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
            </Select>
          </Field>
        ) : (
          <>
            <Field label="Project">
              {store?.kind === 'site' ? (
                <Input value={store.projectCode ?? ''} disabled />
              ) : (
                <Select value={head.projectId} onChange={(e) => setHead({ ...head, projectId: e.target.value, costCodeId: '' })} required>
                  <option value="">Choose…</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
                </Select>
              )}
            </Field>
            <Field label="Cost code">
              <Select value={head.costCodeId} onChange={(e) => setHead({ ...head, costCodeId: e.target.value })} required disabled={!projectId}>
                <option value="">Choose…</option>
                {(codes[projectId] ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.description}</option>)}
              </Select>
            </Field>
          </>
        )}
        <Field label="Date"><Input type="date" value={head.movedOn} max={today()} onChange={(e) => setHead({ ...head, movedOn: e.target.value })} required /></Field>
        {mode === 'issue' && <Field label="Issued to (crew or person)"><Input value={head.issuedTo} onChange={(e) => setHead({ ...head, issuedTo: e.target.value })} maxLength={100} /></Field>}
        <Field label="Note" className={mode === 'issue' ? undefined : 'sm:col-span-2'}><Input value={head.note} onChange={(e) => setHead({ ...head, note: e.target.value })} maxLength={500} /></Field>
      </div>
      <div className="space-y-2">
        {outbound && head.storeId && stock.length === 0 && <p className="text-sm text-ink-3">This store has no stock.</p>}
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-[1fr_8rem_auto] items-center gap-2">
            <Select value={l.itemId} onChange={(e) => setLines(lines.map((x, n) => (n === i ? { ...x, itemId: e.target.value } : x)))} aria-label="Item" required={i === 0}>
              <option value="">Item…</option>
              {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
            <Input placeholder="Qty" inputMode="decimal" value={l.quantity} onChange={(e) => setLines(lines.map((x, n) => (n === i ? { ...x, quantity: e.target.value } : x)))} pattern={QTY_PATTERN} aria-label="Quantity" />
            <Button type="button" variant="ghost" icon={Trash2} aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, n) => n !== i))} />
          </div>
        ))}
        <Button type="button" size="sm" variant="secondary" icon={Plus} onClick={() => setLines([...lines, { itemId: '', quantity: '' }])}>Add item</Button>
      </div>
    </FormDialog>
  );
}

function CountDialog({ open, onClose, stores, onDone }: { open: boolean; onClose: () => void; stores: StoreRecord[]; onDone: (msg: string) => void }) {
  const [head, setHead] = useState({ storeId: '', countedOn: today(), reason: 'Month-end count' });
  const [stock, setStock] = useState<StockBalance[]>([]);
  const [counted, setCounted] = useState<Record<string, string>>({});
  useEffect(() => { if (open) setHead({ storeId: stores[0]?.id ?? '', countedOn: today(), reason: 'Month-end count' }); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || !head.storeId) return;
    void api.inventory.balances(head.storeId).then((b) => { setStock(b); setCounted(Object.fromEntries(b.map((x) => [x.itemId, String(Number(x.quantity))]))); });
  }, [open, head.storeId]);
  const changed = stock.filter((b) => counted[b.itemId] !== undefined && counted[b.itemId] !== '' && Number(counted[b.itemId]) !== Number(b.quantity));
  const variance = changed.reduce((s, b) => s + (Number(counted[b.itemId]) - Number(b.quantity)) * Number(b.avgCost), 0);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Stocktake"
      description="Enter what was physically counted. Only differences are posted, as adjustments to stock losses at average cost."
      submitLabel={changed.length ? `Post ${changed.length} adjustment${changed.length === 1 ? '' : 's'}` : 'Confirm count'}
      wide
      onSubmit={async () => {
        if (!changed.length) return onDone('Count agrees with the system; nothing to post.');
        const r = await api.inventory.count({ ...head, lines: changed.map((b) => ({ itemId: b.itemId, countedQuantity: counted[b.itemId]! })) });
        onDone(`${r.document}: ${r.adjustments} adjustment(s), ${zar(r.value, true)}.`);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Store">
          <Select value={head.storeId} onChange={(e) => setHead({ ...head, storeId: e.target.value })} required>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
          </Select>
        </Field>
        <Field label="Counted on"><Input type="date" value={head.countedOn} onChange={(e) => setHead({ ...head, countedOn: e.target.value })} required /></Field>
        <Field label="Reason"><Input value={head.reason} onChange={(e) => setHead({ ...head, reason: e.target.value })} required maxLength={300} /></Field>
      </div>
      {stock.length === 0 ? <p className="text-sm text-ink-3">Nothing on record in this store.</p> : (
        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_7rem_7rem] gap-3 text-xs font-medium text-ink-3"><span>Item</span><span className="text-right">System</span><span>Counted</span></div>
          {stock.map((b) => (
            <div key={b.itemId} className="grid grid-cols-[1fr_7rem_7rem] items-center gap-3 text-sm">
              <span>{b.name} <span className="text-ink-3">{b.sku}</span></span>
              <span className="num text-right text-ink-2">{qty(b.quantity)} {b.unit}</span>
              <Input inputMode="decimal" value={counted[b.itemId] ?? ''} onChange={(e) => setCounted({ ...counted, [b.itemId]: e.target.value })} pattern={QTY_PATTERN} aria-label={`Counted quantity of ${b.name}`} />
            </div>
          ))}
          <p className="num pt-1 text-right text-sm text-ink-2">Net variance {zar(variance.toFixed(2), true)}</p>
        </div>
      )}
    </FormDialog>
  );
}
