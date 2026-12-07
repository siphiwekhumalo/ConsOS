export type ModuleId =
  | 'mod_commercial'
  | 'mod_payroll'
  | 'mod_crm'
  | 'mod_finance'
  | 'mod_estimating'
  | 'mod_procurement'
  | 'mod_field'
  | 'mod_fleet'
  | 'mod_hse'
  | 'mod_portal'
  | 'mod_ai';

export type Role = 'owner' | 'admin' | 'project_manager' | 'site_foreman' | 'finance' | 'viewer' | 'client';

export interface Me {
  user: { id: string; email: string; fullName: string; role: Role };
  tenant: { id: string; slug: string; name: string; tier: string };
  modules: ModuleId[];
  /** Permission keys this person holds (older APIs may not send them). */
  permissions?: string[];
}

export interface Project {
  id: string;
  code: string;
  name: string;
  status: string;
  contractForm: string | null;
  contractValue: string | null;
  retentionPct?: string;
  retentionLimitPct?: string;
  startDate?: string | null;
  plannedCompletion?: string | null;
  createdAt: string;
}

export interface DiaryEntry {
  id: string;
  entryDate: string;
  weather: string | null;
  workforceCount: number | null;
  workCompleted: string;
  delays: string;
  safetyNotes: string;
  deviceId: string | null;
  version: number;
  createdAt: string;
}

export interface FileRecord {
  id: string;
  projectId: string | null;
  filename: string;
  contentType: string;
  sizeBytes: number;
  category: string;
  status: string;
  createdAt: string;
}

export interface AuditEvent {
  seq: number;
  occurredAt: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  payload: Record<string, unknown>;
}

export interface ChainVerification {
  intact: boolean;
  eventsChecked: number;
  firstBrokenSeq: number | null;
  headHash: string;
  verifiedAt: string;
}

export interface BoqResult {
  document_title: string | null;
  currency: string;
  sections: {
    name: string;
    items: { item_no: string; description: string; unit: string; quantity: string | null; rate: string | null; amount: string | null }[];
  }[];
  warnings: string[];
}

export interface DiaryReviewResult {
  summary: string;
  risks: { category: string; severity: 'low' | 'medium' | 'high'; finding: string; evidence_dates: string[]; recommendation: string }[];
}

export interface AiJob {
  id: string;
  kind: 'boq_extraction' | 'diary_risk_review';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  projectId: string | null;
  fileId: string | null;
  model: string | null;
  result: BoqResult | DiaryReviewResult | null;
  error: string | null;
  createdAt: string;
}

export type EstimateStage = 'intake' | 'technical_review' | 'client_approval' | 'baseline_locked' | 'rejected';
export type LineFlag = 'missing_internal' | 'missing_client' | 'qty_mismatch' | 'rate_variance' | 'under_recovery';

export interface EstimateSummary {
  clientTotal: string;
  internalTotal: string;
  margin: string;
  marginPct: string | null;
  leakage: string;
  lines: number;
  flaggedLines: number;
  flagCounts: Record<LineFlag, number>;
}

export interface EstimateLine {
  id: string;
  lineNo: string;
  description: string;
  unit: string;
  source: string;
  clientQty: string | null;
  clientRate: string | null;
  clientAmount: string | null;
  internalQty: string | null;
  internalRate: string | null;
  internalAmount: string | null;
  margin: string | null;
  flags: LineFlag[];
}

export interface EstimateHeader {
  id: string;
  ref: string;
  title: string;
  clientName: string;
  clientReference: string | null;
  stage: EstimateStage;
  projectId: string | null;
  clientApprovalRef: string | null;
  rejectionReason: string | null;
  baselineClientTotal: string | null;
  baselineInternalTotal: string | null;
  lockedAt: string | null;
  createdAt: string;
  updatedAt: string;
  summary: EstimateSummary;
}

export interface Estimate extends EstimateHeader {
  lines: EstimateLine[];
}

export interface LineInput {
  lineNo: string;
  description: string;
  unit: string;
  clientQty?: string | null;
  clientRate?: string | null;
  internalQty?: string | null;
  internalRate?: string | null;
}

export interface OrgUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  status: 'active' | 'invited' | 'deactivated';
  inviteExpiresAt: string | null;
  createdAt: string;
  customRoleId?: string | null;
  customRoleName?: string | null;
}

export interface PermissionInfo {
  key: string;
  area: string;
  label: string;
  description: string;
}
export interface BuiltInRole {
  role: Role;
  name: string;
  configurable: boolean;
  customised: boolean;
  permissions: string[];
  defaults: string[];
  users: number;
}
export interface CustomRole {
  id: string;
  key: string;
  name: string;
  description: string;
  permissions: string[];
  users: number;
  updatedAt: string;
}
export interface RolesOverview {
  catalogue: PermissionInfo[];
  builtIn: BuiltInRole[];
  custom: CustomRole[];
  /** null = may grant everything (owner). */
  grantable: string[] | null;
}

export interface InviteLink {
  inviteUrl: string;
  expiresAt: string;
  purpose?: 'invite' | 'reset';
}

export interface InviteInfo {
  purpose: 'invite' | 'reset';
  email: string;
  fullName: string;
  organisation: { name: string; id: string };
  expiresAt: string;
}

// ------------------------------------------------------------------ project controls

export type CostCategory = 'labour' | 'material' | 'plant' | 'subcontract' | 'overhead' | 'other';
export type VariationStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export type ValuationStatus = 'draft' | 'submitted' | 'certified' | 'paid';

export interface CvrSummary {
  contractValue: string;
  approvedVariations: string;
  pendingVariations: string;
  revisedContractValue: string;
  originalBudget: string;
  revisedBudget: string;
  costToDate: string;
  committedCost: string;
  certifiedValue: string;
  retentionHeld: string;
  certifiedNet: string;
  paidToDate: string;
  marginToDate: string;
  marginToDatePct: string | null;
  forecastFinalCost: string;
  forecastMargin: string;
  forecastMarginPct: string | null;
  costCompletePct: string | null;
  valueCompletePct: string | null;
}

export interface CostCodeRow {
  id: string;
  code: string;
  description: string;
  budget: string;
  variationBudget: string;
  revisionBudget: string;
  revisedBudget: string;
  cost: string;
  committed: string;
  costToComplete: string;
  forecastFinalCost: string;
  overrun: string;
  usedPct: string | null;
}

export interface CostEntryView {
  id: string;
  costCodeId: string;
  costCode: string | null;
  entryDate: string;
  category: CostCategory;
  description: string;
  amount: string;
  reference: string | null;
  source: string;
  reversesId: string | null;
  reversed: boolean;
  createdAt: string;
}

export interface VariationView {
  id: string;
  ref: string;
  title: string;
  description: string;
  instructionRef: string | null;
  status: VariationStatus;
  notifiedOn: string;
  timeBarDays: number | null;
  timeBarDaysLeft: number | null;
  valueClaimed: string;
  valueApproved: string | null;
  costEstimate: string;
  costCodeId: string | null;
  timeImpactDays: number;
  decisionNote: string | null;
  decidedAt: string | null;
  /** The RFI, site instruction or issue it was raised from. */
  source: { kind: VariationSourceKind; id: string; ref: string; subject: string } | null;
}
export type VariationSourceKind = 'rfi' | 'si' | 'issue';
/** A link from a source to the variation it became. */
export interface LinkedVariation { id: string; ref: string; status: VariationStatus }
/** An RFI or instruction with a cost or time impact and no variation yet. */
export interface UnclaimedQuery { id: string; kind: 'rfi' | 'si'; ref: string; subject: string; raisedOn: string; respondedOn: string | null; costImpact: boolean; timeImpactDays: number }

export interface ValuationView {
  id: string;
  valuationNo: number;
  periodEnd: string;
  status: ValuationStatus;
  workDoneToDate: string;
  materialsOnSite: string;
  grossToDate: string;
  retentionPct: string;
  retentionToDate: string;
  netToDate: string;
  previouslyCertified: string;
  amountDue: string;
  certificateRef: string | null;
  notes: string;
  certifiedAt: string | null;
  paidOn: string | null;
}

export interface CvrMonth {
  month: string;
  cost: string;
  value: string;
}

export interface ProjectControls {
  project: Pick<Project, 'id' | 'code' | 'name' | 'status' | 'contractValue'> & {
    retentionPct: string;
    retentionLimitPct: string;
    startDate: string | null;
    plannedCompletion: string | null;
  };
  summary: CvrSummary;
  costCodes: CostCodeRow[];
  monthly: CvrMonth[];
  costs: CostEntryView[];
  variations: VariationView[];
  unclaimed: UnclaimedQuery[];
  valuations: ValuationView[];
  budgetRevisions: BudgetRevision[];
  /** Approved variations whose cost estimate still feeds the budget automatically. */
  revisableVariations: { id: string; ref: string; title: string; costEstimate: string; costCodeId: string | null }[];
}

export type ChangeStatus = 'draft' | 'submitted' | 'approved' | 'rejected';

export interface BudgetRevision {
  id: string;
  ref: string;
  revisionNo: number;
  reason: string;
  status: ChangeStatus;
  variationId: string | null;
  variation: LinkedVariation | null;
  lines: { id: string; costCodeId: string; costCode: string; amount: string }[];
  net: string;
  transfer: boolean;
  createdBy: string;
  decisionNote: string | null;
  decidedAt: string | null;
}

export interface ChangeOrderLine {
  id: string;
  poLineId: string | null;
  lineNo: number | null;
  description: string;
  unit: string | null;
  quantity: string;
  unitPrice: string;
  vatRate: string | null;
  costCode: string | null;
}

export interface ChangeOrder {
  id: string;
  ref: string;
  changeNo: number;
  projectId: string;
  subcontractId: string | null;
  poId: string | null;
  description: string;
  amount: string;
  status: ChangeStatus;
  createdBy: string;
  decisionNote: string | null;
  decidedAt: string | null;
  target: { kind: 'subcontract' | 'po'; id: string; label: string; supplier: string };
  variation: LinkedVariation | null;
  lines: ChangeOrderLine[];
}

export interface ChangeOrders {
  changes: ChangeOrder[];
  story: { originalValue: string; approvedChanges: string; pendingChanges: string; revisedValue: string; projectedValue: string } | null;
}

export interface ChangeOrderInput {
  subcontractId?: string;
  poId?: string;
  variationId?: string | null;
  description: string;
  amount?: string;
  lines?: { poLineId?: string | null; description?: string | null; unit?: string | null; quantity: string; unitPrice: string; vatRate?: '0' | '15' | null; costCodeId?: string | null; category?: CostCategory | null }[];
}

export interface Portfolio {
  projects: { project: Pick<Project, 'id' | 'code' | 'name' | 'status'>; summary: CvrSummary; overrunCodes: number }[];
  totals: CvrSummary;
  monthly: CvrMonth[];
}

export interface ProjectUpdate {
  name?: string;
  status?: string;
  contractForm?: string | null;
  contractValue?: string | null;
  retentionPct?: string;
  retentionLimitPct?: string;
  startDate?: string | null;
  plannedCompletion?: string | null;
}

// ------------------------------------------------------------------ general ledger

export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

export interface FinanceSettings {
  setUp: boolean;
  lockedThrough: string | null;
  vatRegistered: boolean;
  vatNumber: string | null;
  fiscalYearStartMonth: number;
}

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  systemKey: string | null;
  isBank: boolean;
  isActive: boolean;
  balance: string;
  hasPostings: boolean;
}

export interface JournalView {
  id: string;
  journalNo: number;
  entryDate: string;
  description: string;
  source: string;
  sourceId: string | null;
  reversesId: string | null;
  reversed: boolean;
  createdAt: string;
  lines: { id: string; accountId: string; accountCode?: string; accountName?: string; projectId: string | null; description: string | null; debit: string; credit: string }[];
}

export interface AccountLedger {
  account: Account;
  openingBalance: string;
  closingBalance: string;
  lines: { id: string; journalId: string; journalNo: number; entryDate: string; description: string; source: string; debit: string; credit: string; balance: string }[];
}

export interface Party {
  id: string;
  name: string;
  vatNumber: string | null;
  registrationNo: string | null;
  email: string | null;
  phone: string | null;
  paymentTermsDays: number;
  isActive: boolean;
  billingAddress?: string | null;
  bbbeeLevel?: number | null;
  bbbeeExpiry?: string | null;
  cidbGrading?: string | null;
  isSubcontractor?: boolean;
}

export type PartyInput = Partial<Omit<Party, 'id'>> & { name: string };

interface InvoiceBase {
  id: string;
  invoiceDate: string;
  dueDate: string;
  subtotal: string;
  vatTotal: string;
  total: string;
  amountPaid: string;
  notes: string;
  journalId: string | null;
  createdAt: string;
  payments?: { amount: string; paymentNo: number; paymentDate: string; reference: string | null }[];
}

export type SupplierInvoiceStatus = 'draft' | 'approved' | 'part_paid' | 'paid' | 'void';
export interface SupplierInvoiceLine {
  id?: string;
  description: string;
  amount: string;
  vatRate: string;
  vatAmount?: string;
  projectId: string | null;
  costCodeId: string | null;
  category: CostCategory | null;
  accountId: string | null;
}
export interface SupplierInvoice extends InvoiceBase {
  supplierId: string;
  supplierName: string;
  invoiceNo: string;
  status: SupplierInvoiceStatus;
  lines?: SupplierInvoiceLine[];
}

