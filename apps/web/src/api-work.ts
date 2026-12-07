/** Work management API: sites, units, access, approvals, rate catalogues and settings. */
import { patch, post, qs, request } from './api';

export type TimeSystem = 'manual' | 'gate' | 'import';
export type UnitRole = 'supervisor' | 'requestor' | 'planner' | 'budget_owner';
export type Discipline = 'scaffolding' | 'labour' | 'insulation' | 'coatings' | 'general';
export type WorkType = '' | 'maintenance' | 'shutdown' | 'project';

export interface ApprovalLimits { siteId: string; tier1UserId: string; tier1Limit: string; tier2UserId: string; tier2Limit: string }
export interface WorkSite {
  id: string;
  customerId: string;
  customerName: string;
  name: string;
  code: string | null;
  latitude: string | null;
  longitude: string | null;
  timeSystem: TimeSystem;
  isActive: boolean;
  units: number;
  limits: ApprovalLimits | null;
}
export interface WorkUnit {
  id: string;
  siteId: string;
  number: string;
  name: string;
  groupLabel: string;
  plannerGroup: string;
  complexityClass: string;
  isActive: boolean;
  roles: { role: UnitRole; userId: string; fullName: string }[];
}
export interface AccessRow { id: string; fullName: string; email: string; role: string; siteIds: string[]; unitRoles: { unitId: string; role: UnitRole }[]; pinSetAt: string | null }
export interface Delegation { id: string; fromUserId: string; toUserId: string; fromName: string; toName: string; startsOn: string; endsOn: string; reason: 'absence' | 'conflict' | 'other'; note: string }
export interface Catalogue { id: string; name: string; customerId: string | null; customerName: string | null; effectiveFrom: string; status: 'draft' | 'active' | 'retired'; rates: number }
export interface RateItem { id: string; code: string; rateKey: string; category: string; workType: WorkType; discipline: Discipline; description: string; unit: string; unitPrice: string; isFactor: boolean }
export type WorkSettings = Record<string, unknown> & {
  complexityClasses: { code: string; label: string; uplift: number }[];
  hindranceReasons: { code: string; label: string }[];
};

const del = <T,>(path: string) => request<T>(path, { method: 'DELETE' });
const put = <T,>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
const B = '/api/v1/pm/work';

export const workApi = {
  sites: (all = false) => request<WorkSite[]>(`${B}/sites${qs({ all: all ? 'true' : undefined })}`),
  addSite: (body: { customerId: string; name: string; code?: string | null; latitude?: string | null; longitude?: string | null; timeSystem?: TimeSystem }) => post<WorkSite>(`${B}/sites`, body),
  updateSite: (id: string, body: Partial<{ customerId: string; name: string; code: string | null; latitude: string | null; longitude: string | null; timeSystem: TimeSystem; isActive: boolean }>) => patch<WorkSite>(`${B}/sites/${id}`, body),
  units: (siteId: string) => request<WorkUnit[]>(`${B}/sites/${siteId}/units`),
  addUnit: (body: { siteId: string; number: string; name?: string; groupLabel?: string; plannerGroup?: string; complexityClass?: string }) => post<WorkUnit>(`${B}/units`, body),
  updateUnit: (id: string, body: Partial<{ number: string; name: string; groupLabel: string; plannerGroup: string; complexityClass: string; isActive: boolean }>) => patch<WorkUnit>(`${B}/units/${id}`, body),
  importUnits: (siteId: string, csv: string, dryRun: boolean) => post<{ added: number; updated: number; errors: string[]; applied: boolean }>(`${B}/sites/${siteId}/units/import`, { csv, dryRun }),
  access: () => request<AccessRow[]>(`${B}/access`),
  setAccess: (userId: string, body: { siteIds: string[]; unitRoles: { unitId: string; role: UnitRole }[] }) => put<unknown>(`${B}/access/${userId}`, body),
  setLimits: (siteId: string, body: Omit<ApprovalLimits, 'siteId'>) => put<ApprovalLimits>(`${B}/sites/${siteId}/approval-limits`, body),
  removeLimits: (siteId: string) => del<unknown>(`${B}/sites/${siteId}/approval-limits`),
  delegations: (current = true) => request<Delegation[]>(`${B}/delegations${qs({ current: current ? 'true' : undefined })}`),
  addDelegation: (body: { fromUserId: string; toUserId: string; startsOn: string; endsOn: string; reason?: Delegation['reason']; note?: string }) => post<Delegation>(`${B}/delegations`, body),
  endDelegation: (id: string) => del<unknown>(`${B}/delegations/${id}`),
  setPin: (userId: string, pin: string) => put<unknown>(`${B}/pins/${userId}`, { pin }),
  clearPin: (userId: string) => del<unknown>(`${B}/pins/${userId}`),
  catalogues: () => request<Catalogue[]>(`${B}/catalogues`),
  catalogue: (id: string) => request<Catalogue & { items: RateItem[] }>(`${B}/catalogues/${id}`),
  addCatalogue: (body: { name: string; customerId?: string | null; effectiveFrom: string }) => post<Catalogue>(`${B}/catalogues`, body),
  importRates: (id: string, csv: string, mode: 'replace' | 'add') => post<{ loaded: number; total: number }>(`${B}/catalogues/${id}/import`, { csv, mode }),
  copyCatalogue: (id: string, body: { name?: string; effectiveFrom?: string } = {}) => post<Catalogue>(`${B}/catalogues/${id}/copy`, body),
  activate: (id: string) => post<Catalogue>(`${B}/catalogues/${id}/activate`, {}),
  retire: (id: string) => post<Catalogue>(`${B}/catalogues/${id}/retire`, {}),
  deleteCatalogue: (id: string) => del<unknown>(`${B}/catalogues/${id}`),
  settings: () => request<{ settings: WorkSettings; overrides: Record<string, unknown>; updatedAt: string | null }>(`${B}/settings`),
  changeSettings: (change: Record<string, unknown>) => patch<{ settings: WorkSettings; overrides: Record<string, unknown> }>(`${B}/settings`, change),
};

