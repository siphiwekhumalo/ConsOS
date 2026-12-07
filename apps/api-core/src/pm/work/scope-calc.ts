import { Decimal } from '@constructos/dsl-parser';
import { complexityUplift, type WorkSettings } from './settings';

/**
 * Scope calculations: what a captured scope item measures and how many
 * manhours it is allowed. Pure and decimal; every constant comes from the
 * organisation's work settings. Stored on the item when it is saved.
 */

type Decimal = InstanceType<typeof Decimal>;
type Num = Decimal | string | number;
const D = (v: Num | null | undefined) => new Decimal(v ?? 0);
const q3 = (d: Decimal) => d.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
const PI = new Decimal(Math.PI);

export type WorkType = 'maintenance' | 'shutdown' | 'project';

// ============================================================================ job header rules

export interface JobFlags {
  workType: WorkType | null;
  priority: number;
  smop: boolean;
  overtime: boolean;
}

/** A shutdown job is priority 3 with no SMOP or overtime; at most one of shutdown, P1/2, overtime and SMOP. */
export function headerProblems(j: JobFlags): string[] {
  const out: string[] = [];
  if (j.workType === 'shutdown' && (j.priority !== 3 || j.smop || j.overtime)) out.push('A shutdown job is priority 3, without SMOP or overtime');
  const on = [j.workType === 'shutdown', j.priority === 1 || j.priority === 2, j.overtime, j.smop].filter(Boolean).length;
  if (on > 1) out.push('Only one of shutdown, priority 1 or 2, overtime and SMOP can apply to a job');
  return out;
}

export interface ReadyFields extends JobFlags {
  unitId: string | null;
  scopeType: string | null;
  number: string | null;
}

/** What is missing before scoping can start (and before pricing: the client's job number too). */
export function missingForScoping(j: ReadyFields) {
  const out: string[] = [];
  if (!j.workType) out.push('work type');
  if (!j.priority) out.push('priority');
  if (!j.unitId) out.push('unit');
  if (!j.scopeType) out.push('scope type');
  return out;
}
export const missingForPricing = (j: ReadyFields) => [...missingForScoping(j), ...(j.number ? [] : ['job number'])];

// ============================================================================ scaffolding

export type ScaffoldType = 'tower' | 'independent' | 'birdcage' | 'platform' | 'barricade';
export type InvoiceType = 'bhd' | 'bh' | 'hd' | 'h';
export const INVOICE_PHASES: Record<InvoiceType, Phase[]> = { bhd: ['build', 'hire', 'dismantle'], bh: ['build', 'hire'], hd: ['hire', 'dismantle'], h: ['hire'] };
export type Phase = 'build' | 'hire' | 'dismantle';

export interface ScaffoldInput {
  length: Num;
  width: Num;
  height: Num;
  agl?: Num;
  pfNumber?: number;
  platformLength?: Num | null;
  platformWidth?: Num | null;
  erectDate?: string | null;
  dismantleDate?: string | null;
}

/** Shape from the dimensions alone (linked groups may lift a tower to independent or birdcage). */
export function scaffoldType(s: Pick<ScaffoldInput, 'length' | 'width' | 'height'>, towerMaxSide: number): ScaffoldType {
  const l = D(s.length);
  const w = D(s.width);
  const h = D(s.height);
  if (l.isZero() && w.isZero() && h.isZero()) return 'platform';
  if (l.isZero() || w.isZero()) return 'barricade';
  if (l.greaterThan(towerMaxSide) && w.greaterThan(towerMaxSide)) return 'birdcage';
  if (h.isZero()) return 'platform';
  if (l.lessThanOrEqualTo(towerMaxSide) && w.lessThanOrEqualTo(towerMaxSide)) return 'tower';
  return 'independent';
}

/** A linked group is priced as one structure: towers in a group become independent; a group with a birdcage is all birdcage. */
export function groupType(types: ScaffoldType[]): (t: ScaffoldType) => ScaffoldType {
  const hasBirdcage = types.includes('birdcage');
  const grouped = types.length > 1;
  return (t) => {
    if (!grouped || t === 'platform' || t === 'barricade') return t;
    if (hasBirdcage) return 'birdcage';
    return t === 'tower' ? 'independent' : t;
  };
}

const dayMs = 86_400_000;
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / dayMs);
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);

