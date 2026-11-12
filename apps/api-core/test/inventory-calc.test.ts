import { describe, expect, it } from 'vitest';
import { countVariances, reorderSuggestions } from '../src/inventory/calc';

describe('countVariances', () => {
  const balances = [
    { itemId: 'a', quantity: '100.000', avgCost: '40.0000' },
    { itemId: 'b', quantity: '12.500', avgCost: '8.2500' },
  ];

  it('reports shortages and surpluses at the current average cost, and skips matches', () => {
    expect(countVariances([{ itemId: 'a', countedQuantity: '95' }, { itemId: 'b', countedQuantity: '12.5' }], balances)).toEqual([
      { itemId: 'a', difference: '-5.000', unitCost: '40.0000' },
    ]);
    expect(countVariances([{ itemId: 'b', countedQuantity: '13.75' }], balances)).toEqual([{ itemId: 'b', difference: '1.250', unitCost: '8.2500' }]);
  });

  it('treats stock found that was never on record as a surplus at zero cost', () => {
    expect(countVariances([{ itemId: 'new', countedQuantity: '3' }], balances)).toEqual([{ itemId: 'new', difference: '3.000', unitCost: '0' }]);
  });

  it('leaves items that were not counted alone', () => {
    expect(countVariances([], balances)).toEqual([]);
  });
});

describe('reorderSuggestions', () => {
  const item = (id: string, reorderLevel: string, reorderQty: string) => ({ id, sku: id.toUpperCase(), name: id, unit: 'ea', reorderLevel, reorderQty });

  it('flags items at or below their level across all stores', () => {
    const rows = reorderSuggestions([item('b', '50', '200'), item('a', '10', '0'), item('c', '10', '20')], [
      { itemId: 'a', quantity: '10' },
      { itemId: 'b', quantity: '60' },
      { itemId: 'c', quantity: '4' },
    ]);
    expect(rows.map((r) => r.sku)).toEqual(['A', 'C']);
  });

  it('suggests the usual order quantity, or enough to get back to the level if that is more', () => {
    const [low] = reorderSuggestions([item('x', '100', '30')], [{ itemId: 'x', quantity: '20' }]);
    expect(low!.suggestedOrder).toBe('80.000');
    const [usual] = reorderSuggestions([item('y', '100', '250')], [{ itemId: 'y', quantity: '20' }]);
    expect(usual!.suggestedOrder).toBe('250.000');
  });

  it('ignores items with no reorder level, and counts no stock as zero', () => {
    expect(reorderSuggestions([item('z', '0', '10')], [])).toEqual([]);
    expect(reorderSuggestions([item('w', '5', '10')], [])[0]!.onHand).toBe('0.000');
  });
});