// ============================================================================ jobs

export type JobWorkType = 'maintenance' | 'shutdown' | 'project';
export type ScopeType = 'scaffolding' | 'insulation' | 'coatings';
export interface JobRow {
  id: string;
  ref: string;
  jobNo: number;
  number: string | null;
  workOrder: string;
  operation: string;
  prNumber: string;
  unitId: string | null;
  unitNumber: string | null;
  siteId: string | null;
  siteName: string | null;
  customerName: string | null;
  workType: JobWorkType | null;
  priority: number;
  scopeType: ScopeType | null;
  scopeOfWork: string;
  functionalLocation: string;
  status: string;
  statusLabel: string;
  phase: string;
  statusChangedAt: string;
  createdAt: string;
  onHold: boolean;
  onHoldReason: string;
  poNumbers: string | null;
  latestTotal: string | null;
  next: string | null;
}
export interface JobAction { id: string; label: string; needsReason: boolean }
export interface PricingVersionSummary { id: string; version: number; kind: 'estimate' | 'invoice' | 'admin'; total: string; errors: string[]; createdAt: string }
export interface ApprovalRequest { id: string; jobId: string; kind: 'scope' | 'financial' | 'invoice' | 'po_cancellation'; status: 'pending' | 'in_progress' | 'approved' | 'rejected' | 'cancelled'; triggerReason: string; total: string | null; submittedAt: string; decidedAt: string | null; pricingVersionId: string | null }
export interface ClientPo {
  id: string;
  poNumber: string;
  prNumber: string;
  workOrder: string;
  operation: string;
  functionalLocation: string;
  scopeOfWork: string;
  scopeType: ScopeType | null;
  unitId: string | null;
  unitNumber?: string | null;
  siteName?: string | null;
  total: string;
  poVersion: number;
  poType: 'new' | 'changed' | 'cancelled';
  priority: number | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  jobId: string | null;
  job?: { id: string; ref: string; status: string } | null;
  matchedBy?: string | null;
}
export interface JobDetail extends Omit<JobRow, 'unitNumber' | 'siteId' | 'siteName' | 'customerName' | 'poNumbers' | 'latestTotal' | 'next'> {
  projectId: string | null;
  locationDescription: string;
  smop: boolean;
  overtime: boolean;
  standby: boolean;
  designCost: string;
  place: { unitNumber: string; unitName: string; complexity: string; siteId: string; siteName: string; customerName: string } | null;
  actions: JobAction[];
  missing: { scoping: string[]; pricing: string[] };
  hasScope: boolean;
  history: { id: number; fromLabel: string | null; toLabel: string; action: string; reason: string; actorName: string | null; at: string }[];
  versions: PricingVersionSummary[];
  latest: (PricingVersionSummary & { scopeChanged: boolean }) | null;
  pos: ClientPo[];
  approvals: ApprovalRequest[];
}
export type JobInput = Partial<{
  number: string | null;
  workOrder: string;
  operation: string;
  prNumber: string;
  unitId: string | null;
  workType: JobWorkType | null;
  priority: number;
  scopeType: ScopeType | null;
  scopeOfWork: string;
  functionalLocation: string;
  locationDescription: string;
  smop: boolean;
  overtime: boolean;
  standby: boolean;
  designCost: string;
}>;

