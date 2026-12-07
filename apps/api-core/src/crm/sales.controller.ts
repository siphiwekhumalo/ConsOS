import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx } from '@constructos/db';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, Permission, RequiresModule } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import type { Principal } from '../auth/auth.types';
import { LedgerService, ledgerError } from '../ledger/ledger.service';
import { splitCsvLine } from '../pm/work/rules';
import { OPEN_STAGES, STAGE_PROBABILITY } from './calc';
import { oppLabel } from './crm.controller';
import {
  applyFilters,
  assign,
  campaignResults,
  duplicates,
  forecast,
  forecastCategory,
  funnel,
  leadScore,
  lossReasons,
  months,
  parseLeadsCsv,
  velocity,
  winLoss,
  type DupCandidate,
  type ViewFilters,
} from './sales';

const L = schema.leads;
const CU = schema.customers;
const CT = schema.contacts;
const O = schema.opportunities;
const A = schema.crmActivities;
const CA = schema.campaigns;
const CM = schema.campaignMembers;
const R = schema.crmAssignmentRules;
const CR = schema.opportunityContactRoles;
const H = schema.opportunityStageHistory;
const Q = schema.salesQuotas;
const V = schema.crmSavedViews;
const USERS = schema.users;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const money = z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, 'amount as a decimal string');
const SECTORS = ['mining', 'petrochemical', 'power', 'manufacturing', 'infrastructure', 'government', 'commercial', 'other'] as const;
const PROVINCES = ['EC', 'FS', 'GP', 'KZN', 'LP', 'MP', 'NC', 'NW', 'WC'] as const;
const SOURCES = ['client_rfq', 'tender_bulletin', 'etender_portal', 'referral', 'repeat_client', 'website', 'trade_show', 'cold_call', 'campaign', 'other'] as const;
const OPP_SOURCES = new Set(['client_rfq', 'tender_bulletin', 'etender_portal', 'referral', 'repeat_client', 'other']);

