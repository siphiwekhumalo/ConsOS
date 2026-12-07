import { describe, expect, it } from 'vitest';
import { DEFAULT_WORK_SETTINGS as S } from '../src/pm/work/settings';
import {
  applyRateCeiling,
  breakPriority,
  coatingArea,
  coatingManhours,
  defaultSplit,
  deflectorCount,
  equipmentArea,
  groupType,
  headerProblems,
  heightBand,
  insulationArea,
  insulationManhours,
  measureScaffold,
  missingForPricing,
  resolveHireDates,
  scaffoldManhours,
  scaffoldType,
} from '../src/pm/work/scope-calc';
import { ACTIONS, availableActions, phaseLevel, resolveTransition, rollupStatus } from '../src/pm/work/lifecycle';
import { documentRows, priceJob, type PricingInput, type Rate } from '../src/pm/work/pricing';

describe('job header rules', () => {
  it('a shutdown is priority 3 with no SMOP or overtime', () => {
    expect(headerProblems({ workType: 'shutdown', priority: 3, smop: false, overtime: false })).toEqual([]);
    expect(headerProblems({ workType: 'shutdown', priority: 2, smop: false, overtime: false })[0]).toMatch(/priority 3/);
  });
  it('only one of P1/2, overtime and SMOP', () => {
    expect(headerProblems({ workType: 'maintenance', priority: 1, smop: true, overtime: false })).toHaveLength(1);
    expect(headerProblems({ workType: 'maintenance', priority: 3, smop: true, overtime: false })).toEqual([]);
  });
  it('lists what pricing still needs', () => {
    expect(missingForPricing({ workType: 'maintenance', priority: 2, smop: false, overtime: false, unitId: null, scopeType: 'scaffolding', number: null })).toEqual(['unit', 'job number']);
  });
});

describe('scaffolds', () => {
  it('types by dimension', () => {
    expect(scaffoldType({ length: 2, width: 2, height: 5 }, 2.6)).toBe('tower');
    expect(scaffoldType({ length: 6, width: 1.5, height: 5 }, 2.6)).toBe('independent');
    expect(scaffoldType({ length: 6, width: 6, height: 5 }, 2.6)).toBe('birdcage');
    expect(scaffoldType({ length: 6, width: 0, height: 2 }, 2.6)).toBe('barricade');
    expect(scaffoldType({ length: 2, width: 2, height: 0 }, 2.6)).toBe('platform');
    expect(scaffoldType({ length: 3, width: 3, height: 0 }, 2.6)).toBe('birdcage'); // the birdcage test comes first, as in the source rules
    expect(scaffoldType({ length: 0, width: 0, height: 0 }, 2.6)).toBe('platform');
  });
  it('a linked group lifts towers, and a birdcage makes them all birdcage', () => {
    expect(groupType(['tower', 'independent'])('tower')).toBe('independent');
    expect(groupType(['tower', 'birdcage'])('tower')).toBe('birdcage');
    expect(groupType(['tower'])('tower')).toBe('tower');
  });
  it('measures volume, platform area, height and tons', () => {
    const m = measureScaffold({ length: 2, width: 1.5, height: 10, agl: 2, erectDate: '2026-11-02', dismantleDate: '2026-11-12' }, S);
    expect(m).toEqual({ scaffoldType: 'tower', volumeM3: '30.000', areaM2: '3.000', totalHeight: '12.000', tons: '0.720', hireDays: 10 });
  });
  it('fills missing hire dates from the lead time and default hire', () => {
    expect(resolveHireDates({}, '2026-11-17', S)).toEqual({ erectDate: '2026-11-24', dismantleDate: '2026-12-24' });
    expect(resolveHireDates({ dismantleDate: '2026-12-01' }, '2026-11-17', S)).toEqual({ erectDate: '2026-11-24', dismantleDate: '2026-12-01' });
  });
  it('manhours: tons × 28 × (1 + uplifts) ÷ 5.25', () => {
    // 0.72 t, 12 m (0.15), P1 (0.20), confined (0.25), class C (0.30) → ×1.90
    expect(scaffoldManhours({ tons: '0.720', totalHeight: '12' }, { priority: 1, confined: true, complexityClass: 'C' }, S)).toBe('7.296');
  });
  it('break priority', () => {
    expect(breakPriority(1, 1)).toBe(1);
    expect(breakPriority(1, 2)).toBe(3);
    expect(breakPriority(2, 6)).toBe(2);
    expect(breakPriority(2, 7)).toBe(3);
  });
  it('deflectors and height bands', () => {
    expect([4, 5, 6.9, 7, 9, 11].map((h) => deflectorCount(h, S))).toEqual([0, 1, 1, 2, 3, 4]);
    expect(heightBand(10, S)).toBeNull();
    expect(heightBand(10.5, S)).toBe('10,20');
    expect(heightBand(75, S)).toBe('60,150');
  });
});

