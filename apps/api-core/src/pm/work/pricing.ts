import { Decimal } from '@constructos/dsl-parser';
import { resolveRate } from './rules';
import { INVOICE_PHASES, breakPriority, daysBetween, defaultSplit, deflectorCount, heightBand, type InvoiceType, type Phase, type ScaffoldType, type WorkType } from './scope-calc';
import type { WorkSettings } from './settings';

/**
 * The pricing engine: a job's captured scope × the catalogue's rates → priced
 * lines. Pure. A rate the catalogue does not have becomes an error on the
 * version (and no line); nothing stops the rest being priced.
 *
 * Rounding: a unit price is taken to 2 dp before use (factor rates keep 4 dp);
 * a quantity to 3 dp; a line total = quantity × rate to 2 dp, half up.
 */

type Decimal = InstanceType<typeof Decimal>;
type Num = Decimal | string | number;
const D = (v: Num | null | undefined) => new Decimal(v ?? 0);
const q2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const q3 = (d: Decimal) => d.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);

export interface Rate {
  id: string;
  code: string;
  rateKey: string;
  category: string;
  workType: string;
  description: string;
  unit: string;
  unitPrice: string;
  isFactor: boolean;
}

export type Discipline = 'scaffolding' | 'labour' | 'insulation' | 'coatings' | 'general';
export interface PricedLine {
  discipline: Discipline;
  lineType: 'material' | 'labour' | 'other';
  scopeItemId: string | null;
  rateItemId: string | null;
  code: string;
  rateKey: string;
  category: string;
  description: string;
  qty: string;
  unit: string;
  unitPrice: string;
  total: string;
  phase: Phase | null;
  included: boolean;
}

export interface PricingJob {
  workType: WorkType;
  priority: number;
  smop: boolean;
  overtime: boolean;
  standby: boolean;
  scopeType: 'scaffolding' | 'insulation' | 'coatings' | null;
  /** Estimating: hire is at least the floor. Invoicing: the dismantle priority override applies. */
  stage: 'estimating' | 'invoicing' | 'other';
  unitNumber: string;
  complexityClass: string;
  siteCode: string;
  designCost: string;
}

export interface PricingScaffold {
  id: string;
  index: number;
  linkedGroup: string | null;
  scaffoldType: ScaffoldType;
  volumeM3: string;
  areaM2: string;
  tons: string;
  height: string;
  totalHeight: string;
  hireDays: number;
  erectDate: string | null;
  dismantleDate: string | null;
  greenTagDate: string | null;
  invoiceType: InvoiceType;
  dismantlePriority: number | null;
  cleaning: boolean;
  confined: boolean;
  corrosionProtection: boolean;
  dryRate: boolean;
  bonusDryRate: boolean;
}

export interface PricingLabourSlot {
  id: string;
  trade: string;
  shift: 'day' | 'night';
  qty: number;
  days: { date: string; nt: string; ot: string; dt: string; hours: string }[];
}

export interface PricingInsulationHeader {
  id: string;
  insulationSpec: string;
  claddingSpec: string | null;
  wrappingSpec: string | null;
  thicknessMm: number;
  action: 'install_only' | 'remove_only' | 'remove_and_install';
  confined: boolean;
  doubleTime: boolean;
  items: { id: string; areaM2: string; volumeM3: string; sectionType: string }[];
}

export interface PricingCoatingHeader {
  id: string;
  cleaningTypes: string[];
  paintSystem: string | null;
  coats: number;
  pricingType: 'blast_only' | 'blast_and_paint';
  qtyBlast: number;
  qtyPaint: number;
  clientAir: boolean;
  confined: boolean;
  facility: boolean;
  items: { id: string; areaM2: string }[];
}

export interface PricingInput {
  job: PricingJob;
  scaffolds: PricingScaffold[];
  labour: PricingLabourSlot[];
  insulation: PricingInsulationHeader[];
  coatings: PricingCoatingHeader[];
  rates: Rate[];
  settings: WorkSettings;
  holidays: Set<string>;
}

