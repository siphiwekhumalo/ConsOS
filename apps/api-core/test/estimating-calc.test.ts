import { describe, expect, it } from 'vitest';
import { buildUp, priceLines } from '../src/estimating/calc';

const settings = { labourRate: '200', overheadPct: '10', profitPct: '20', regionLoadings: { Gauteng: 0, Limpopo: 5 } };
const item = { labourHours: '0.5', materialCost: '100', wastePct: '10', plantCost: '20', subcontractCost: '0' };

describe('buildUp', () => {
  it('labour, material with waste, plant; then overhead and profit', () => {
    // direct = 0.5 × 200 + 100 × 1.10 + 20 = 230; cost = 253; sell = 303.60
    expect(buildUp(item, settings, 'Gauteng')).toEqual({ labour: '100.00', material: '110.00', plant: '20.00', subcontract: '0.00', direct: '230.00', loadingPct: '0.0', costRate: '253.00', sellRate: '303.60' });
  });
  it('adds the regional loading to direct cost; unknown regions have none', () => {
    // 230 × 1.05 = 241.50 → cost 265.65 → sell 318.78
    expect(buildUp(item, settings, 'Limpopo')).toMatchObject({ loadingPct: '5.0', costRate: '265.65', sellRate: '318.78' });
    expect(buildUp(item, settings, 'Atlantis').costRate).toBe('253.00');
  });
});

describe('priceLines', () => {
  it('totals cost and sell and the margin on sell', () => {
    expect(priceLines([{ quantity: '10', costRate: '253.00', sellRate: '303.60' }, { quantity: '2.5', costRate: '100', sellRate: '120' }])).toEqual({ cost: '2780.00', sell: '3336.00', margin: '556.00', marginPct: '16.7' });
    expect(priceLines([]).marginPct).toBeNull();
  });
});
