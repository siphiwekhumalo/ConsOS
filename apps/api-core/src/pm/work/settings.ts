import { z } from 'zod';

/**
 * Work settings: every factor and rule the scoping, pricing, planning, labour
 * and approval calculations use. An organisation overrides any part; the rest
 * comes from these defaults. Nothing client-specific is hard-coded elsewhere.
 */
const factor = z.number().min(0).max(100);
const hours = z.number().min(0).max(24);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time as HH:MM');
const code = z.string().trim().min(1).max(10);

export const WorkSettingsSchema = z.object({
  /** Unit complexity classes and the manhour uplift each adds. */
  complexityClasses: z.array(z.object({ code, label: z.string().max(60).default(''), uplift: factor })).max(20),
  scaffold: z.object({
    frameKgPerM3: factor,
    platformKgPerM2: factor,
    manhoursPerTon: factor,
    crewHoursDivisor: z.number().min(0.01).max(100),
    erectShare: z.number().min(0).max(1),
    /** Height uplift bands on structure height + height above ground; the last band has no upper bound. */
    heightBands: z.array(z.object({ below: z.number().positive().nullable(), uplift: factor })).min(1).max(12),
    priorityUplift: z.record(z.string(), factor),
    confinedUplift: factor,
    estimatingHireFloorDays: z.number().int().min(0).max(365),
    defaultLeadDays: z.number().int().min(0).max(365),
    defaultHireDays: z.number().int().min(1).max(3650),
    /** Width and length up to which a scaffold is a tower, above which in both directions a birdcage (m). */
    towerMaxSide: z.number().positive().max(100),
    /** Design costs are charged at cost × this. */
    designMarkup: z.number().min(0).max(10),
    /** Deflectors: none below `from` m, one up to `from + step`, then one more every `step` m. */
    deflectors: z.object({ from: z.number().min(0), step: z.number().positive() }),
    /** Height surcharge bands (m), each "low,high" as the rate category; above the last, `${last},${top}`. */
    heightSurchargeBands: z.array(z.number().positive()).min(1).max(20),
    heightSurchargeTop: z.number().positive(),
  }),
  managementFee: z.object({
    enabled: z.boolean(),
    /** Labour hours count this many times in the fee quantity. */
    labourHoursFactor: z.number().min(0).max(100),
    /** Shutdown fee bands on total scaffold volume (m³), upper bounds; the category is "low,high". */
    shutdownBands: z.array(z.number().positive()).max(30),
  }),
  coatings: z.object({
    cleaningFactors: z.record(z.string(), factor),
    applicationFactors: z.record(z.string(), factor),
    defaultCoats: z.number().int().min(0).max(20),
    clientAirFactor: z.number().min(0).max(1),
    /** Area uplift per fitting or section (valve, flange, handrail, cat ladder, grating …). */
    sectionFactors: z.record(z.string(), factor),
    /** Extra uplift on small-bore pipe (diameter up to smallBoreMaxInch). */
    smallBoreFactor: factor,
    smallBoreMaxInch: z.number().positive().max(100),
  }),
  insulation: z.object({
    rates: z.record(z.string(), z.object({ install: factor, remove: factor })),
    /** Share of a remove-and-install item that is the removal pass. */
    removeShare: z.number().min(0).max(1),
    /** Area uplift per fitting or section type (elbow, tee, valve …). */
    sectionFactors: z.record(z.string(), factor),
  }),
  labour: z.object({
    ntCutoffMonThu: hours,
    ntCutoffFri: hours,
    dayOtFrom: z.object({ monThu: clock, fri: clock }),
    nightOtFrom: z.object({ monThu: clock, fri: clock }),
  }),
  gate: z.object({
    lunchHours: hours,
    lunchAfterHours: hours,
    roundDownTo: z.number().min(0.01).max(1),
    /** Gate access export: heading for each field, and the words meaning in and out. */
    columns: z.object({ badge: z.string().max(80), firstName: z.string().max(80), lastName: z.string().max(80), date: z.string().max(80), time: z.string().max(80), dateTime: z.string().max(80), direction: z.string().max(80), terminal: z.string().max(80) }),
    entryWords: z.array(z.string().min(1).max(20)).min(1).max(10),
    exitWords: z.array(z.string().min(1).max(20)).min(1).max(10),
  }),
  /** Time-and-attendance export: how a row finds its person, and the heading for each field. */
  hoursImport: z.object({
    personKey: z.enum(['nationalId', 'badgeNo', 'employeeNo']),
    columns: z.object({ person: z.string().max(80), date: z.string().max(80), nt: z.string().max(80), ot: z.string().max(80), dt: z.string().max(80), publicHoliday: z.string().max(80), total: z.string().max(80), clockIn: z.string().max(80), clockOut: z.string().max(80), absence: z.string().max(80) }),
  }),
  planning: z.object({
    crewDayHours: z.number().min(1).max(24),
    personWeekHours: z.number().min(1).max(168),
    personDayHours: z.number().min(1).max(24),
    windowWeeks: z.number().int().min(1).max(26),
    /** ISO weekday (1 = Monday … 7 = Sunday) from which an uploaded pack plans from the following week. */
    packCutoverWeekday: z.number().int().min(1).max(7).nullable(),
    /** Buckets up to this one (T0…Tn) count as near-term for the work-pack rules. */
    nearBucket: z.number().int().min(0).max(26),
    deletedRetentionDays: z.number().int().min(1).max(3650),
    /** Work-pack import: heading in the client's file for each field (blank = not in the file). */
    packColumns: z.object({
      workOrder: z.string().max(80),
      operation: z.string().max(80),
      controlKey: z.string().max(80),
      workCentre: z.string().max(80),
      functionalLocation: z.string().max(80),
      start: z.string().max(80),
      end: z.string().max(80),
      shortText: z.string().max(80),
      priority: z.string().max(80),
      prNumber: z.string().max(80),
      poNumber: z.string().max(80),
      status: z.string().max(80),
    }),
    /** The fields that identify one line of work across packs. */
    keyFields: z.array(z.enum(['workOrder', 'operation', 'controlKey', 'workCentre'])).min(1).max(4),
    /** Control keys that are plannable work (blank list = every line), and those that carry the PO for their siblings. */
    plannableControlKeys: z.array(z.string().max(20)).max(20),
    donorControlKeys: z.array(z.string().max(20)).max(20),
    /** Work centre prefix → discipline. */
    workCentreDisciplines: z.array(z.object({ prefix: z.string().min(1).max(30), discipline: z.enum(['scaffolding', 'insulation', 'coatings']) })).max(100),
    /** Words in a line's text that name its phase. */
    phaseWords: z.record(z.string(), z.array(z.string().min(1).max(40)).max(40)),
  }),
  approvals: z.object({
    decreaseThreshold: z.number().min(0),
    invoiceShortfallThreshold: z.number().min(0),
    reminderHours: z.number().int().min(1).max(720),
    escalateHours: z.number().int().min(1).max(720),
    pinAttempts: z.number().int().min(1).max(20),
  }),
  /** Target days in scoping by job priority (0 = not set). */
  scopingTargetDays: z.record(z.string(), z.number().int().min(0).max(365)),
  hindranceReasons: z.array(z.object({ code: z.string().trim().min(1).max(20), label: z.string().trim().min(1).max(120) })).max(100),
  vatRate: z.number().min(0).max(1),
});
export type WorkSettings = z.infer<typeof WorkSettingsSchema>;