class Pricer {
  lines: PricedLine[] = [];
  errors: string[] = [];
  constructor(private readonly input: PricingInput) {}

  rate(rateKey: string, category = '', required = true): Rate | null {
    const r = resolveRate(this.input.rates, rateKey, category, this.input.job.workType);
    if (!r && required) {
      const msg = `No rate for ${rateKey}${category ? ` (${category})` : ''}${this.input.job.workType ? ` on ${this.input.job.workType} work` : ''}`;
      if (!this.errors.includes(msg)) this.errors.push(msg);
    }
    return r;
  }

  /** A quantity × unit rate line; returns its total (0 when the rate is missing or the line is empty). */
  add(l: { discipline: Discipline; lineType?: PricedLine['lineType']; scopeItemId?: string | null; rateKey: string; category?: string; qty: Decimal; phase?: Phase | null; included?: boolean; description?: string; required?: boolean; qtyDp?: 2 | 3 }): Decimal {
    const r = this.rate(l.rateKey, l.category ?? '', l.required ?? true);
    if (!r) return new Decimal(0);
    const qty = l.qtyDp === 2 ? q2(l.qty) : q3(l.qty);
    const price = r.isFactor ? D(r.unitPrice) : q2(D(r.unitPrice));
    const total = q2(qty.times(price));
    if (total.isZero()) return total;
    this.lines.push({
      discipline: l.discipline,
      lineType: l.lineType ?? 'material',
      scopeItemId: l.scopeItemId ?? null,
      rateItemId: r.id,
      code: r.code,
      rateKey: r.rateKey,
      category: l.category ?? '',
      description: l.description ?? r.description,
      qty: qty.toFixed(3),
      unit: r.unit,
      unitPrice: price.toFixed(r.isFactor ? 4 : 2),
      total: total.toFixed(2),
      phase: l.phase ?? null,
      included: l.included ?? true,
    });
    return total;
  }

  /** A surcharge: the factor rate applied to a base amount (quantity = the base). */
  factor(l: { discipline: Discipline; scopeItemId?: string | null; rateKey: string; category?: string; base: Decimal; phase?: Phase | null; included?: boolean; required?: boolean }) {
    if (!l.base.greaterThan(0)) return new Decimal(0);
    return this.add({ ...l, qty: l.base, qtyDp: 2 });
  }
}

const sum = (xs: Decimal[]) => xs.reduce((a, b) => a.plus(b), new Decimal(0));

// ============================================================================ scaffolding

