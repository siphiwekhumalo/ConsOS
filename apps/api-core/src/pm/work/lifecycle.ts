/**
 * The job lifecycle: every status, which actions move a job on, which need a
 * reason, and which statuses pass straight through. Pure: guards that need the
 * database (scope present, pricing current, approvals) live in the
 * orchestrator, which is the only code that writes a job's status.
 */

export const PHASES = ['scoping', 'estimation', 'planning', 'execution', 'handover', 'invoicing', 'transmission', 'payment'] as const;
export type JobPhase = (typeof PHASES)[number];

export const STATUSES = {
  draft: { phase: 'scoping', label: 'Draft', kind: 'derived' },
  created: { phase: 'scoping', label: 'Created', kind: 'derived' },
  scoping_in_progress: { phase: 'scoping', label: 'Scoping in progress', kind: 'resting' },
  estimate_in_progress: { phase: 'estimation', label: 'Estimate in progress', kind: 'resting' },
  financial_approval_pending: { phase: 'estimation', label: 'Financial approval', kind: 'resting' },
  estimate_ready: { phase: 'estimation', label: 'Estimate ready', kind: 'resting' },
  waiting_for_po: { phase: 'estimation', label: 'Waiting for PO', kind: 'resting' },
  po_received: { phase: 'planning', label: 'PO received', kind: 'resting' },
  po_updated: { phase: 'planning', label: 'PO updated', kind: 'resting' },
  po_cancellation_pending: { phase: 'planning', label: 'PO cancellation approval', kind: 'resting' },
  service_agreement_in_progress: { phase: 'planning', label: 'Service agreement in progress', kind: 'resting' },
  partially_service_agreed: { phase: 'planning', label: 'Partially agreed', kind: 'resting' },
  service_not_agreed: { phase: 'planning', label: 'Service not agreed', kind: 'resting' },
  ready_for_execution: { phase: 'planning', label: 'Ready for execution', kind: 'resting' },
  partially_in_execution: { phase: 'execution', label: 'Partially in execution', kind: 'resting' },
  execution_in_progress: { phase: 'execution', label: 'Execution in progress', kind: 'resting' },
  partially_complete: { phase: 'execution', label: 'Partially complete', kind: 'resting' },
  execution_complete: { phase: 'execution', label: 'Execution complete', kind: 'resting' },
  actuals_received: { phase: 'handover', label: 'Actuals received', kind: 'transient' },
  actuals_approval_pending: { phase: 'handover', label: 'Actuals approval', kind: 'resting' },
  validate_actual_scope: { phase: 'invoicing', label: 'Validate actual scope', kind: 'resting' },
  invoice_in_progress: { phase: 'invoicing', label: 'Invoice in progress', kind: 'resting' },
  invoice_approval_pending: { phase: 'invoicing', label: 'Invoice approval', kind: 'resting' },
  invoice_approved: { phase: 'invoicing', label: 'Invoice approved', kind: 'resting' },
  jcc_created: { phase: 'invoicing', label: 'JCC created', kind: 'resting' },
  ready_for_transmission: { phase: 'transmission', label: 'Ready for transmission', kind: 'resting' },
  transmitted: { phase: 'transmission', label: 'Transmitted to client', kind: 'resting' },
  deviation_logged: { phase: 'transmission', label: 'Deviation logged', kind: 'transient' },
  scope_change_logged: { phase: 'transmission', label: 'Scope change logged', kind: 'transient' },
  service_entry_pending: { phase: 'payment', label: 'Service entry pending', kind: 'resting' },
  service_entry_complete: { phase: 'payment', label: 'Service entry complete', kind: 'resting' },
  service_entry_approved: { phase: 'payment', label: 'Service entry approved', kind: 'resting' },
  paid: { phase: 'payment', label: 'Paid', kind: 'resting' },
  closed: { phase: 'payment', label: 'Closed', kind: 'terminal' },
} as const satisfies Record<string, { phase: JobPhase; label: string; kind: 'derived' | 'resting' | 'transient' | 'terminal' }>;
export type JobStatus = keyof typeof STATUSES;
export const ALL_STATUSES = Object.keys(STATUSES) as JobStatus[];

const PRE_PO: JobStatus[] = ['draft', 'created', 'scoping_in_progress', 'estimate_in_progress', 'estimate_ready', 'waiting_for_po'];
/** The band where execution status is derived from SA/SNA and progress. */
export const ROLLUP_STATUSES: JobStatus[] = ['service_agreement_in_progress', 'partially_service_agreed', 'ready_for_execution', 'partially_in_execution', 'execution_in_progress', 'partially_complete', 'execution_complete'];
/** Pricing uses estimating rules (hire floor) here. */
export const ESTIMATING_STATUSES: JobStatus[] = ['estimate_in_progress', 'waiting_for_po'];
/** From handover on: invoice rules (dismantle priority override, as-built). */
export const INVOICING_STATUSES: JobStatus[] = ALL_STATUSES.filter((s) => ['handover', 'invoicing', 'transmission', 'payment'].includes(STATUSES[s].phase));
/** No repricing while an approval is open. */
export const PRICING_LOCKED: JobStatus[] = ['financial_approval_pending', 'invoice_approval_pending', 'po_cancellation_pending'];

