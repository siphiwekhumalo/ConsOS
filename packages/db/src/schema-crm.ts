/**
 * CRM sales features (migration 0024): leads, campaigns, assignment rules,
 * opportunity contact roles and stage history, quotas and saved views.
 * A typed mirror of the SQL; the SQL migrations are the source of truth.
 */
import { bigint, boolean, date, integer, jsonb, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

type OpportunityStage = 'lead' | 'qualifying' | 'tendering' | 'submitted' | 'won' | 'lost' | 'no_bid';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export type LeadStatus = 'new' | 'working' | 'nurturing' | 'unqualified' | 'converted';
export type LeadRating = 'hot' | 'warm' | 'cold';

export const campaigns = pgTable('campaigns', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('other'),
  status: text('status').$type<'planned' | 'active' | 'completed' | 'aborted'>().notNull().default('planned'),
  startsOn: date('starts_on'),
  endsOn: date('ends_on'),
  budgetedCost: numeric('budgeted_cost', { precision: 18, scale: 2 }),
  actualCost: numeric('actual_cost', { precision: 18, scale: 2 }),
  expectedRevenue: numeric('expected_revenue', { precision: 18, scale: 2 }),
  description: text('description').notNull().default(''),
  ownerId: uuid('owner_id').notNull(),
  ...timestamps,
});

export const leads = pgTable('leads', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  leadNo: integer('lead_no').notNull(),
  fullName: text('full_name').notNull(),
  company: text('company').notNull(),
  jobTitle: text('job_title'),
  email: text('email'),
  phone: text('phone'),
  website: text('website'),
  sector: text('sector'),
  province: text('province'),
  source: text('source').notNull().default('other'),
  status: text('status').$type<LeadStatus>().notNull().default('new'),
  rating: text('rating').$type<LeadRating>(),
  estimatedValue: numeric('estimated_value', { precision: 18, scale: 2 }),
  description: text('description').notNull().default(''),
  ownerId: uuid('owner_id').notNull(),
  campaignId: uuid('campaign_id'),
  unqualifiedReason: text('unqualified_reason'),
  marketingOptOut: boolean('marketing_opt_out').notNull().default(false),
  convertedAt: timestamp('converted_at', { withTimezone: true }),
  convertedCustomerId: uuid('converted_customer_id'),
  convertedContactId: uuid('converted_contact_id'),
  convertedOpportunityId: uuid('converted_opportunity_id'),
  createdBy: uuid('created_by').notNull(),
  ...timestamps,
});

export const campaignMembers = pgTable('campaign_members', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  campaignId: uuid('campaign_id').notNull(),
  leadId: uuid('lead_id'),
  contactId: uuid('contact_id'),
  status: text('status').$type<'planned' | 'sent' | 'responded' | 'attended'>().notNull().default('sent'),
  respondedOn: date('responded_on'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const crmAssignmentRules = pgTable('crm_assignment_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  priority: integer('priority').notNull().default(100),
  sectors: text('sectors').array().notNull().default([]),
  provinces: text('provinces').array().notNull().default([]),
  sources: text('sources').array().notNull().default([]),
  assignees: uuid('assignees').array().notNull(),
  nextIndex: integer('next_index').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  ...timestamps,
});

export const opportunityContactRoles = pgTable('opportunity_contact_roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  opportunityId: uuid('opportunity_id').notNull(),
  contactId: uuid('contact_id').notNull(),
  role: text('role').notNull(),
  isPrimary: boolean('is_primary').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const opportunityStageHistory = pgTable('opportunity_stage_history', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull(),
  opportunityId: uuid('opportunity_id').notNull(),
  // opportunity_stage enum in SQL; typed text here to avoid a schema.ts import cycle.
  fromStage: text('from_stage').$type<OpportunityStage>(),
  toStage: text('to_stage').$type<OpportunityStage>().notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }),
  probability: integer('probability'),
  changedBy: uuid('changed_by'),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
});

export const salesQuotas = pgTable('sales_quotas', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  period: date('period').notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const crmSavedViews = pgTable('crm_saved_views', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  object: text('object').$type<'leads' | 'opportunities' | 'accounts'>().notNull(),
  name: text('name').notNull(),
  filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
  sort: text('sort'),
  ownerId: uuid('owner_id').notNull(),
  isShared: boolean('is_shared').notNull().default(false),
  ...timestamps,
});