/** Fill missing erect/dismantle dates: erect defaults to lead days away, dismantle to the default hire after it. */
export function resolveHireDates(s: Pick<ScaffoldInput, 'erectDate' | 'dismantleDate'>, today: string, set: WorkSettings) {
  const lead = addDays(today, set.scaffold.defaultLeadDays);
  const hire = set.scaffold.defaultHireDays;
  if (!s.erectDate && !s.dismantleDate) return { erectDate: lead, dismantleDate: addDays(lead, hire) };
  if (s.erectDate && !s.dismantleDate) return { erectDate: s.erectDate, dismantleDate: addDays(s.erectDate, hire) };
  if (!s.erectDate && s.dismantleDate) {
    const back = addDays(s.dismantleDate, -hire);
    return { erectDate: back < lead ? lead : back, dismantleDate: s.dismantleDate };
  }
  return { erectDate: s.erectDate!, dismantleDate: s.dismantleDate! };
}

export interface ScaffoldMeasures {
  scaffoldType: ScaffoldType;
  volumeM3: string;
  areaM2: string;
  totalHeight: string;
  tons: string;
  hireDays: number;
}

export function measureScaffold(s: ScaffoldInput, set: WorkSettings, type?: ScaffoldType): ScaffoldMeasures {
  const t = type ?? scaffoldType(s, set.scaffold.towerMaxSide);
  const l = D(s.length);
  const w = D(s.width);
  const h = D(s.height);
  const volume = t === 'barricade' ? (l.greaterThan(0) ? l : w).times(h) : l.times(w).times(h);
  const pl = s.platformLength == null ? l : D(s.platformLength);
  const pw = s.platformWidth == null ? w : D(s.platformWidth);
  const area = pl.times(pw).times(s.pfNumber ?? 1);
  const tons = volume.times(set.scaffold.frameKgPerM3).div(1000).plus(area.times(set.scaffold.platformKgPerM2).div(1000));
  const hire = s.erectDate && s.dismantleDate ? Math.max(daysBetween(s.erectDate, s.dismantleDate), 1) : set.scaffold.defaultHireDays;
  return { scaffoldType: t, volumeM3: q3(volume).toFixed(3), areaM2: q3(area).toFixed(3), totalHeight: q3(h.plus(D(s.agl))).toFixed(3), tons: q3(tons).toFixed(3), hireDays: hire };
}

export function heightUplift(totalHeight: Num, set: WorkSettings) {
  const h = D(totalHeight);
  for (const b of set.scaffold.heightBands) if (b.below === null || h.lessThan(b.below)) return b.uplift;
  return set.scaffold.heightBands[set.scaffold.heightBands.length - 1]!.uplift;
}

const priorityUplift = (priority: number, set: WorkSettings) => set.scaffold.priorityUplift[String(priority)] ?? 0;

/** Manhour allowance: tons × manhours per ton × (1 + height + priority + confined + complexity) ÷ crew divisor. */
export function scaffoldManhours(m: Pick<ScaffoldMeasures, 'tons' | 'totalHeight'>, opts: { priority: number; confined: boolean; complexityClass: string | null }, set: WorkSettings) {
  const uplift = 1 + heightUplift(m.totalHeight, set) + priorityUplift(opts.priority, set) + (opts.confined ? set.scaffold.confinedUplift : 0) + complexityUplift(set, opts.complexityClass);
  return q3(D(m.tons).times(set.scaffold.manhoursPerTon).times(uplift).div(set.scaffold.crewHoursDivisor)).toFixed(3);
}

/** Dismantle (break) priority: P1 for a priority-1 job on hire one day; P2 for priority 2 on hire 1–6 days; else P3. */
export function breakPriority(jobPriority: number, hireDays: number): 1 | 2 | 3 {
  if (jobPriority === 1 && hireDays === 1) return 1;
  if (jobPriority === 2 && hireDays >= 1 && hireDays <= 6) return 2;
  return 3;
}

/** Deflectors a scaffold needs for its height. */
export function deflectorCount(height: Num, set: WorkSettings) {
  const h = D(height).toNumber();
  const { from, step } = set.scaffold.deflectors;
  if (h < from) return 0;
  if (h < from + step) return 1;
  return Math.floor((h - from) / step) + 1;
}

/** The "low,high" height surcharge band for an effective height, or null at or below the first band. */
export function heightBand(effectiveHeight: Num, set: WorkSettings): string | null {
  const h = D(effectiveHeight);
  const bands = set.scaffold.heightSurchargeBands;
  if (h.lessThanOrEqualTo(bands[0]!)) return null;
  for (let i = 1; i < bands.length; i++) if (h.lessThanOrEqualTo(bands[i]!)) return `${bands[i - 1]},${bands[i]}`;
  return `${bands[bands.length - 1]},${set.scaffold.heightSurchargeTop}`;
}

// ============================================================================ labour calendar