describe('labour calendar', () => {
  const none = new Set<string>();
  it('normal time to 8.5 h Mon–Thu, 6 h Friday; Saturday overtime; Sunday and holidays double', () => {
    expect(defaultSplit('2026-11-16', 10, none, S)).toEqual({ nt: '8.50', ot: '1.50', dt: '0.00' });
    expect(defaultSplit('2026-11-20', 8, none, S)).toEqual({ nt: '6.00', ot: '2.00', dt: '0.00' });
    expect(defaultSplit('2026-11-21', 8, none, S)).toEqual({ nt: '0.00', ot: '8.00', dt: '0.00' });
    expect(defaultSplit('2026-11-22', 8, none, S)).toEqual({ nt: '0.00', ot: '0.00', dt: '8.00' });
    expect(defaultSplit('2026-12-16', 8, new Set(['2026-12-16']), S).dt).toBe('8.00');
  });
  it('typed hours move rate, never total', () => {
    expect(applyRateCeiling('2026-11-20', { nt: '9', ot: '0', dt: '0' }, none, S)).toEqual({ nt: '6.00', ot: '3.00', dt: '0.00' });
    expect(applyRateCeiling('2026-11-22', { nt: '4', ot: '4', dt: '0' }, none, S)).toEqual({ nt: '0.00', ot: '0.00', dt: '8.00' });
  });
});

describe('insulation and coatings', () => {
  it('equipment shapes', () => {
    expect(equipmentArea('plate', { length: 2, width: 3 }).toNumber()).toBe(6);
    expect(equipmentArea('box', { length: 1, width: 2, height: 3 }).toNumber()).toBe(22);
    expect(equipmentArea('shell', { circ: 4, height: 2 }).toNumber()).toBe(8);
  });
  it('piping area with section uplift', () => {
    expect(insulationArea({ kind: 'piping', sectionType: 'straight', qty: 2, lengthM: 10, areaPerUnit: '0.5' }, S).toNumber()).toBe(10);
    expect(insulationArea({ kind: 'piping', sectionType: 'elbow', qty: 4, areaPerUnit: '0.2' }, S).toNumber()).toBeCloseTo(1.2);
  });
  it('insulation manhours by scope action', () => {
    expect(insulationManhours(10, { action: 'remove_and_install', hasCladding: true, wrapQty: 0, confined: false, priority: 3 }, S)).toBe('25.000');
    expect(insulationManhours(10, { action: 'install_only', hasCladding: false, wrapQty: 0, confined: true, priority: 3 }, S)).toBe('8.750');
  });
  it('coating areas: small bore, structural by size, vessels', () => {
    expect(coatingArea({ kind: 'piping', section: 'pipe', qty: 1, lengthM: 10, areaPerMetre: '0.2', diameterInch: 2 }, S).toNumber()).toBe(2.5);
    expect(coatingArea({ kind: 'structural', section: 'beam', qty: 1, lengthM: 5, heightM: 0.3, widthM: 0.15 }, S).toNumber()).toBe(6);
    expect(coatingArea({ kind: 'vessel', section: 'plate_both_sides', qty: 2, dims: { length: 2, width: 1 } }, S).toNumber()).toBe(8);
  });
  it('clean and coat manhours', () => {
    expect(coatingManhours(100, { cleaningTypes: ['sa25'], application: 'spray', coats: 3, pricingType: 'blast_and_paint', confined: false, priority: 3 }, S)).toEqual({ cleanManhours: '120.000', coatManhours: '60.000' });
    expect(coatingManhours(100, { cleaningTypes: ['st2', 'degreasing'], application: 'brush', coats: 3, pricingType: 'blast_only', confined: false, priority: 2 }, S)).toEqual({ cleanManhours: '27.600', coatManhours: '0.000' });
  });
});

// ============================================================================ pricing