export interface Scaffold {
  id: string;
  idx: number;
  description: string;
  length: string;
  width: string;
  height: string;
  agl: string;
  pfNumber: number;
  platformLength: string | null;
  platformWidth: string | null;
  erectDate: string | null;
  dismantleDate: string | null;
  greenTagDate: string | null;
  linkedGroup: string | null;
  cleaning: boolean;
  confinedSpace: boolean;
  corrosionProtection: boolean;
  dryRate: boolean;
  bonusDryRate: boolean;
  invoiceType: 'bhd' | 'bh' | 'hd' | 'h';
  dismantlePriority: number | null;
  handoverNo: string;
  scaffoldType: string;
  volumeM3: string;
  areaM2: string;
  totalHeight: string;
  tons: string;
  hireDays: number;
  budgetedManhours: string;
}
export interface LabourBlock { id: string; idx: number; startDate: string; endDate: string; slots: { id: string; trade: string; shift: 'day' | 'night'; qty: number; days: { workDate: string; hours: string; nt: string; ot: string; dt: string }[] }[] }
export interface InsulationHeader { id: string; insulationSpec: string; claddingSpec: string | null; wrappingSpec: string | null; wrapQty: number; thicknessMm: number; service: 'hot' | 'cold'; scopeAction: 'install_only' | 'remove_only' | 'remove_and_install'; isConfined: boolean; reuse: boolean; doubleTime: boolean; items: { id: string; kind: 'piping' | 'equipment'; description: string; sectionType: string; nominalSize: string; shape: string | null; qty: string; lengthM: string | null; areaPerUnit: string | null; areaM2: string; volumeM3: string; budgetedManhours: string; dims: Record<string, string> }[] }
export interface CoatingHeader { id: string; cleaningTypes: string[]; pricingType: 'blast_only' | 'blast_and_paint'; application: 'brush' | 'roller' | 'spray' | null; paintSystem: string | null; coats: number; qtyBlast: number; qtyPaint: number; clientAir: boolean; isConfined: boolean; isFacility: boolean; items: { id: string; kind: 'piping' | 'structural' | 'vessel'; section: string; description: string; qty: string; lengthM: string | null; diameterInch: string | null; areaPerMetre: string | null; heightM: string | null; widthM: string | null; manualArea: string | null; areaM2: string; cleanManhours: string; coatManhours: string; dims: Record<string, string> }[] }
export interface JobScope {
  scaffolds: Scaffold[];
  labour: LabourBlock[];
  insulation: InsulationHeader[];
  coatings: CoatingHeader[];
  totals: Record<string, string | number>;
}
export interface PricingLine { id: string; lineNo: number; discipline: string; lineType: string; scopeItemId: string | null; code: string; rateKey: string; category: string; description: string; qty: string; unit: string; unitPrice: string; total: string; phase: string | null; included: boolean }
export interface JobPricing {
  versions: (PricingVersionSummary & { grossTotal: string; reason: string })[];
  version: (PricingVersionSummary & { grossTotal: string; reason: string; createdByName: string }) | null;
  lines: PricingLine[];
  rows: { code: string; description: string; unit: string; qty: string; unitPrice: string; total: string }[];
  diff: { key: string; description: string; before: string | null; after: string | null }[];
  previous?: number | null;
}
export interface ApprovalStep { id: string; sequence: number; role: string; approverId: string | null; approverName: string | null; status: 'pending' | 'signed' | 'rejected' | 'cancelled'; actedByName: string | null; actedAt: string | null; viaDelegation: boolean; conflictReason: string; verification: 'none' | 'pin'; verificationOk: boolean | null; notes: string; canAct: { ok: boolean; why?: string } }
export interface ApprovalInboxRow { step: { id: string; role: string; status: string; actedAt: string | null }; request: ApprovalRequest; job: { id: string; ref: string; workOrder: string }; approverName: string | null; standingIn: boolean }