export type ReturnClass = 'service_entry' | 'deviation' | 'original_card' | 'scope_change_completed';

export interface TransitionCtx {
  needsApproval?: boolean;
  returnClass?: ReturnClass;
}

interface Transition {
  from: JobStatus[];
  to: JobStatus | ((ctx: TransitionCtx) => JobStatus | null);
  reason?: boolean;
  /** Only the system fires it (approvals, PO events, rollup), never a button. */
  system?: boolean;
  label: string;
}

export const ACTIONS = {
  start_scoping: { from: ['created'], to: 'scoping_in_progress', system: true, label: 'Start scoping' },
  complete_scope: { from: ['created', 'scoping_in_progress'], to: 'estimate_in_progress', label: 'Scope complete' },
  complete_estimate: { from: ['estimate_in_progress'], to: (c) => (c.needsApproval ? 'financial_approval_pending' : 'estimate_ready'), label: 'Estimate complete' },
  retry_estimate: { from: ['estimate_in_progress'], to: 'estimate_in_progress', label: 'Price again' },
  approve: { from: ['financial_approval_pending'], to: 'estimate_ready', system: true, label: 'Approve' },
  reject: { from: ['financial_approval_pending'], to: 'scoping_in_progress', reason: true, system: true, label: 'Reject' },
  revoke_financial_approval: { from: ['financial_approval_pending'], to: 'estimate_in_progress', system: true, label: 'Withdraw from approval' },
  submit_to_client: { from: ['estimate_ready'], to: 'waiting_for_po', label: 'Sent to client' },
  reopen_scope: { from: ['estimate_ready', 'waiting_for_po'], to: 'scoping_in_progress', reason: true, label: 'Reopen scope' },
  po_received: { from: PRE_PO, to: 'po_received', system: true, label: 'PO received' },
  po_updated: { from: PRE_PO.filter((s) => s !== 'waiting_for_po').concat(['po_received', 'service_agreement_in_progress', 'partially_service_agreed', 'ready_for_execution']), to: 'po_updated', system: true, label: 'PO updated' },
  po_cancellation_required: { from: ['po_received', 'po_updated', 'service_agreement_in_progress', 'partially_service_agreed', 'service_not_agreed', 'ready_for_execution'], to: 'po_cancellation_pending', system: true, label: 'PO cancelled' },
  po_cancellation_approved: { from: ['po_cancellation_pending'], to: 'closed', system: true, label: 'Cancellation approved' },
  po_cancellation_rejected: { from: ['po_cancellation_pending'], to: 'po_received', system: true, reason: true, label: 'Cancellation rejected' },
  start_service_agreement: { from: [...PRE_PO, 'po_received', 'po_updated'], to: 'service_agreement_in_progress', label: 'Start service agreement' },
  not_agreed: { from: ['service_agreement_in_progress', 'partially_service_agreed', 'ready_for_execution'], to: 'service_not_agreed', reason: true, label: 'Service not agreed' },
  restart: { from: ['service_not_agreed'], to: 'service_agreement_in_progress', label: 'Restart service agreement' },
  close_job: { from: ['service_not_agreed'], to: 'closed', reason: true, label: 'Close job' },
  handover_received: { from: [...ROLLUP_STATUSES, 'po_updated'], to: 'actuals_received', system: true, label: 'Actuals received' },
  receive_actuals_manually: { from: ['execution_complete'], to: 'actuals_received', label: 'Receive actuals' },
  start_actuals_approval: { from: ['actuals_received'], to: 'actuals_approval_pending', system: true, label: 'Actuals to approval' },
  approve_actuals: { from: ['actuals_approval_pending'], to: 'validate_actual_scope', label: 'Approve actuals' },
  reject_actuals: { from: ['actuals_approval_pending'], to: 'execution_complete', reason: true, label: 'Reject actuals' },
  mark_ready_for_invoicing: { from: ROLLUP_STATUSES, to: 'validate_actual_scope', label: 'Ready for invoicing' },
  confirm_actuals: { from: ['validate_actual_scope'], to: 'invoice_in_progress', label: 'Confirm actuals' },
  submit_invoice: { from: ['invoice_in_progress'], to: (c) => (c.needsApproval ? 'invoice_approval_pending' : 'invoice_approved'), label: 'Complete invoicing' },
  approve_invoice: { from: ['invoice_approval_pending'], to: 'invoice_approved', system: true, label: 'Approve invoice' },
  reject_invoice: { from: ['invoice_approval_pending'], to: 'invoice_in_progress', reason: true, system: true, label: 'Reject invoice' },
  revoke_invoice_approval: { from: ['invoice_approval_pending'], to: 'invoice_in_progress', system: true, label: 'Withdraw invoice from approval' },
  create_jcc: { from: ['invoice_approved'], to: 'jcc_created', label: 'Create JCC' },
  reject_jcc: { from: ['jcc_created'], to: 'invoice_approved', reason: true, label: 'Reject JCC' },
  mark_ready_for_transmittal: { from: ['jcc_created'], to: 'ready_for_transmission', label: 'Ready for transmittal' },
  transmit: { from: ['ready_for_transmission'], to: 'transmitted', system: true, label: 'Transmitted' },
  record_return: {
    from: ['transmitted'],
    to: (c) => (c.returnClass === 'service_entry' ? 'service_entry_pending' : c.returnClass === 'scope_change_completed' ? 'scope_change_logged' : c.returnClass ? 'deviation_logged' : null),
    label: 'Record return',
  },
  revise_invoice: { from: ['deviation_logged'], to: 'invoice_in_progress', system: true, label: 'Revise invoice' },
  await_updated_po: { from: ['scope_change_logged'], to: 'invoice_approved', system: true, label: 'Await updated PO' },
  complete_service_entry: { from: ['service_entry_pending'], to: 'service_entry_complete', label: 'Service entry complete' },
  approve_service_entry: { from: ['service_entry_complete'], to: 'service_entry_approved', label: 'Service entry approved' },
  mark_paid: { from: ['service_entry_approved'], to: 'paid', label: 'Log payment' },
  payment_received: {
    from: ALL_STATUSES.filter((s) => !PRE_PO.slice(0, 5).includes(s) && !['po_cancellation_pending', 'paid', 'closed'].includes(s) && STATUSES[s].kind !== 'transient'),
    to: 'paid',
    system: true,
    label: 'Payment received',
  },
  close: { from: ['paid'], to: 'closed', label: 'Close' },
} as const satisfies Record<string, Transition>;
export type JobAction = keyof typeof ACTIONS;