const rate = (rateKey: string, unitPrice: string, category = '', isFactor = false, workType = ''): Rate => ({ id: `${rateKey}|${category}|${workType}`, code: rateKey.toUpperCase(), rateKey, category, workType, description: rateKey, unit: 'ea', unitPrice, isFactor });
const RATES: Rate[] = [
  rate('rate_build_structure', '100.00', 'independent'),
  rate('rate_hire_structure', '2.00', 'independent'),
  rate('rate_dismantle_structure', '50.00', 'independent'),
  rate('rate_build_platform', '10.00'),
  rate('rate_hire_platform', '0.50'),
  rate('rate_dismantle_platform', '5.00'),
  rate('rate_height_build', '0.1000', '10,20', true),
  rate('rate_height_dismantle', '0.1000', '10,20', true),
  rate('rate_priority_build', '0.2000', '1', true),
  rate('rate_priority_dismantle', '0.2000', '1', true),
  rate('rate_confined_build', '0.2500', 'true', true),
  rate('rate_confined_dismantle', '0.2500', 'true', true),
  rate('rate_deflector', '30.00'),
  rate('rate_minimum_charge', '500.00'),
  rate('rate_management', '1.00'),
  rate('labour_nt', '200.00', 'Scaffolder'),
  rate('labour_ot', '300.00', 'Scaffolder'),
];
const scaffold = (over: Partial<PricingInput['scaffolds'][number]> = {}): PricingInput['scaffolds'][number] => ({
  id: 's1', index: 1, linkedGroup: null, scaffoldType: 'independent', volumeM3: '30.000', areaM2: '6.000', tons: '0.840', height: '10', totalHeight: '12', hireDays: 10,
  erectDate: '2026-11-02', dismantleDate: '2026-11-12', greenTagDate: null, invoiceType: 'bhd', dismantlePriority: null, cleaning: false, confined: false, corrosionProtection: false, dryRate: false, bonusDryRate: false, ...over,
});
const job = (over: Partial<PricingInput['job']> = {}): PricingInput['job'] => ({ workType: 'maintenance', priority: 3, smop: false, overtime: false, standby: false, scopeType: 'scaffolding', stage: 'other', unitNumber: '050', complexityClass: '', siteCode: '', designCost: '0', ...over });
const input = (over: Partial<PricingInput> = {}): PricingInput => ({ job: job(), scaffolds: [scaffold()], labour: [], insulation: [], coatings: [], rates: RATES, settings: { ...S, managementFee: { ...S.managementFee, enabled: false } }, holidays: new Set(), ...over });
const line = (r: ReturnType<typeof priceJob>, key: string) => r.lines.find((l) => l.rateKey === key);

describe('scaffold pricing', () => {
  it('build, hire and dismantle per structure and platform, with a height surcharge', () => {
    const r = priceJob(input());
    expect(line(r, 'rate_build_structure')).toMatchObject({ qty: '30.000', unitPrice: '100.00', total: '3000.00', phase: 'build', included: true });
    expect(line(r, 'rate_hire_structure')).toMatchObject({ qty: '300.000', total: '600.00', phase: 'hire' });
    expect(line(r, 'rate_dismantle_structure')?.total).toBe('1500.00');
    expect(line(r, 'rate_build_platform')?.total).toBe('60.00');
    // 12 m → band 10,20: 10% of build (3060) and dismantle (1530)
    expect(line(r, 'rate_height_build')).toMatchObject({ qty: '3060.000', unitPrice: '0.1000', total: '306.00' });
    expect(line(r, 'rate_height_dismantle')?.total).toBe('153.00');
    expect(line(r, 'rate_deflector')).toMatchObject({ qty: '3.000', total: '90.00' });
    expect(r.errors).toEqual([]);
  });
  it('estimating hires for at least the floor; invoice type sets what is charged', () => {
    const est = priceJob(input({ job: job({ stage: 'estimating' }), scaffolds: [scaffold({ invoiceType: 'bh' })] }));
    expect(line(est, 'rate_hire_structure')?.qty).toBe('420.000');
    expect(line(est, 'rate_dismantle_structure')?.included).toBe(false);
    expect(Number(est.total)).toBeLessThan(Number(est.grossTotal));
  });
  it('priority and confined surcharges stack on build + height', () => {
    const r = priceJob(input({ job: job({ priority: 1 }), scaffolds: [scaffold({ confined: true, hireDays: 1 })] }));
    expect(line(r, 'rate_priority_build')?.qty).toBe('3366.000');
    expect(line(r, 'rate_confined_build')?.qty).toBe('3366.000');
    expect(line(r, 'rate_priority_dismantle')?.qty).toBe('1683.000'); // dismantle priority follows the job outside invoicing
  });
  it('invoicing uses the break priority unless overridden', () => {
    const p1long = priceJob(input({ job: job({ priority: 1, stage: 'invoicing' }), scaffolds: [scaffold({ hireDays: 10 })] }));
    expect(line(p1long, 'rate_priority_dismantle')).toBeUndefined();
    const overridden = priceJob(input({ job: job({ priority: 1, stage: 'invoicing' }), scaffolds: [scaffold({ hireDays: 10, dismantlePriority: 1 })] }));
    expect(line(overridden, 'rate_priority_dismantle')).toBeDefined();
  });
  it('a small maintenance scaffold is charged the minimum instead', () => {
    const r = priceJob(input({ scaffolds: [scaffold({ volumeM3: '1.000', areaM2: '0', height: '2', totalHeight: '2' })] }));
    expect(line(r, 'rate_build_structure')).toBeUndefined();
    expect(line(r, 'rate_minimum_charge')?.total).toBe('500.00');
    expect(line(r, 'rate_hire_structure')).toBeDefined();
  });
  it('a missing rate is an error, not a failure', () => {
    const r = priceJob(input({ scaffolds: [scaffold({ scaffoldType: 'birdcage' })] }));
    expect(r.errors).toContain('No rate for rate_build_structure (birdcage) on maintenance work');
    expect(line(r, 'rate_hire_platform')).toBeDefined();
  });
  it('linked scaffolds price as one structure under the first', () => {
    const r = priceJob(input({ scaffolds: [scaffold({ linkedGroup: 'g' }), scaffold({ id: 's2', index: 2, linkedGroup: 'g' })] }));
    expect(line(r, 'rate_build_structure')).toMatchObject({ qty: '60.000', scopeItemId: 's1' });
    expect(r.lines.filter((l) => l.rateKey === 'rate_build_structure')).toHaveLength(1);
  });
});