function priceScaffolding(p: Pricer, input: PricingInput) {
  const { job, settings } = input;
  const active = [...input.scaffolds].sort((a, b) => a.index - b.index);
  // Linked scaffolds are one priced structure, under the lowest-numbered member.
  const groups = new Map<string, PricingScaffold[]>();
  for (const s of active) {
    const k = s.linkedGroup ?? s.id;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  for (const members of groups.values()) {
    const primary = members[0]!;
    const inc = (phase: Phase) => INVOICE_PHASES[primary.invoiceType].includes(phase);
    const base = { discipline: 'scaffolding' as const, scopeItemId: primary.id };
    const vol = sum(members.map((m) => D(m.volumeM3)));
    const area = sum(members.map((m) => D(m.areaM2)));
    const tons = sum(members.map((m) => D(m.tons)));

    let days = primary.hireDays;
    if (job.workType === 'shutdown') {
      const from = primary.greenTagDate ?? primary.erectDate;
      if (from && primary.dismantleDate) days = daysBetween(from, primary.dismantleDate);
    }
    days = Math.max(days, 1);
    if (job.stage === 'estimating') days = Math.max(days, settings.scaffold.estimatingHireFloorDays);
    const dismantlePriority = job.stage === 'invoicing' ? (primary.dismantlePriority ?? breakPriority(job.priority, primary.hireDays)) : job.priority;

    const t = primary.scaffoldType;
    const totals: Record<string, Decimal> = {};
    const put = (k: string, v: Decimal) => (totals[k] = (totals[k] ?? new Decimal(0)).plus(v));
    const structure = !(t === 'platform' && vol.isZero());
    if (structure) {
      put('buildS', p.add({ ...base, rateKey: 'rate_build_structure', category: t, qty: vol, phase: 'build', included: inc('build') }));
      put('hireS', p.add({ ...base, rateKey: 'rate_hire_structure', category: t, qty: vol.times(days), phase: 'hire', included: inc('hire') }));
      if (t !== 'barricade') put('dismS', p.add({ ...base, rateKey: 'rate_dismantle_structure', category: t, qty: vol, phase: 'dismantle', included: inc('dismantle') }));
    }
    if (area.greaterThan(0)) {
      put('buildP', p.add({ ...base, rateKey: 'rate_build_platform', qty: area, phase: 'build', included: inc('build') }));
      put('hireP', p.add({ ...base, rateKey: 'rate_hire_platform', qty: area.times(days), phase: 'hire', included: inc('hire') }));
      put('dismP', p.add({ ...base, rateKey: 'rate_dismantle_platform', qty: area, phase: 'dismantle', included: inc('dismantle') }));
    }
    const build = (totals.buildS ?? new Decimal(0)).plus(totals.buildP ?? 0);
    const dism = (totals.dismS ?? new Decimal(0)).plus(totals.dismP ?? 0);
    const hire = (totals.hireS ?? new Decimal(0)).plus(totals.hireP ?? 0);

    // Height surcharge: each member on its own height and its share of the value.
    let heightBuild = new Decimal(0);
    let heightDism = new Decimal(0);
    const memberVol = (m: PricingScaffold) => (vol.isZero() ? new Decimal(1).div(members.length) : D(m.volumeM3).div(vol));
    for (const m of members) {
      const band = heightBand(m.totalHeight, settings);
      if (!band) continue;
      heightBuild = heightBuild.plus(p.factor({ ...base, rateKey: 'rate_height_build', category: band, base: q2(build.times(memberVol(m))), phase: 'build', included: inc('build') }));
      heightDism = heightDism.plus(p.factor({ ...base, rateKey: 'rate_height_dismantle', category: band, base: q2(dism.times(memberVol(m))), phase: 'dismantle', included: inc('dismantle') }));
    }

    let prioBuild = new Decimal(0);
    let prioDism = new Decimal(0);
    if (job.priority === 1 || job.priority === 2) prioBuild = p.factor({ ...base, rateKey: 'rate_priority_build', category: String(job.priority), base: build.plus(heightBuild), phase: 'build', included: inc('build') });
    if (dismantlePriority === 1 || dismantlePriority === 2) prioDism = p.factor({ ...base, rateKey: 'rate_priority_dismantle', category: String(dismantlePriority), base: dism.plus(heightDism), phase: 'dismantle', included: inc('dismantle') });

    const confined = primary.confined || members.some((m) => m.confined);
    const confBuild = confined ? p.factor({ ...base, rateKey: 'rate_confined_build', category: 'true', base: build.plus(heightBuild), phase: 'build', included: inc('build') }) : new Decimal(0);
    const confDism = confined ? p.factor({ ...base, rateKey: 'rate_confined_dismantle', category: 'true', base: dism.plus(heightDism), phase: 'dismantle', included: inc('dismantle') }) : new Decimal(0);

    // Optional site-specific surcharges: priced only when the catalogue has them.
    const facBuild = job.unitNumber ? p.factor({ ...base, rateKey: 'rate_facility_build', category: job.unitNumber, base: build, phase: 'build', included: inc('build'), required: false }) : new Decimal(0);
    const facDism = job.unitNumber ? p.factor({ ...base, rateKey: 'rate_facility_dismantle', category: job.unitNumber, base: dism, phase: 'dismantle', included: inc('dismantle'), required: false }) : new Decimal(0);
    const cxBuild = job.complexityClass ? p.factor({ ...base, rateKey: 'rate_complexity_build', category: job.complexityClass, base: build, phase: 'build', included: inc('build'), required: false }) : new Decimal(0);
    const cxDism = job.complexityClass ? p.factor({ ...base, rateKey: 'rate_complexity_dismantle', category: job.complexityClass, base: dism, phase: 'dismantle', included: inc('dismantle'), required: false }) : new Decimal(0);
    const cleaning = members.some((m) => m.cleaning) ? p.factor({ ...base, rateKey: 'rate_cleaning', category: 'true', base: hire, phase: 'hire', included: inc('hire') }) : new Decimal(0);
    const corrosion = members.some((m) => m.corrosionProtection) ? p.factor({ ...base, rateKey: 'rate_corrosion', category: 'true', base: hire, phase: 'hire', included: inc('hire') }) : new Decimal(0);

    const deflectors = members.reduce((n, m) => n + deflectorCount(m.height, settings), 0);
    const defl = deflectors ? p.add({ ...base, rateKey: 'rate_deflector', qty: new Decimal(deflectors), phase: 'build', included: inc('build') }) : new Decimal(0);

    if (job.workType === 'shutdown') {
      if (primary.dryRate && primary.erectDate && primary.greenTagDate) p.add({ ...base, rateKey: 'rate_dry_rate', category: 'true', qty: tons.times(Math.max(daysBetween(primary.erectDate, primary.greenTagDate), 0)).div(7), phase: 'build', included: inc('build') });
      if (primary.bonusDryRate) p.add({ ...base, rateKey: 'rate_bonus_dry_rate', category: 'true', qty: tons.times(14).div(7), phase: 'build', included: inc('build') });
    }

    // Minimum charge (maintenance, not SMOP): small structures are charged the minimum instead.
    let minimumFired = false;
    let minimumTotal = new Decimal(0);
    if (job.workType === 'maintenance' && !job.smop) {
      const min = p.rate('rate_minimum_charge', '', false);
      const replaced = build.plus(dism).plus(heightBuild).plus(heightDism).plus(prioBuild).plus(prioDism);
      if (min && replaced.greaterThan(0) && replaced.lessThan(q2(D(min.unitPrice)))) {
        const drop = new Set(['rate_build_structure', 'rate_dismantle_structure', 'rate_build_platform', 'rate_dismantle_platform', 'rate_height_build', 'rate_height_dismantle', 'rate_priority_build', 'rate_priority_dismantle', 'rate_complexity_build', 'rate_complexity_dismantle']);
        p.lines = p.lines.filter((l) => !(l.scopeItemId === primary.id && drop.has(l.rateKey)));
        minimumFired = true;
        minimumTotal = p.add({ ...base, rateKey: 'rate_minimum_charge', qty: new Decimal(1), phase: 'dismantle', included: true });
        const band = heightBand(primary.totalHeight, settings);
        if (band) minimumTotal = minimumTotal.plus(p.factor({ ...base, rateKey: 'rate_minimum_height_build', category: band, base: q2(D(min.unitPrice)), phase: 'build', included: true, required: false }));
      }
    }

    // Overtime or SMOP on each phase's total.
    const mode = job.overtime ? 'overtime' : job.smop ? 'smop' : null;
    if (mode) {
      const buildBase = minimumFired ? minimumTotal.plus(confBuild).plus(facBuild).plus(defl) : build.plus(heightBuild).plus(confBuild).plus(facBuild).plus(cxBuild).plus(defl).plus(prioBuild);
      const hireBase = hire.plus(cleaning).plus(corrosion);
      const dismBase = minimumFired ? confDism.plus(facDism) : dism.plus(heightDism).plus(confDism).plus(facDism).plus(cxDism).plus(prioDism);
      p.factor({ ...base, rateKey: `rate_${mode}_build`, category: 'true', base: buildBase, phase: 'build', included: inc('build') });
      p.factor({ ...base, rateKey: `rate_${mode}_hire`, category: 'true', base: hireBase, phase: 'hire', included: inc('hire') });
      p.factor({ ...base, rateKey: `rate_${mode}_dismantle`, category: 'true', base: dismBase, phase: 'dismantle', included: inc('dismantle') });
    }
  }
  if (D(job.designCost).greaterThan(0)) p.add({ discipline: 'scaffolding', lineType: 'other', rateKey: 'design_cost', qty: D(job.designCost).times(settings.scaffold.designMarkup), qtyDp: 2, phase: 'build' });
}

// ============================================================================ labour

function priceLabour(p: Pricer, input: PricingInput) {
  const { job, settings, holidays } = input;
  const totals = new Map<string, { trade: string; kind: string; hours: Decimal; slot: string }>();
  const addHours = (trade: string, kind: string, hours: Decimal, slot: string) => {
    if (!hours.greaterThan(0)) return;
    const k = `${trade}|${kind}`;
    const t = totals.get(k) ?? { trade, kind, hours: new Decimal(0), slot };
    t.hours = t.hours.plus(hours);
    totals.set(k, t);
  };
  for (const s of input.labour) {
    for (const d of s.days) {
      const typed = D(d.nt).plus(d.ot).plus(d.dt);
      const split = typed.greaterThan(0) ? { nt: d.nt, ot: d.ot, dt: d.dt } : defaultSplit(d.date, d.hours, holidays, settings);
      const heads = new Decimal(s.qty);
      addHours(s.trade, 'nt', D(split.nt).times(heads), s.id);
      addHours(s.trade, 'ot', D(split.ot).times(heads), s.id);
      addHours(s.trade, 'dt', D(split.dt).times(heads), s.id);
      if (s.shift === 'night' && job.scopeType === 'scaffolding' && !job.standby) addHours(s.trade, 'night_allowance', D(split.nt).plus(split.ot).plus(split.dt).times(heads), s.id);
    }
  }
  for (const t of totals.values()) p.add({ discipline: 'labour', lineType: 'labour', rateKey: `labour_${t.kind}`, category: t.trade, qty: t.hours, qtyDp: 2, description: `${t.trade}: ${t.kind.replace('_', ' ').toUpperCase()}` });
  return sum([...totals.values()].filter((t) => t.kind !== 'night_allowance').map((t) => t.hours));
}

// ============================================================================ management fee

function priceManagementFee(p: Pricer, input: PricingInput, labourHours: Decimal) {
  const { job, settings } = input;
  if (!settings.managementFee.enabled || job.scopeType !== 'scaffolding' || !input.scaffolds.length) return;
  const vol = sum(input.scaffolds.map((s) => D(s.volumeM3)));
  const area = sum(input.scaffolds.map((s) => D(s.areaM2)));
  let category = job.siteCode;
  if (job.workType === 'shutdown') {
    const bands = settings.managementFee.shutdownBands;
    let low = 0;
    category = `${bands[bands.length - 2] ?? 0},${bands[bands.length - 1] ?? 0}`;
    for (const hi of bands) {
      if (vol.lessThanOrEqualTo(hi)) {
        category = `${low},${hi}`;
        break;
      }
      low = hi;
    }
  }
  p.add({ discipline: 'scaffolding', lineType: 'other', rateKey: 'rate_management', category, qty: vol.plus(area), phase: 'dismantle' });
  if (labourHours.greaterThan(0)) p.add({ discipline: 'labour', lineType: 'labour', rateKey: 'rate_management', category, qty: labourHours.times(settings.managementFee.labourHoursFactor), qtyDp: 2, description: 'Management fee on labour hours' });
}

// ============================================================================ insulation

function priceInsulation(p: Pricer, input: PricingInput) {
  const { job, settings } = input;
  const removeShare = settings.insulation.removeShare;
  const start = p.lines.length;
  for (const h of input.insulation) {
    const passes: { share: number; priority: number }[] =
      h.action === 'remove_and_install' ? [{ share: removeShare, priority: job.priority }, { share: 1 - removeShare, priority: job.priority }] : h.action === 'remove_only' ? [{ share: removeShare, priority: job.priority }] : [{ share: 1 - removeShare, priority: job.priority }];
    for (const it of h.items) {
      for (const pass of passes) {
        const base = { discipline: 'insulation' as const, scopeItemId: it.id };
        let itemTotal = p.add({ ...base, rateKey: 'rate_ins_install', category: h.insulationSpec, qty: D(it.volumeM3).times(pass.share) });
        if (h.claddingSpec) itemTotal = itemTotal.plus(p.add({ ...base, rateKey: 'rate_ins_cladding', category: h.claddingSpec, qty: D(it.areaM2).times(pass.share) }));
        if (h.wrappingSpec) itemTotal = itemTotal.plus(p.add({ ...base, rateKey: 'rate_ins_wrapping', category: h.wrappingSpec, qty: D(it.areaM2).times(pass.share) }));
        const conf = h.confined ? p.factor({ ...base, rateKey: 'rate_ins_confined', category: 'true', base: itemTotal }) : new Decimal(0);
        const prio = pass.priority === 1 || pass.priority === 2 ? p.factor({ ...base, rateKey: 'rate_ins_priority', category: String(pass.priority), base: itemTotal.plus(conf) }) : new Decimal(0);
        const onTop = itemTotal.plus(conf).plus(prio);
        if (job.overtime) p.factor({ ...base, rateKey: 'rate_ins_overtime', category: 'true', base: onTop });
        else if (h.doubleTime) p.factor({ ...base, rateKey: 'rate_ins_double_time', category: 'true', base: onTop });
        else if (job.smop) p.factor({ ...base, rateKey: 'rate_ins_smop', category: 'true', base: onTop });
      }
    }
  }
  // Minimum: small maintenance remove-and-install jobs are charged the minimum instead.
  const mine = p.lines.slice(start);
  const total = sum(mine.map((l) => D(l.total)));
  if (job.workType !== 'shutdown' && !job.smop && mine.length && input.insulation.every((h) => h.action === 'remove_and_install')) {
    const min = p.rate('rate_ins_minimum', '', false);
    if (min && total.lessThanOrEqualTo(q2(D(min.unitPrice)))) {
      p.lines.splice(start);
      p.add({ discipline: 'insulation', rateKey: 'rate_ins_minimum', qty: new Decimal(1), description: min.description || 'Minimum charge' });
    }
  }
}

// ============================================================================ coatings

function priceCoatings(p: Pricer, input: PricingInput) {
  const { job, settings } = input;
  for (const h of input.coatings) {
    const cleanStart = p.lines.length;
    const base = { discipline: 'coatings' as const };
    let clean = new Decimal(0);
    let coat = new Decimal(0);
    for (const it of h.items) {
      const blast = D(it.areaM2).times(h.qtyBlast || 1).times(h.clientAir ? settings.coatings.clientAirFactor : 1);
      for (const t of h.cleaningTypes) clean = clean.plus(p.add({ ...base, scopeItemId: it.id, rateKey: 'rate_coat_clean', category: t, qty: blast }));
    }
    const coatStart = p.lines.length;
    if (h.pricingType === 'blast_and_paint' && h.paintSystem && h.coats > 0) {
      for (const it of h.items) coat = coat.plus(p.add({ ...base, scopeItemId: it.id, rateKey: 'rate_coat_paint', category: h.paintSystem, qty: D(it.areaM2).times(h.qtyPaint || 1).times(h.coats) }));
    }
    // Minimums (not on overtime or SMOP work).
    if (!job.overtime && !job.smop) {
      const minClean = p.rate('rate_coat_minimum_clean', '', false);
      if (minClean && clean.greaterThan(0) && clean.lessThan(q2(D(minClean.unitPrice)))) {
        p.lines.splice(cleanStart, coatStart - cleanStart);
        clean = p.add({ ...base, scopeItemId: h.id, rateKey: 'rate_coat_minimum_clean', qty: new Decimal(1) });
      }
      const minCoat = p.rate('rate_coat_minimum_paint', '', false);
      if (minCoat && coat.greaterThan(0) && coat.lessThan(q2(D(minCoat.unitPrice)))) {
        p.lines = p.lines.filter((l, i) => !(i >= cleanStart && l.rateKey === 'rate_coat_paint' && h.items.some((it) => it.id === l.scopeItemId)));
        coat = p.add({ ...base, scopeItemId: h.id, rateKey: 'rate_coat_minimum_paint', qty: new Decimal(1) });
      }
    }
    const work = clean.plus(coat);
    const conf = h.confined ? p.factor({ ...base, scopeItemId: h.id, rateKey: 'rate_coat_confined', category: 'true', base: work }) : new Decimal(0);
    const fac = h.facility ? p.factor({ ...base, scopeItemId: h.id, rateKey: 'rate_coat_facility', category: 'true', base: work }) : new Decimal(0);
    const onTop = work.plus(conf).plus(fac);
    if (job.priority === 1 || job.priority === 2) p.factor({ ...base, scopeItemId: h.id, rateKey: 'rate_coat_priority', category: String(job.priority), base: onTop });
    else if (job.overtime) p.factor({ ...base, scopeItemId: h.id, rateKey: 'rate_coat_overtime', category: 'true', base: onTop });
    else if (job.smop) p.factor({ ...base, scopeItemId: h.id, rateKey: 'rate_coat_smop', category: 'true', base: onTop });
  }
}

// ============================================================================ the engine

export interface PricingResult {
  lines: PricedLine[];
  errors: string[];
  /** Every line, invoiced or not. */
  grossTotal: string;
  /** What the client is charged: included lines (labour is always included). */
  total: string;
}

export function priceJob(input: PricingInput): PricingResult {
  const p = new Pricer(input);
  if (input.job.scopeType === 'scaffolding' || input.scaffolds.length) priceScaffolding(p, input);
  if (input.job.scopeType === 'insulation' || input.insulation.length) priceInsulation(p, input);
  if (input.coatings.length) priceCoatings(p, input);
  const hours = input.labour.length ? priceLabour(p, input) : new Decimal(0);
  priceManagementFee(p, input, hours);
  const gross = sum(p.lines.map((l) => D(l.total)));
  const total = sum(p.lines.filter((l) => l.included || l.lineType === 'labour').map((l) => D(l.total)));
  return { lines: p.lines, errors: p.errors, grossTotal: gross.toFixed(2), total: total.toFixed(2) };
}

/** Lines aggregated as a client document shows them: one row per code (or rate key), rate at 2 dp. */
export function documentRows(lines: PricedLine[]) {
  const rows = new Map<string, { code: string; description: string; unit: string; qty: Decimal; unitPrice: string; total: Decimal }>();
  for (const l of lines.filter((x) => x.included || x.lineType === 'labour')) {
    const k = `${l.code || l.rateKey}|${l.category}|${l.unitPrice}`;
    const r = rows.get(k) ?? { code: l.code, description: l.description, unit: l.unit, qty: new Decimal(0), unitPrice: l.unitPrice, total: new Decimal(0) };
    r.qty = r.qty.plus(l.qty);
    r.total = r.total.plus(l.total);
    rows.set(k, r);
  }
  return [...rows.values()].map((r) => ({ ...r, qty: r.qty.toFixed(3), total: r.total.toFixed(2) }));
}