const J = '/api/v1/pm';
export const jobsApi = {
  list: (q: { status?: string; phase?: string; q?: string; siteId?: string; lost?: boolean } = {}) => request<JobRow[]>(`${J}/jobs${qs({ ...q, lost: q.lost ? 'true' : undefined })}`),
  dashboard: (phase?: string) => request<{ cards: { status: string; label: string; phase: string; count: number; overdue: number; oldest: JobRow[] }[]; lost: number; openApprovals: number }>(`${J}/jobs/dashboard${qs({ phase })}`),
  create: (body: JobInput) => post<JobDetail>(`${J}/jobs`, body),
  get: (id: string) => request<JobDetail>(`${J}/jobs/${id}`),
  update: (id: string, body: JobInput) => patch<JobDetail>(`${J}/jobs/${id}`, body),
  remove: (id: string) => del<{ deleted: true }>(`${J}/jobs/${id}`),
  act: (id: string, action: string, reason?: string, returnClass?: string) => post<JobDetail>(`${J}/jobs/${id}/actions`, { action, reason, returnClass }),
  hold: (id: string, onHold: boolean, reason?: string) => post<JobDetail>(`${J}/jobs/${id}/hold`, { onHold, reason }),
  scope: (id: string) => request<JobScope>(`${J}/jobs/${id}/scope`),
  addScaffold: (id: string, body: Record<string, unknown>) => post<JobScope>(`${J}/jobs/${id}/scaffolds`, body),
  updateScaffold: (sid: string, body: Record<string, unknown>) => patch<JobScope>(`${J}/scaffolds/${sid}`, body),
  removeScaffold: (sid: string) => del<JobScope>(`${J}/scaffolds/${sid}`),
  linkScaffolds: (id: string, ids: string[], link: boolean) => post<JobScope>(`${J}/jobs/${id}/scaffolds/link`, { ids, link }),
  addLabour: (id: string, body: Record<string, unknown>) => post<JobScope>(`${J}/jobs/${id}/labour`, body),
  replaceLabour: (bid: string, body: Record<string, unknown>) => put<JobScope>(`${J}/labour/${bid}`, body),
  removeLabour: (bid: string) => del<JobScope>(`${J}/labour/${bid}`),
  addInsulation: (id: string, body: Record<string, unknown>) => post<JobScope>(`${J}/jobs/${id}/insulation`, body),
  replaceInsulation: (hid: string, body: Record<string, unknown>) => put<JobScope>(`${J}/insulation/${hid}`, body),
  removeInsulation: (hid: string) => del<JobScope>(`${J}/insulation/${hid}`),
  addCoating: (id: string, body: Record<string, unknown>) => post<JobScope>(`${J}/jobs/${id}/coatings`, body),
  replaceCoating: (hid: string, body: Record<string, unknown>) => put<JobScope>(`${J}/coatings/${hid}`, body),
  removeCoating: (hid: string) => del<JobScope>(`${J}/coatings/${hid}`),
  copyScope: (id: string, fromJobId: string, mode: 'add' | 'replace') => post<JobScope>(`${J}/jobs/${id}/copy-scope`, { fromJobId, mode }),
  clearScope: (id: string) => post<JobScope>(`${J}/jobs/${id}/clear-scope`, {}),
  price: (id: string, reason?: string) => post<JobPricing>(`${J}/jobs/${id}/price`, { reason }),
  pricing: (id: string, version?: number) => request<JobPricing>(`${J}/jobs/${id}/pricing${qs({ version: version ? String(version) : undefined })}`),
  scopeApproval: (id: string) => post<ApprovalRequest>(`${J}/jobs/${id}/scope-approval`, {}),
  approvals: () => request<ApprovalInboxRow[]>(`${J}/approvals`),
  approval: (id: string) => request<{ request: ApprovalRequest; job: { id: string; ref: string; status: string }; steps: ApprovalStep[]; pricing: JobPricing | null }>(`${J}/approvals/${id}`),
  sign: (stepId: string, body: { notes?: string; pin?: string; overrideReason?: string }) => post<{ status: string }>(`${J}/approvals/steps/${stepId}/sign`, body),
  reject: (stepId: string, notes: string) => post<{ status: string }>(`${J}/approvals/steps/${stepId}/reject`, { notes }),
  pos: (q: { unmatched?: boolean; q?: string } = {}) => request<ClientPo[]>(`${J}/client-pos${qs({ unmatched: q.unmatched ? 'true' : undefined, q: q.q })}`),
  addPo: (body: Partial<ClientPo> & { poNumber: string }) => post<ClientPo>(`${J}/client-pos`, body),
  updatePo: (id: string, body: Partial<ClientPo>) => patch<ClientPo>(`${J}/client-pos/${id}`, body),
  linkPo: (id: string, jobId: string | null) => post<ClientPo>(`${J}/client-pos/${id}/link`, { jobId }),
  automatch: () => post<{ matched: number; unmatched: number; reasons: Record<string, number> }>(`${J}/client-pos/automatch`, {}),
  removePo: (id: string) => del<{ deleted: true }>(`${J}/client-pos/${id}`),
};