describe('labour pricing', () => {
  it('splits by the calendar and prices per trade and rate', () => {
    const r = priceJob(input({ scaffolds: [], labour: [{ id: 'l1', trade: 'Scaffolder', shift: 'day', qty: 2, days: [{ date: '2026-11-16', nt: '0', ot: '0', dt: '0', hours: '10' }, { date: '2026-11-21', nt: '0', ot: '0', dt: '0', hours: '4' }] }] }));
    expect(line(r, 'labour_nt')).toMatchObject({ qty: '17.000', total: '3400.00', category: 'Scaffolder' });
    expect(line(r, 'labour_ot')).toMatchObject({ qty: '11.000', total: '3300.00' });
  });
  it('night shift on scaffolding earns the allowance (rate needed)', () => {
    const r = priceJob(input({ scaffolds: [], labour: [{ id: 'l1', trade: 'Scaffolder', shift: 'night', qty: 1, days: [{ date: '2026-11-16', nt: '8', ot: '0', dt: '0', hours: '8' }] }] }));
    expect(r.errors).toContain('No rate for labour_night_allowance (Scaffolder) on maintenance work');
  });
});

describe('document rows', () => {
  it('aggregate invoiced lines by code', () => {
    const r = priceJob(input({ scaffolds: [scaffold(), scaffold({ id: 's2', index: 2 })] }));
    const rows = documentRows(r.lines);
    expect(rows.find((x) => x.code === 'RATE_BUILD_STRUCTURE')).toMatchObject({ qty: '60.000', total: '6000.00' });
  });
});

describe('lifecycle', () => {
  it('estimate complete goes to approval only when needed', () => {
    expect(resolveTransition('estimate_in_progress', 'complete_estimate', { needsApproval: true })).toEqual({ ok: true, to: 'financial_approval_pending', auto: null });
    expect(resolveTransition('estimate_in_progress', 'complete_estimate', { needsApproval: false })).toMatchObject({ to: 'estimate_ready' });
  });
  it('refuses moves from the wrong status, system moves by people, and missing reasons', () => {
    expect(resolveTransition('created', 'submit_to_client')).toMatchObject({ ok: false });
    expect(resolveTransition('financial_approval_pending', 'approve')).toMatchObject({ ok: false, error: expect.stringMatching(/automatically/) });
    expect(resolveTransition('estimate_ready', 'reopen_scope')).toMatchObject({ ok: false, error: expect.stringMatching(/reason/) });
    expect(resolveTransition('estimate_ready', 'reopen_scope', { reason: 'Client added scope' })).toMatchObject({ ok: true, to: 'scoping_in_progress' });
  });
  it('transient statuses advance on arrival', () => {
    expect(resolveTransition('execution_complete', 'receive_actuals_manually')).toEqual({ ok: true, to: 'actuals_received', auto: 'start_actuals_approval' });
    expect(resolveTransition('transmitted', 'record_return', { returnClass: 'deviation' })).toMatchObject({ to: 'deviation_logged', auto: 'revise_invoice' });
  });
  it('lists the buttons for a status', () => {
    expect(availableActions('estimate_ready').map((a) => a.id)).toEqual(['submit_to_client', 'reopen_scope', 'start_service_agreement']);
    expect(Object.keys(ACTIONS)).toContain('payment_received');
  });
  it('progress dominates agreement; mixed phases are partial', () => {
    expect(phaseLevel(false, [0, 0])).toBe(0);
    expect(phaseLevel(true, [0])).toBe(1);
    expect(phaseLevel(false, [50, 0])).toBe(2);
    expect(phaseLevel(false, [100, 100])).toBe(3);
    expect(rollupStatus([1, 1])).toBe('ready_for_execution');
    expect(rollupStatus([1, 0])).toBe('partially_service_agreed');
    expect(rollupStatus([3, 2])).toBe('partially_complete');
  });
});