export type CustomerInvoiceStatus = 'draft' | 'issued' | 'part_paid' | 'paid' | 'void';
export interface CustomerInvoiceLine {
  id?: string;
  description: string;
  accountId: string;
  amount: string;
  vatRate: string;
  vatAmount?: string;
}
export interface CustomerInvoice extends InvoiceBase {
  customerId: string;
  customerName: string;
  invoiceNo: number | null;
  number: string;
  status: CustomerInvoiceStatus;
  projectId: string | null;
  valuationId: string | null;
  customerRef: string | null;
  lines?: CustomerInvoiceLine[];
  customer?: Party;
}

export interface PaymentView {
  id: string;
  direction: 'in' | 'out';
  number: string;
  partyName: string;
  bankName: string;
  paymentDate: string;
  amount: string;
  reference: string | null;
}

export interface BankWorkspace {
  account: { id: string; code: string; name: string };
  bookBalance: string;
  statementTotal: string;
  lastStatementDate: string | null;
  unmatchedStatement: { id: string; txnDate: string; description: string; reference: string | null; amount: string }[];
  unmatchedLedger: { id: string; entryDate: string; journalNo: number; description: string; amount: string }[];
  recentlyMatched: { id: string; txnDate: string; description: string; amount: string; matchedAt: string }[];
  outstanding: { inLedgerNotOnStatement: string; onStatementNotInLedger: string };
  reconciledBalance: string;
  imported?: number;
  duplicates?: number;
  matched?: number;
}

export interface ReportRow { id: string; code: string; name: string; amount: string }
export interface ReportSection { rows: ReportRow[]; total: string }
export interface TrialBalance { asAt: string; rows: { id: string; code: string; name: string; type: AccountType; debit: string; credit: string }[]; totalDebit: string; totalCredit: string; balanced: boolean }
export interface IncomeStatement { from: string; to: string; revenue: ReportSection; costOfSales: ReportSection; grossProfit: string; grossMarginPct: string | null; operatingExpenses: ReportSection; netProfit: string }
export interface BalanceSheet { asAt: string; assets: ReportSection; liabilities: ReportSection; equity: ReportSection & { accumulatedProfit: string }; liabilitiesAndEquity: string; balanced: boolean }
export type AgeBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export type AgeRow = Record<AgeBucket | 'total', string>;
export interface Ageing { asAt: string; rows: (AgeRow & { partyId: string; partyName: string })[]; totals: AgeRow }
export interface VatReport { from: string; to: string; standardRatedSupplies: string; zeroRatedSupplies: string; outputVat: string; standardRatedPurchases: string; inputVat: string; netVat: string }

// ------------------------------------------------------------------ procurement

export type PoStatus = 'draft' | 'submitted' | 'approved' | 'closed' | 'cancelled';

export interface OrderLineInput {
  description: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  vatRate: string;
  projectId: string | null;
  costCodeId: string | null;
  category: CostCategory | null;
  accountId: string | null;
  /** Set for stock bought into stores: no project, booked to inventory. */
  stockItemId?: string | null;
}

export type StockCategory = 'material' | 'consumable' | 'ppe' | 'spares' | 'tools';
export interface StockItem {
  id: string;
  sku: string;
  name: string;
  unit: string;
  category: StockCategory;
  reorderLevel: string;
  reorderQty: string;
  isActive: boolean;
  onHand: string;
  value: string;
}
export interface StoreRecord {
  id: string;
  code: string;
  name: string;
  kind: 'central' | 'site';
  projectId: string | null;
  projectCode: string | null;
  isActive: boolean;
  value: string;
  itemsInStock: number;
}
export interface StockBalance {
  itemId: string;
  storeId: string;
  quantity: string;
  value: string;
  avgCost: string;
  sku: string;
  name: string;
  unit: string;
  category: StockCategory;
  reorderLevel: string;
  storeCode: string;
}
export interface StockMovement {
  id: string;
  document: string;
  kind: 'receipt' | 'issue' | 'return' | 'transfer_out' | 'transfer_in' | 'adjustment';
  quantity: string;
  unitCost: string | null;
  value: string | null;
  movedOn: string;
  sku: string;
  name: string;
  unit: string;
  storeCode: string;
  projectCode: string | null;
  reference: string | null;
  note: string | null;
}
export interface ReorderRow { itemId: string; sku: string; name: string; unit: string; onHand: string; reorderLevel: string; suggestedOrder: string }
export type StockLines = { itemId: string; quantity: string }[];

// ------------------------------------------------------------------ RFIs, estimating, client portal

export interface FieldQuery {
  id: string;
  ref: string;
  kind: 'rfi' | 'si';
  projectId: string;
  projectCode: string;
  projectName: string;
  subject: string;
  detail: string;
  party: string;
  raisedOn: string;
  requiredBy: string | null;
  status: 'open' | 'answered' | 'closed';
  response: string | null;
  respondedOn: string | null;
  costImpact: boolean;
  timeImpactDays: number;
  overdue: boolean;
  daysOpen: number;
  variation: LinkedVariation | null;
}
export type RateCategory = 'insulation' | 'cladding' | 'scaffolding' | 'access' | 'refractory' | 'preliminaries' | 'other';
export interface RateItemInput { code: string; description: string; unit: string; category: RateCategory; labourHours: string; materialCost: string; wastePct: string; plantCost: string; subcontractCost: string; notes?: string; isActive?: boolean }
export interface BuildUp { labour: string; material: string; plant: string; subcontract: string; direct: string; loadingPct: string; costRate: string; sellRate: string }
export interface RateItem extends RateItemInput { id: string; notes: string; isActive: boolean; buildUp: BuildUp; usedIn: number; updatedAt: string }
export interface EstimatingSettings { labourRate: string; overheadPct: string; profitPct: string; regionLoadings: Record<string, number>; updatedAt: string | null }
export interface TakeoffSummary { id: string; estimateId: string; estimateRef: string; estimateTitle: string; stage: EstimateStage; title: string; drawingRef: string | null; region: string; status: 'measuring' | 'priced'; pricedAt: string | null; lines: number; cost: string; sell: string; margin: string; marginPct: string | null; createdAt: string }
export interface Takeoff extends Omit<TakeoffSummary, 'lines' | 'cost' | 'sell' | 'margin' | 'marginPct'> {
  items: { id: string; rateItemId: string; code: string; description: string; unit: string; location: string; quantity: string; costRate: string; sellRate: string; cost: string; sell: string }[];
  totals: { cost: string; sell: string; margin: string; marginPct: string | null };
}
export interface PortalSummary { contractValue: string; certifiedToDate: string; progressPct: number; milestonesDone: number; milestonesTotal: number; milestonesLate: number; awaitingSignoff: number }
export interface PortalMilestone { id: string; name: string; description: string; dueOn: string; completedOn: string | null; progress: number; state: MilestoneState; signoff: 'accepted' | 'requested' | 'rejected' | 'not_requested'; history: { decision: 'accepted' | 'rejected'; comment: string; signedName: string; signedAt: string }[] }
export interface PortalProject extends PortalSummary {
  project: { id: string; code: string; name: string; status: string; startDate: string | null; plannedCompletion: string | null; contractForm: string | null };
  milestones: PortalMilestone[];
  valuations: { no: number; periodEnd: string; status: string; grossToDate: string; retentionToDate: string; amountDue: string; certificateRef: string | null }[];
  variations: { ref: string; title: string; status: string; valueClaimed: string; valueApproved: string | null; timeImpactDays: number }[];
  safety: { daysSinceLostTimeInjury: number | null; recordable12m: number; nearMisses12m: number };
  siteProgress: { entryDate: string; weather: string | null; workforceCount: number | null; workCompleted: string }[];
}
export interface PortalClient { id: string; fullName: string; email: string; isActive: boolean; projects: { projectId: string; code: string; name: string; grantedAt: string }[] }

// ------------------------------------------------------------------ project management

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'done';
export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export interface ChecklistItem { id: string; text: string; done: boolean }
export interface PmTask {
  id: string;
  taskNo: number;
  ref: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  milestoneId: string | null;
  milestoneName: string | null;
  meetingId: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: Priority;
  assigneeId: string | null;
  assigneeName: string | null;
  startOn: string | null;
  dueOn: string | null;
  estimateHours: string | null;
  costCodeId: string | null;
  costCode: string | null;
  budget: string;
  percentComplete: number;
  labels: string[];
  checklist: ChecklistItem[];
  dependsOn: string[];
  position: number;
  completedAt: string | null;
  createdBy: string;
  createdAt: string;
  overdue: boolean;
  checklistDone: number;
  checklistTotal: number;
  blockedBy: string[];
}
export interface PmTaskDetail extends PmTask {
  comments: { id: string; body: string; createdAt: string; authorName: string }[];
  dependencies: { id: string; ref: string; title: string; status: TaskStatus }[];
  progress: { id: string; asOf: string; percent: number; note: string; createdAt: string; authorName: string }[];
}
export interface EvMeasures {
  bac: string;
  pv: string;
  ev: string;
  ac: string;
  cv: string;
  sv: string;
  cpi: number | null;
  spi: number | null;
  eac: string;
  etc: string;
  vac: string;
  tcpi: number | null;
  percentComplete: number;
  percentPlanned: number;
  rag: 'green' | 'amber' | 'red';
}
export interface EarnedValue extends EvMeasures {
  project: { id: string; code: string; name: string };
  asOf: string;
  plannedStart: string | null;
  plannedFinish: string | null;
  forecastFinish: string | null;
  tasksInScope: number;
  tasksOutOfScope: number;
  incomplete: { id: string; ref: string; title: string; missing: string[] }[];
  byCostCode: (EvMeasures & { costCodeId: string; code: string; description: string; codeBudget: string; tasks: number })[];
  curve: { date: string; pv: number; ev: number | null; ac: number | null }[];
}
export interface PmTaskInput {
  title?: string;
  description?: string;
  milestoneId?: string | null;
  priority?: Priority;
  assigneeId?: string | null;
  startOn?: string | null;
  dueOn?: string | null;
  estimateHours?: string | null;
  costCodeId?: string | null;
  budget?: string;
  labels?: string[];
  checklist?: ChecklistItem[];
  dependsOn?: string[];
}
export type MilestoneState = 'complete' | 'late' | 'at_risk' | 'on_track';
export interface PmMilestone {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  name: string;
  description: string;
  dueOn: string;
  completedOn: string | null;
  tasks: number;
  done: number;
  progress: number;
  state: MilestoneState;
}
export type RiskCategory = 'safety' | 'commercial' | 'programme' | 'technical' | 'client' | 'supply_chain' | 'environmental' | 'other';
export interface PmRisk {
  id: string;
  ref: string;
  projectId: string;
  projectCode: string;
  kind: 'risk' | 'issue';
  title: string;
  description: string;
  category: RiskCategory;
  likelihood: number;
  impact: number;
  score: number;
  band: 'low' | 'medium' | 'high';
  ownerId: string | null;
  ownerName: string | null;
  mitigation: string;
  status: 'open' | 'mitigating' | 'closed';
  reviewOn: string | null;
  reviewDue: boolean;
  closedOn: string | null;
  variation: LinkedVariation | null;
}
export type RiskInput = { kind?: 'risk' | 'issue'; title: string; description?: string; category?: RiskCategory; likelihood: number; impact: number; ownerId?: string | null; mitigation?: string; reviewOn?: string | null };
export type MeetingKind = 'progress' | 'site' | 'client' | 'design' | 'safety' | 'other';
export interface PmMeeting { id: string; projectId: string; projectCode: string; title: string; heldOn: string; kind: MeetingKind; attendees: string; notes: string; actions: number; openActions: number }
export type Rag = 'green' | 'amber' | 'red';
export interface PmDashboard {
  counts: { total: number; open: number; overdue: number; dueThisWeek: number; blocked: number; unassigned: number; doneLast30: number };
  byStatus: { status: TaskStatus; count: number }[];
  byPriority: { priority: Priority; count: number }[];
  overdue: PmTask[];
  upcomingMilestones: { id: string; projectId: string; projectCode: string; name: string; dueOn: string; state: MilestoneState }[];
  health: { project: { id: string; code: string; name: string; status: string }; tasks: number; done: number; progress: number; overdue: number; openRisks: number; nextMilestone: { name: string; dueOn: string; state: MilestoneState } | null; rag: Rag; reasons: string[] }[];
  risks: { open: number; high: number; issues: number; heatMap: number[][] };
  workload: { assigneeId: string | null; name: string; open: number; overdue: number; hours: number }[];
  throughput: { week: string; done: number }[];
}
export interface PmWorkload { weeks: string[]; capacityPerWeek: number; people: { id: string; fullName: string; role: Role; openTasks: number; hours: number[] }[]; unassigned: number }

// ------------------------------------------------------------------ analytics