export type DayKind = 'nt_ot' | 'ot' | 'dt';

/** Sunday and public holidays are double time only; Saturday overtime only; weekdays normal and overtime. */
export function dayKind(isoDate: string, holidays: Set<string>): DayKind {
  const dow = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  if (dow === 0 || holidays.has(isoDate)) return 'dt';
  if (dow === 6) return 'ot';
  return 'nt_ot';
}

export interface Split {
  nt: string;
  ot: string;
  dt: string;
}

/** Split a day's hours by the calendar: normal time up to the cutoff (Mon–Thu, Friday), the rest overtime. */
export function defaultSplit(isoDate: string, hours: Num, holidays: Set<string>, set: WorkSettings): Split {
  const h = D(hours);
  const zero = '0.00';
  const kind = dayKind(isoDate, holidays);
  if (kind === 'dt') return { nt: zero, ot: zero, dt: h.toFixed(2) };
  if (kind === 'ot') return { nt: zero, ot: h.toFixed(2), dt: zero };
  const friday = new Date(`${isoDate}T00:00:00Z`).getUTCDay() === 5;
  const cutoff = friday ? set.labour.ntCutoffFri : set.labour.ntCutoffMonThu;
  const nt = Decimal.min(h, cutoff);
  return { nt: nt.toFixed(2), ot: h.minus(nt).toFixed(2), dt: zero };
}

/** Typed hours moved to the rate the day allows, without changing the total. */
export function applyRateCeiling(isoDate: string, s: Split, holidays: Set<string>, set: WorkSettings): Split {
  const total = D(s.nt).plus(s.ot).plus(s.dt);
  const kind = dayKind(isoDate, holidays);
  if (kind === 'dt') return { nt: '0.00', ot: '0.00', dt: total.toFixed(2) };
  if (kind === 'ot') return { nt: '0.00', ot: D(s.nt).plus(s.ot).toFixed(2), dt: D(s.dt).toFixed(2) };
  const friday = new Date(`${isoDate}T00:00:00Z`).getUTCDay() === 5;
  const cutoff = friday ? set.labour.ntCutoffFri : set.labour.ntCutoffMonThu;
  const nt = Decimal.min(D(s.nt), cutoff);
  return { nt: nt.toFixed(2), ot: D(s.ot).plus(D(s.nt).minus(nt)).toFixed(2), dt: D(s.dt).toFixed(2) };
}

// ============================================================================ insulation

export type ScopeAction = 'install_only' | 'remove_only' | 'remove_and_install';

export interface InsulationItemInput {
  kind: 'piping' | 'equipment';
  sectionType: string;
  qty: Num;
  lengthM?: Num | null;
  /** Piping: insulated surface per metre (straight) or per fitting, from the reference table or typed. */
  areaPerUnit?: Num | null;
  boxLengthM?: Num | null;
  boxCircM?: Num | null;
  /** Equipment: the shape and its dimensions. */
  shape?: string | null;
  dims?: Record<string, Num>;
}

/** Equipment surface by shape (m²), before the quantity. */
export function equipmentArea(shape: string, d: Record<string, Num>): Decimal {
  const g = (k: string) => D(d[k]);
  switch (shape) {
    case 'cone':
      return g('slantHeight').times(g('circLarge').plus(g('circSmall'))).div(2);
    case 'box':
      return g('length').times(g('width')).plus(g('length').times(g('height'))).plus(g('width').times(g('height'))).times(2);
    case 'dome':
      return PI.times(g('radius').pow(2));
    case 'expansion_box':
      return g('circ').times(g('height').plus(g('width').times(2)));
    case 'manhole_cover':
      return g('circ').times(g('width')).plus(g('circ').pow(2).div(PI.times(4)));
    case 'end_plate':
      return g('circ').pow(2).div(PI.pow(2).times(4));
    case 'end_cover':
    case 'patch':
      return g('circ').times(g('width'));
    case 'shell':
    case 'support_box':
      return g('circ').times(g('height'));
    case 'plate':
      return g('length').times(g('width'));
    case 'pump':
      return new Decimal(1);
    default:
      return new Decimal(0);
  }
}

export function insulationArea(i: InsulationItemInput, set: WorkSettings): Decimal {
  const f = 1 + (set.insulation.sectionFactors[i.sectionType] ?? 0);
  const qty = D(i.qty);
  if (i.kind === 'equipment') return equipmentArea(i.shape ?? '', i.dims ?? {}).times(qty).times(f);
  if (i.sectionType === 'box') return D(i.boxCircM).times(D(i.boxLengthM)).times(qty).times(f);
  const per = D(i.areaPerUnit);
  return i.sectionType === 'straight' ? per.times(D(i.lengthM)).times(qty).times(f) : per.times(qty).times(f);
}

