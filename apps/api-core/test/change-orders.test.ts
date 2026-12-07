import { describe, expect, it } from 'vitest';
import { changeRef, commitmentStory, priceOrderChange, revisionNet, revisionRef } from '../src/procurement/change-orders';
import { cvr } from '../src/controls/calc';

const line = (id: string, lineNo: number, quantity: string, unitPrice: string, received = '0') => ({ id, lineNo, description: 'Sheeting', quantity, unitPrice, received });

describe('change orders', () => {
  it('numbers change orders and budget revisions', () => {
    expect(changeRef(7)).toBe('CO-007');
    expect(revisionRef(12)).toBe('BR-012');
  });

  it('prices changed and new order lines as the difference in value', () => {
    const r = priceOrderChange([line('a', 1, '10', '100.00'), line('b', 2, '4', '25.50')], [
      { poLineId: 'a', quantity: '12', unitPrice: '95.00' }, // 1140 - 1000
      { poLineId: 'b', quantity: '2', unitPrice: '25.50' }, //  51 - 102
      { description: 'Flashing', quantity: '5', unitPrice: '40.00' }, // +200
    ]);
    expect(r.problems).toEqual([]);
    expect(r.lines.map((l) => [l.lineNo, l.delta])).toEqual([[1, '140.00'], [2, '-51.00'], [null, '200.00']]);
    expect(r.amount).toBe('289.00');
  });

  it('refuses unknown, repeated, unchanged and under-received lines', () => {
    const r = priceOrderChange([line('a', 1, '10', '100.00', '8')], [
      { poLineId: 'zz', quantity: '1', unitPrice: '1' },
      { poLineId: 'a', quantity: '6', unitPrice: '100.00' },
      { poLineId: 'a', quantity: '10', unitPrice: '100.00' },
    ]);
    expect(r.problems).toEqual([
      'A changed line is not on this order',
      'Line 1: 8 already received, so the quantity cannot go below that',
      'Line 1 is changed twice',
      'Line 1 is not changed',
    ]);
    expect(priceOrderChange([], []).problems).toEqual(['Add at least one changed or new line']);
  });

  it('works back the original value from the current one', () => {
    const s = commitmentStory('125000.00', [
      { status: 'approved', amount: '30000.00' },
      { status: 'approved', amount: '-5000.00' },
      { status: 'submitted', amount: '7000.00' },
      { status: 'rejected', amount: '99999.00' },
    ]);
    expect(s).toEqual({ originalValue: '100000.00', approvedChanges: '25000.00', pendingChanges: '7000.00', revisedValue: '125000.00', projectedValue: '132000.00' });
  });

  it('tells a transfer from an adjustment', () => {
    expect(revisionNet([{ amount: '5000.00' }, { amount: '-5000.00' }])).toEqual({ net: '0.00', transfer: true });
    expect(revisionNet([{ amount: '5000.00' }])).toEqual({ net: '5000.00', transfer: false });
  });
});

describe('CVR with budget revisions', () => {
  const code = (id: string, budget: string) => ({ id, code: id, description: id, budget }) as never;
  const v = { id: 'v1', status: 'approved', valueClaimed: '0', valueApproved: '40000.00', costEstimate: '30000.00', costCodeId: 'A' } as never;

  it('adds approved revisions to the revised budget; a revision for a variation replaces its automatic budget', () => {
    const plain = cvr({ contractValue: '500000.00' }, [code('A', '100000.00'), code('B', '50000.00')], [], [v], []);
    expect(plain.costCodes.find((c) => c.id === 'A')!.revisedBudget).toBe('130000.00');

    const r = cvr({ contractValue: '500000.00' }, [code('A', '100000.00'), code('B', '50000.00')], [], [v], [], new Map(), [
      { variationId: 'v1', lines: [{ costCodeId: 'A', amount: '35000.00' }, { costCodeId: 'B', amount: '-5000.00' }] },
      { variationId: null, lines: [{ costCodeId: 'B', amount: '2000.00' }] },
    ]);
    const a = r.costCodes.find((c) => c.id === 'A')!;
    const b = r.costCodes.find((c) => c.id === 'B')!;
    expect([a.variationBudget, a.revisionBudget, a.revisedBudget]).toEqual(['0.00', '35000.00', '135000.00']);
    expect([b.revisionBudget, b.revisedBudget]).toEqual(['-3000.00', '47000.00']);
    expect(r.summary.revisedBudget).toBe('182000.00');
  });
});