// ============================================================================ planning

export type WorkPhase = 'erect' | 'dismantle' | 'remove' | 'replace' | 'blast' | 'paint' | 'modification';
export const PHASE_LABEL: Record<WorkPhase, string> = { erect: 'Erect', dismantle: 'Dismantle', remove: 'Remove', replace: 'Replace', blast: 'Blast', paint: 'Paint', modification: 'Modification' };
export interface Activity {
  id: string;
  groupId: string;
  jobId: string;
  scopeItemType: string;
  label: string;
  quantity: string;
  budgetHours: string;
  plannedStart: string | null;
  plannedEnd: string | null;
  outsideWindow: boolean;
  planStatus: '' | 'planned' | 'active' | 'hold' | 'done' | 'cancelled';
  plannedHours: string | null;
  permitRequired: boolean;
  planNote: string;
  crewId: string | null;
  planOrder: number;
  percent: number;
  spentHours: number;
  version: string;
}
export interface ActivityGroup {
  id: string;
  phase: WorkPhase;
  windowStart: string | null;
  windowEnd: string | null;
  agreement: { status: 'sa' | 'sna'; onDate: string; by: string | null; source: string; note: string } | null;
  budgetHours: number;
  percent: number;
  spentHours: number;
  activities: Activity[];
}
export interface BoardCard extends Activity {
  phase: WorkPhase;
  ref: string;
  workOrder: string;
  operation: string;
  priority: number;
  jobStatus: string;
  scopeType: string | null;
  unitNumber: string | null;
  location: string;
  windowStart: string | null;
  windowEnd: string | null;
  state: 'not_agreed' | 'agreed' | 'in_execution' | 'complete';
  status: string;
}
export interface Crew { id: string; siteId: string; unitId: string | null; unitNumber?: string | null; name: string; leadPersonId: string | null; leadName?: string | null; workType: string; members: (Person & { role: string })[] | number; cards?: number; load?: Record<string, number> }
export interface Person { id: string; siteId: string; employeeNo: string; firstName: string; lastName: string; nationalId: string | null; badgeNo: string | null; trade: string; isActive: boolean; crewId?: string | null; crewName?: string | null; crewRole?: string | null }
export interface PackUpload { id: string; siteId: string; siteName?: string; filename: string; packDate: string; t0Monday: string; status: 'analysed' | 'committed'; rowsTotal: number; rowsPlannable: number; warnings: string[]; createdAt: string }
export interface PackReviewRow {
  kind: string;
  lineId: string | null;
  diffKey: string;
  workOrder: string;
  operation: string;
  shortText: string;
  workCentre: string;
  start: string | null;
  end: string | null;
  bucket: string;
  priority: string;
  poNumber: string;
  discipline: string | null;
  phase: WorkPhase | null;
  phaseStatus: string;
  changes: string[];
  job: { id: string; ref: string; status: string } | null;
  match: string;
  gaps: string[];
  decision: 'undecided' | 'sa' | 'sna';
  verdict: 'SA' | 'SNA';
  planHours: string | null;
  findings: { code: string; severity: 'block' | 'review' | 'info'; summary: string }[];
  completionValidatedAt: string | null;
}