export interface TrendMonth {
  month: string;
  value: string;
  cost: string;
  margin: string;
  revenue: string;
  costOfSales: string;
  overheads: string;
  grossProfit: string;
  netProfit: string;
  grossMarginPct: string | null;
}
export type CategoryMonth = { month: string } & Record<'labour' | 'material' | 'plant' | 'subcontract' | 'overhead' | 'other', string>;
export interface Trends { from: string; to: string; months: TrendMonth[]; costByCategory: CategoryMonth[] }

export interface CashItem { date: string; amount: string; label: string }
export interface CashWeek { week: number; from: string; to: string; opening: string; receipts: string; suppliers: string; payroll: string; commitments: string; net: string; closing: string }
export interface Cashflow {
  today: string;
  weeks: number;
  opening: string;
  closing: string;
  lowest: { week: number; balance: string; from: string };
  weeksBelowZero: number;
  overdueReceivables: string;
  overduePayables: string;
  beyondHorizon: { receipts: string; payments: string };
  rows: CashWeek[];
  largest: { receipts: CashItem[]; payments: CashItem[] };
  assumptions: string[];
}

export type AlertSeverity = 'critical' | 'warning' | 'info';
export interface ActionAlert { id: string; module: string; severity: AlertSeverity; title: string; detail: string; count: number; amount?: string; link: string }
export interface ActionCentre { asAt: string; counts: Record<AlertSeverity, number>; alerts: ActionAlert[] }

export interface OrderLine extends OrderLineInput {
  id: string;
  lineNo: number;
  amount: string;
  ordered: string;
  received: string;
  invoiced: string;
  toInvoice: string;
  outstanding: string;
  committed: string;
}

export interface PurchaseOrder {
  id: string;
  poNo: number;
  number: string;
  supplierId: string;
  supplierName: string;
  projectId: string | null;
  rfqId: string | null;
  status: PoStatus;
  orderDate: string;
  requiredBy: string | null;
  deliveryAddress: string | null;
  notes: string;
  subtotal: string;
  vatTotal: string;
  total: string;
  createdBy: string;
  approvedAt: string | null;
  closeReason: string | null;
  delivery?: 'none' | 'part_received' | 'received';
  lines?: OrderLine[];
  receipts?: { id: string; number: string; receivedOn: string; deliveryNote: string | null }[];
  invoices?: { id: string; invoiceNo: string; status: string; total: string; invoiceDate: string }[];
  committed?: string;
}

export interface Rfq {
  id: string;
  number: string;
  title: string;
  projectId: string | null;
  closingDate: string;
  status: 'open' | 'awarded' | 'cancelled';
  awardedQuoteId: string | null;
  awardNote: string | null;
  quotes: number | RfqQuote[];
  items?: { id: string; lineNo: number; description: string; unit: string; quantity: string }[];
  purchaseOrderId?: string;
}

export interface RfqQuote {
  id: string;
  supplierId: string;
  supplierName: string;
  bbbeeLevel: number | null;
  quoteRef: string | null;
  validUntil: string | null;
  leadTimeDays: number | null;
  notes: string;
  prices: Record<string, string>;
  total: string;
  complete: boolean;
  lowestOn: number;
  rank: number | null;
}

export interface SubcontractCertificate {
  id: string;
  certNo: number;
  periodEnd: string;
  status: 'draft' | 'certified';
  workDoneToDate: string;
  retentionToDate: string;
  netToDate: string;
  previouslyCertified: string;
  amountDue: string;
  notes: string;
  invoice: { id: string; status: string; invoiceNo: string } | null;
}

export interface Subcontract {
  id: string;
  projectId: string;
  projectCode: string;
  supplierId: string;
  supplierName: string;
  ref: string;
  scope: string;
  costCodeId: string;
  contractValue: string;
  retentionPct: string;
  retentionLimitPct: string;
  status: 'draft' | 'active' | 'completed' | 'terminated';
  startDate: string | null;
  endDate: string | null;
  certifiedToDate: string;
  retentionHeld: string;
  remaining: string;
  percentComplete: string | null;
  certificates?: SubcontractCertificate[];
  supplierInvoiceId?: string | null;
}

export interface BbbeeReport {
  from: string;
  to: string;
  suppliers: { supplierId: string; supplierName: string; level: number | null; expiry: string | null; spend: string; recognitionPct: number; recognised: string }[];
  byLevel: { level: string; spend: string; recognised: string }[];
  totalSpend: string;
  recognisedSpend: string;
  recognisedPct: string | null;
}

// ------------------------------------------------------------------ plant, HSE, quality

export type AssetStatus = 'available' | 'on_site' | 'under_maintenance' | 'broken_down' | 'disposed';
export type DueStatus = 'ok' | 'due_soon' | 'overdue';
export interface ComplianceIssue { kind: 'licence' | 'roadworthy' | 'load_test' | 'calibration'; expiry: string; daysLeft: number; status: 'expired' | 'expiring' }

export interface Asset {
  id: string;
  assetNo: string;
  name: string;
  category: string;
  make: string | null;
  model: string | null;
  serialNo: string | null;
  registration: string | null;
  year: number | null;
  ownership: 'owned' | 'hired_in';
  status: AssetStatus;
  currentProjectId: string | null;
  projectCode?: string | null;
  rateUnit: 'hour' | 'day';
  chargeRate: string;
  meterUnit: 'hours' | 'km' | 'none';
  meterReading: string;
  licenceExpiry: string | null;
  roadworthyExpiry: string | null;
  loadTestExpiry: string | null;
  calibrationExpiry: string | null;
  notes: string;
  compliance: ComplianceIssue[];
  maintenance?: DueStatus;
  utilisation30d: string | null;
  openWorkOrders?: number;
}

export interface WorkOrder {
  id: string;
  number: string;
  assetId: string;
  assetNo?: string;
  assetName?: string;
  planId: string | null;
  kind: 'service' | 'repair' | 'breakdown' | 'inspection';
  description: string;
  status: 'open' | 'in_progress' | 'completed' | 'cancelled';
  reportedOn: string;
  completedOn: string | null;
  workDone: string | null;
  labourCost: string;
  partsCost: string;
  downtimeHours: string;
}

export interface AssetDetail extends Asset {
  project: { code: string; name: string } | null;
  totals: { recovered: string; maintenanceCost: string; downtimeHours: string };
  allocations: { id: string; projectId: string | null; projectCode: string | null; movedOn: string; note: string | null }[];
  readings: { id: string; readOn: string; reading: string }[];
  usage: { id: string; projectCode: string; usedOn: string; quantity: string; rateUnit: string; amount: string; operatorName: string | null }[];
  plans: { id: string; description: string; intervalMeter: string | null; intervalDays: number | null; lastDoneOn: string | null; lastDoneMeter: string | null; isActive: boolean; due: { status: DueStatus; nextDueOn: string | null; nextDueMeter: string | null; daysRemaining: number | null; meterRemaining: string | null } }[];
  workOrders: WorkOrder[];
}

export type AssetInput = Partial<Pick<Asset, 'assetNo' | 'name' | 'category' | 'make' | 'model' | 'serialNo' | 'registration' | 'year' | 'ownership' | 'rateUnit' | 'chargeRate' | 'meterUnit' | 'licenceExpiry' | 'roadworthyExpiry' | 'loadTestExpiry' | 'calibrationExpiry' | 'notes'>>;

export type IncidentType = 'injury' | 'near_miss' | 'property_damage' | 'environmental' | 'dangerous_occurrence' | 'vehicle';
export type IncidentSeverity = 'none' | 'first_aid' | 'medical_treatment' | 'restricted_work' | 'lost_time' | 'fatality';

export interface CorrectiveAction {
  id: string;
  sourceType: 'incident' | 'ncr' | 'inspection';
  sourceId: string;
  projectCode?: string | null;
  action: string;
  ownerName: string;
  dueOn: string;
  status: 'open' | 'done';
  completedOn: string | null;
  completionNote: string | null;
  overdue: boolean;
}

export interface Incident {
  id: string;
  number: string;
  projectId: string | null;
  projectCode?: string | null;
  occurredAt: string;
  type: IncidentType;
  severity: IncidentSeverity;
  title: string;
  description: string;
  location: string | null;
  injuredPerson: string | null;
  daysLost: number;
  status: 'reported' | 'investigating' | 'closed';
  immediateCause: string | null;
  rootCause: string | null;
  dolReportable: boolean;
  dolReportedOn: string | null;
  coidaReportable: boolean;
  coidaReportedOn: string | null;
  actions?: CorrectiveAction[];
}

export interface IncidentInput {
  projectId?: string | null;
  occurredAt?: string;
  type?: IncidentType;
  severity?: IncidentSeverity;
  title?: string;
  description?: string;
  location?: string | null;
  injuredPerson?: string | null;
  daysLost?: number;
  immediateCause?: string | null;
  rootCause?: string | null;
}

export interface InspectionRecord {
  id: string;
  number: string;
  projectId: string | null;
  projectCode?: string | null;
  kind: 'safety' | 'quality' | 'plant_pre_use' | 'environmental';
  title: string;
  inspectedOn: string;
  inspectorName?: string;
  items: { item: string; result: 'pass' | 'fail' | 'na'; note?: string }[];
  failedItems: number;
  passed: boolean;
  notes: string;
}

export interface Ncr {
  id: string;
  number: string;
  projectId: string;
  projectCode?: string;
  inspectionId: string | null;
  title: string;
  description: string;
  category: string;
  severity: 'minor' | 'major' | 'critical';
  responsibleParty: string | null;
  supplierName?: string | null;
  raisedOn: string;
  dueOn: string | null;
  status: 'open' | 'action_proposed' | 'closed';
  rootCause: string | null;
  correctiveAction: string | null;
  reworkCost: string;
  raisedBy: string;
  closedOn: string | null;
  overdue: boolean;
  actions?: CorrectiveAction[];
}

export interface HseKpis {
  from: string;
  to: string;
  hoursPerShift: string;
  manHours: number;
  incidents: number;
  nearMisses: number;
  firstAid: number;
  recordable: number;
  lostTimeInjuries: number;
  fatalities: number;
  daysLost: number;
  ltifr: string | null;
  trifr: string | null;
  daysSinceLastLti: number | null;
  monthly: { month: string; incidents: number; nearMisses: number; recordable: number }[];
  openInvestigations: number;
  unreported: number;
  openActions: number;
  overdueActions: number;
  openNcrs: number;
  overdueNcrs: number;
}

// ------------------------------------------------------------------ HR & payroll

export interface EmployeeView {
  id: string;
  employeeNo: string;
  firstName: string;
  lastName: string;
  occupation: string;
  employmentType: 'permanent' | 'fixed_term' | 'casual';
  payBasis: 'monthly' | 'hourly';
  /** Only for payroll roles. */
  rate?: string;
  medicalAidMembers?: number;
  startDate: string;
  endDate: string | null;
  status: 'active' | 'terminated';
  terminationReason: string | null;
  defaultProjectId: string | null;
  phone: string | null;
  expiredCertifications?: string[];
  expiringCertifications?: string[];
}

export interface EmployeeDetail extends EmployeeView {
  private: { idNumber: string | null; passportNo: string | null; taxNumber: string | null; dateOfBirth: string } | null;
  certifications: { id: string; kind: string; certificateNo: string | null; issuedOn: string; expiresOn: string | null; expired: boolean }[];
  leave: LeaveRequest[];
  leaveBalances: { kind: 'annual' | 'sick' | 'family_responsibility'; cycleStart: string; entitlement: string; taken: string; balance: string }[];
}

export interface EmployeeInput {
  employeeNo?: string;
  firstName?: string;
  lastName?: string;
  occupation?: string;
  employmentType?: EmployeeView['employmentType'];
  payBasis?: EmployeeView['payBasis'];
  rate?: string;
  medicalAidMembers?: number;
  startDate?: string;
  phone?: string | null;
  private?: { idNumber?: string | null; passportNo?: string | null; taxNumber?: string | null; dateOfBirth?: string };
}

export interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeName?: string;
  kind: 'annual' | 'sick' | 'family_responsibility' | 'unpaid';
  startsOn: string;
  endsOn: string;
  days: string;
  status: 'requested' | 'approved' | 'rejected' | 'cancelled';
  note: string | null;
  createdBy: string;
}

/** A PM task that time, plant or stores can be booked to. Its cost code, if any, is fixed. */
export interface BookableTask {
  id: string;
  ref: string;
  title: string;
  status: string;
  costCodeId: string | null;
  costCode: string | null;
}

export type CostCategoryKey = 'labour' | 'material' | 'plant' | 'subcontract' | 'overhead' | 'other';
export interface TaskCostRow {
  id: string;
  ref: string;
  title: string;
  status: string;
  costCode: string | null;
  budget: string;
  percent: number;
  estimateHours: string | null;
  actual: string;
  byCategory: Record<CostCategoryKey, string>;
  earned: string;
  variance: string;
  cpi: number | null;
  spentPercent: number | null;
  hours: string;
  hoursNotCosted: string;
  hoursPercent: number | null;
  flag: 'over_budget' | 'overrunning' | null;
}
export interface TaskCosts {
  project: { id: string; code: string; name: string };
  tasks: TaskCostRow[];
  totals: { budget: string; actual: string; earned: string; variance: string; cpi: number | null; hours: string; hoursNotCosted: string; untasked: string; taskedPercent: number | null };
}
export interface TaskCostDetail {
  summary: TaskCostRow;
  time: { id: string; workDate: string; employee: string; hours: string; status: 'submitted' | 'approved' | 'rejected'; note: string | null }[];
  plant: { id: string; usedOn: string; assetNo: string; asset: string; quantity: string; rateUnit: string; amount: string; operatorName: string | null }[];
  stores: { id: string; movedOn: string; kind: 'issue' | 'return'; sku: string; item: string; unit: string; quantity: string; value: string | null; docNo: number }[];
  other: { id: string; entryDate: string; category: CostCategoryKey; description: string; amount: string; reference: string | null; source: string }[];
}

