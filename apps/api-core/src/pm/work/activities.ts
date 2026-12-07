import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { schema, type PmJob, type Tx } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import { DISCIPLINE_PHASES, PHASES, type WorkPhase } from './planning';
import type { WorkSettings } from './settings';

const AG = schema.pmActivityGroups;
const A = schema.pmActivities;

interface Want {
  phase: WorkPhase;
  type: 'scaffold' | 'insulation_item' | 'coating_item' | 'labour_block';
  id: string;
  label: string;
  quantity: string;
  hours: string;
}

/**
 * Bring a job's activities in line with its scope: one card per active scope
 * item per phase, each with its share of the manhour budget. Idempotent: gone
 * scope is deactivated (never deleted, its history stays), returning scope is
 * reactivated, and new undated cards are placed on the client's window start.
 */
export async function syncActivities(tx: Tx, tenantId: string, job: PmJob, settings: WorkSettings) {
  const jobId = job.id;
  const [scaffolds, insH, coatH, blocks] = await Promise.all([
    tx.select().from(schema.pmScaffolds).where(and(eq(schema.pmScaffolds.jobId, jobId), eq(schema.pmScaffolds.isActive, true))),
    tx.select().from(schema.pmInsulationHeaders).where(eq(schema.pmInsulationHeaders.jobId, jobId)),
    tx.select().from(schema.pmCoatingHeaders).where(eq(schema.pmCoatingHeaders.jobId, jobId)),
    tx.select().from(schema.pmLabourBlocks).where(eq(schema.pmLabourBlocks.jobId, jobId)),
  ]);
  const [insItems, coatItems] = await Promise.all([
    insH.length ? tx.select().from(schema.pmInsulationItems).where(inArray(schema.pmInsulationItems.headerId, insH.map((h) => h.id))) : Promise.resolve([]),
    coatH.length ? tx.select().from(schema.pmCoatingItems).where(inArray(schema.pmCoatingItems.headerId, coatH.map((h) => h.id))) : Promise.resolve([]),
  ]);
  const want: Want[] = [];
  const share = settings.scaffold.erectShare;
  for (const s of scaffolds) {
    const label = `Scaffold ${s.idx}${s.description ? ` · ${s.description}` : ''}`;
    const qty = `${Number(s.volumeM3)} m³`;
    want.push({ phase: 'erect', type: 'scaffold', id: s.id, label, quantity: qty, hours: new Decimal(s.budgetedManhours).times(share).toFixed(2) });
    if (s.invoiceType !== 'bh') want.push({ phase: 'dismantle', type: 'scaffold', id: s.id, label, quantity: qty, hours: new Decimal(s.budgetedManhours).times(1 - share).toFixed(2) });
  }
  for (const i of insItems) {
    const h = insH.find((x) => x.id === i.headerId)!;
    const label = `${h.insulationSpec} ${h.thicknessMm} mm · ${i.description || i.nominalSize || i.shape || i.kind}`;
    const removeShare = h.scopeAction === 'remove_only' ? 1 : h.scopeAction === 'install_only' ? 0 : settings.insulation.removeShare;
    if (h.scopeAction !== 'install_only') want.push({ phase: 'remove', type: 'insulation_item', id: i.id, label, quantity: `${Number(i.areaM2)} m²`, hours: new Decimal(i.budgetedManhours).times(removeShare).toFixed(2) });
    if (h.scopeAction !== 'remove_only') want.push({ phase: 'replace', type: 'insulation_item', id: i.id, label, quantity: `${Number(i.areaM2)} m²`, hours: new Decimal(i.budgetedManhours).times(1 - removeShare).toFixed(2) });
  }
  for (const i of coatItems) {
    const h = coatH.find((x) => x.id === i.headerId)!;
    const label = `${i.description || i.section.replace(/_/g, ' ')}`;
    want.push({ phase: 'blast', type: 'coating_item', id: i.id, label, quantity: `${Number(i.areaM2)} m²`, hours: i.cleanManhours });
    if (h.pricingType === 'blast_and_paint') want.push({ phase: 'paint', type: 'coating_item', id: i.id, label, quantity: `${Number(i.areaM2)} m² × ${h.coats}`, hours: i.coatManhours });
  }
  // A labour-only job is one modification phase per labour block.
  if (!want.length) for (const b of blocks) want.push({ phase: 'modification', type: 'labour_block', id: b.id, label: `Labour block ${b.idx}`, quantity: `${b.startDate} – ${b.endDate}`, hours: '0' });

  const phases = [...new Set(want.map((w) => w.phase))];
  const legal = job.scopeType ? DISCIPLINE_PHASES[job.scopeType] : [];
  const groups = await tx.select().from(AG).where(eq(AG.jobId, jobId));
  for (const ph of new Set([...phases, ...(want.length ? [] : legal)])) {
    if (!groups.some((g) => g.phase === ph)) {
      const [g] = await tx.insert(AG).values({ tenantId, jobId, phase: ph, sequence: PHASES.indexOf(ph) + 1 }).returning();
      groups.push(g!);
    }
  }
  const existing = await tx.select().from(A).where(eq(A.jobId, jobId));
  const key = (t: string, id: string | null, groupId: string) => `${groupId}|${t}|${id}`;
  const have = new Map(existing.map((a) => [key(a.scopeItemType, a.scopeItemId, a.groupId), a]));
  const keep = new Set<string>();
  let created = 0;
  for (const w of want) {
    const g = groups.find((x) => x.phase === w.phase)!;
    const k = key(w.type, w.id, g.id);
    keep.add(k);
    const a = have.get(k);
    if (a) {
      if (!a.isActive || a.label !== w.label || a.quantity !== w.quantity || a.budgetHours !== w.hours) await tx.update(A).set({ isActive: true, label: w.label, quantity: w.quantity, budgetHours: w.hours }).where(eq(A.id, a.id));
    } else {
      await tx.insert(A).values({ tenantId, groupId: g.id, jobId, scopeItemType: w.type, scopeItemId: w.id, label: w.label, quantity: w.quantity, budgetHours: w.hours, plannedStart: g.windowStart });
      created++;
    }
  }
  const gone = existing.filter((a) => a.isActive && a.scopeItemType !== 'manual' && !keep.has(key(a.scopeItemType, a.scopeItemId, a.groupId)));
  if (gone.length) await tx.update(A).set({ isActive: false }).where(inArray(A.id, gone.map((a) => a.id)));
  // Real scope retires manual placeholders.
  if (want.length) await tx.update(A).set({ isActive: false }).where(and(eq(A.jobId, jobId), eq(A.scopeItemType, 'manual'), eq(A.isActive, true)));
  return { created, deactivated: gone.length, groups: groups.length };
}

/** Undated active cards in these groups go on the window start. */
export async function placeOnWindowStart(tx: Tx, groupIds: string[]) {
  if (!groupIds.length) return 0;
  const groups = await tx.select({ id: AG.id, windowStart: AG.windowStart }).from(AG).where(inArray(AG.id, groupIds));
  let placed = 0;
  for (const g of groups) {
    if (!g.windowStart) continue;
    const r = await tx
      .update(A)
      .set({ plannedStart: g.windowStart, outsideWindow: false })
      .where(and(eq(A.groupId, g.id), eq(A.isActive, true), isNull(A.plannedStart), sql`${A.planStatus} <> 'cancelled'`))
      .returning({ id: A.id });
    placed += r.length;
  }
  return placed;
}