const PL = '/api/v1/pm';
export const planApi = {
  activities: (jobId: string) => request<{ groups: ActivityGroup[] }>(`${PL}/jobs/${jobId}/activities`),
  sync: (jobId: string) => post<{ groups: ActivityGroup[]; created: number }>(`${PL}/jobs/${jobId}/activities/sync`, {}),
  agree: (groupId: string, status: 'sa' | 'sna', note?: string) => post<{ status: string; groups: ActivityGroup[] }>(`${PL}/planning/groups/${groupId}/agreement`, { status, note }),
  progress: (activityId: string, body: { percent: number; hours?: string; note?: string; onDate?: string }) => post<{ status: string; groups: ActivityGroup[] }>(`${PL}/planning/activities/${activityId}/progress`, body),
  history: (activityId: string) => request<{ activity: Activity; progress: { id: number; percent: number; hours: string; note: string; onDate: string; by: string | null }[]; hindrances: { id: string; startDate: string; endDate: string; reason: string; note: string; days: number }[] }>(`${PL}/planning/activities/${activityId}/history`),
  board: (week: string, weeks = 1, siteId?: string) => request<{ from: string; to: string; cards: BoardCard[]; unplanned: BoardCard[]; crews: Crew[]; dayLimit: number }>(`${PL}/planning/board${qs({ week, weeks: String(weeks), siteId })}`),
  card: (id: string, body: Record<string, unknown> & { version: string }) => patch<Activity>(`${PL}/planning/cards/${id}`, body),
  addHindrance: (id: string, body: { startDate: string; endDate: string; reason: string; note?: string }) => post<unknown>(`${PL}/planning/cards/${id}/hindrances`, body),
  removeHindrance: (id: string) => del<unknown>(`${PL}/planning/hindrances/${id}`),
  packs: (siteId?: string) => request<PackUpload[]>(`${PL}/planning/packs${qs({ siteId })}`),
  upload: (body: { siteId: string; filename: string; csv: string; packDate: string }) => post<{ upload: PackUpload; summary: Record<string, number>; findings: number; warnings: string[] }>(`${PL}/planning/packs`, body),
  review: (id: string, q: { kind?: string; bucket?: string; missing?: string; decision?: string } = {}) => request<{ upload: PackUpload; rows: PackReviewRow[]; counts: Record<string, number> }>(`${PL}/planning/packs/${id}/review${qs(q)}`),
  commit: (id: string) => post<{ windows: number; placed: number; phasesWithoutActivities: number }>(`${PL}/planning/packs/${id}/commit`, {}),
  answer: (lineId: string, body: Record<string, unknown>) => patch<unknown>(`${PL}/planning/lines/${lineId}`, body),
  decideMany: (lineIds: string[], decision: 'sa' | 'sna' | 'undecided') => post<{ done: number; skipped: string[] }>(`${PL}/planning/lines/decide`, { lineIds, decision }),
  confirmComplete: (lineId: string, note?: string) => post<unknown>(`${PL}/planning/lines/${lineId}/complete`, { note }),
  report: (from: string, weeks = 6, siteId?: string) => request<{ weeks: string[]; hours: { discipline: string; weeks: Record<string, number>; people: Record<string, number> }[]; materials: { label: string; unit: string; weeks: Record<string, number> }[] }>(`${PL}/planning/report${qs({ from, weeks: String(weeks), siteId })}`),
  people: (siteId?: string) => request<Person[]>(`${PL}/workforce/people${qs({ siteId })}`),
  addPerson: (body: Partial<Person> & { siteId: string; firstName: string; lastName: string }) => post<Person>(`${PL}/workforce/people`, body),
  updatePerson: (id: string, body: Partial<Person>) => patch<Person>(`${PL}/workforce/people/${id}`, body),
  importPeople: (siteId: string, csv: string, dryRun: boolean) => post<{ added: number; updated: number; errors: string[]; applied: boolean }>(`${PL}/workforce/people/import`, { siteId, csv, dryRun }),
  crews: (siteId?: string) => request<Crew[]>(`${PL}/workforce/crews${qs({ siteId })}`),
  addCrew: (body: { siteId: string; unitId?: string | null; name: string; leadPersonId?: string | null; workType?: string }) => post<Crew>(`${PL}/workforce/crews`, body),
  updateCrew: (id: string, body: Partial<{ unitId: string | null; name: string; leadPersonId: string | null; workType: string }>) => patch<Crew>(`${PL}/workforce/crews/${id}`, body),
  removeCrew: (id: string) => del<{ releasedPeople: number; releasedCards: number }>(`${PL}/workforce/crews/${id}`),
  movePerson: (personId: string, crewId: string | null, role?: string) => put<unknown>(`${PL}/workforce/people/${personId}/crew`, { crewId, role }),
};

// ============================================================================ execution