/** Manhours: area × (remove + install rates of insulation, cladding and wrapping) × (1 + confined + priority). */
export function insulationManhours(area: Num, h: { action: ScopeAction; hasCladding: boolean; wrapQty: number; confined: boolean; priority: number }, set: WorkSettings) {
  const r = set.insulation.rates;
  const pick = (k: string) => {
    const x = r[k] ?? { install: 0, remove: 0 };
    return (h.action === 'remove_only' ? 0 : x.install) + (h.action === 'install_only' ? 0 : x.remove);
  };
  const rate = pick('insulation') + (h.hasCladding ? pick('cladding') : 0) + pick('wrapping') * h.wrapQty;
  const mult = 1 + (h.confined ? set.scaffold.confinedUplift : 0) + priorityUplift(h.priority, set);
  return q3(D(area).times(rate).times(mult)).toFixed(3);
}

// ============================================================================ coatings

export interface CoatingItemInput {
  kind: 'piping' | 'structural' | 'vessel';
  /** Piping fitting / structural member / vessel shape. */
  section: string;
  qty: Num;
  lengthM?: Num | null;
  diameterInch?: Num | null;
  /** Piping m² per metre, or structural m² per metre, from the reference table or typed. */
  areaPerMetre?: Num | null;
  /** Structural members typed by size instead (I-beam/channel): 2H + 4W per metre. */
  heightM?: Num | null;
  widthM?: Num | null;
  dims?: Record<string, Num>;
  manualArea?: Num | null;
}

export function coatingArea(i: CoatingItemInput, set: WorkSettings): Decimal {
  const c = set.coatings;
  const qty = D(i.qty);
  const factor = 1 + (c.sectionFactors[i.section] ?? 0);
  if (i.kind === 'piping') {
    let a = D(i.areaPerMetre).times(qty);
    if (i.section === 'pipe') a = a.times(D(i.lengthM));
    else a = a.times(factor);
    if (i.diameterInch != null && D(i.diameterInch).greaterThan(0) && D(i.diameterInch).lessThanOrEqualTo(c.smallBoreMaxInch)) a = a.times(1 + c.smallBoreFactor);
    return a;
  }
  if (i.kind === 'structural') {
    const perM = i.areaPerMetre != null ? D(i.areaPerMetre) : D(i.heightM).times(2).plus(D(i.widthM).times(4));
    return perM.times(D(i.lengthM)).times(qty).times(c.sectionFactors[i.section] !== undefined ? factor : 1);
  }
  const g = (k: string) => D(i.dims?.[k]);
  let per: Decimal;
  switch (i.section) {
    case 'end_cover':
    case 'dome':
      per = PI.times(g('radius').pow(2));
      break;
    case 'cone':
      per = g('slantHeight').times(g('circLarge').plus(g('circSmall'))).div(2);
      break;
    case 'shell':
      per = g('circ').times(g('length'));
      break;
    case 'plate':
      per = g('length').times(g('width'));
      break;
    case 'plate_both_sides':
      per = g('length').times(g('width')).times(2);
      break;
    case 'round_flat':
      per = g('circ').pow(2).div(PI.times(4));
      break;
    case 'grating':
      per = g('length').times(g('width')).times(1 + (c.sectionFactors.grating ?? 0));
      break;
    default:
      per = D(i.manualArea);
  }
  return per.times(qty);
}

export interface CoatingHeader {
  cleaningTypes: string[];
  application: string | null;
  coats: number;
  pricingType: 'blast_only' | 'blast_and_paint';
  confined: boolean;
  priority: number;
}

/** Clean and coat manhours: area × Σ cleaning factors (and × application factor × coats) × (1 + confined + priority). */
export function coatingManhours(area: Num, h: CoatingHeader, set: WorkSettings) {
  const mult = 1 + (h.confined ? set.scaffold.confinedUplift : 0) + priorityUplift(h.priority, set);
  const clean = h.cleaningTypes.reduce((s, t) => s + (set.coatings.cleaningFactors[t] ?? 0), 0);
  const coats = h.pricingType === 'blast_only' || !h.application ? 0 : h.coats;
  const app = h.application ? (set.coatings.applicationFactors[h.application] ?? 0) : 0;
  return {
    cleanManhours: q3(D(area).times(clean).times(mult)).toFixed(3),
    coatManhours: q3(D(area).times(app).times(coats).times(mult)).toFixed(3),
  };
}