export interface TimeEntry {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  projectId: string;
  projectCode: string;
  costCode: string | null;
  taskId: string | null;
  taskRef: string | null;
  workDate: string;
  normalHours: string;
  overtimeHours: string;
  sundayHours: string;
  status: 'submitted' | 'approved' | 'rejected';
  note: string | null;
  capturedBy: string;
}

export interface Payslip {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  occupation: string;
  earnings: { code: string; label: string; quantity: string; rate: string; amount: string }[];
  gross: string;
  paye: string;
  uifEmployee: string;
  otherDeductions: string;
  net: string;
  uifEmployer: string;
  sdl: string;
  employerCost: string;
  hoursWorked: string;
}

export interface PayRun {
  id: string;
  period: string;
  payDate: string;
  taxYear: string;
  status: 'draft' | 'finalised';
  grossTotal: string;
  payeTotal: string;
  uifTotal: string;
  sdlTotal: string;
  netTotal: string;
  journalId: string | null;
  finalisedAt: string | null;
  pendingTimesheets?: number;
  payslips?: Payslip[];
}

export interface CertificateSummary { employeeId: string; employeeNo: string; name: string; type: 'IRP5' | 'IT3(a)'; reasonCode: string | null; periodFrom: string; periodTo: string; months: number; gross: string; paye: string; uif: string; sdl: string; eti: string }
export interface YearEnd {
  taxYear: string;
  kind: 'interim' | 'annual';
  startsOn: string;
  endsOn: string;
  etiEligible: boolean;
  rows: { period: string; status: 'finalised' | 'draft' | 'none'; paye: string; uif: string; sdl: string; etiUsed: string; payable: string; paid: string; difference: string }[];
  declared: { paye: string; uif: string; sdl: string; etiUsed: string; payable: string; paid: string };
  certificateTotals: { paye: string; uif: string; sdl: string };
  certificates: CertificateSummary[];
  checks: { ok: boolean; message: string }[];
  balanced: boolean;
}
export interface TaxCertificate extends CertificateSummary {
  taxYear: string;
  certificateNo: string;
  codes: { code: string; description: string; amount: string }[];
  employer: { payeReference: string | null; uifReference: string | null };
  employee: { employeeNo: string; firstName: string; lastName: string; idNumber: string | null; passportNo: string | null; taxNumber: string | null; dateOfBirth: string };
}

export interface PayrollSettings {
  sdlLiable: boolean;
  etiEligible: boolean;
  monthlyHours: string;
  payeReference: string | null;
  uifReference: string | null;
  taxTables: { taxYear: string; startsOn: string; endsOn: string; source: string }[];
}

// ------------------------------------------------------------------ CRM & tenders

export type OppStage = 'lead' | 'qualifying' | 'tendering' | 'submitted' | 'won' | 'lost' | 'no_bid';

export interface Contact {
  id: string;
  fullName: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
  marketingOptOut: boolean;
}

export interface CrmActivity {
  id: string;
  customerId: string | null;
  leadId?: string | null;
  assignedTo?: string | null;
  customerName?: string;
  opportunityId: string | null;
  kind: 'call' | 'meeting' | 'email' | 'site_visit' | 'note';
  occurredOn: string;
  summary: string;
  nextStep: string | null;
  followUpOn: string | null;
  followUpDone: boolean;
  author?: string;
  overdue?: boolean;
}

export interface Opportunity {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  contactId: string | null;
  title: string;
  description: string;
  stage: OppStage;
  source: string;
  estimatedValue: string | null;
  probability: number;
  tenderRef: string | null;
  briefingOn: string | null;
  closingAt: string | null;
  expectedAwardOn: string | null;
  cidbGradeRequired: string | null;
  bbbeeLevelRequired: number | null;
  ownerId: string;
  ownerName?: string;
  estimateId: string | null;
  projectId: string | null;
  awardedValue: string | null;
  closeReason: string | null;
  competitor: string | null;
  closedAt: string | null;
  updatedAt: string;
  forecastCategory: ForecastCategory | null;
  effectiveForecastCategory?: ForecastCategory | 'closed';
  nextStep: string | null;
  campaignId: string | null;
  leadId: string | null;
  createdAt: string;
  estimate?: { id: string; ref: string; stage: string; projectId: string | null } | null;
  project?: { id: string; code: string; name: string } | null;
  activities?: CrmActivity[];
}

export interface CrmAccount extends Party {
  sector: string | null;
  province: string | null;
  website: string | null;
  accountManagerId: string | null;
  notes: string;
  parentId: string | null;
  accountType: CrmAccountType;
  annualRevenue: string | null;
  employees: number | null;
  parent?: { id: string; name: string } | null;
  children?: { id: string; name: string; accountType: CrmAccountType; openValue: string }[];
  groupOpenValue?: string;
  contacts: number | Contact[];
  openOpportunities?: number;
  openValue?: string;
  lastActivity?: string | null;
  accountManagerName?: string | null;
  opportunities?: Opportunity[];
  activities?: CrmActivity[];
  winRate?: { won: number; lost: number; byCount: string | null };
}

export interface CrmDashboard {
  pipeline: { stages: { stage: OppStage; count: number; value: string; weighted: string }[]; openCount: number; openValue: string; weightedValue: string };
  winRate: { won: number; lost: number; noBid: number; wonValue: string; byCount: string | null; byValue: string | null };
  deadlines: { kind: 'briefing' | 'closing'; at: string; hoursLeft: number; missed: boolean; opportunity: { id: string; number: string; title: string; customerName: string; stage: OppStage } }[];
  followUps: (CrmActivity & { customerName: string })[];
}

export type OppInput = Partial<Pick<Opportunity, 'customerId' | 'contactId' | 'title' | 'description' | 'source' | 'estimatedValue' | 'probability' | 'tenderRef' | 'briefingOn' | 'closingAt' | 'expectedAwardOn' | 'cidbGradeRequired' | 'bbbeeLevelRequired' | 'forecastCategory' | 'nextStep' | 'campaignId'>> & { stage?: 'lead' | 'qualifying' };

// ------------------------------------------------------------------ CRM sales (leads, campaigns, forecast)

export type ForecastCategory = 'pipeline' | 'best_case' | 'commit' | 'omitted';
export type CrmAccountType = 'prospect' | 'customer' | 'partner' | 'competitor';
export type LeadStatus = 'new' | 'working' | 'nurturing' | 'unqualified' | 'converted';

export interface Lead {
  id: string;
  number: string;
  fullName: string;
  company: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  sector: string | null;
  province: string | null;
  source: string;
  status: LeadStatus;
  rating: 'hot' | 'warm' | 'cold' | null;
  estimatedValue: string | null;
  description: string;
  ownerId: string;
  ownerName: string;
  campaignId: string | null;
  campaignName?: string | null;
  unqualifiedReason: string | null;
  marketingOptOut: boolean;
  convertedAt: string | null;
  convertedCustomerId: string | null;
  convertedContactId: string | null;
  convertedOpportunityId: string | null;
  lastActivity?: string | null;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  createdAt: string;
  updatedAt: string;
}
export interface Duplicate {
  kind: 'account' | 'contact' | 'lead';
  id: string;
  name: string;
  company?: string | null;
  email?: string | null;
  match: number;
  why: string;
}
export interface LeadDetail extends Omit<Lead, 'score' | 'grade'> {
  score: { score: number; grade: 'A' | 'B' | 'C' | 'D'; reasons: { points: number; why: string }[] };
  campaign: { id: string; name: string } | null;
  activities: CrmActivity[];
  campaigns: { id: string; campaignId: string; campaignName: string; status: string; respondedOn: string | null }[];
  duplicates: Duplicate[];
}
export type LeadInput = Partial<Pick<Lead, 'fullName' | 'company' | 'jobTitle' | 'email' | 'phone' | 'website' | 'sector' | 'province' | 'source' | 'rating' | 'estimatedValue' | 'description' | 'ownerId' | 'campaignId' | 'marketingOptOut'>>;

export interface CampaignResults {
  members: number;
  responded: number;
  responseRate: string | null;
  leads: number;
  convertedLeads: number;
  opportunities: number;
  pipelineValue: string;
  won: number;
  wonValue: string;
  cost: string;
  roi: string | null;
  costPerLead: string | null;
}
export interface Campaign {
  id: string;
  name: string;
  kind: string;
  status: 'planned' | 'active' | 'completed' | 'aborted';
  startsOn: string | null;
  endsOn: string | null;
  budgetedCost: string | null;
  actualCost: string | null;
  expectedRevenue: string | null;
  description: string;
  ownerId: string;
  ownerName: string;
  results: CampaignResults;
}
export interface CampaignDetail extends Campaign {
  members: { id: string; leadId: string | null; contactId: string | null; status: 'planned' | 'sent' | 'responded' | 'attended'; respondedOn: string | null; name: string; company: string; kind: 'lead' | 'contact' }[];
  opportunities: { id: string; number: string; title: string; stage: OppStage; estimatedValue: string | null; awardedValue: string | null }[];
}
export type CampaignInput = Partial<Pick<Campaign, 'name' | 'kind' | 'status' | 'startsOn' | 'endsOn' | 'budgetedCost' | 'actualCost' | 'expectedRevenue' | 'description' | 'ownerId'>>;

export interface ContactRole {
  id: string;
  contactId: string;
  role: 'decision_maker' | 'economic_buyer' | 'technical_evaluator' | 'influencer' | 'procurement' | 'site_contact' | 'other';
  isPrimary: boolean;
  fullName: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
}
export interface OppInsights {
  forecastCategory: ForecastCategory | 'closed';
  nextStep: string | null;
  campaign: { id: string; name: string } | null;
  contactRoles: ContactRole[];
  accountContacts: { id: string; fullName: string; jobTitle: string | null }[];
  history: { id: number; fromStage: OppStage | null; toStage: OppStage; amount: string | null; probability: number | null; changedAt: string; by: string | null; daysInStage: number }[];
  ageDays: number;
}
export interface CrmTask extends CrmActivity {
  leadLabel: string | null;
  assignee: string | null;
}
export interface ForecastCell {
  period?: string;
  closed: string;
  commit: string;
  bestCase: string;
  pipeline: string;
  quota: string;
  attainment: string | null;
  gap: string;
  count?: number;
}
export interface Forecast {
  periods: string[];
  team: { months: ForecastCell[]; total: ForecastCell };
  owners: { ownerId: string; ownerName: string; months: ForecastCell[]; total: ForecastCell }[];
  undated: { id: string; number: string; title: string; ownerName: string }[];
}
export interface WinLossRow {
  key: string;
  won: number;
  lost: number;
  noBid: number;
  wonValue: string;
  lostValue: string;
  winRate: string | null;
  avgDaysToWin: number | null;
}
export interface CrmReports {
  since: string;
  funnel: { stage: OppStage; reached: number; toNext: string | null }[];
  velocity: { openCount: number; winRate: string | null; avgWonValue: string | null; avgCycleDays: number | null; perDay: string | null; perMonth: string | null };
  winLoss: { source: WinLossRow[]; sector: WinLossRow[]; competitor: WinLossRow[]; owner: WinLossRow[] };
  lossReasons: { reason: string; count: number }[];
  leadSources: { source: string; total: number; converted: number; unqualified: number; conversionRate: string | null }[];
  openByStage: { stage: OppStage; count: number }[];
}
export interface AssignmentRule {
  id: string;
  name: string;
  priority: number;
  sectors: string[];
  provinces: string[];
  sources: string[];
  assignees: string[];
  isActive: boolean;
}
export interface ViewFilters {
  search?: string;
  status?: string[];
  stage?: string[];
  owner?: string;
  sector?: string[];
  province?: string[];
  source?: string[];
  rating?: string[];
  accountType?: string[];
  forecastCategory?: string[];
  minValue?: string;
  maxValue?: string;
  closingWithinDays?: number;
  idleDays?: number;
}
export interface SavedView {
  id: string;
  object: 'leads' | 'opportunities' | 'accounts';
  name: string;
  filters: ViewFilters;
  isShared: boolean;
  ownerName: string;
  mine: boolean;
}

export interface FormulaResult {
  ok: boolean;
  variables?: string[];
  result?: string | boolean;
  error?: string;
  position?: number;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Line-by-line problems some endpoints return (file imports, settings). */
    public readonly errors?: string[],
  ) {
    super(message);
  }
}

const TOKEN_KEY = 'constructos.token';
/** Fired when the server rejects the session (expired, deactivated, signed out elsewhere). */
export const SESSION_EXPIRED = 'constructos:session-expired';