/** What a transient status fires on arrival (one hop). */
export const AUTO_ADVANCE: Partial<Record<JobStatus, JobAction>> = {
  actuals_received: 'start_actuals_approval',
  deviation_logged: 'revise_invoice',
  scope_change_logged: 'await_updated_po',
};

export type Resolved = { ok: true; to: JobStatus; auto: JobAction | null } | { ok: false; error: string };

export function resolveTransition(status: JobStatus, action: string, ctx: TransitionCtx & { reason?: string | null } = {}, byPerson = true): Resolved {
  const t = (ACTIONS as Record<string, Transition>)[action];
  if (!t) return { ok: false, error: `Unknown action ${action}` };
  if (byPerson && t.system) return { ok: false, error: `${t.label} happens automatically` };
  if (!t.from.includes(status)) return { ok: false, error: `${t.label} is not possible while the job is ${STATUSES[status].label.toLowerCase()}` };
  if (t.reason && !ctx.reason?.trim()) return { ok: false, error: `${t.label} needs a reason` };
  const to = typeof t.to === 'function' ? t.to(ctx) : t.to;
  if (!to) return { ok: false, error: `${t.label}: choose what came back` };
  return { ok: true, to, auto: AUTO_ADVANCE[to] ?? null };
}

/** Buttons a person can press on a job in this status. */
export function availableActions(status: JobStatus) {
  return (Object.entries(ACTIONS) as [JobAction, Transition][])
    .filter(([, t]) => !t.system && t.from.includes(status))
    .map(([id, t]) => ({ id, label: t.label, needsReason: Boolean(t.reason) }));
}

/** Draft until the header is complete, then Created; only while scoping has not started. */
export const headerStatus = (complete: boolean): JobStatus => (complete ? 'created' : 'draft');

// ============================================================================ execution rollup

export type Level = 0 | 1 | 2 | 3; // not agreed, agreed, in execution, complete
const LEVEL_STATUS: Record<Level, [JobStatus, JobStatus]> = {
  0: ['service_agreement_in_progress', 'service_agreement_in_progress'],
  1: ['ready_for_execution', 'partially_service_agreed'],
  2: ['execution_in_progress', 'partially_in_execution'],
  3: ['execution_complete', 'partially_complete'],
};

/** One phase's level: progress dominates agreement. */
export function phaseLevel(agreed: boolean, percents: number[]): Level {
  if (percents.some((p) => p > 0)) return percents.length && percents.every((p) => p >= 100) ? 3 : 2;
  return agreed ? 1 : 0;
}

/** A job's status from its phases' levels: the highest level, "partially" when phases differ. */
export function rollupStatus(levels: Level[]): JobStatus | null {
  if (!levels.length) return null;
  const top = Math.max(...levels) as Level;
  return LEVEL_STATUS[top][levels.every((l) => l === top) ? 0 : 1];
}

export const statusLabel = (s: string) => (STATUSES as Record<string, { label: string }>)[s]?.label ?? s;
export const phaseOf = (s: JobStatus) => STATUSES[s].phase;