export const DEFAULT_WORK_SETTINGS: WorkSettings = {
  complexityClasses: [
    { code: 'A', label: 'Simple', uplift: 0 },
    { code: 'A+', label: '', uplift: 0.1 },
    { code: 'B', label: '', uplift: 0.2 },
    { code: 'C', label: '', uplift: 0.3 },
    { code: 'D', label: '', uplift: 0.4 },
    { code: 'E', label: '', uplift: 0.5 },
    { code: 'E+', label: 'Most complex', uplift: 0.6 },
  ],
  scaffold: {
    frameKgPerM3: 20,
    platformKgPerM2: 40,
    manhoursPerTon: 28,
    crewHoursDivisor: 5.25,
    erectShare: 0.6,
    heightBands: [
      { below: 10, uplift: 0 },
      { below: 20, uplift: 0.15 },
      { below: 30, uplift: 0.2 },
      { below: 40, uplift: 0.35 },
      { below: 50, uplift: 0.45 },
      { below: null, uplift: 0.5 },
    ],
    priorityUplift: { '1': 0.2, '2': 0.15 },
    confinedUplift: 0.25,
    estimatingHireFloorDays: 14,
    defaultLeadDays: 7,
    defaultHireDays: 30,
    towerMaxSide: 2.6,
    designMarkup: 1.2,
    deflectors: { from: 5, step: 2 },
    heightSurchargeBands: [10, 20, 30, 40, 50, 60],
    heightSurchargeTop: 150,
  },
  managementFee: { enabled: true, labourHoursFactor: 3, shutdownBands: [50000, 100000, 150000, 200000, 250000, 500000] },
  coatings: {
    cleaningFactors: { st2: 0.12, st3: 0.12, sa25: 1.2, sa3: 1.2, aluminium: 1.4, glass: 1.4, flush: 1.2, chem_wash: 0.12, degreasing: 0.12 },
    applicationFactors: { brush: 0.31, roller: 0.15, spray: 0.2 },
    defaultCoats: 3,
    clientAirFactor: 0.7,
    sectionFactors: { pipe: 0, valve: 0.5, flange: 0.3, blind_flange: 0.3, handrail: 0.5, cat_ladder: 0.5, grating: 0.4 },
    smallBoreFactor: 0.25,
    smallBoreMaxInch: 3,
  },
  insulation: {
    rates: { insulation: { install: 0.7, remove: 0.4 }, cladding: { install: 1.1, remove: 0.3 }, wrapping: { install: 0.7, remove: 0.4 } },
    removeShare: 0.2,
    sectionFactors: { straight: 0, elbow: 0.5, tee: 0.75, reducer: 0.5, valve: 1.5, flange: 1, end_cap: 0.25, box: 0 },
  },
  labour: { ntCutoffMonThu: 8.5, ntCutoffFri: 6, dayOtFrom: { monThu: '16:00', fri: '13:00' }, nightOtFrom: { monThu: '04:00', fri: '01:00' } },
  gate: {
    lunchHours: 1,
    lunchAfterHours: 6,
    roundDownTo: 0.25,
    columns: { badge: 'Badge', firstName: 'First Name', lastName: 'Last Name', date: 'Date', time: 'Time', dateTime: '', direction: 'Direction', terminal: 'Terminal' },
    entryWords: ['entry', 'in'],
    exitWords: ['exit', 'out'],
  },
  hoursImport: {
    personKey: 'nationalId',
    columns: { person: 'ID Number', date: 'Date', nt: 'Normal', ot: 'Overtime', dt: 'Double Time', publicHoliday: 'Public Holiday', total: 'Total', clockIn: 'Clock In', clockOut: 'Clock Out', absence: 'Absence' },
  },
  planning: {
    crewDayHours: 8,
    personWeekHours: 40,
    personDayHours: 6.8,
    windowWeeks: 7,
    packCutoverWeekday: null,
    nearBucket: 3,
    deletedRetentionDays: 180,
    packColumns: { workOrder: 'Order', operation: 'Activity', controlKey: 'Control Key', workCentre: 'Work Centre', functionalLocation: 'Functional Location', start: 'Earliest Start', end: 'Earliest End', shortText: 'Short Text', priority: 'Priority', prNumber: 'PR Number', poNumber: 'PO Number', status: 'Status' },
    keyFields: ['workOrder', 'operation', 'controlKey', 'workCentre'],
    plannableControlKeys: [],
    donorControlKeys: [],
    workCentreDisciplines: [],
    phaseWords: {
      erect: ['erect', 'build', 'install scaffold'],
      dismantle: ['dismantle', 'strip', 'remove scaffold'],
      remove: ['remove', 'strip insulation'],
      replace: ['replace', 'reinstate', 'install', 'insulate'],
      blast: ['blast', 'clean', 'prepare'],
      paint: ['paint', 'coat'],
      modification: ['modify', 'modification'],
    },
  },
  approvals: { decreaseThreshold: 2000, invoiceShortfallThreshold: 2000, reminderHours: 24, escalateHours: 48, pinAttempts: 5 },
  scopingTargetDays: { '0': 1, '1': 1, '2': 1, '3': 6 },
  hindranceReasons: [
    { code: 'PERMIT', label: 'Waiting for a work permit' },
    { code: 'ACCESS', label: 'No access to the work area' },
    { code: 'WEATHER', label: 'Weather' },
    { code: 'MATERIAL', label: 'Material not available' },
    { code: 'PLANT', label: 'Plant or equipment not available' },
    { code: 'CLIENT', label: 'Stopped by the client' },
    { code: 'SAFETY', label: 'Safety stoppage' },
    { code: 'PREDECESSOR', label: 'Previous trade not finished' },
    { code: 'OTHER', label: 'Other' },
  ],
  vatRate: 0.15,
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Objects merge key by key; arrays and values replace. */
export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObject(base) || !isObject(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out && isObject(out[k]) && isObject(v) ? deepMerge(out[k], v) : v;
  return out as T;
}

/** The organisation's effective settings: its overrides over the defaults. Bad stored values fall back to defaults. */
export function effectiveSettings(stored: unknown): WorkSettings {
  const merged = WorkSettingsSchema.safeParse(deepMerge(DEFAULT_WORK_SETTINGS, stored ?? {}));
  return merged.success ? merged.data : DEFAULT_WORK_SETTINGS;
}

/** Validate a change; returns the full effective settings or the problems. */
export function applySettingsChange(stored: unknown, change: unknown) {
  return WorkSettingsSchema.safeParse(deepMerge(effectiveSettings(stored), change));
}

/** Store only what differs from the defaults, so later default improvements still reach the organisation. */
export function diffFromDefaults(full: unknown, base: unknown = DEFAULT_WORK_SETTINGS): Record<string, unknown> {
  if (!isObject(full) || !isObject(base)) return full as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(full)) {
    const b = base[k];
    if (isObject(v) && isObject(b)) {
      const d = diffFromDefaults(v, b);
      if (Object.keys(d).length) out[k] = d;
    } else if (JSON.stringify(v) !== JSON.stringify(b)) out[k] = v;
  }
  return out;
}

export function complexityUplift(s: WorkSettings, cls: string | null | undefined) {
  return s.complexityClasses.find((c) => c.code === (cls ?? '').trim())?.uplift ?? 0;
}