/** Seconds until the stored token expires (from its `exp` claim); null without a readable token. */
export function tokenSecondsLeft(token: string | null): number | null {
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return payload.exp ? payload.exp - Math.floor(Date.now() / 1000) : null;
  } catch {
    return null;
  }
}

export const session = {
  get token(): string | null {
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set(token: string) {
    try {
      sessionStorage.setItem(TOKEN_KEY, token);
    } catch {
      /* storage unavailable */
    }
  },
  clear() {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage unavailable */
    }
  },
};

/** Calls any of the three services; paths start with /api, /sync or /ai. */
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  const token = session.token;
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(path, { ...init, headers });
  // An expired or revoked token: end the session once, everywhere, instead of
  // leaving the page on screen with every call failing.
  if (res.status === 401 && token && !path.startsWith('/api/v1/auth/login') && !path.startsWith('/api/v1/auth/invite')) {
    session.clear();
    window.dispatchEvent(new Event(SESSION_EXPIRED));
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string | string[]; detail?: unknown; errors?: unknown };
    const detail = typeof body.detail === 'string' ? body.detail : Array.isArray(body.detail) ? 'Invalid request' : undefined;
    const message = Array.isArray(body.message) ? body.message.join(', ') : body.message ?? detail ?? res.statusText;
    const errors = Array.isArray(body.errors) ? body.errors.filter((e): e is string => typeof e === 'string') : undefined;
    throw new ApiError(res.status, message, errors);
  }
  return (await res.json()) as T;
}

