/**
 * Work management (migration 0018 onwards): sites, units, access, approval
 * limits, rate catalogues and settings. A typed mirror of the SQL; the SQL
 * migrations are the source of truth. See docs/pm-work-management.md.
 */
import { sql } from 'drizzle-orm';
import { bigint, boolean, date, integer, jsonb, numeric, pgTable, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const pmSites = pgTable('pm_sites', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  name: text('name').notNull(),
  code: text('code'),
  latitude: numeric('latitude', { precision: 10, scale: 7 }),
  longitude: numeric('longitude', { precision: 10, scale: 7 }),
  timeSystem: text('time_system').$type<'manual' | 'gate' | 'import'>().notNull().default('manual'),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

export const pmUnits = pgTable('pm_units', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  siteId: uuid('site_id').notNull(),
  number: text('number').notNull(),
  name: text('name').notNull().default(''),
  groupLabel: text('group_label').notNull().default(''),
  plannerGroup: text('planner_group').notNull().default(''),
  complexityClass: text('complexity_class').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

export const pmUserSites = pgTable('pm_user_sites', {
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  siteId: uuid('site_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type PmUnitRole = 'supervisor' | 'requestor' | 'planner' | 'budget_owner';
export const pmUnitRoles = pgTable('pm_unit_roles', {
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  unitId: uuid('unit_id').notNull(),
  role: text('role').$type<PmUnitRole>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const pmSiteApprovalLimits = pgTable('pm_site_approval_limits', {
  tenantId: uuid('tenant_id').notNull(),
  siteId: uuid('site_id').notNull(),
  tier1UserId: uuid('tier1_user_id').notNull(),
  tier1Limit: numeric('tier1_limit', { precision: 14, scale: 2 }).notNull(),
  tier2UserId: uuid('tier2_user_id').notNull(),
  tier2Limit: numeric('tier2_limit', { precision: 14, scale: 2 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const pmApprovalDelegations = pgTable('pm_approval_delegations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  fromUserId: uuid('from_user_id').notNull(),
  toUserId: uuid('to_user_id').notNull(),
  startsOn: date('starts_on').notNull(),
  endsOn: date('ends_on').notNull(),
  reason: text('reason').$type<'absence' | 'conflict' | 'other'>().notNull().default('absence'),
  note: text('note').notNull().default(''),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const pmSigningPins = pgTable('pm_signing_pins', {
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  salt: text('salt').notNull(),
  pinHash: text('pin_hash').notNull(),
  setBy: uuid('set_by').notNull(),
  setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
});

export type PmCatalogueStatus = 'draft' | 'active' | 'retired';
export const pmRateCatalogues = pgTable('pm_rate_catalogues', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  customerId: uuid('customer_id'),
  effectiveFrom: date('effective_from').notNull(),
  status: text('status').$type<PmCatalogueStatus>().notNull().default('draft'),
  createdBy: uuid('created_by').notNull(),
  ...timestamps,
});

export type PmDiscipline = 'scaffolding' | 'labour' | 'insulation' | 'coatings' | 'general';
export type PmWorkType = '' | 'maintenance' | 'shutdown' | 'project';
export const pmRateItems = pgTable('pm_rate_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  catalogueId: uuid('catalogue_id').notNull(),
  code: text('code').notNull().default(''),
  rateKey: text('rate_key').notNull(),
  category: text('category').notNull().default(''),
  workType: text('work_type').$type<PmWorkType>().notNull().default(''),
  discipline: text('discipline').$type<PmDiscipline>().notNull(),
  description: text('description').notNull().default(''),
  unit: text('unit').notNull(),
  unitPrice: numeric('unit_price', { precision: 14, scale: 4 }).notNull(),
  isFactor: boolean('is_factor').notNull().default(false),
});

export const pmWorkSettings = pgTable('pm_work_settings', {
  tenantId: uuid('tenant_id').primaryKey(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- jobs (0020)

export const pmJobs = pgTable('pm_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobNo: integer('job_no').notNull(),
  number: text('number'),
  workOrder: text('work_order').notNull().default(''),
  operation: text('operation').notNull().default(''),
  prNumber: text('pr_number').notNull().default(''),
  unitId: uuid('unit_id'),
  projectId: uuid('project_id'),
  workType: text('work_type').$type<'maintenance' | 'shutdown' | 'project'>(),
  priority: smallint('priority').notNull().default(0),
  scopeType: text('scope_type').$type<'scaffolding' | 'insulation' | 'coatings'>(),
  scopeOfWork: text('scope_of_work').notNull().default(''),
  functionalLocation: text('functional_location').notNull().default(''),
  locationDescription: text('location_description').notNull().default(''),
  smop: boolean('smop').notNull().default(false),
  overtime: boolean('overtime').notNull().default(false),
  standby: boolean('standby').notNull().default(false),
  designCost: numeric('design_cost', { precision: 14, scale: 2 }).notNull().default('0'),
  status: text('status').notNull().default('draft'),
  statusChangedAt: timestamp('status_changed_at', { withTimezone: true }).notNull().defaultNow(),
  statusChangedBy: uuid('status_changed_by'),
  onHold: boolean('on_hold').notNull().default(false),
  onHoldReason: text('on_hold_reason').notNull().default(''),
  estimatorId: uuid('estimator_id'),
  plannerId: uuid('planner_id'),
  outgoingCategory: text('outgoing_category'),
  transmittalAmount: numeric('transmittal_amount', { precision: 16, scale: 2 }),
  createdBy: uuid('created_by').notNull(),
  ...timestamps,
});

export const pmJobStatusHistory = pgTable('pm_job_status_history', {
  id: bigint('id', { mode: 'number' }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  action: text('action').notNull(),
  reason: text('reason').notNull(),
  actorId: uuid('actor_id'),
  at: timestamp('at', { withTimezone: true }).notNull(),
});

export const pmScaffolds = pgTable('pm_scaffolds', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  idx: integer('idx').notNull(),
  description: text('description').notNull().default(''),
  length: numeric('length', { precision: 8, scale: 3 }).notNull().default('0'),
  width: numeric('width', { precision: 8, scale: 3 }).notNull().default('0'),
  height: numeric('height', { precision: 8, scale: 3 }).notNull().default('0'),
  agl: numeric('agl', { precision: 8, scale: 3 }).notNull().default('0'),
  pfNumber: smallint('pf_number').notNull().default(1),
  platformLength: numeric('platform_length', { precision: 8, scale: 3 }),
  platformWidth: numeric('platform_width', { precision: 8, scale: 3 }),
  erectDate: date('erect_date'),
  dismantleDate: date('dismantle_date'),
  greenTagDate: date('green_tag_date'),
  linkedGroup: uuid('linked_group'),
  cleaning: boolean('cleaning').notNull().default(false),
  confinedSpace: boolean('confined_space').notNull().default(false),
  corrosionProtection: boolean('corrosion_protection').notNull().default(false),
  dryRate: boolean('dry_rate').notNull().default(false),
  bonusDryRate: boolean('bonus_dry_rate').notNull().default(false),
  invoiceType: text('invoice_type').$type<'bhd' | 'bh' | 'hd' | 'h'>().notNull().default('bhd'),
  dismantlePriority: smallint('dismantle_priority'),
  handoverNo: text('handover_no').notNull().default(''),
  scaffoldType: text('scaffold_type').$type<'tower' | 'independent' | 'birdcage' | 'platform' | 'barricade'>().notNull().default('tower'),
  volumeM3: numeric('volume_m3', { precision: 12, scale: 3 }).notNull().default('0'),
  areaM2: numeric('area_m2', { precision: 12, scale: 3 }).notNull().default('0'),
  totalHeight: numeric('total_height', { precision: 8, scale: 3 }).notNull().default('0'),
  tons: numeric('tons', { precision: 12, scale: 3 }).notNull().default('0'),
  hireDays: integer('hire_days').notNull().default(1),
  budgetedManhours: numeric('budgeted_manhours', { precision: 12, scale: 3 }).notNull().default('0'),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

export const pmLabourBlocks = pgTable('pm_labour_blocks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  idx: integer('idx').notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
});
export const pmLabourSlots = pgTable('pm_labour_slots', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  blockId: uuid('block_id').notNull(),
  trade: text('trade').notNull(),
  shift: text('shift').$type<'day' | 'night'>().notNull().default('day'),
  qty: smallint('qty').notNull().default(1),
});
export const pmLabourDays = pgTable('pm_labour_days', {
  tenantId: uuid('tenant_id').notNull(),
  slotId: uuid('slot_id').notNull(),
  workDate: date('work_date').notNull(),
  hours: numeric('hours', { precision: 5, scale: 2 }).notNull().default('0'),
  nt: numeric('nt', { precision: 5, scale: 2 }).notNull().default('0'),
  ot: numeric('ot', { precision: 5, scale: 2 }).notNull().default('0'),
  dt: numeric('dt', { precision: 5, scale: 2 }).notNull().default('0'),
});

export const pmInsulationHeaders = pgTable('pm_insulation_headers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  insulationSpec: text('insulation_spec').notNull(),
  claddingSpec: text('cladding_spec'),
  wrappingSpec: text('wrapping_spec'),
  wrapQty: smallint('wrap_qty').notNull().default(0),
  thicknessMm: smallint('thickness_mm').notNull(),
  service: text('service').$type<'hot' | 'cold'>().notNull().default('hot'),
  scopeAction: text('scope_action').$type<'install_only' | 'remove_only' | 'remove_and_install'>().notNull().default('remove_and_install'),
  isConfined: boolean('is_confined').notNull().default(false),
  reuse: boolean('reuse').notNull().default(false),
  doubleTime: boolean('double_time').notNull().default(false),
});
export const pmInsulationItems = pgTable('pm_insulation_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  headerId: uuid('header_id').notNull(),
  kind: text('kind').$type<'piping' | 'equipment'>().notNull(),
  description: text('description').notNull().default(''),
  sectionType: text('section_type').notNull().default('straight'),
  nominalSize: text('nominal_size').notNull().default(''),
  shape: text('shape'),
  qty: numeric('qty', { precision: 10, scale: 3 }).notNull().default('1'),
  lengthM: numeric('length_m', { precision: 10, scale: 3 }),
  areaPerUnit: numeric('area_per_unit', { precision: 12, scale: 4 }),
  boxLengthM: numeric('box_length_m', { precision: 10, scale: 3 }),
  boxCircM: numeric('box_circ_m', { precision: 10, scale: 3 }),
  dims: jsonb('dims').$type<Record<string, string>>().notNull().default({}),
  areaM2: numeric('area_m2', { precision: 14, scale: 3 }).notNull().default('0'),
  volumeM3: numeric('volume_m3', { precision: 14, scale: 4 }).notNull().default('0'),
  budgetedManhours: numeric('budgeted_manhours', { precision: 12, scale: 3 }).notNull().default('0'),
});
export const pmCoatingHeaders = pgTable('pm_coating_headers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  cleaningSite: text('cleaning_site').$type<'yard' | 'site'>().notNull().default('site'),
  cleaningTypes: text('cleaning_types').array().notNull().default([]),
  pricingType: text('pricing_type').$type<'blast_only' | 'blast_and_paint'>().notNull().default('blast_and_paint'),
  application: text('application').$type<'brush' | 'roller' | 'spray'>(),
  paintSystem: text('paint_system'),
  coats: smallint('coats').notNull().default(3),
  qtyBlast: smallint('qty_blast').notNull().default(1),
  qtyPaint: smallint('qty_paint').notNull().default(1),
  clientAir: boolean('client_air').notNull().default(false),
  isConfined: boolean('is_confined').notNull().default(false),
  isInsulated: boolean('is_insulated').notNull().default(false),
  isFacility: boolean('is_facility').notNull().default(false),
});
export const pmCoatingItems = pgTable('pm_coating_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  headerId: uuid('header_id').notNull(),
  kind: text('kind').$type<'piping' | 'structural' | 'vessel'>().notNull(),
  section: text('section').notNull(),
  description: text('description').notNull().default(''),
  qty: numeric('qty', { precision: 10, scale: 3 }).notNull().default('1'),
  lengthM: numeric('length_m', { precision: 10, scale: 3 }),
  diameterInch: numeric('diameter_inch', { precision: 6, scale: 2 }),
  areaPerMetre: numeric('area_per_metre', { precision: 12, scale: 4 }),
  heightM: numeric('height_m', { precision: 8, scale: 3 }),
  widthM: numeric('width_m', { precision: 8, scale: 3 }),
  manualArea: numeric('manual_area', { precision: 14, scale: 3 }),
  dims: jsonb('dims').$type<Record<string, string>>().notNull().default({}),
  areaM2: numeric('area_m2', { precision: 14, scale: 3 }).notNull().default('0'),
  cleanManhours: numeric('clean_manhours', { precision: 12, scale: 3 }).notNull().default('0'),
  coatManhours: numeric('coat_manhours', { precision: 12, scale: 3 }).notNull().default('0'),
});
export const pmPublicHolidays = pgTable('pm_public_holidays', {
  tenantId: uuid('tenant_id').notNull(),
  day: date('day').notNull(),
  name: text('name').notNull().default(''),
});

export const pmPricingVersions = pgTable('pm_pricing_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  version: integer('version').notNull(),
  kind: text('kind').$type<'estimate' | 'invoice' | 'admin'>().notNull().default('estimate'),
  catalogueId: uuid('catalogue_id'),
  total: numeric('total', { precision: 16, scale: 2 }).notNull(),
  grossTotal: numeric('gross_total', { precision: 16, scale: 2 }).notNull(),
  errors: jsonb('errors').$type<string[]>().notNull().default([]),
  scopeSnapshot: jsonb('scope_snapshot').$type<Record<string, unknown>>().notNull().default({}),
  scopeHash: text('scope_hash').notNull().default(''),
  reason: text('reason').notNull().default(''),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmPricingLines = pgTable('pm_pricing_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  versionId: uuid('version_id').notNull(),
  lineNo: integer('line_no').notNull(),
  discipline: text('discipline').$type<PmDiscipline>().notNull(),
  lineType: text('line_type').$type<'material' | 'labour' | 'other'>().notNull(),
  scopeItemId: uuid('scope_item_id'),
  rateItemId: uuid('rate_item_id'),
  code: text('code').notNull().default(''),
  rateKey: text('rate_key').notNull(),
  category: text('category').notNull().default(''),
  description: text('description').notNull().default(''),
  qty: numeric('qty', { precision: 18, scale: 6 }).notNull(),
  unit: text('unit').notNull().default(''),
  unitPrice: numeric('unit_price', { precision: 14, scale: 4 }).notNull(),
  total: numeric('total', { precision: 16, scale: 2 }).notNull(),
  phase: text('phase').$type<'build' | 'hire' | 'dismantle'>(),
  included: boolean('included').notNull().default(true),
});

export type PmApprovalKind = 'scope' | 'financial' | 'invoice' | 'po_cancellation';
export const pmApprovalRequests = pgTable('pm_approval_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  kind: text('kind').$type<PmApprovalKind>().notNull(),
  status: text('status').$type<'pending' | 'in_progress' | 'approved' | 'rejected' | 'cancelled'>().notNull().default('pending'),
  triggerReason: text('trigger_reason').notNull().default(''),
  triggerDetail: jsonb('trigger_detail').$type<Record<string, unknown>>().notNull().default({}),
  pricingVersionId: uuid('pricing_version_id'),
  total: numeric('total', { precision: 16, scale: 2 }),
  submittedBy: uuid('submitted_by').notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  lastRemindedAt: timestamp('last_reminded_at', { withTimezone: true }),
});
export type PmStepRole = 'tier1' | 'tier2' | 'supervisor' | 'requestor' | 'planner' | 'budget_owner';
export const pmApprovalSteps = pgTable('pm_approval_steps', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  requestId: uuid('request_id').notNull(),
  sequence: smallint('sequence').notNull(),
  role: text('role').$type<PmStepRole>().notNull(),
  approverId: uuid('approver_id'),
  status: text('status').$type<'pending' | 'signed' | 'rejected' | 'cancelled'>().notNull().default('pending'),
  actedBy: uuid('acted_by'),
  actedAt: timestamp('acted_at', { withTimezone: true }),
  viaDelegation: boolean('via_delegation').notNull().default(false),
  conflictReason: text('conflict_reason').notNull().default(''),
  verification: text('verification').$type<'none' | 'pin'>().notNull().default('none'),
  verificationOk: boolean('verification_ok'),
  pinAttempts: smallint('pin_attempts').notNull().default(0),
  overrideReason: text('override_reason').notNull().default(''),
  notes: text('notes').notNull().default(''),
});

export const pmClientPos = pgTable('pm_client_pos', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  poNumber: text('po_number').notNull(),
  prNumber: text('pr_number').notNull().default(''),
  workOrder: text('work_order').notNull().default(''),
  operation: text('operation').notNull().default(''),
  functionalLocation: text('functional_location').notNull().default(''),
  scopeOfWork: text('scope_of_work').notNull().default(''),
  scopeType: text('scope_type').$type<'scaffolding' | 'insulation' | 'coatings'>(),
  unitId: uuid('unit_id'),
  total: numeric('total', { precision: 16, scale: 2 }).notNull().default('0'),
  poVersion: smallint('po_version').notNull().default(1),
  poType: text('po_type').$type<'new' | 'changed' | 'cancelled'>().notNull().default('new'),
  priority: smallint('priority'),
  plannedStart: date('planned_start'),
  plannedEnd: date('planned_end'),
  jobId: uuid('job_id'),
  remittedTotal: numeric('remitted_total', { precision: 16, scale: 2 }),
  createdBy: uuid('created_by').notNull(),
  ...timestamps,
});

// ---------------------------------------------------------------- planning (0021)

export const pmPeople = pgTable('pm_people', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  siteId: uuid('site_id').notNull(),
  employeeNo: text('employee_no').notNull().default(''),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  nationalId: text('national_id'),
  badgeNo: text('badge_no'),
  trade: text('trade').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});
export const pmCrews = pgTable('pm_crews', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  siteId: uuid('site_id').notNull(),
  unitId: uuid('unit_id'),
  name: text('name').notNull(),
  leadPersonId: uuid('lead_person_id'),
  workType: text('work_type').$type<'maintenance' | 'shutdown' | 'project'>().notNull().default('maintenance'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmCrewMembers = pgTable('pm_crew_members', {
  tenantId: uuid('tenant_id').notNull(),
  crewId: uuid('crew_id').notNull(),
  personId: uuid('person_id').notNull(),
  role: text('role').notNull().default('member'),
});
export type PmPhase = 'erect' | 'dismantle' | 'remove' | 'replace' | 'blast' | 'paint' | 'modification';
export const pmActivityGroups = pgTable('pm_activity_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  phase: text('phase').$type<PmPhase>().notNull(),
  sequence: smallint('sequence').notNull(),
  windowStart: date('window_start'),
  windowEnd: date('window_end'),
  windowPackDate: date('window_pack_date'),
});
export const pmActivities = pgTable('pm_activities', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  groupId: uuid('group_id').notNull(),
  jobId: uuid('job_id').notNull(),
  scopeItemType: text('scope_item_type').$type<'scaffold' | 'insulation_item' | 'coating_item' | 'labour_block' | 'manual'>().notNull(),
  scopeItemId: uuid('scope_item_id'),
  label: text('label').notNull().default(''),
  quantity: text('quantity').notNull().default(''),
  budgetHours: numeric('budget_hours', { precision: 12, scale: 2 }).notNull().default('0'),
  plannedStart: date('planned_start'),
  plannedEnd: date('planned_end'),
  outsideWindow: boolean('outside_window').notNull().default(false),
  planStatus: text('plan_status').$type<'' | 'planned' | 'active' | 'hold' | 'done' | 'cancelled'>().notNull().default(''),
  plannedHours: numeric('planned_hours', { precision: 10, scale: 2 }),
  permitRequired: boolean('permit_required').notNull().default(false),
  planNote: text('plan_note').notNull().default(''),
  crewId: uuid('crew_id'),
  planOrder: integer('plan_order').notNull().default(0),
  clientPoId: uuid('client_po_id'),
  isActive: boolean('is_active').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmServiceAgreements = pgTable('pm_service_agreements', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull(),
  groupId: uuid('group_id').notNull(),
  status: text('status').$type<'sa' | 'sna'>().notNull(),
  note: text('note').notNull().default(''),
  onDate: date('on_date').notNull().default(sql`current_date`),
  source: text('source').$type<'reported' | 'system' | 'pack'>().notNull().default('reported'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmProgress = pgTable('pm_progress', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull(),
  activityId: uuid('activity_id').notNull(),
  percent: smallint('percent').notNull(),
  hours: numeric('hours', { precision: 8, scale: 1 }).notNull().default('0'),
  note: text('note').notNull().default(''),
  onDate: date('on_date').notNull().default(sql`current_date`),
  source: text('source').$type<'reported' | 'system'>().notNull().default('reported'),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmHindrances = pgTable('pm_hindrances', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  activityId: uuid('activity_id').notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  startTime: text('start_time'),
  endTime: text('end_time'),
  reason: text('reason').notNull(),
  note: text('note').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmPackUploads = pgTable('pm_pack_uploads', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  siteId: uuid('site_id').notNull(),
  filename: text('filename').notNull(),
  fileHash: text('file_hash').notNull(),
  packDate: date('pack_date').notNull(),
  t0Monday: date('t0_monday').notNull(),
  status: text('status').$type<'analysed' | 'committed'>().notNull().default('analysed'),
  rowsTotal: integer('rows_total').notNull().default(0),
  rowsPlannable: integer('rows_plannable').notNull().default(0),
  warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  committedAt: timestamp('committed_at', { withTimezone: true }),
});
export const pmPackRows = pgTable('pm_pack_rows', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  uploadId: uuid('upload_id').notNull(),
  diffKey: text('diff_key').notNull(),
  workOrder: text('work_order').notNull(),
  operation: text('operation').notNull().default(''),
  controlKey: text('control_key').notNull().default(''),
  workCentre: text('work_centre').notNull().default(''),
  functionalLocation: text('functional_location').notNull().default(''),
  earliestStart: date('earliest_start'),
  earliestEnd: date('earliest_end'),
  shortText: text('short_text').notNull().default(''),
  priority: text('priority').notNull().default(''),
  prNumber: text('pr_number').notNull().default(''),
  poNumber: text('po_number').notNull().default(''),
  status: text('status').array().notNull().default([]),
  raw: jsonb('raw').$type<Record<string, string>>().notNull().default({}),
  plannable: boolean('plannable').notNull().default(true),
  bucket: text('bucket').notNull().default('none'),
  diffKind: text('diff_kind').$type<'new' | 'changed' | 'unchanged' | 'reopened' | 'ambiguous'>().notNull().default('new'),
  changes: text('changes').array().notNull().default([]),
  jobId: uuid('job_id'),
  match: text('match').$type<'none' | 'linked' | 'suggested' | 'ambiguous' | 'manual' | 'no_job_ok'>().notNull().default('none'),
  discipline: text('discipline').$type<'scaffolding' | 'insulation' | 'coatings'>(),
  phase: text('phase'),
  phaseStatus: text('phase_status').notNull().default('no_word'),
});
export const pmPackLines = pgTable('pm_pack_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  siteId: uuid('site_id').notNull(),
  diffKey: text('diff_key').notNull(),
  state: text('state').$type<'open' | 'deleted' | 'retired'>().notNull().default('open'),
  workOrder: text('work_order').notNull(),
  operation: text('operation').notNull().default(''),
  earliestStart: date('earliest_start'),
  earliestEnd: date('earliest_end'),
  priority: text('priority').notNull().default(''),
  functionalLocation: text('functional_location').notNull().default(''),
  shortText: text('short_text').notNull().default(''),
  status: text('status').array().notNull().default([]),
  bucket: text('bucket').notNull().default('none'),
  jobId: uuid('job_id'),
  phase: text('phase'),
  firstSeen: date('first_seen').notNull(),
  lastSeen: date('last_seen').notNull(),
  jobPick: uuid('job_pick'),
  jobPickNone: boolean('job_pick_none').notNull().default(false),
  disciplinePick: text('discipline_pick').$type<'scaffolding' | 'insulation' | 'coatings'>(),
  phasePick: text('phase_pick'),
  poPick: text('po_pick').notNull().default(''),
  decision: text('decision').$type<'undecided' | 'sa' | 'sna'>().notNull().default('undecided'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  planHours: numeric('plan_hours', { precision: 10, scale: 2 }),
  planQuantity: numeric('plan_quantity', { precision: 14, scale: 3 }),
  completionValidatedAt: timestamp('completion_validated_at', { withTimezone: true }),
  completionValidatedBy: uuid('completion_validated_by'),
  completionNote: text('completion_note').notNull().default(''),
});
export const pmPackFindings = pgTable('pm_pack_findings', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  lineId: uuid('line_id').notNull(),
  code: text('code').notNull(),
  severity: text('severity').$type<'block' | 'review' | 'info'>().notNull(),
  lifetime: text('lifetime').$type<'event' | 'condition'>().notNull(),
  state: text('state').$type<'open' | 'accepted' | 'rejected' | 'resolved' | 'stale'>().notNull().default('open'),
  dedupKey: text('dedup_key').notNull(),
  summary: text('summary').notNull().default(''),
  firstRaised: date('first_raised').notNull(),
  lastSeen: date('last_seen').notNull(),
  answeredBy: uuid('answered_by'),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
  answerNote: text('answer_note').notNull().default(''),
});

// ---------------------------------------------------------------- execution (0022)

export const pmLabourActuals = pgTable('pm_labour_actuals', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  slotId: uuid('slot_id').notNull(),
  workDate: date('work_date').notNull(),
  seat: smallint('seat').notNull(),
  personId: uuid('person_id'),
  nt: numeric('nt', { precision: 5, scale: 2 }).notNull().default('0'),
  ot: numeric('ot', { precision: 5, scale: 2 }).notNull().default('0'),
  dt: numeric('dt', { precision: 5, scale: 2 }).notNull().default('0'),
  total: numeric('total', { precision: 5, scale: 2 }).generatedAlwaysAs(sql`nt + ot + dt`),
  startTime: text('start_time'),
  finishTime: text('finish_time'),
  source: text('source').$type<'' | 'manual' | 'gate' | 'import'>().notNull().default(''),
  overridden: boolean('overridden').notNull().default(false),
  isCover: boolean('is_cover').notNull().default(false),
  diaryNo: text('diary_no').notNull().default(''),
  gateHours: numeric('gate_hours', { precision: 6, scale: 2 }),
  importNt: numeric('import_nt', { precision: 5, scale: 2 }),
  importOt: numeric('import_ot', { precision: 5, scale: 2 }),
  importDt: numeric('import_dt', { precision: 5, scale: 2 }),
  importTotal: numeric('import_total', { precision: 5, scale: 2 }),
  clockIn: text('clock_in'),
  clockOut: text('clock_out'),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmGateUploads = pgTable('pm_gate_uploads', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  filename: text('filename').notNull(),
  fileHash: text('file_hash').notNull(),
  rowsTotal: integer('rows_total').notNull().default(0),
  rowsCreated: integer('rows_created').notNull().default(0),
  rowsDuplicate: integer('rows_duplicate').notNull().default(0),
  rowsNoPerson: integer('rows_no_person').notNull().default(0),
  rowsError: integer('rows_error').notNull().default(0),
  warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmGateEvents = pgTable('pm_gate_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  uploadId: uuid('upload_id').notNull(),
  badge: text('badge').notNull(),
  personId: uuid('person_id'),
  matchStatus: text('match_status').$type<'matched' | 'no_person' | 'ambiguous'>().notNull().default('no_person'),
  firstName: text('first_name').notNull().default(''),
  lastName: text('last_name').notNull().default(''),
  transitDate: date('transit_date').notNull(),
  transitTime: text('transit_time').notNull(),
  direction: text('direction').$type<'entry' | 'exit'>().notNull(),
  terminal: text('terminal').notNull().default(''),
});
export const pmHoursImports = pgTable('pm_hours_imports', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  personId: uuid('person_id').notNull(),
  workDate: date('work_date').notNull(),
  nt: numeric('nt', { precision: 5, scale: 2 }).notNull().default('0'),
  ot: numeric('ot', { precision: 5, scale: 2 }).notNull().default('0'),
  dt: numeric('dt', { precision: 5, scale: 2 }).notNull().default('0'),
  publicHoliday: numeric('public_holiday', { precision: 5, scale: 2 }).notNull().default('0'),
  total: numeric('total', { precision: 5, scale: 2 }).notNull().default('0'),
  clockIn: text('clock_in').notNull().default(''),
  clockOut: text('clock_out').notNull().default(''),
  absence: text('absence').notNull().default(''),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull().defaultNow(),
  importedBy: uuid('imported_by').notNull(),
});
export const pmEquipment = pgTable('pm_equipment', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<'scaffolding' | 'vehicle' | 'tool' | 'machinery' | 'safety' | 'other'>().notNull().default('other'),
  status: text('status').$type<'available' | 'in_use' | 'maintenance' | 'retired'>().notNull().default('available'),
  siteId: uuid('site_id'),
  notes: text('notes').notNull().default(''),
});

// ---------------------------------------------------------------- invoicing (0023)

export interface PmJccLine {
  item: string;
  code: string;
  description: string;
  orderQty: string;
  unitCost: string;
  lineValue: string;
  deliveredQty: string;
  deliveredValue: string;
  source: 'priced' | 'manual' | 'none';
  qtyCapped: boolean;
  valueCapped: boolean;
}
export const pmJccs = pgTable('pm_jccs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  jobId: uuid('job_id').notNull(),
  clientPoId: uuid('client_po_id'),
  version: integer('version').notNull(),
  pricingVersionId: uuid('pricing_version_id'),
  lines: jsonb('lines').$type<PmJccLine[]>().notNull().default([]),
  unclaimable: jsonb('unclaimable').$type<{ code: string; description: string; total: string }[]>().notNull().default([]),
  claimedTotal: numeric('claimed_total', { precision: 16, scale: 2 }).notNull().default('0'),
  strandedValue: numeric('stranded_value', { precision: 16, scale: 2 }).notNull().default('0'),
  actualStart: date('actual_start'),
  actualEnd: date('actual_end'),
  status: text('status').$type<'draft' | 'issued' | 'accepted' | 'rejected'>().notNull().default('draft'),
  signedBy: uuid('signed_by'),
  signedAt: timestamp('signed_at', { withTimezone: true }),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decisionNote: text('decision_note').notNull().default(''),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export type PmOutgoing = 'new_calc' | 'new_calc_scope_change' | 'deviation_ours' | 'deviation_client' | 'final_sign_off' | 'scope_change' | 'filing';
export const pmTransmittals = pgTable('pm_transmittals', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  reference: text('reference').notNull(),
  siteId: uuid('site_id'),
  transmittalDate: date('transmittal_date').notNull().default(sql`current_date`),
  recipient: text('recipient').notNull().default(''),
  status: text('status').$type<'draft' | 'sent' | 'returned' | 'cancelled'>().notNull().default('draft'),
  notes: text('notes').notNull().default(''),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  createdBy: uuid('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmTransmittalLines = pgTable('pm_transmittal_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  transmittalId: uuid('transmittal_id').notNull(),
  jobId: uuid('job_id').notNull(),
  clientPoId: uuid('client_po_id'),
  workOrder: text('work_order').notNull().default(''),
  poNumber: text('po_number').notNull().default(''),
  description: text('description').notNull().default(''),
  unitNumber: text('unit_number').notNull().default(''),
  amount: numeric('amount', { precision: 16, scale: 2 }).notNull().default('0'),
  outgoing: text('outgoing').$type<PmOutgoing>().notNull(),
  incoming: text('incoming').$type<'service_entry' | 'deviation' | 'original_card' | 'scope_change_completed'>(),
  lineState: text('line_state').$type<'pending' | 'transmitted' | 'returned'>().notNull().default('pending'),
  returnedAt: timestamp('returned_at', { withTimezone: true }),
});
export const pmRemittances = pgTable('pm_remittances', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  document: text('document').notNull(),
  clearingDocument: text('clearing_document').notNull().default(''),
  poNumber: text('po_number').notNull().default(''),
  reference: text('reference').notNull().default(''),
  amountInclVat: numeric('amount_incl_vat', { precision: 16, scale: 2 }).notNull(),
  paymentDate: date('payment_date'),
  clientPoId: uuid('client_po_id'),
  status: text('status').$type<'applied' | 'unmatched' | 'discarded'>().notNull().default('unmatched'),
  importedBy: uuid('imported_by').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull().defaultNow(),
});
export const pmNotifications = pgTable('pm_notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  link: text('link').notNull().default(''),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type PmJob = typeof pmJobs.$inferSelect;
export type PmScaffold = typeof pmScaffolds.$inferSelect;
export type PmClientPo = typeof pmClientPos.$inferSelect;
export type PmSite = typeof pmSites.$inferSelect;
export type PmUnit = typeof pmUnits.$inferSelect;
export type PmRateItem = typeof pmRateItems.$inferSelect;
export type PmRateCatalogue = typeof pmRateCatalogues.$inferSelect;