export interface LabourActual {
  id: string;
  slotId: string;
  workDate: string;
  seat: number;
  personId: string | null;
  personName: string | null;
  nt: string;
  ot: string;
  dt: string;
  total: string | null;
  startTime: string | null;
  finishTime: string | null;
  source: '' | 'manual' | 'gate' | 'import';
  overridden: boolean;
  diaryNo: string;
  gateHours: string | null;
  importTotal: string | null;
  clockIn: string | null;
  clockOut: string | null;
  gate: { in: string; out: string | null; hours: number; worked: number } | null;
  doubleCounted: boolean;
}
export interface ActualsGrid {
  job: { id: string; ref: string; status: string };
  slots: { id: string; trade: string; shift: 'day' | 'night'; qty: number; start: string; end: string; days: { date: string; plannedHours: string }[]; actuals: LabourActual[] }[];
  people: { id: string; firstName: string; lastName: string; trade: string; badgeNo: string | null }[];
}
const EX = '/api/v1/pm';
export const execApi = {
  grid: (jobId: string, from?: string, to?: string) => request<ActualsGrid>(`${EX}/jobs/${jobId}/labour-actuals${qs({ from, to })}`),
  save: (jobId: string, rows: { slotId: string; date: string; seat: number; personId: string | null; nt?: number; ot?: number; dt?: number; diaryNo?: string }[]) => put<ActualsGrid>(`${EX}/jobs/${jobId}/labour-actuals`, { rows }),
  populate: (jobId: string, source: 'gate' | 'import', force = false) => post<{ filled: number; skippedTyped: number; missing: string[]; noKey: number; publicHoliday: string[] }>(`${EX}/jobs/${jobId}/labour-actuals/populate`, { source, force }),
  recon: (jobId: string) => request<{ slots: { id: string; trade: string; shift: string; qty: number }[]; rows: { slotId: string; date: string; estimated: number; actual: number; variance: number; flag: string }[]; doubles: { personId: string; workDate: string }[]; totals: { estimated: number; actual: number } }>(`${EX}/jobs/${jobId}/labour-reconciliation`),
  timesheetUrl: (jobId: string) => `${EX}/jobs/${jobId}/timesheet.csv`,
  gateUploads: () => request<{ id: string; filename: string; rowsTotal: number; rowsCreated: number; rowsDuplicate: number; rowsNoPerson: number; createdAt: string }[]>(`${EX}/execution/gate-uploads`),
  gateUpload: (filename: string, csv: string, dryRun: boolean) => post<{ rows: number; new: number; duplicate: number; noPerson: number; ambiguous: number; errors: string[]; warning: string | null; applied: boolean }>(`${EX}/execution/gate-uploads`, { filename, csv, dryRun }),
  relink: () => post<{ relinked: number }>(`${EX}/execution/gate-events/relink`, {}),
  hoursImport: (csv: string, dryRun: boolean) => post<{ rows: number; matched: number; unknownPeople: string[]; ambiguousPeople: string[]; errors: string[]; applied: boolean }>(`${EX}/execution/hours-imports`, { csv, dryRun }),
  equipment: () => request<{ id: string; code: string; name: string; kind: string; status: string; notes: string }[]>(`${EX}/execution/equipment`),
  addEquipment: (body: { code: string; name: string; kind?: string; status?: string; notes?: string }) => post<unknown>(`${EX}/execution/equipment`, body),
  updateEquipment: (id: string, body: Record<string, unknown>) => patch<unknown>(`${EX}/execution/equipment/${id}`, body),
};

// ============================================================================ invoicing and reports

export type Outgoing = 'new_calc' | 'new_calc_scope_change' | 'deviation_ours' | 'deviation_client' | 'final_sign_off' | 'scope_change' | 'filing';
export const OUTGOING_LABEL: Record<Outgoing, string> = { new_calc: 'New calculation', new_calc_scope_change: 'New calculation (scope change)', deviation_ours: 'Deviation (ours)', deviation_client: 'Deviation (client)', final_sign_off: 'Final sign-off', scope_change: 'Scope change', filing: 'Filing' };
export type Incoming = 'service_entry' | 'deviation' | 'original_card' | 'scope_change_completed';
export const INCOMING_LABEL: Record<Incoming, string> = { service_entry: 'For service entry', deviation: 'Deviation', original_card: 'Original card', scope_change_completed: 'Scope change completed' };
export interface JccLine { item: string; code: string; description: string; orderQty: string; unitCost: string; lineValue: string; deliveredQty: string; deliveredValue: string; source: string; qtyCapped: boolean; valueCapped: boolean }
export interface Jcc { id: string; version: number; status: 'draft' | 'issued' | 'accepted' | 'rejected'; lines: JccLine[]; unclaimable: { code: string; description: string; total: string }[]; claimedTotal: string; strandedValue: string; actualStart: string | null; actualEnd: string | null; signedByName: string | null; signedAt: string | null; decisionNote: string; createdAt: string }
export interface Transmittal { id: string; reference: string; transmittalDate: string; recipient: string; status: 'draft' | 'sent' | 'returned' | 'cancelled'; lines: number | TransmittalLine[]; total?: string; returned?: number; notes: string }
export interface TransmittalLine { id: string; jobId: string; ref: string; workOrder: string; poNumber: string; description: string; unitNumber: string; amount: string; outgoing: Outgoing; incoming: Incoming | null; lineState: string; jobStatusLabel: string }