const LeadBody = z.object({
  fullName: z.string().trim().min(1).max(200),
  company: z.string().trim().min(1).max(200),
  jobTitle: z.string().trim().max(100).nullable().optional(),
  email: z.string().trim().toLowerCase().email().max(200).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  website: z.string().trim().max(200).nullable().optional(),
  sector: z.enum(SECTORS).nullable().optional(),
  province: z.enum(PROVINCES).nullable().optional(),
  source: z.enum(SOURCES).optional(),
  rating: z.enum(['hot', 'warm', 'cold']).nullable().optional(),
  estimatedValue: money.nullable().optional(),
  description: z.string().trim().max(4000).optional(),
  ownerId: z.string().uuid().optional(),
  campaignId: z.string().uuid().nullable().optional(),
  marketingOptOut: z.boolean().optional(),
});
const LeadStatus = z.object({ status: z.enum(['new', 'working', 'nurturing', 'unqualified']), reason: z.string().trim().min(1).max(1000).optional() });
const Convert = z.object({
  /** Attach to an existing account (a duplicate found at conversion) or create one from the lead. */
  accountId: z.string().uuid().optional(),
  /** Attach to an existing contact on that account, or create one. */
  contactId: z.string().uuid().optional(),
  opportunity: z
    .object({ title: z.string().trim().min(1).max(200), estimatedValue: money.nullable().optional(), expectedAwardOn: isoDate.nullable().optional(), closingAt: z.string().datetime({ offset: true }).nullable().optional() })
    .nullable()
    .optional(),
});
const Mass = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), ownerId: z.string().uuid().optional(), status: z.enum(['working', 'nurturing']).optional() }).refine((v) => v.ownerId || v.status, 'Choose a new owner or status');
const CampaignBody = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(['email', 'event', 'trade_show', 'webinar', 'advertising', 'referral', 'site_visit_day', 'other']).optional(),
  status: z.enum(['planned', 'active', 'completed', 'aborted']).optional(),
  startsOn: isoDate.nullable().optional(),
  endsOn: isoDate.nullable().optional(),
  budgetedCost: money.nullable().optional(),
  actualCost: money.nullable().optional(),
  expectedRevenue: money.nullable().optional(),
  description: z.string().trim().max(4000).optional(),
  ownerId: z.string().uuid().optional(),
});
const Members = z.object({ leadIds: z.array(z.string().uuid()).max(2000).default([]), contactIds: z.array(z.string().uuid()).max(2000).default([]), status: z.enum(['planned', 'sent']).default('sent') });
const MemberPatch = z.object({ status: z.enum(['planned', 'sent', 'responded', 'attended']), respondedOn: isoDate.nullable().optional() });
const RuleBody = z.object({
  name: z.string().trim().min(1).max(120),
  priority: z.number().int().min(1).max(10000).optional(),
  sectors: z.array(z.enum(SECTORS)).max(20).optional(),
  provinces: z.array(z.enum(PROVINCES)).max(20).optional(),
  sources: z.array(z.enum(SOURCES)).max(20).optional(),
  assignees: z.array(z.string().uuid()).min(1).max(100),
  isActive: z.boolean().optional(),
});
const ContactRole = z.object({ contactId: z.string().uuid(), role: z.enum(['decision_maker', 'economic_buyer', 'technical_evaluator', 'influencer', 'procurement', 'site_contact', 'other']), isPrimary: z.boolean().optional() });
const Quotas = z.object({ quotas: z.array(z.object({ userId: z.string().uuid(), period: isoDate.refine((s) => s.endsWith('-01'), 'quota periods start on the 1st'), amount: money })).min(1).max(1000) });
const Filters = z
  .object({
    search: z.string().max(200).optional(),
    status: z.array(z.string().max(30)).max(20).optional(),
    stage: z.array(z.string().max(30)).max(20).optional(),
    owner: z.string().max(40).optional(),
    sector: z.array(z.string().max(30)).max(20).optional(),
    province: z.array(z.string().max(5)).max(20).optional(),
    source: z.array(z.string().max(30)).max(20).optional(),
    rating: z.array(z.string().max(10)).max(5).optional(),
    accountType: z.array(z.string().max(20)).max(5).optional(),
    forecastCategory: z.array(z.string().max(20)).max(5).optional(),
    minValue: money.optional(),
    maxValue: money.optional(),
    closingWithinDays: z.number().int().min(0).max(3650).optional(),
    idleDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict();
const ViewBody = z.object({ object: z.enum(['leads', 'opportunities', 'accounts']), name: z.string().trim().min(1).max(80), filters: Filters, sort: z.string().max(60).nullable().optional(), isShared: z.boolean().optional() });

const today = () => new Date().toISOString().slice(0, 10);
export const leadLabel = (n: number) => `LEAD-${String(n).padStart(4, '0')}`;
const parseFilters = (raw?: string): ViewFilters => {
  if (!raw) return {};
  try {
    const r = Filters.safeParse(JSON.parse(raw));
    if (r.success) return r.data;
  } catch {
    /* fall through */
  }
  throw new BadRequestException('filters must be a JSON object of known list-view filters');
};

/**
 * Sales features of the CRM: leads (with scoring, assignment, duplicates,
 * import and conversion), campaigns, opportunity contact roles and stage
 * history, the forecast against quotas, sales reports, and saved list views.
 */
@Controller('crm')
@RequiresModule('mod_crm')
export class CrmSalesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly ledger: LedgerService,
  ) {}

  // ================================================================ leads

  @Get('leads')
  @Permission('crm.view')
  leads(@CurrentUser() p: Principal, @Query('filters') rawFilters?: string, @Query('view') viewId?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const filters = viewId ? await this.viewFilters(tx, p, viewId, 'leads') : parseFilters(rawFilters);
      const [rows, acts, responses] = await Promise.all([
        tx.select({ l: L, ownerName: USERS.fullName, campaignName: CA.name }).from(L).innerJoin(USERS, eq(USERS.id, L.ownerId)).leftJoin(CA, eq(CA.id, L.campaignId)).orderBy(desc(L.updatedAt)).limit(5000),
        tx.select({ leadId: A.leadId, last: sql<string>`max(${A.occurredOn})::text`, recent: sql<number>`count(*) filter (where ${A.occurredOn} >= current_date - 30)::int` }).from(A).where(isNotNull(A.leadId)).groupBy(A.leadId),
        tx.select({ leadId: CM.leadId, n: sql<number>`count(*)::int` }).from(CM).where(and(isNotNull(CM.leadId), inArray(CM.status, ['responded', 'attended']))).groupBy(CM.leadId),
      ]);
      const actBy = new Map(acts.map((a) => [a.leadId, a]));
      const respBy = new Map(responses.map((r) => [r.leadId, r.n]));
      const all = rows.map(({ l, ownerName, campaignName }) => {
        const a = actBy.get(l.id);
        const s = leadScore(l, { recentActivities: a?.recent ?? 0, campaignResponses: respBy.get(l.id) ?? 0 });
        return {
          ...l,
          number: leadLabel(l.leadNo),
          ownerName,
          campaignName,
          lastActivity: a?.last ?? null,
          score: s.score,
          grade: s.grade,
          search: `${l.fullName} ${l.company} ${l.email ?? ''} ${l.phone ?? ''} ${leadLabel(l.leadNo)}`,
          value: l.estimatedValue,
        };
      });
      // By default, converted and unqualified leads are hidden unless the view asks for them.
      const effective = filters.status?.length ? filters : { ...filters, status: ['new', 'working', 'nurturing'] };
      return applyFilters(all, effective, p.userId).map(({ search: _s, value: _v, ...r }) => r);
    });
  }

  @Get('leads/:id')
  @Permission('crm.view')
  lead(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) => this.loadLead(tx, id));
  }

  /** Possible duplicates among accounts, contacts and leads, before creating or converting. */
  @Post('leads/check-duplicates')
  @HttpCode(200)
  @Permission('crm.view')
  checkDuplicates(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ company: z.string().trim().min(1).max(200), email: z.string().trim().max(200).nullable().optional(), excludeLeadId: z.string().uuid().optional() }))) body: { company: string; email?: string | null; excludeLeadId?: string }) {
    return this.db.forTenant(p.tenantId, async (tx) => duplicates({ company: body.company, email: body.email ?? null }, (await this.dupCandidates(tx)).filter((c) => c.id !== body.excludeLeadId)));
  }

  @Post('leads')
  @Permission('crm.edit')
  async addLead(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(LeadBody)) body: z.infer<typeof LeadBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const leadNo = await this.ledger.nextNo(tx, 'lead');
        const routed = body.ownerId ? null : await this.route(tx, { sector: body.sector ?? null, province: body.province ?? null, source: body.source ?? 'other' });
        const [l] = await tx
          .insert(L)
          .values({ ...body, description: body.description ?? '', source: body.source ?? 'other', ownerId: body.ownerId ?? routed?.ownerId ?? p.userId, tenantId: p.tenantId, leadNo, createdBy: p.userId })
          .returning();
        if (body.campaignId) await tx.insert(CM).values({ tenantId: p.tenantId, campaignId: body.campaignId, leadId: l!.id, status: 'responded', respondedOn: today() }).onConflictDoNothing();
        await this.audit(tx, p, 'lead.created', 'lead', l!.id, { number: leadLabel(leadNo), company: body.company, assignedBy: routed?.ruleName ?? null });
        return this.loadLead(tx, l!.id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Patch('leads/:id')
  @Permission('crm.edit')
  async updateLead(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(LeadBody.partial())) body: Partial<z.infer<typeof LeadBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const cur = await this.getLead(tx, id);
        await tx.update(L).set(body).where(eq(L.id, id));
        await this.audit(tx, p, 'lead.updated', 'lead', id, { number: leadLabel(cur.leadNo), fields: Object.keys(body), ...(body.ownerId && body.ownerId !== cur.ownerId ? { ownerFrom: cur.ownerId, ownerTo: body.ownerId } : {}) });
        return this.loadLead(tx, id);
      });
    } catch (err) {
      ledgerError(err, 'This lead is converted and can no longer change');
    }
  }

  @Post('leads/:id/status')
  @HttpCode(200)
  @Permission('crm.edit')
  async leadStatus(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(LeadStatus)) body: z.infer<typeof LeadStatus>) {
    if (body.status === 'unqualified' && !body.reason) throw new BadRequestException('Record why the lead is unqualified');
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const cur = await this.getLead(tx, id);
        await tx.update(L).set({ status: body.status, unqualifiedReason: body.status === 'unqualified' ? body.reason! : null }).where(eq(L.id, id));
        await this.audit(tx, p, `lead.${body.status}`, 'lead', id, { number: leadLabel(cur.leadNo), from: cur.status, reason: body.reason ?? null });
        return this.loadLead(tx, id);
      });
    } catch (err) {
      ledgerError(err, 'This lead is converted and can no longer change');
    }
  }

  /** Reassign or re-status many leads at once (list view bulk action). */
  @Post('leads/mass-update')
  @HttpCode(200)
  @Permission('crm.edit')
  massUpdate(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(Mass)) body: z.infer<typeof Mass>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx
        .update(L)
        .set({ ...(body.ownerId ? { ownerId: body.ownerId } : {}), ...(body.status ? { status: body.status } : {}) })
        .where(and(inArray(L.id, body.ids), inArray(L.status, ['new', 'working', 'nurturing'])))
        .returning({ id: L.id });
      await this.audit(tx, p, 'lead.mass_updated', 'lead', null, { count: rows.length, ownerId: body.ownerId ?? null, status: body.status ?? null });
      return { updated: rows.length, skipped: body.ids.length - rows.length };
    });
  }

  /** Bulk import from CSV: checks every line first (dryRun), then adds all or nothing. Assignment rules apply. */
  @Post('leads/import')
  @HttpCode(200)
  @Permission('crm.edit')
  importLeads(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ csv: z.string().min(1).max(5_000_000), dryRun: z.boolean().optional(), campaignId: z.string().uuid().nullable().optional() }))) body: { csv: string; dryRun?: boolean; campaignId?: string | null }) {
    const { rows, errors } = parseLeadsCsv(body.csv, (l) => splitCsvLine(l));
    return this.db.forTenant(p.tenantId, async (tx) => {
      const existing = await this.dupCandidates(tx);
      const flagged = rows.map((r) => ({ line: r.line, company: r.company, duplicates: duplicates(r, existing).filter((d) => d.match >= 80).length }));
      const summary = { rows: rows.length, errors, likelyDuplicates: flagged.filter((f) => f.duplicates).map((f) => `Line ${f.line}: ${f.company}`) };
      if (body.dryRun || errors.length) return { ...summary, applied: false, added: 0 };
      for (const r of rows) {
        const leadNo = await this.ledger.nextNo(tx, 'lead');
        const routed = await this.route(tx, r);
        const { line: _line, ...values } = r;
        const [l] = await tx
          .insert(L)
          .values({ ...values, tenantId: p.tenantId, leadNo, ownerId: routed?.ownerId ?? p.userId, createdBy: p.userId, campaignId: body.campaignId ?? null })
          .returning({ id: L.id });
        if (body.campaignId) await tx.insert(CM).values({ tenantId: p.tenantId, campaignId: body.campaignId, leadId: l!.id, status: 'sent' }).onConflictDoNothing();
      }
      await this.audit(tx, p, 'lead.imported', 'lead', null, { count: rows.length, campaignId: body.campaignId ?? null });
      return { ...summary, applied: true, added: rows.length };
    });
  }

  /**
   * Convert a qualified lead in one step: an account (new, or an existing
   * duplicate), a contact (new, or existing on that account) and optionally an
   * opportunity in qualifying. Its activities and campaign follow it.
   */
  @Post('leads/:id/convert')
  @HttpCode(200)
  @Permission('crm.edit')
  async convert(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Convert)) body: z.infer<typeof Convert>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await this.actor(tx, p);
        const lead = await this.getLead(tx, id);
        if (lead.status === 'converted') throw new BadRequestException('This lead is already converted');
        if (lead.status === 'unqualified') throw new BadRequestException('Reopen an unqualified lead before converting it');

        let accountId = body.accountId;
        if (accountId) {
          const [acc] = await tx.select({ id: CU.id, type: CU.accountType }).from(CU).where(eq(CU.id, accountId));
          if (!acc) throw new NotFoundException('Account not found');
          if (acc.type === 'prospect') await tx.update(CU).set({ accountType: 'customer' }).where(eq(CU.id, accountId));
        } else {
          const [acc] = await tx
            .insert(CU)
            .values({ tenantId: p.tenantId, name: lead.company, email: null, phone: lead.phone, sector: lead.sector, province: lead.province, website: lead.website, accountManagerId: lead.ownerId, accountType: 'prospect' })
            .returning({ id: CU.id });
          accountId = acc!.id;
        }

        let contactId = body.contactId;
        if (contactId) {
          const [c] = await tx.select({ customerId: CT.customerId }).from(CT).where(eq(CT.id, contactId));
          if (!c || c.customerId !== accountId) throw new BadRequestException('That contact belongs to another account');
        } else {
          const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(CT).where(eq(CT.customerId, accountId))) as [{ n: number }];
          const [c] = await tx
            .insert(CT)
            .values({ tenantId: p.tenantId, customerId: accountId, fullName: lead.fullName, jobTitle: lead.jobTitle, email: lead.email, phone: lead.phone, isPrimary: n === 0, marketingOptOut: lead.marketingOptOut })
            .returning({ id: CT.id });
          contactId = c!.id;
        }

        let opportunityId: string | null = null;
        if (body.opportunity) {
          const oppNo = await this.ledger.nextNo(tx, 'opportunity');
          const [o] = await tx
            .insert(O)
            .values({
              tenantId: p.tenantId,
              oppNo,
              customerId: accountId,
              contactId,
              title: body.opportunity.title,
              description: lead.description,
              stage: 'qualifying',
              probability: STAGE_PROBABILITY.qualifying,
              source: OPP_SOURCES.has(lead.source) ? lead.source : 'other',
              estimatedValue: body.opportunity.estimatedValue ?? lead.estimatedValue,
              expectedAwardOn: body.opportunity.expectedAwardOn ?? null,
              closingAt: body.opportunity.closingAt ? new Date(body.opportunity.closingAt) : null,
              ownerId: lead.ownerId,
              campaignId: lead.campaignId,
              leadId: lead.id,
              createdBy: p.userId,
            })
            .returning({ id: O.id });
          opportunityId = o!.id;
          await tx.insert(CR).values({ tenantId: p.tenantId, opportunityId, contactId, role: 'decision_maker', isPrimary: true });
        }

        // The lead's history moves with it: activities and campaign membership.
        await tx.update(A).set({ customerId: accountId, contactId, opportunityId: opportunityId ?? undefined }).where(eq(A.leadId, id));
        const memberships = await tx.select({ id: CM.id, campaignId: CM.campaignId }).from(CM).where(eq(CM.leadId, id));
        for (const m of memberships) {
          const [dupe] = await tx.select({ id: CM.id }).from(CM).where(and(eq(CM.campaignId, m.campaignId), eq(CM.contactId, contactId)));
          if (dupe) await tx.delete(CM).where(eq(CM.id, m.id));
          else await tx.update(CM).set({ leadId: null, contactId }).where(eq(CM.id, m.id));
        }
        await tx
          .update(L)
          .set({ status: 'converted', convertedAt: new Date(), convertedCustomerId: accountId, convertedContactId: contactId, convertedOpportunityId: opportunityId })
          .where(eq(L.id, id));
        await this.audit(tx, p, 'lead.converted', 'lead', id, { number: leadLabel(lead.leadNo), accountId, contactId, opportunityId, existingAccount: !!body.accountId });
        return { leadId: id, accountId, contactId, opportunityId };
      });
    } catch (err) {
      ledgerError(err, `An account called that already exists. Pick it as the existing account instead.`);
    }
  }

  // ================================================================ opportunity extras

  @Get('opportunities/:id/insights')
  @Permission('crm.view')
  insights(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [o] = await tx.select().from(O).where(eq(O.id, id));
      if (!o) throw new NotFoundException('Opportunity not found');
      const [roles, history, contacts, [campaign]] = await Promise.all([
        tx.select({ r: CR, fullName: CT.fullName, jobTitle: CT.jobTitle, email: CT.email, phone: CT.phone }).from(CR).innerJoin(CT, eq(CT.id, CR.contactId)).where(eq(CR.opportunityId, id)).orderBy(desc(CR.isPrimary), asc(CT.fullName)),
        tx.select({ h: H, by: USERS.fullName }).from(H).leftJoin(USERS, eq(USERS.id, H.changedBy)).where(eq(H.opportunityId, id)).orderBy(asc(H.changedAt), asc(H.id)),
        tx.select({ id: CT.id, fullName: CT.fullName, jobTitle: CT.jobTitle }).from(CT).where(eq(CT.customerId, o.customerId)).orderBy(asc(CT.fullName)),
        o.campaignId ? tx.select({ id: CA.id, name: CA.name }).from(CA).where(eq(CA.id, o.campaignId)) : Promise.resolve([]),
      ]);
      const stages = history.map((x, i) => ({
        ...x.h,
        by: x.by,
        daysInStage: Math.round(((history[i + 1] ? new Date(history[i + 1]!.h.changedAt) : o.closedAt ? new Date(o.closedAt) : new Date()).getTime() - new Date(x.h.changedAt).getTime()) / 86_400_000),
      }));
      return {
        forecastCategory: forecastCategory(o.stage, o.forecastCategory),
        nextStep: o.nextStep,
        campaign: campaign ?? null,
        contactRoles: roles.map((r) => ({ ...r.r, fullName: r.fullName, jobTitle: r.jobTitle, email: r.email, phone: r.phone })),
        accountContacts: contacts,
        history: stages,
        ageDays: Math.round(((o.closedAt ? new Date(o.closedAt) : new Date()).getTime() - new Date(o.createdAt).getTime()) / 86_400_000),
      };
    });
  }

  @Post('opportunities/:id/contact-roles')
  @Permission('crm.edit')
  async addContactRole(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ContactRole)) body: z.infer<typeof ContactRole>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [o] = await tx.select({ customerId: O.customerId }).from(O).where(eq(O.id, id));
        if (!o) throw new NotFoundException('Opportunity not found');
        const [c] = await tx.select({ customerId: CT.customerId }).from(CT).where(eq(CT.id, body.contactId));
        if (!c) throw new NotFoundException('Contact not found');
        if (c.customerId !== o.customerId) {
          // Contacts at a parent or subsidiary account may play a role too.
          const [rel] = await tx.select({ id: CU.id }).from(CU).where(and(eq(CU.id, c.customerId), or(eq(CU.parentId, o.customerId), sql`${CU.id} = (select parent_id from customers where id = ${o.customerId})`)));
          if (!rel) throw new BadRequestException('Pick a contact from this account or a related account');
        }
        if (body.isPrimary) await tx.update(CR).set({ isPrimary: false }).where(eq(CR.opportunityId, id));
        const [row] = await tx.insert(CR).values({ ...body, isPrimary: body.isPrimary ?? false, opportunityId: id, tenantId: p.tenantId }).returning();
        return row;
      });
    } catch (err) {
      ledgerError(err, 'This contact already has a role on the opportunity');
    }
  }

  @Delete('contact-roles/:roleId')
  @Permission('crm.edit')
  removeContactRole(@CurrentUser() p: Principal, @Param('roleId', ParseUUIDPipe) roleId: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [r] = await tx.delete(CR).where(eq(CR.id, roleId)).returning({ id: CR.id });
      if (!r) throw new NotFoundException('Contact role not found');
      return { ok: true };
    });
  }

  // ================================================================ tasks

  /** Open follow-ups assigned to me (or raised by me and unassigned), soonest first. */
  @Get('tasks')
  @Permission('crm.view')
  tasks(@CurrentUser() p: Principal, @Query('scope') scope?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const mine = or(eq(A.assignedTo, p.userId), and(sql`${A.assignedTo} is null`, eq(A.createdBy, p.userId)));
      const rows = await tx
        .select({ a: A, customerName: CU.name, leadCompany: L.company, leadName: L.fullName, assignee: USERS.fullName })
        .from(A)
        .leftJoin(CU, eq(CU.id, A.customerId))
        .leftJoin(L, eq(L.id, A.leadId))
        .leftJoin(USERS, eq(USERS.id, sql`coalesce(${A.assignedTo}, ${A.createdBy})`))
        .where(and(isNotNull(A.followUpOn), eq(A.followUpDone, false), scope === 'all' ? undefined : mine))
        .orderBy(asc(A.followUpOn))
        .limit(500);
      return rows.map((r) => ({ ...r.a, customerName: r.customerName, leadLabel: r.leadCompany ? `${r.leadName} (${r.leadCompany})` : null, assignee: r.assignee, overdue: r.a.followUpOn! < today() }));
    });
  }

  // ================================================================ campaigns

  @Get('campaigns')
  @Permission('crm.view')
  campaigns(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [rows, members, leads, opps] = await Promise.all([
        tx.select({ c: CA, ownerName: USERS.fullName }).from(CA).innerJoin(USERS, eq(USERS.id, CA.ownerId)).orderBy(desc(CA.startsOn), asc(CA.name)),
        tx.select({ campaignId: CM.campaignId, status: CM.status, leadId: CM.leadId }).from(CM),
        tx.select({ campaignId: L.campaignId, status: L.status }).from(L).where(isNotNull(L.campaignId)),
        tx.select({ campaignId: O.campaignId, stage: O.stage, estimatedValue: O.estimatedValue, awardedValue: O.awardedValue }).from(O).where(isNotNull(O.campaignId)),
      ]);
      return rows.map(({ c, ownerName }) => ({
        ...c,
        ownerName,
        results: campaignResults(c, members.filter((m) => m.campaignId === c.id), leads.filter((l) => l.campaignId === c.id), opps.filter((o) => o.campaignId === c.id)),
      }));
    });
  }

  @Get('campaigns/:id')
  @Permission('crm.view')
  campaign(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) => this.loadCampaign(tx, id));
  }

  @Post('campaigns')
  @Permission('crm.edit')
  async addCampaign(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(CampaignBody)) body: z.infer<typeof CampaignBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [c] = await tx.insert(CA).values({ ...body, description: body.description ?? '', ownerId: body.ownerId ?? p.userId, tenantId: p.tenantId }).returning();
        await this.audit(tx, p, 'campaign.created', 'campaign', c!.id, { name: body.name });
        return this.loadCampaign(tx, c!.id);
      });
    } catch (err) {
      ledgerError(err, 'A campaign with this name already exists');
    }
  }

  @Patch('campaigns/:id')
  @Permission('crm.edit')
  async updateCampaign(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(CampaignBody.partial())) body: Partial<z.infer<typeof CampaignBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [c] = await tx.update(CA).set(body).where(eq(CA.id, id)).returning({ id: CA.id });
        if (!c) throw new NotFoundException('Campaign not found');
        await this.audit(tx, p, 'campaign.updated', 'campaign', id, { fields: Object.keys(body) });
        return this.loadCampaign(tx, id);
      });
    } catch (err) {
      ledgerError(err, 'A campaign with this name already exists');
    }
  }

  /** Add leads and contacts; people who opted out of marketing are skipped and counted. */
  @Post('campaigns/:id/members')
  @HttpCode(200)
  @Permission('crm.edit')
  addMembers(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Members)) body: z.infer<typeof Members>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await this.loadCampaign(tx, id);
      const leads = body.leadIds.length ? await tx.select({ id: L.id, out: L.marketingOptOut }).from(L).where(inArray(L.id, body.leadIds)) : [];
      const contacts = body.contactIds.length ? await tx.select({ id: CT.id, out: CT.marketingOptOut }).from(CT).where(inArray(CT.id, body.contactIds)) : [];
      const values = [
        ...leads.filter((l) => !l.out).map((l) => ({ tenantId: p.tenantId, campaignId: id, leadId: l.id, status: body.status })),
        ...contacts.filter((c) => !c.out).map((c) => ({ tenantId: p.tenantId, campaignId: id, contactId: c.id, status: body.status })),
      ];
      const added = values.length ? await tx.insert(CM).values(values).onConflictDoNothing().returning({ id: CM.id }) : [];
      return { added: added.length, alreadyMembers: values.length - added.length, optedOut: [...leads, ...contacts].filter((x) => x.out).length, notFound: body.leadIds.length + body.contactIds.length - leads.length - contacts.length };
    });
  }

  @Patch('campaign-members/:memberId')
  @Permission('crm.edit')
  updateMember(@CurrentUser() p: Principal, @Param('memberId', ParseUUIDPipe) memberId: string, @Body(new ZodBodyPipe(MemberPatch)) body: z.infer<typeof MemberPatch>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const responded = body.status === 'responded' || body.status === 'attended';
      const [m] = await tx.update(CM).set({ status: body.status, respondedOn: responded ? body.respondedOn ?? today() : null }).where(eq(CM.id, memberId)).returning();
      if (!m) throw new NotFoundException('Campaign member not found');
      return m;
    });
  }

  @Delete('campaign-members/:memberId')
  @Permission('crm.edit')
  removeMember(@CurrentUser() p: Principal, @Param('memberId', ParseUUIDPipe) memberId: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [m] = await tx.delete(CM).where(eq(CM.id, memberId)).returning({ id: CM.id });
      if (!m) throw new NotFoundException('Campaign member not found');
      return { ok: true };
    });
  }

  // ================================================================ forecast and quotas

  /** Monthly forecast (closed, commit, best case, pipeline) against quota, for the team and each person. */
  @Get('forecast')
  @Permission('crm.view')
  forecastView(@CurrentUser() p: Principal, @Query('from') from?: string, @Query('months') count?: string) {
    const start = /^\d{4}-\d{2}$/.test(from ?? '') ? `${from}-01` : `${today().slice(0, 7)}-01`;
    const n = Math.min(Math.max(Number(count) || 3, 1), 12);
    const periods = months(start, n);
    const end = months(start, n + 1)[n]!;
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [opps, quotas, people] = await Promise.all([
        tx.select().from(O).limit(20000),
        tx.select({ userId: Q.userId, period: Q.period, amount: Q.amount }).from(Q).where(and(gte(Q.period, start), lt(Q.period, end))),
        tx.select({ id: USERS.id, fullName: USERS.fullName }).from(USERS).where(and(eq(USERS.isActive, true), sql`${USERS.role} <> 'client'`)),
      ]);
      const ownerIds = [...new Set([...opps.filter((o) => o.stage !== 'lost' && o.stage !== 'no_bid').map((o) => o.ownerId), ...quotas.map((q) => q.userId)])];
      const f = forecast(opps, quotas, periods, ownerIds);
      const name = new Map(people.map((u) => [u.id, u.fullName]));
      return {
        ...f,
        owners: f.owners.map((o) => ({ ...o, ownerName: name.get(o.ownerId) ?? 'Former user' })).sort((a, b) => a.ownerName.localeCompare(b.ownerName)),
        undated: opps.filter((o) => f.undated.includes(o.id)).map((o) => ({ id: o.id, number: oppLabel(o.oppNo), title: o.title, ownerName: name.get(o.ownerId) ?? '' })),
      };
    });
  }

  @Get('quotas')
  @Permission('crm.view')
  quotas(@CurrentUser() p: Principal, @Query('year') year?: string) {
    const y = /^\d{4}$/.test(year ?? '') ? year! : today().slice(0, 4);
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [rows, people] = await Promise.all([
        tx.select().from(Q).where(and(gte(Q.period, `${y}-01-01`), lt(Q.period, `${Number(y) + 1}-01-01`))),
        tx.select({ id: USERS.id, fullName: USERS.fullName, role: USERS.role }).from(USERS).where(and(eq(USERS.isActive, true), inArray(USERS.role, ['owner', 'admin', 'project_manager', 'finance']))).orderBy(asc(USERS.fullName)),
      ]);
      return { year: y, people, quotas: rows.map((q) => ({ userId: q.userId, period: q.period, amount: q.amount })) };
    });
  }

  @Put('quotas')
  @Permission('crm.quotas')
  setQuotas(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(Quotas)) body: z.infer<typeof Quotas>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      for (const q of body.quotas) {
        await tx
          .insert(Q)
          .values({ ...q, tenantId: p.tenantId })
          .onConflictDoUpdate({ target: [Q.tenantId, Q.userId, Q.period], set: { amount: q.amount } });
      }
      await this.audit(tx, p, 'quota.set', 'quota', null, { count: body.quotas.length, periods: [...new Set(body.quotas.map((q) => q.period))].sort() });
      return { saved: body.quotas.length };
    });
  }

  // ================================================================ reports

  @Get('reports')
  @Permission('crm.view')
  reports(@CurrentUser() p: Principal, @Query('from') from?: string) {
    const since = /^\d{4}-\d{2}-\d{2}$/.test(from ?? '') ? from! : `${Number(today().slice(0, 4)) - 1}${today().slice(4)}`;
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [opps, history, leads, people] = await Promise.all([
        tx.select({ o: O, sector: CU.sector }).from(O).innerJoin(CU, eq(CU.id, O.customerId)),
        tx.select({ opportunityId: H.opportunityId, toStage: H.toStage }).from(H).where(gte(H.changedAt, new Date(since))),
        tx.select({ source: L.source, status: L.status, createdAt: L.createdAt }).from(L).where(gte(L.createdAt, new Date(since))),
        tx.select({ id: USERS.id, fullName: USERS.fullName }).from(USERS),
      ]);
      const recent = opps.map((r) => ({ ...r.o, sector: r.sector })).filter((o) => !o.closedAt || new Date(o.closedAt) >= new Date(since));
      const name = new Map(people.map((u) => [u.id, u.fullName]));
      const bySource = new Map<string, { total: number; converted: number; unqualified: number }>();
      for (const l of leads) {
        const s = bySource.get(l.source) ?? { total: 0, converted: 0, unqualified: 0 };
        s.total++;
        if (l.status === 'converted') s.converted++;
        if (l.status === 'unqualified') s.unqualified++;
        bySource.set(l.source, s);
      }
      return {
        since,
        funnel: funnel(history),
        velocity: velocity(recent),
        winLoss: {
          source: winLoss(recent, 'source'),
          sector: winLoss(recent, 'sector'),
          competitor: winLoss(recent, 'competitor'),
          owner: winLoss(recent, 'ownerId').map((r) => ({ ...r, key: name.get(r.key) ?? r.key })),
        },
        lossReasons: lossReasons(recent),
        leadSources: [...bySource.entries()]
          .map(([source, s]) => ({ source, ...s, conversionRate: s.total ? ((s.converted / s.total) * 100).toFixed(1) : null }))
          .sort((a, b) => b.total - a.total),
        openByStage: OPEN_STAGES.map((stage) => ({ stage, count: opps.filter((r) => r.o.stage === stage).length })),
      };
    });
  }

  // ================================================================ assignment rules

  @Get('assignment-rules')
  @Permission('crm.view')
  rules(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) => tx.select().from(R).orderBy(asc(R.priority), asc(R.name)));
  }

  @Post('assignment-rules')
  @Permission('crm.settings')
  async addRule(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(RuleBody)) body: z.infer<typeof RuleBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await this.checkAssignees(tx, body.assignees);
        const [r] = await tx.insert(R).values({ ...body, tenantId: p.tenantId }).returning();
        await this.audit(tx, p, 'lead_rule.created', 'lead_rule', r!.id, { name: body.name });
        return r;
      });
    } catch (err) {
      ledgerError(err, 'A rule with this name already exists');
    }
  }

  @Patch('assignment-rules/:id')
  @Permission('crm.settings')
  async updateRule(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(RuleBody.partial())) body: Partial<z.infer<typeof RuleBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        if (body.assignees) await this.checkAssignees(tx, body.assignees);
        const [r] = await tx.update(R).set({ ...body, ...(body.assignees ? { nextIndex: 0 } : {}) }).where(eq(R.id, id)).returning();
        if (!r) throw new NotFoundException('Rule not found');
        await this.audit(tx, p, 'lead_rule.updated', 'lead_rule', id, { fields: Object.keys(body) });
        return r;
      });
    } catch (err) {
      ledgerError(err, 'A rule with this name already exists');
    }
  }

  @Delete('assignment-rules/:id')
  @Permission('crm.settings')
  removeRule(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [r] = await tx.delete(R).where(eq(R.id, id)).returning({ name: R.name });
      if (!r) throw new NotFoundException('Rule not found');
      await this.audit(tx, p, 'lead_rule.deleted', 'lead_rule', id, { name: r.name });
      return { ok: true };
    });
  }

  // ================================================================ saved views

  @Get('views')
  @Permission('crm.view')
  views(@CurrentUser() p: Principal, @Query('object') object?: string) {
    return this.db.forTenant(p.tenantId, async (tx) =>
      (
        await tx
          .select({ v: V, ownerName: USERS.fullName })
          .from(V)
          .innerJoin(USERS, eq(USERS.id, V.ownerId))
          .where(and(or(eq(V.ownerId, p.userId), eq(V.isShared, true)), object ? eq(V.object, object as 'leads') : undefined))
          .orderBy(asc(V.name))
      ).map((r) => ({ ...r.v, ownerName: r.ownerName, mine: r.v.ownerId === p.userId })),
    );
  }

  @Post('views')
  @Permission('crm.edit')
  async addView(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(ViewBody)) body: z.infer<typeof ViewBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [v] = await tx.insert(V).values({ ...body, isShared: body.isShared ?? false, ownerId: p.userId, tenantId: p.tenantId }).returning();
        return v;
      });
    } catch (err) {
      ledgerError(err, 'You already have a view with this name');
    }
  }

  @Patch('views/:id')
  @Permission('crm.edit')
  async updateView(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ViewBody.omit({ object: true }).partial())) body: Partial<z.infer<typeof ViewBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [v] = await tx.update(V).set(body).where(and(eq(V.id, id), eq(V.ownerId, p.userId))).returning();
        if (!v) throw new ForbiddenException('Only the person who saved a view can change it');
        return v;
      });
    } catch (err) {
      ledgerError(err, 'You already have a view with this name');
    }
  }

  @Delete('views/:id')
  @Permission('crm.edit')
  removeView(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [v] = await tx.delete(V).where(and(eq(V.id, id), eq(V.ownerId, p.userId))).returning({ id: V.id });
      if (!v) throw new ForbiddenException('Only the person who saved a view can delete it');
      return { ok: true };
    });
  }

  // ================================================================ helpers

  private audit(tx: Tx, p: Principal, action: string, entityType: string, entityId: string | null, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType, entityId, payload });
  }

  /** Who made a change, for the stage-history trigger. */
  private actor(tx: Tx, p: Principal) {
    return tx.execute(sql`select set_config('app.actor', ${p.userId}, true)`);
  }

  private async route(tx: Tx, lead: { sector: string | null; province: string | null; source: string }) {
    const rules = await tx.select().from(R).where(eq(R.isActive, true));
    const hit = assign(rules, lead);
    if (hit) await tx.update(R).set({ nextIndex: hit.nextIndex }).where(eq(R.id, hit.ruleId));
    return hit;
  }

  private async checkAssignees(tx: Tx, ids: string[]) {
    const found = await tx.select({ id: USERS.id }).from(USERS).where(and(inArray(USERS.id, ids), eq(USERS.isActive, true), sql`${USERS.role} <> 'client'`));
    if (found.length !== new Set(ids).size) throw new BadRequestException('Assign leads only to active staff in your organisation');
  }

  private async viewFilters(tx: Tx, p: Principal, id: string, object: 'leads' | 'opportunities' | 'accounts') {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Unknown view');
    const [v] = await tx.select().from(V).where(and(eq(V.id, id), eq(V.object, object), or(eq(V.ownerId, p.userId), eq(V.isShared, true))));
    if (!v) throw new NotFoundException('View not found');
    return v.filters as ViewFilters;
  }

  private async dupCandidates(tx: Tx): Promise<DupCandidate[]> {
    const [accounts, contacts, leads] = await Promise.all([
      tx.select({ id: CU.id, name: CU.name, email: CU.email, website: CU.website }).from(CU),
      tx.select({ id: CT.id, name: CT.fullName, email: CT.email, company: CU.name }).from(CT).innerJoin(CU, eq(CU.id, CT.customerId)),
      tx.select({ id: L.id, name: L.fullName, email: L.email, company: L.company }).from(L).where(inArray(L.status, ['new', 'working', 'nurturing'])),
    ]);
    return [
      ...accounts.map((a) => ({ kind: 'account' as const, ...a })),
      ...contacts.map((c) => ({ kind: 'contact' as const, ...c })),
      ...leads.map((l) => ({ kind: 'lead' as const, ...l })),
    ];
  }

  private async getLead(tx: Tx, id: string) {
    const [l] = await tx.select().from(L).where(eq(L.id, id));
    if (!l) throw new NotFoundException('Lead not found');
    return l;
  }

  private async loadLead(tx: Tx, id: string) {
    const l = await this.getLead(tx, id);
    const [activities, memberships, [owner], [campaign], candidates] = await Promise.all([
      tx.select({ a: A, author: USERS.fullName }).from(A).innerJoin(USERS, eq(USERS.id, A.createdBy)).where(eq(A.leadId, id)).orderBy(desc(A.occurredOn), desc(A.createdAt)),
      tx.select({ m: CM, name: CA.name }).from(CM).innerJoin(CA, eq(CA.id, CM.campaignId)).where(eq(CM.leadId, id)),
      tx.select({ fullName: USERS.fullName }).from(USERS).where(eq(USERS.id, l.ownerId)),
      l.campaignId ? tx.select({ id: CA.id, name: CA.name }).from(CA).where(eq(CA.id, l.campaignId)) : Promise.resolve([]),
      l.status === 'converted' ? Promise.resolve([]) : this.dupCandidates(tx),
    ]);
    const recent = activities.filter((a) => a.a.occurredOn >= new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)).length;
    const responses = memberships.filter((m) => m.m.status === 'responded' || m.m.status === 'attended').length;
    return {
      ...l,
      number: leadLabel(l.leadNo),
      ownerName: owner?.fullName ?? '',
      campaign: campaign ?? null,
      score: leadScore(l, { recentActivities: recent, campaignResponses: responses }),
      activities: activities.map((r) => ({ ...r.a, author: r.author })),
      campaigns: memberships.map((m) => ({ ...m.m, campaignName: m.name })),
      duplicates: duplicates(l, candidates.filter((c) => c.id !== id)),
    };
  }

  private async loadCampaign(tx: Tx, id: string) {
    const [c] = await tx.select().from(CA).where(eq(CA.id, id));
    if (!c) throw new NotFoundException('Campaign not found');
    const [members, leads, opps, [owner]] = await Promise.all([
      tx
        .select({ m: CM, leadName: L.fullName, leadCompany: L.company, contactName: CT.fullName, contactCompany: CU.name })
        .from(CM)
        .leftJoin(L, eq(L.id, CM.leadId))
        .leftJoin(CT, eq(CT.id, CM.contactId))
        .leftJoin(CU, eq(CU.id, CT.customerId))
        .where(eq(CM.campaignId, id))
        .orderBy(desc(CM.createdAt)),
      tx.select({ status: L.status }).from(L).where(eq(L.campaignId, id)),
      tx.select({ id: O.id, oppNo: O.oppNo, title: O.title, stage: O.stage, estimatedValue: O.estimatedValue, awardedValue: O.awardedValue }).from(O).where(eq(O.campaignId, id)),
      tx.select({ fullName: USERS.fullName }).from(USERS).where(eq(USERS.id, c.ownerId)),
    ]);
    return {
      ...c,
      ownerName: owner?.fullName ?? '',
      members: members.map((r) => ({ ...r.m, name: r.leadName ?? r.contactName ?? '', company: r.leadCompany ?? r.contactCompany ?? '', kind: r.m.leadId ? 'lead' : 'contact' })),
      opportunities: opps.map((o) => ({ ...o, number: oppLabel(o.oppNo) })),
      results: campaignResults(c, members.map((r) => r.m), leads, opps),
    };
  }
}