export const post = <T>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });
export const patch = <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
/** Query string from the defined, non-empty values only. */
export const qs = (q: Record<string, string | undefined>) => {
  const p = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => Boolean(e[1])));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const api = {
  login: (tenant: string, email: string, password: string) =>
    post<{ accessToken: string }>('/api/v1/auth/login', { tenant, email, password }),
  me: () => request<Me>('/api/v1/me'),
  refresh: () => post<{ accessToken: string; expiresIn: number }>('/api/v1/auth/refresh', {}),

  users: () => request<OrgUser[]>('/api/v1/users'),
  inviteUser: (body: { email: string; fullName: string; role: Role }) =>
    post<InviteLink & { user: Pick<OrgUser, 'id' | 'email' | 'fullName' | 'role'> }>('/api/v1/users/invite', body),
  userLink: (id: string) => post<InviteLink>(`/api/v1/users/${id}/link`, {}),
  updateUser: (id: string, body: { role?: Role; isActive?: boolean; customRoleId?: string | null }) =>
    request<Pick<OrgUser, 'id' | 'role' | 'isActive'>>(`/api/v1/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  roles: () => request<RolesOverview>('/api/v1/roles'),
  assignableRoles: () => request<Pick<CustomRole, 'id' | 'name' | 'description'>[]>('/api/v1/roles/assignable'),
  createRole: (body: { name: string; description: string; permissions: string[] }) => post<CustomRole>('/api/v1/roles', body),
  updateRole: (id: string, body: { name?: string; description?: string; permissions?: string[] }) => patch<CustomRole>(`/api/v1/roles/${id}`, body),
  deleteRole: (id: string) => request<{ ok: true }>(`/api/v1/roles/${id}`, { method: 'DELETE' }),
  setBuiltInRole: (role: Role, permissions: string[]) =>
    request<{ role: Role; permissions: string[] }>(`/api/v1/roles/built-in/${role}`, { method: 'PUT', body: JSON.stringify({ permissions }) }),
  resetBuiltInRole: (role: Role) => request<{ role: Role; permissions: string[] }>(`/api/v1/roles/built-in/${role}`, { method: 'DELETE' }),
  inviteInfo: (token: string) => request<InviteInfo>(`/api/v1/auth/invite/${encodeURIComponent(token)}`),
  acceptInvite: (token: string, password: string) =>
    post<{ accessToken: string; organisation: { id: string; name: string } }>('/api/v1/auth/invite/accept', { token, password }),

  projects: () => request<Project[]>('/api/v1/projects'),
  createProject: (body: { code: string; name: string; contractForm?: string; contractValue?: string }) =>
    post<Project>('/api/v1/projects', body),

  diary: (projectId: string) => request<DiaryEntry[]>(`/api/v1/projects/${projectId}/diary`),
  createDiary: (projectId: string, body: Partial<DiaryEntry> & { id: string; entryDate: string }) =>
    post<DiaryEntry>(`/api/v1/projects/${projectId}/diary`, body),

  files: (projectId?: string) => request<FileRecord[]>(`/api/v1/files${projectId ? `?projectId=${projectId}` : ''}`),
  async uploadFile(file: File, category: string, projectId?: string): Promise<FileRecord> {
    const contentType = file.type || 'application/octet-stream';
    const slot = await post<{ fileId: string; uploadUrl: string; headers: Record<string, string> }>(
      '/api/v1/files/uploads',
      { filename: file.name, contentType, sizeBytes: file.size, category, projectId },
    );
    // Straight to S3 with the presigned URL; the bytes never pass through the API.
    const put = await fetch(slot.uploadUrl, { method: 'PUT', headers: slot.headers, body: file });
    if (!put.ok) throw new ApiError(put.status, 'Upload to storage failed');
    return post<FileRecord>(`/api/v1/files/${slot.fileId}/complete`, {});
  },
  downloadUrl: (fileId: string) => request<{ url: string }>(`/api/v1/files/${fileId}/download`),

  auditEvents: (beforeSeq?: number) =>
    request<AuditEvent[]>(`/api/v1/audit/events?limit=50${beforeSeq ? `&beforeSeq=${beforeSeq}` : ''}`),
  verifyAudit: () => request<ChainVerification>('/api/v1/audit/verify'),

  evaluateFormula: (formula: string, variables: Record<string, string | boolean>) =>
    post<FormulaResult>('/api/v1/formulas/evaluate', { formula, variables }),

  estimates: () => request<EstimateHeader[]>('/api/v1/estimates'),
  estimate: (id: string) => request<Estimate>(`/api/v1/estimates/${id}`),
  createEstimate: (body: { ref: string; title: string; clientName: string; clientReference?: string }) =>
    post<Estimate>('/api/v1/estimates', body),
  addLine: (id: string, body: LineInput) => post<Estimate>(`/api/v1/estimates/${id}/lines`, body),
  updateLine: (id: string, lineId: string, body: Partial<LineInput>) =>
    request<Estimate>(`/api/v1/estimates/${id}/lines/${lineId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteLine: (id: string, lineId: string) => request<Estimate>(`/api/v1/estimates/${id}/lines/${lineId}`, { method: 'DELETE' }),
  importAiLines: (id: string, jobId: string) => post<Estimate>(`/api/v1/estimates/${id}/import-ai`, { jobId }),
  transitionEstimate: (
    id: string,
    body: { to: EstimateStage; note?: string; clientApprovalRef?: string; acknowledgeVariance?: boolean },
  ) => post<Estimate>(`/api/v1/estimates/${id}/transition`, body),
  entityHistory: (entityType: string, entityId: string) =>
    request<AuditEvent[]>(`/api/v1/audit/events?entityType=${entityType}&entityId=${entityId}&limit=50`),

  updateProject: (id: string, body: ProjectUpdate) =>
    request<Project>(`/api/v1/projects/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  controls: (projectId: string) => request<ProjectControls>(`/api/v1/projects/${projectId}/controls`),
  portfolio: () => request<Portfolio>('/api/v1/controls/portfolio'),
  addCostCode: (projectId: string, body: { code: string; description: string; budget: string }) =>
    post<ProjectControls>(`/api/v1/projects/${projectId}/cost-codes`, body),
  updateCostCode: (projectId: string, id: string, body: { code?: string; description?: string; budget?: string }) =>
    request<ProjectControls>(`/api/v1/projects/${projectId}/cost-codes/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCostCode: (projectId: string, id: string) =>
    request<ProjectControls>(`/api/v1/projects/${projectId}/cost-codes/${id}`, { method: 'DELETE' }),
  budgetFromBaseline: (projectId: string) => post<ProjectControls>(`/api/v1/projects/${projectId}/cost-codes/from-baseline`, {}),
  addCost: (
    projectId: string,
    body: { costCodeId: string; entryDate: string; category: CostCategory; description: string; amount: string; reference?: string },
  ) => post<ProjectControls>(`/api/v1/projects/${projectId}/costs`, body),
  reverseCost: (projectId: string, id: string, reason: string) =>
    post<ProjectControls>(`/api/v1/projects/${projectId}/costs/${id}/reverse`, { reason }),
  variationFromSource: (projectId: string, body: { kind: VariationSourceKind; sourceId: string; ref?: string; valueClaimed?: string; costEstimate?: string; costCodeId?: string | null; timeBarDays?: number | null }) =>
    post<ProjectControls & { created: { id: string; ref: string } }>(`/api/v1/projects/${projectId}/variations/from-source`, body),
  addVariation: (
    projectId: string,
    body: {
      ref: string;
      title: string;
      description?: string;
      instructionRef?: string;
      notifiedOn: string;
      timeBarDays?: number | null;
      valueClaimed?: string;
      costEstimate?: string;
      costCodeId?: string | null;
      timeImpactDays?: number;
    },
  ) => post<ProjectControls>(`/api/v1/projects/${projectId}/variations`, body),
  addBudgetRevision: (projectId: string, body: { reason: string; variationId?: string | null; lines: { costCodeId: string; amount: string }[] }) =>
    post<ProjectControls & { created: { id: string; ref: string } }>(`/api/v1/projects/${projectId}/budget-revisions`, body),
  deleteBudgetRevision: (projectId: string, id: string) => request<ProjectControls>(`/api/v1/projects/${projectId}/budget-revisions/${id}`, { method: 'DELETE' }),
  transitionBudgetRevision: (projectId: string, id: string, body: { to: ChangeStatus; note?: string }) =>
    post<ProjectControls>(`/api/v1/projects/${projectId}/budget-revisions/${id}/transition`, body),
  transitionVariation: (projectId: string, id: string, body: { to: VariationStatus; valueApproved?: string; note?: string }) =>
    post<ProjectControls>(`/api/v1/projects/${projectId}/variations/${id}/transition`, body),
  addValuation: (projectId: string, body: { periodEnd: string; workDoneToDate: string; materialsOnSite?: string; notes?: string }) =>
    post<ProjectControls>(`/api/v1/projects/${projectId}/valuations`, body),
  updateValuation: (projectId: string, id: string, body: { periodEnd?: string; workDoneToDate?: string; materialsOnSite?: string; notes?: string }) =>
    request<ProjectControls>(`/api/v1/projects/${projectId}/valuations/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  transitionValuation: (
    projectId: string,
    id: string,
    body: { to: ValuationStatus; certifiedWorkDone?: string; certificateRef?: string; paidOn?: string },
  ) => post<ProjectControls>(`/api/v1/projects/${projectId}/valuations/${id}/transition`, body),

  finance: {
    settings: () => request<FinanceSettings>('/api/v1/finance/settings'),
    setup: () => post<FinanceSettings>('/api/v1/finance/setup', {}),
    updateSettings: (body: Partial<Omit<FinanceSettings, 'setUp'>>) => patch<FinanceSettings>('/api/v1/finance/settings', body),

    accounts: () => request<Account[]>('/api/v1/finance/accounts'),
    addAccount: (body: { code: string; name: string; type: AccountType; isBank?: boolean }) => post<Account>('/api/v1/finance/accounts', body),
    updateAccount: (id: string, body: { code?: string; name?: string; isActive?: boolean }) => patch<Account>(`/api/v1/finance/accounts/${id}`, body),
    accountLedger: (id: string, from?: string, to?: string) => request<AccountLedger>(`/api/v1/finance/accounts/${id}/ledger${qs({ from, to })}`),

    journals: (q: { from?: string; to?: string; source?: string } = {}) => request<JournalView[]>(`/api/v1/finance/journals${qs(q)}`),
    addJournal: (body: { entryDate: string; description: string; lines: { accountId: string; debit?: string; credit?: string; description?: string; projectId?: string | null }[] }) =>
      post<JournalView>('/api/v1/finance/journals', body),
    reverseJournal: (id: string, reason: string, entryDate?: string) => post<JournalView>(`/api/v1/finance/journals/${id}/reverse`, { reason, entryDate }),

    suppliers: () => request<Party[]>('/api/v1/finance/suppliers'),
    addSupplier: (body: PartyInput) => post<Party>('/api/v1/finance/suppliers', body),
    updateSupplier: (id: string, body: Partial<PartyInput>) => patch<Party>(`/api/v1/finance/suppliers/${id}`, body),
    customers: () => request<Party[]>('/api/v1/finance/customers'),
    addCustomer: (body: PartyInput) => post<Party>('/api/v1/finance/customers', body),
    updateCustomer: (id: string, body: Partial<PartyInput>) => patch<Party>(`/api/v1/finance/customers/${id}`, body),

    supplierInvoices: (status?: string) => request<SupplierInvoice[]>(`/api/v1/finance/supplier-invoices${qs({ status })}`),
    supplierInvoice: (id: string) => request<SupplierInvoice>(`/api/v1/finance/supplier-invoices/${id}`),
    addSupplierInvoice: (body: { supplierId: string; invoiceNo: string; invoiceDate: string; dueDate?: string; notes?: string; lines: SupplierInvoiceLine[] }) =>
      post<SupplierInvoice>('/api/v1/finance/supplier-invoices', body),
    updateSupplierInvoice: (id: string, body: Partial<{ supplierId: string; invoiceNo: string; invoiceDate: string; dueDate: string; notes: string; lines: SupplierInvoiceLine[] }>) =>
      patch<SupplierInvoice>(`/api/v1/finance/supplier-invoices/${id}`, body),
    deleteSupplierInvoice: (id: string) => request<{ deleted: true }>(`/api/v1/finance/supplier-invoices/${id}`, { method: 'DELETE' }),
    approveSupplierInvoice: (id: string, matchOverrideReason?: string) =>
      post<SupplierInvoice>(`/api/v1/finance/supplier-invoices/${id}/approve`, matchOverrideReason ? { matchOverrideReason } : {}),
    voidSupplierInvoice: (id: string, reason: string) => post<SupplierInvoice>(`/api/v1/finance/supplier-invoices/${id}/void`, { reason }),

    customerInvoices: (status?: string) => request<CustomerInvoice[]>(`/api/v1/finance/customer-invoices${qs({ status })}`),
    customerInvoice: (id: string) => request<CustomerInvoice>(`/api/v1/finance/customer-invoices/${id}`),
    addCustomerInvoice: (body: { customerId: string; invoiceDate: string; dueDate?: string; projectId?: string | null; customerRef?: string | null; notes?: string; lines: CustomerInvoiceLine[] }) =>
      post<CustomerInvoice>('/api/v1/finance/customer-invoices', body),
    invoiceValuation: (body: { valuationId: string; customerId: string; invoiceDate?: string }) =>
      post<CustomerInvoice>('/api/v1/finance/customer-invoices/from-valuation', body),
    updateCustomerInvoice: (id: string, body: Partial<{ customerId: string; invoiceDate: string; dueDate: string; customerRef: string | null; notes: string; lines: CustomerInvoiceLine[] }>) =>
      patch<CustomerInvoice>(`/api/v1/finance/customer-invoices/${id}`, body),
    deleteCustomerInvoice: (id: string) => request<{ deleted: true }>(`/api/v1/finance/customer-invoices/${id}`, { method: 'DELETE' }),
    issueCustomerInvoice: (id: string) => post<CustomerInvoice>(`/api/v1/finance/customer-invoices/${id}/issue`, {}),
    voidCustomerInvoice: (id: string, reason: string) => post<CustomerInvoice>(`/api/v1/finance/customer-invoices/${id}/void`, { reason }),

    payments: (direction?: 'in' | 'out') => request<PaymentView[]>(`/api/v1/finance/payments${qs({ direction })}`),
    addPayment: (body: { direction: 'in' | 'out'; partyId: string; bankAccountId: string; paymentDate: string; reference?: string; allocations: { invoiceId: string; amount: string }[] }) =>
      post<PaymentView>('/api/v1/finance/payments', body),

    bank: (accountId: string) => request<BankWorkspace>(`/api/v1/finance/bank/${accountId}`),
    importStatement: (accountId: string, lines: { txnDate: string; description: string; reference?: string; amount: string }[]) =>
      post<BankWorkspace>(`/api/v1/finance/bank/${accountId}/import`, { lines }),
    autoMatch: (accountId: string) => post<BankWorkspace>(`/api/v1/finance/bank/${accountId}/auto-match`, {}),
    match: (lineId: string, journalLineId: string) => post<BankWorkspace>(`/api/v1/finance/bank/lines/${lineId}/match`, { journalLineId }),
    unmatch: (lineId: string) => post<BankWorkspace>(`/api/v1/finance/bank/lines/${lineId}/unmatch`, {}),
    postStatementLine: (lineId: string, accountId: string, description?: string) => post<BankWorkspace>(`/api/v1/finance/bank/lines/${lineId}/post`, { accountId, description }),

    trialBalance: (asAt?: string) => request<TrialBalance>(`/api/v1/finance/reports/trial-balance${qs({ asAt })}`),
    incomeStatement: (from?: string, to?: string) => request<IncomeStatement>(`/api/v1/finance/reports/income-statement${qs({ from, to })}`),
    balanceSheet: (asAt?: string) => request<BalanceSheet>(`/api/v1/finance/reports/balance-sheet${qs({ asAt })}`),
    agedReceivables: (asAt?: string) => request<Ageing>(`/api/v1/finance/reports/aged-receivables${qs({ asAt })}`),
    agedPayables: (asAt?: string) => request<Ageing>(`/api/v1/finance/reports/aged-payables${qs({ asAt })}`),
    vat: (from?: string, to?: string) => request<VatReport>(`/api/v1/finance/reports/vat${qs({ from, to })}`),
  },

  procurement: {
    settings: () => request<{ pmApprovalLimit: string; priceTolerancePct: string }>('/api/v1/procurement/settings'),
    updateSettings: (body: { pmApprovalLimit?: string; priceTolerancePct?: string }) => patch<{ pmApprovalLimit: string; priceTolerancePct: string }>('/api/v1/procurement/settings', body),
    suppliers: () => request<Party[]>('/api/v1/procurement/suppliers'),
    addSupplier: (body: PartyInput) => post<Party>('/api/v1/procurement/suppliers', body),
    updateSupplier: (id: string, body: Partial<PartyInput>) => patch<Party>(`/api/v1/procurement/suppliers/${id}`, body),
    costCodes: (projectId: string) => request<{ id: string; code: string; description: string }[]>(`/api/v1/procurement/projects/${projectId}/cost-codes`),
    accounts: () => request<{ id: string; code: string; name: string; type: AccountType; systemKey: string | null }[]>('/api/v1/procurement/accounts'),

    orders: (q: { status?: string; projectId?: string } = {}) => request<PurchaseOrder[]>(`/api/v1/procurement/purchase-orders${qs(q)}`),
    order: (id: string) => request<PurchaseOrder>(`/api/v1/procurement/purchase-orders/${id}`),
    addOrder: (body: { supplierId: string; projectId?: string | null; orderDate: string; requiredBy?: string | null; deliveryAddress?: string | null; notes?: string; lines: OrderLineInput[] }) =>
      post<PurchaseOrder>('/api/v1/procurement/purchase-orders', body),
    updateOrder: (id: string, body: Partial<{ supplierId: string; projectId: string | null; orderDate: string; requiredBy: string | null; deliveryAddress: string | null; notes: string; lines: OrderLineInput[] }>) =>
      patch<PurchaseOrder>(`/api/v1/procurement/purchase-orders/${id}`, body),
    deleteOrder: (id: string) => request<{ deleted: true }>(`/api/v1/procurement/purchase-orders/${id}`, { method: 'DELETE' }),
    transitionOrder: (id: string, to: PoStatus, reason?: string) => post<PurchaseOrder>(`/api/v1/procurement/purchase-orders/${id}/transition`, { to, reason }),
    receive: (id: string, body: { receivedOn: string; deliveryNote?: string; notes?: string; storeId?: string; lines: { poLineId: string; quantity: string }[] }) =>
      post<PurchaseOrder>(`/api/v1/procurement/purchase-orders/${id}/receive`, body),
    invoiceOrder: (id: string, body: { invoiceNo: string; invoiceDate: string; lines: { poLineId: string; quantity: string; unitPrice?: string }[] }) =>
      post<PurchaseOrder & { invoiceId: string }>(`/api/v1/procurement/purchase-orders/${id}/invoice`, body),

    rfqs: () => request<Rfq[]>('/api/v1/procurement/rfqs'),
    rfq: (id: string) => request<Rfq & { quotes: RfqQuote[] }>(`/api/v1/procurement/rfqs/${id}`),
    addRfq: (body: { title: string; projectId?: string | null; closingDate: string; items: { description: string; unit: string; quantity: string }[] }) =>
      post<Rfq & { quotes: RfqQuote[] }>('/api/v1/procurement/rfqs', body),
    addQuote: (id: string, body: { supplierId: string; quoteRef?: string; validUntil?: string; leadTimeDays?: number; notes?: string; prices: Record<string, string> }) =>
      post<Rfq & { quotes: RfqQuote[] }>(`/api/v1/procurement/rfqs/${id}/quotes`, body),
    removeQuote: (id: string, quoteId: string) => request<Rfq & { quotes: RfqQuote[] }>(`/api/v1/procurement/rfqs/${id}/quotes/${quoteId}`, { method: 'DELETE' }),
    award: (id: string, body: { quoteId: string; note?: string; costCodeId?: string | null; category?: CostCategory; accountId?: string | null }) =>
      post<Rfq & { quotes: RfqQuote[] }>(`/api/v1/procurement/rfqs/${id}/award`, body),
    cancelRfq: (id: string, reason: string) => post<Rfq & { quotes: RfqQuote[] }>(`/api/v1/procurement/rfqs/${id}/cancel`, { reason }),

    subcontracts: () => request<Subcontract[]>('/api/v1/procurement/subcontracts'),
    subcontract: (id: string) => request<Subcontract>(`/api/v1/procurement/subcontracts/${id}`),
    addSubcontract: (body: { projectId: string; supplierId: string; ref: string; scope: string; costCodeId: string; contractValue: string; retentionPct?: string; retentionLimitPct?: string; startDate?: string | null; endDate?: string | null }) =>
      post<Subcontract>('/api/v1/procurement/subcontracts', body),
    transitionSubcontract: (id: string, to: 'active' | 'completed' | 'terminated') => post<Subcontract>(`/api/v1/procurement/subcontracts/${id}/transition`, { to }),
    addCertificate: (id: string, body: { periodEnd: string; workDoneToDate: string; notes?: string }) => post<Subcontract>(`/api/v1/procurement/subcontracts/${id}/certificates`, body),
    updateCertificate: (id: string, certId: string, body: { periodEnd?: string; workDoneToDate?: string; notes?: string }) =>
      patch<Subcontract>(`/api/v1/procurement/subcontracts/${id}/certificates/${certId}`, body),
    deleteCertificate: (id: string, certId: string) => request<Subcontract>(`/api/v1/procurement/subcontracts/${id}/certificates/${certId}`, { method: 'DELETE' }),
    certify: (id: string, certId: string, body: { invoiceNo?: string; invoiceDate?: string }) => post<Subcontract>(`/api/v1/procurement/subcontracts/${id}/certificates/${certId}/certify`, body),

    changeOrders: (q: { projectId?: string; subcontractId?: string; poId?: string }) => request<ChangeOrders>(`/api/v1/procurement/change-orders${qs(q)}`),
    addChangeOrder: (body: ChangeOrderInput) => post<ChangeOrders & { created: { id: string; ref: string } }>('/api/v1/procurement/change-orders', body),
    deleteChangeOrder: (id: string) => request<ChangeOrders>(`/api/v1/procurement/change-orders/${id}`, { method: 'DELETE' }),
    transitionChangeOrder: (id: string, body: { to: ChangeStatus; note?: string }) => post<ChangeOrders>(`/api/v1/procurement/change-orders/${id}/transition`, body),

    bbbee: (from?: string, to?: string) => request<BbbeeReport>(`/api/v1/procurement/reports/bbbee${qs({ from, to })}`),
  },

  field: {
    queries: (q: { projectId?: string; kind?: 'rfi' | 'si' } = {}) => request<FieldQuery[]>(`/api/v1/field/queries${qs(q)}`),
    raise: (body: { kind: 'rfi' | 'si'; projectId: string; subject: string; detail?: string; party: string; raisedOn: string; requiredBy?: string | null }) => post<FieldQuery>('/api/v1/field/queries', body),
    answer: (id: string, body: { response: string; respondedOn: string; costImpact?: boolean; timeImpactDays?: number }) => post<FieldQuery>(`/api/v1/field/queries/${id}/answer`, body),
    close: (id: string) => post<FieldQuery>(`/api/v1/field/queries/${id}/close`, {}),
  },

  estimating: {
    settings: () => request<EstimatingSettings>('/api/v1/estimating/settings'),
    updateSettings: (body: Partial<Omit<EstimatingSettings, 'updatedAt'>>) => patch<EstimatingSettings>('/api/v1/estimating/settings', body),
    rates: (region?: string) => request<{ region: string; settings: EstimatingSettings; items: RateItem[] }>(`/api/v1/estimating/rates${qs({ region })}`),
    addRate: (body: RateItemInput) => post<RateItem>('/api/v1/estimating/rates', body),
    updateRate: (id: string, body: Partial<RateItemInput>) => patch<RateItem>(`/api/v1/estimating/rates/${id}`, body),
    deleteRate: (id: string) => request<{ deleted: true }>(`/api/v1/estimating/rates/${id}`, { method: 'DELETE' }),
    takeoffs: (estimateId?: string) => request<TakeoffSummary[]>(`/api/v1/estimating/takeoffs${qs({ estimateId })}`),
    takeoff: (id: string) => request<Takeoff>(`/api/v1/estimating/takeoffs/${id}`),
    addTakeoff: (body: { estimateId: string; title: string; drawingRef?: string; region: string }) => post<Takeoff>('/api/v1/estimating/takeoffs', body),
    addLine: (id: string, body: { rateItemId: string; location?: string; quantity: string }) => post<Takeoff>(`/api/v1/estimating/takeoffs/${id}/lines`, body),
    removeLine: (id: string, lineId: string) => request<Takeoff>(`/api/v1/estimating/takeoffs/${id}/lines/${lineId}`, { method: 'DELETE' }),
    price: (id: string) => post<Takeoff>(`/api/v1/estimating/takeoffs/${id}/price`, {}),
  },

  portal: {
    projects: () => request<(PortalSummary & { id: string; code: string; name: string; status: string })[]>('/api/v1/portal/projects'),
    project: (id: string) => request<PortalProject>(`/api/v1/portal/projects/${id}`),
    requestSignoff: (milestoneId: string) => post<PortalMilestone[]>(`/api/v1/portal/milestones/${milestoneId}/request-signoff`, {}),
    signoff: (milestoneId: string, body: { decision: 'accepted' | 'rejected'; comment?: string }) => post<PortalMilestone[]>(`/api/v1/portal/milestones/${milestoneId}/signoff`, body),
    access: () => request<PortalClient[]>('/api/v1/portal/access'),
    grant: (userId: string, projectId: string) => post<{ granted: true }>('/api/v1/portal/access', { userId, projectId }),
    revoke: (userId: string, projectId: string) => request<{ revoked: true }>(`/api/v1/portal/access/${userId}/${projectId}`, { method: 'DELETE' }),
  },

  pm: {
    people: () => request<{ id: string; fullName: string; role: Role }[]>('/api/v1/pm/people'),
    dashboard: (projectId?: string) => request<PmDashboard>(`/api/v1/pm/dashboard${qs({ projectId })}`),
    tasks: (q: { projectId?: string; assigneeId?: string; mine?: boolean } = {}) =>
      request<PmTask[]>(`/api/v1/pm/tasks${qs({ projectId: q.projectId, assigneeId: q.assigneeId, mine: q.mine ? 'true' : undefined })}`),
    task: (id: string) => request<PmTaskDetail>(`/api/v1/pm/tasks/${id}`),
    addTask: (body: PmTaskInput & { title: string; projectId: string; status?: TaskStatus }) => post<PmTaskDetail>('/api/v1/pm/tasks', body),
    updateTask: (id: string, body: PmTaskInput) => patch<PmTaskDetail>(`/api/v1/pm/tasks/${id}`, body),
    moveTask: (id: string, body: { status: TaskStatus; beforeId?: string | null; afterId?: string | null }) => post<PmTaskDetail>(`/api/v1/pm/tasks/${id}/move`, body),
    deleteTask: (id: string) => request<{ deleted: true }>(`/api/v1/pm/tasks/${id}`, { method: 'DELETE' }),
    comment: (id: string, body: string) => post<PmTaskDetail>(`/api/v1/pm/tasks/${id}/comments`, { body }),
    progress: (id: string, body: { percent: number; asOf?: string; note?: string }) => post<PmTaskDetail>(`/api/v1/pm/tasks/${id}/progress`, body),
    costCodes: (projectId: string) => request<{ id: string; code: string; description: string; budget: string }[]>(`/api/v1/pm/projects/${projectId}/cost-codes`),
    earnedValue: (projectId: string, asOf?: string) => request<EarnedValue>(`/api/v1/pm/earned-value${qs({ projectId, asOf })}`),
    taskCosts: (projectId: string) => request<TaskCosts>(`/api/v1/pm/task-costs${qs({ projectId })}`),
    taskCostDetail: (taskId: string) => request<TaskCostDetail>(`/api/v1/pm/tasks/${taskId}/costs`),
    milestones: (projectId?: string) => request<PmMilestone[]>(`/api/v1/pm/milestones${qs({ projectId })}`),
    addMilestone: (body: { projectId: string; name: string; description?: string; dueOn: string }) => post<PmMilestone>('/api/v1/pm/milestones', body),
    updateMilestone: (id: string, body: { name?: string; description?: string; dueOn?: string }) => patch<PmMilestone>(`/api/v1/pm/milestones/${id}`, body),
    completeMilestone: (id: string, completedOn: string) => post<PmMilestone>(`/api/v1/pm/milestones/${id}/complete`, { completedOn }),
    deleteMilestone: (id: string) => request<{ deleted: true }>(`/api/v1/pm/milestones/${id}`, { method: 'DELETE' }),
    risks: (projectId?: string) => request<{ risks: PmRisk[]; heatMap: number[][] }>(`/api/v1/pm/risks${qs({ projectId })}`),
    addRisk: (body: RiskInput & { projectId: string }) => post<PmRisk>('/api/v1/pm/risks', body),
    updateRisk: (id: string, body: Partial<RiskInput> & { status?: PmRisk['status'] }) => patch<PmRisk>(`/api/v1/pm/risks/${id}`, body),
    meetings: (projectId?: string) => request<PmMeeting[]>(`/api/v1/pm/meetings${qs({ projectId })}`),
    meeting: (id: string) => request<PmMeeting & { actionItems: PmTask[] }>(`/api/v1/pm/meetings/${id}`),
    addMeeting: (body: { projectId: string; title: string; heldOn: string; kind?: MeetingKind; attendees?: string; notes?: string; actions?: { title: string; assigneeId?: string | null; dueOn?: string | null; priority?: Priority }[] }) =>
      post<PmMeeting>('/api/v1/pm/meetings', body),
    workload: (weeks = 6) => request<PmWorkload>(`/api/v1/pm/workload${qs({ weeks: String(weeks) })}`),
  },

  analytics: {
    trends: (months = 12) => request<Trends>(`/api/v1/analytics/trends${qs({ months: String(months) })}`),
    cashflow: (weeks = 13) => request<Cashflow>(`/api/v1/analytics/cashflow${qs({ weeks: String(weeks) })}`),
    alerts: () => request<ActionCentre>('/api/v1/analytics/alerts'),
  },

  inventory: {
    items: () => request<StockItem[]>('/api/v1/inventory/items'),
    addItem: (body: { sku: string; name: string; unit: string; category: StockCategory; reorderLevel?: string; reorderQty?: string }) => post<StockItem>('/api/v1/inventory/items', body),
    updateItem: (id: string, body: Partial<{ name: string; unit: string; category: StockCategory; reorderLevel: string; reorderQty: string; isActive: boolean }>) =>
      patch<StockItem>(`/api/v1/inventory/items/${id}`, body),
    stores: () => request<StoreRecord[]>('/api/v1/inventory/stores'),
    addStore: (body: { code: string; name: string; kind: 'central' | 'site'; projectId?: string | null }) => post<StoreRecord>('/api/v1/inventory/stores', body),
    closeStore: (id: string) => post<StoreRecord>(`/api/v1/inventory/stores/${id}/close`, {}),
    balances: (storeId?: string) => request<StockBalance[]>(`/api/v1/inventory/balances${qs({ storeId })}`),
    movements: (q: { itemId?: string; storeId?: string } = {}) => request<StockMovement[]>(`/api/v1/inventory/movements${qs(q)}`),
    tasks: (projectId: string) => request<BookableTask[]>(`/api/v1/inventory/projects/${projectId}/tasks`),
    issue: (body: { storeId: string; projectId: string; costCodeId?: string; taskId?: string | null; movedOn: string; issuedTo?: string; note?: string; lines: StockLines }) =>
      post<{ document: string; total: string }>('/api/v1/inventory/issues', body),
    returnStock: (body: { storeId: string; projectId: string; costCodeId?: string; taskId?: string | null; movedOn: string; note?: string; lines: StockLines }) =>
      post<{ document: string; total: string }>('/api/v1/inventory/returns', body),
    transfer: (body: { fromStoreId: string; toStoreId: string; movedOn: string; note?: string; lines: StockLines }) => post<{ document: string }>('/api/v1/inventory/transfers', body),
    count: (body: { storeId: string; countedOn: string; reason: string; lines: { itemId: string; countedQuantity: string }[] }) =>
      post<{ document: string | null; adjustments: number; value: string }>('/api/v1/inventory/counts', body),
    reorder: () => request<ReorderRow[]>('/api/v1/inventory/reports/reorder'),
    valuation: () => request<{ rows: { storeId: string; code: string; name: string; category: StockCategory; value: string }[]; total: string }>('/api/v1/inventory/reports/valuation'),
  },

  plant: {
    assets: () => request<Asset[]>('/api/v1/plant/assets'),
    asset: (id: string) => request<AssetDetail>(`/api/v1/plant/assets/${id}`),
    addAsset: (body: AssetInput) => post<AssetDetail>('/api/v1/plant/assets', body),
    updateAsset: (id: string, body: AssetInput) => patch<AssetDetail>(`/api/v1/plant/assets/${id}`, body),
    move: (id: string, body: { projectId: string | null; movedOn: string; note?: string }) => post<AssetDetail>(`/api/v1/plant/assets/${id}/move`, body),
    meter: (id: string, body: { readOn: string; reading: string }) => post<AssetDetail>(`/api/v1/plant/assets/${id}/meter`, body),
    usage: (id: string, body: { projectId: string; costCodeId?: string; taskId?: string | null; usedOn: string; quantity: string; operatorName?: string; note?: string }) =>
      post<AssetDetail>(`/api/v1/plant/assets/${id}/usage`, body),
    dispose: (id: string, body: { disposedOn: string; reason: string }) => post<AssetDetail>(`/api/v1/plant/assets/${id}/dispose`, body),
    costCodes: (projectId: string) => request<{ id: string; code: string; description: string }[]>(`/api/v1/plant/projects/${projectId}/cost-codes`),
    tasks: (projectId: string) => request<BookableTask[]>(`/api/v1/plant/projects/${projectId}/tasks`),
    addPlan: (id: string, body: { description: string; intervalMeter?: string | null; intervalDays?: number | null; lastDoneOn?: string | null; lastDoneMeter?: string | null }) =>
      post<AssetDetail>(`/api/v1/plant/assets/${id}/plans`, body),
    updatePlan: (planId: string, body: { isActive?: boolean }) => patch<AssetDetail>(`/api/v1/plant/plans/${planId}`, body),
    workOrders: () => request<WorkOrder[]>('/api/v1/plant/work-orders'),
    addWorkOrder: (id: string, body: { kind: WorkOrder['kind']; description: string; reportedOn: string; planId?: string | null }) =>
      post<AssetDetail>(`/api/v1/plant/assets/${id}/work-orders`, body),
    startWorkOrder: (woId: string) => post<AssetDetail>(`/api/v1/plant/work-orders/${woId}/start`, {}),
    completeWorkOrder: (woId: string, body: { completedOn: string; workDone: string; meterAtCompletion?: string | null; labourCost?: string; partsCost?: string; downtimeHours?: string }) =>
      post<AssetDetail>(`/api/v1/plant/work-orders/${woId}/complete`, body),
    cancelWorkOrder: (woId: string) => post<AssetDetail>(`/api/v1/plant/work-orders/${woId}/cancel`, {}),
  },

  hse: {
    kpis: (q: { from?: string; to?: string; projectId?: string } = {}) => request<HseKpis>(`/api/v1/hse/kpis${qs(q)}`),
    incidents: () => request<Incident[]>('/api/v1/hse/incidents'),
    incident: (id: string) => request<Incident>(`/api/v1/hse/incidents/${id}`),
    report: (body: IncidentInput) => post<Incident>('/api/v1/hse/incidents', body),
    updateIncident: (id: string, body: IncidentInput) => patch<Incident>(`/api/v1/hse/incidents/${id}`, body),
    transitionIncident: (id: string, to: 'investigating' | 'closed') => post<Incident>(`/api/v1/hse/incidents/${id}/transition`, { to }),
    markReported: (id: string, authority: 'dol' | 'coida', reportedOn: string) => post<Incident>(`/api/v1/hse/incidents/${id}/reported`, { authority, reportedOn }),
    talks: () => request<{ id: string; projectCode: string; heldOn: string; topic: string; presenter: string; attendees: number; notes: string }[]>('/api/v1/hse/toolbox-talks'),
    addTalk: (body: { projectId: string; heldOn: string; topic: string; presenter: string; attendees: number; notes?: string }) => post<unknown>('/api/v1/hse/toolbox-talks', body),
    inspections: () => request<InspectionRecord[]>('/api/v1/hse/inspections'),
    addInspection: (body: { projectId?: string | null; assetId?: string | null; kind: InspectionRecord['kind']; title: string; inspectedOn: string; items: InspectionRecord['items']; notes?: string }) =>
      post<InspectionRecord>('/api/v1/hse/inspections', body),
    ncrs: () => request<Ncr[]>('/api/v1/hse/ncrs'),
    ncr: (id: string) => request<Ncr>(`/api/v1/hse/ncrs/${id}`),
    raiseNcr: (body: Partial<Ncr> & { projectId: string; title: string; description: string; category: string; severity: Ncr['severity']; raisedOn: string }) =>
      post<Ncr>('/api/v1/hse/ncrs', body),
    updateNcr: (id: string, body: Partial<Pick<Ncr, 'title' | 'description' | 'responsibleParty' | 'dueOn' | 'rootCause' | 'correctiveAction' | 'reworkCost'>>) => patch<Ncr>(`/api/v1/hse/ncrs/${id}`, body),
    transitionNcr: (id: string, to: 'action_proposed' | 'closed') => post<Ncr>(`/api/v1/hse/ncrs/${id}/transition`, { to }),
    actions: (status?: 'open' | 'done') => request<CorrectiveAction[]>(`/api/v1/hse/actions${qs({ status })}`),
    addAction: (body: { sourceType: CorrectiveAction['sourceType']; sourceId: string; action: string; ownerName: string; dueOn: string }) => post<CorrectiveAction>('/api/v1/hse/actions', body),
    completeAction: (id: string, completedOn: string, note?: string) => post<CorrectiveAction>(`/api/v1/hse/actions/${id}/complete`, { completedOn, note }),
  },

  payroll: {
    employees: () => request<EmployeeView[]>('/api/v1/payroll/employees'),
    employee: (id: string) => request<EmployeeDetail>(`/api/v1/payroll/employees/${id}`),
    addEmployee: (body: EmployeeInput) => post<EmployeeDetail>('/api/v1/payroll/employees', body),
    updateEmployee: (id: string, body: EmployeeInput) => patch<EmployeeDetail>(`/api/v1/payroll/employees/${id}`, body),
    terminate: (id: string, endDate: string, reason: string) => post<EmployeeDetail>(`/api/v1/payroll/employees/${id}/terminate`, { endDate, reason }),
    addCertification: (id: string, body: { kind: string; certificateNo?: string | null; issuedOn: string; expiresOn?: string | null }) =>
      post<EmployeeDetail>(`/api/v1/payroll/employees/${id}/certifications`, body),
    removeCertification: (certId: string) => request<EmployeeDetail>(`/api/v1/payroll/certifications/${certId}`, { method: 'DELETE' }),
    leave: () => request<LeaveRequest[]>('/api/v1/payroll/leave'),
    requestLeave: (body: { employeeId: string; kind: LeaveRequest['kind']; startsOn: string; endsOn: string; note?: string }) => post<LeaveRequest>('/api/v1/payroll/leave', body),
    decideLeave: (id: string, decision: 'approved' | 'rejected', note?: string) => post<LeaveRequest>(`/api/v1/payroll/leave/${id}/decide`, { decision, note }),
    cancelLeave: (id: string) => post<LeaveRequest>(`/api/v1/payroll/leave/${id}/cancel`, {}),
    costCodes: (projectId: string) => request<{ id: string; code: string; description: string }[]>(`/api/v1/payroll/projects/${projectId}/cost-codes`),
    tasks: (projectId: string) => request<BookableTask[]>(`/api/v1/payroll/projects/${projectId}/tasks`),
    timesheets: (q: { from?: string; to?: string; projectId?: string; status?: string } = {}) => request<TimeEntry[]>(`/api/v1/payroll/timesheets${qs(q)}`),
    captureTime: (entries: { employeeId: string; projectId: string; costCodeId?: string; taskId?: string | null; workDate: string; normalHours?: string; overtimeHours?: string; sundayHours?: string; note?: string }[]) =>
      post<{ captured: number }>('/api/v1/payroll/timesheets', { entries }),
    approveTime: (ids: string[]) => post<{ approved: number; skipped: number }>('/api/v1/payroll/timesheets/approve', { ids }),
    rejectTime: (ids: string[]) => post<{ rejected: number; skipped: number }>('/api/v1/payroll/timesheets/reject', { ids }),
    deleteTime: (id: string) => request<{ deleted: true }>(`/api/v1/payroll/timesheets/${id}`, { method: 'DELETE' }),
    settings: () => request<PayrollSettings>('/api/v1/payroll/settings'),
    updateSettings: (body: Partial<Omit<PayrollSettings, 'taxTables'>>) => patch<PayrollSettings>('/api/v1/payroll/settings', body),
    runs: () => request<PayRun[]>('/api/v1/payroll/pay-runs'),
    run: (id: string) => request<PayRun>(`/api/v1/payroll/pay-runs/${id}`),
    createRun: (period: string, payDate: string) => post<PayRun>('/api/v1/payroll/pay-runs', { period, payDate }),
    recalculate: (id: string) => post<PayRun>(`/api/v1/payroll/pay-runs/${id}/recalculate`, {}),
    finalise: (id: string) => post<PayRun>(`/api/v1/payroll/pay-runs/${id}/finalise`, {}),
    emp201: (id: string) => request<{ period: string; payeReference: string | null; paye: string; uif: string; sdl: string; eti: string; etiEarned: string; etiCarriedForward: string; total: string; dueOn: string; note: string }>(`/api/v1/payroll/pay-runs/${id}/emp201`),
    yearEnd: (taxYear: string, kind: 'interim' | 'annual') => request<YearEnd>(`/api/v1/payroll/year-end${qs({ taxYear, kind })}`),
    certificate: (employeeId: string, taxYear: string) => request<TaxCertificate>(`/api/v1/payroll/year-end/certificates/${employeeId}${qs({ taxYear })}`),
  },

  crm: {
    dashboard: () => request<CrmDashboard>('/api/v1/crm/dashboard'),
    accounts: () => request<CrmAccount[]>('/api/v1/crm/accounts'),
    account: (id: string) => request<CrmAccount>(`/api/v1/crm/accounts/${id}`),
    addAccount: (body: Partial<CrmAccount> & { name: string }) => post<CrmAccount>('/api/v1/crm/accounts', body),
    updateAccount: (id: string, body: Partial<CrmAccount>) => patch<CrmAccount>(`/api/v1/crm/accounts/${id}`, body),
    addContact: (id: string, body: Partial<Contact> & { fullName: string }) => post<CrmAccount>(`/api/v1/crm/accounts/${id}/contacts`, body),
    updateContact: (contactId: string, body: Partial<Contact>) => patch<CrmAccount>(`/api/v1/crm/contacts/${contactId}`, body),
    deleteContact: (contactId: string) => request<CrmAccount>(`/api/v1/crm/contacts/${contactId}`, { method: 'DELETE' }),
    opportunities: (stage?: OppStage, filters?: ViewFilters) =>
      request<Opportunity[]>(`/api/v1/crm/opportunities${qs({ stage, filters: filters && Object.keys(filters).length ? JSON.stringify(filters) : undefined })}`),
    leads: (filters?: ViewFilters) => request<Lead[]>(`/api/v1/crm/leads${qs({ filters: filters && Object.keys(filters).length ? JSON.stringify(filters) : undefined })}`),
    lead: (id: string) => request<LeadDetail>(`/api/v1/crm/leads/${id}`),
    addLead: (body: LeadInput & { fullName: string; company: string }) => post<LeadDetail>('/api/v1/crm/leads', body),
    updateLead: (id: string, body: LeadInput) => patch<LeadDetail>(`/api/v1/crm/leads/${id}`, body),
    leadStatus: (id: string, status: Exclude<LeadStatus, 'converted'>, reason?: string) => post<LeadDetail>(`/api/v1/crm/leads/${id}/status`, { status, reason }),
    convertLead: (id: string, body: { accountId?: string; contactId?: string; opportunity?: { title: string; estimatedValue?: string | null; expectedAwardOn?: string | null } | null }) =>
      post<{ leadId: string; accountId: string; contactId: string; opportunityId: string | null }>(`/api/v1/crm/leads/${id}/convert`, body),
    checkDuplicates: (company: string, email?: string | null, excludeLeadId?: string) => post<Duplicate[]>('/api/v1/crm/leads/check-duplicates', { company, email, excludeLeadId }),
    massUpdateLeads: (body: { ids: string[]; ownerId?: string; status?: 'working' | 'nurturing' }) => post<{ updated: number; skipped: number }>('/api/v1/crm/leads/mass-update', body),
    importLeads: (csv: string, dryRun: boolean, campaignId?: string | null) =>
      post<{ rows: number; errors: string[]; likelyDuplicates: string[]; applied: boolean; added: number }>('/api/v1/crm/leads/import', { csv, dryRun, campaignId }),
    tasks: (scope?: 'all') => request<CrmTask[]>(`/api/v1/crm/tasks${qs({ scope })}`),
    insights: (id: string) => request<OppInsights>(`/api/v1/crm/opportunities/${id}/insights`),
    addContactRole: (id: string, body: { contactId: string; role: ContactRole['role']; isPrimary?: boolean }) => post<ContactRole>(`/api/v1/crm/opportunities/${id}/contact-roles`, body),
    removeContactRole: (roleId: string) => request<{ ok: true }>(`/api/v1/crm/contact-roles/${roleId}`, { method: 'DELETE' }),
    campaigns: () => request<Campaign[]>('/api/v1/crm/campaigns'),
    campaign: (id: string) => request<CampaignDetail>(`/api/v1/crm/campaigns/${id}`),
    addCampaign: (body: CampaignInput & { name: string }) => post<CampaignDetail>('/api/v1/crm/campaigns', body),
    updateCampaign: (id: string, body: CampaignInput) => patch<CampaignDetail>(`/api/v1/crm/campaigns/${id}`, body),
    addCampaignMembers: (id: string, body: { leadIds?: string[]; contactIds?: string[] }) => post<{ added: number; alreadyMembers: number; optedOut: number; notFound: number }>(`/api/v1/crm/campaigns/${id}/members`, body),
    updateCampaignMember: (memberId: string, status: CampaignDetail['members'][number]['status']) => patch<unknown>(`/api/v1/crm/campaign-members/${memberId}`, { status }),
    removeCampaignMember: (memberId: string) => request<{ ok: true }>(`/api/v1/crm/campaign-members/${memberId}`, { method: 'DELETE' }),
    forecast: (from?: string, months?: number) => request<Forecast>(`/api/v1/crm/forecast${qs({ from, months: months ? String(months) : undefined })}`),
    quotas: (year?: string) => request<{ year: string; people: { id: string; fullName: string; role: Role }[]; quotas: { userId: string; period: string; amount: string }[] }>(`/api/v1/crm/quotas${qs({ year })}`),
    setQuotas: (quotas: { userId: string; period: string; amount: string }[]) => request<{ saved: number }>('/api/v1/crm/quotas', { method: 'PUT', body: JSON.stringify({ quotas }) }),
    reports: (from?: string) => request<CrmReports>(`/api/v1/crm/reports${qs({ from })}`),
    rules: () => request<AssignmentRule[]>('/api/v1/crm/assignment-rules'),
    addRule: (body: Omit<AssignmentRule, 'id'>) => post<AssignmentRule>('/api/v1/crm/assignment-rules', body),
    updateRule: (id: string, body: Partial<Omit<AssignmentRule, 'id'>>) => patch<AssignmentRule>(`/api/v1/crm/assignment-rules/${id}`, body),
    deleteRule: (id: string) => request<{ ok: true }>(`/api/v1/crm/assignment-rules/${id}`, { method: 'DELETE' }),
    views: (object: SavedView['object']) => request<SavedView[]>(`/api/v1/crm/views${qs({ object })}`),
    addView: (body: { object: SavedView['object']; name: string; filters: ViewFilters; isShared?: boolean }) => post<SavedView>('/api/v1/crm/views', body),
    deleteView: (id: string) => request<{ ok: true }>(`/api/v1/crm/views/${id}`, { method: 'DELETE' }),
    opportunity: (id: string) => request<Opportunity>(`/api/v1/crm/opportunities/${id}`),
    addOpportunity: (body: OppInput) => post<Opportunity>('/api/v1/crm/opportunities', body),
    updateOpportunity: (id: string, body: OppInput) => patch<Opportunity>(`/api/v1/crm/opportunities/${id}`, body),
    transition: (id: string, body: { to: OppStage; probability?: number; awardedValue?: string; closeReason?: string; competitor?: string; projectId?: string }) =>
      post<Opportunity>(`/api/v1/crm/opportunities/${id}/transition`, body),
    startEstimate: (id: string) => post<Opportunity>(`/api/v1/crm/opportunities/${id}/estimate`, {}),
    linkProject: (id: string, projectId: string) => post<Opportunity>(`/api/v1/crm/opportunities/${id}/project`, { projectId }),
    activities: (customerId?: string) => request<CrmActivity[]>(`/api/v1/crm/activities${qs({ customerId })}`),
    addActivity: (body: { customerId?: string | null; leadId?: string | null; assignedTo?: string | null; opportunityId?: string | null; kind: CrmActivity['kind']; occurredOn: string; summary: string; nextStep?: string | null; followUpOn?: string | null }) =>
      post<CrmActivity>('/api/v1/crm/activities', body),
    followUpDone: (id: string) => post<CrmActivity>(`/api/v1/crm/activities/${id}/done`, {}),
  },

  aiJobs: () => request<AiJob[]>('/ai/v1/jobs'),
  aiJob: (id: string) => request<AiJob>(`/ai/v1/jobs/${id}`),
  createAiJob: (body: { kind: AiJob['kind']; fileId?: string; projectId?: string }) => post<AiJob>('/ai/v1/jobs', body),
};

export const zar = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
/** Display only. Never use for arithmetic. */
export const formatZar = (v: string | null | undefined) => (v ? zar.format(Number(v)) : '—');
export const label = (s: string) => s.replace(/_/g, ' ');