const IV = '/api/v1/pm';
export const invApi = {
  jccs: (jobId: string) => request<Jcc[]>(`${IV}/jobs/${jobId}/jcc`),
  newJcc: (jobId: string, body: { csv?: string; lines?: Omit<JccLine, 'deliveredQty' | 'deliveredValue' | 'source' | 'qtyCapped' | 'valueCapped'>[] }) => post<Jcc>(`${IV}/jobs/${jobId}/jcc`, body),
  editJcc: (id: string, body: { lines?: { item: string; deliveredQty: string; deliveredValue: string }[]; actualStart?: string | null; actualEnd?: string | null }) => patch<Jcc>(`${IV}/jccs/${id}`, body),
  issueJcc: (id: string) => post<{ status: string }>(`${IV}/jccs/${id}/issue`, {}),
  decideJcc: (id: string, accept: boolean, note?: string) => post<{ status: string }>(`${IV}/jccs/${id}/decide`, { accept, note }),
  ready: (jobId: string, outgoing: Outgoing) => post<{ status: string }>(`${IV}/jobs/${jobId}/ready-for-transmittal`, { outgoing }),
  readyJobs: () => request<{ id: string; ref: string; workOrder: string; operation: string; outgoing: Outgoing | null; amount: string | null; unitNumber: string | null }[]>(`${IV}/transmittals/ready`),
  transmittals: () => request<Transmittal[]>(`${IV}/transmittals`),
  transmittal: (id: string) => request<Transmittal & { lines: TransmittalLine[] }>(`${IV}/transmittals/${id}`),
  createTransmittal: (body: { jobIds: string[]; recipient?: string }) => post<Transmittal>(`${IV}/transmittals`, body),
  removeLine: (id: string, jobId: string) => del<unknown>(`${IV}/transmittals/${id}/lines/${jobId}`),
  finalise: (id: string, recipient?: string) => post<Transmittal>(`${IV}/transmittals/${id}/finalise`, { recipient }),
  returns: (id: string, lines: { jobId: string; incoming: Incoming }[]) => post<Transmittal & { lines: TransmittalLine[] }>(`${IV}/transmittals/${id}/returns`, { lines }),
  remittances: () => request<{ id: string; document: string; clearingDocument: string; poNumber: string; amountInclVat: string; paymentDate: string | null; status: string; importedAt: string }[]>(`${IV}/remittances`),
  importRemittance: (csv: string, dryRun: boolean) => post<{ lines: number; new: number; duplicate: number; matched: number; errors: string[]; applied: boolean; paidJobs?: string[] }>(`${IV}/remittances/import`, { csv, dryRun }),
  earnedValue: (start: string, end: string) => request<{ start: string; end: string; rows: { status: string; label: string; phase: string; startCount: number; startValue: number; endCount: number; endValue: number; countChange: number; valueChange: number }[] }>(`${IV}/reports/earned-value${qs({ start, end })}`),
  adminKpi: (from: string, to: string) => request<{ from: string; to: string; throughput: { actor: string | null; action: string; n: number }[]; open: { status: string; label: string; phase: string; n: number; avg_days: string; oldest: string }[] }>(`${IV}/reports/admin-kpi${qs({ from, to })}`),
  totalScope: () => request<{ id: string; ref: string; workOrder: string; po: string | null; scopeType: string | null; squares: number; cubes: number; tons: number; erectMh: number; dismantleMh: number; blastMh: number; paintMh: number; removeMh: number; replaceMh: number }[]>(`${IV}/reports/total-scope`),
  notifications: () => request<{ unread: number; items: { id: string; kind: string; title: string; body: string; link: string; readAt: string | null; createdAt: string }[] }>(`${IV}/notifications`),
  markRead: (ids?: string[]) => post<unknown>(`${IV}/notifications/read`, { ids }),
  maintenance: (task: 'rebuild-activities' | 'remeasure-scope') => post<Record<string, number>>(`${IV}/work/maintenance/${task}`, {}),
};

/** Does this person hold the permission? Older APIs that send no permissions fall back to the role check. */
export const holds = (me: { permissions?: string[]; user: { role: string } }, key: string, roles: string[] = ['owner', 'admin']) =>
  me.permissions ? me.permissions.includes(key) : roles.includes(me.user.role);
