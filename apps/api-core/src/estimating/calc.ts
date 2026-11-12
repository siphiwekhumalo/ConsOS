import { Decimal } from '@constructos/dsl-parser';

/**
 * Unit-rate build-up. Pure and decimal-only.
 *
 *   direct  = labour hours × labour rate + material × (1 + waste%) + plant + subcontract
 *   loaded  = direct × (1 + regional loading%)       transport and logistics to site
 *   cost    = loaded × (1 + overhead%)                our cost rate (the estimate's internal rate)
 *   sell    = cost × (1 + profit%)                    the rate we tender (the client rate)
 */

type D = InstanceType<typeof Decimal>;
const d = (v: string | number | null | undefined) => new Decimal(v ?? 0);
const s = (v: D) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

export interface RateInputs {
  labourHours: string;
  materialCost: string;
  wastePct: string;
  plantCost: string;
  subcontractCost: string;
}
export interface RateSettings {
  labourRate: string;
  overheadPct: string;
  profitPct: string;
  regionLoadings: Record<string, number>;
}

export function buildUp(item: RateInputs, settings: RateSettings, region: string) {
  const labour = d(item.labourHours).times(settings.labourRate);
  const material = d(item.materialCost).times(d(100).plus(item.wastePct)).dividedBy(100);
  const direct = labour.plus(material).plus(item.plantCost).plus(item.subcontractCost);
  const loadingPct = d(settings.regionLoadings[region] ?? 0);
  const loaded = direct.times(d(100).plus(loadingPct)).dividedBy(100);
  const cost = loaded.times(d(100).plus(settings.overheadPct)).dividedBy(100);
  const sell = cost.times(d(100).plus(settings.profitPct)).dividedBy(100);
  return {
    labour: s(labour),
    material: s(material),
    plant: s(d(item.plantCost)),
    subcontract: s(d(item.subcontractCost)),
    direct: s(direct),
    loadingPct: loadingPct.toFixed(1),
    costRate: s(cost),
    sellRate: s(sell),
  };
}

/** A takeoff's lines at the library's rates: quantity × cost rate and × sell rate. */
export function priceLines(lines: { quantity: string; costRate: string; sellRate: string }[]) {
  const cost = lines.reduce((a, l) => a.plus(d(l.quantity).times(l.costRate)), d(0));
  const sell = lines.reduce((a, l) => a.plus(d(l.quantity).times(l.sellRate)), d(0));
  return { cost: s(cost), sell: s(sell), margin: s(sell.minus(cost)), marginPct: sell.isZero() ? null : sell.minus(cost).dividedBy(sell).times(100).toDecimalPlaces(1).toFixed(1) };
}
