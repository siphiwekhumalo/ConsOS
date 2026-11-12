import { Decimal } from '@constructos/dsl-parser';

/** Inventory helpers. Pure; the database does the costing itself (weighted average). */

/**
 * Differences between a stocktake and the system balance, per item.
 * Positive = found more than recorded (comes in at the current average cost);
 * negative = shortage. Items not counted are left alone.
 */
export function countVariances(
  counted: { itemId: string; countedQuantity: string }[],
  balances: { itemId: string; quantity: string; avgCost: string }[],
) {
  return counted
    .map((c) => {
      const b = balances.find((x) => x.itemId === c.itemId);
      const diff = new Decimal(c.countedQuantity).minus(b?.quantity ?? 0);
      return { itemId: c.itemId, difference: diff.toFixed(3), unitCost: b?.avgCost ?? '0' };
    })
    .filter((v) => !new Decimal(v.difference).isZero());
}

/** Active items whose stock across all stores is at or below their reorder level. */
export function reorderSuggestions(
  items: { id: string; sku: string; name: string; unit: string; reorderLevel: string; reorderQty: string }[],
  onHand: { itemId: string; quantity: string }[],
) {
  return items
    .filter((i) => new Decimal(i.reorderLevel).greaterThan(0))
    .map((i) => {
      const qty = new Decimal(onHand.find((o) => o.itemId === i.id)?.quantity ?? 0);
      const suggested = Decimal.max(new Decimal(i.reorderQty), new Decimal(i.reorderLevel).minus(qty));
      return { itemId: i.id, sku: i.sku, name: i.name, unit: i.unit, onHand: qty.toFixed(3), reorderLevel: new Decimal(i.reorderLevel).toFixed(3), suggestedOrder: suggested.toFixed(3), below: qty.lessThanOrEqualTo(i.reorderLevel) };
    })
    .filter((r) => r.below)
    .sort((a, b) => a.sku.localeCompare(b.sku));
}
