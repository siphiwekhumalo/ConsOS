import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx } from '@constructos/db';
import { DatabaseService } from '../../database/database.module';
import { CurrentUser, Permission, RequiresModule } from '../../auth/decorators';
import { ZodBodyPipe } from '../../common/zod-body.pipe';
import type { Principal } from '../../auth/auth.types';
import { ledgerError } from '../../ledger/ledger.service';
import { applySettingsChange, diffFromDefaults, effectiveSettings } from './settings';
import { newPin, parseCatalogueCsv, splitCsvLine } from './rules';
import { assertSiteVisible, visibleSiteIds } from './scope';

const S = schema.pmSites;
const UN = schema.pmUnits;
const US = schema.pmUserSites;
const UR = schema.pmUnitRoles;
const L = schema.pmSiteApprovalLimits;
const D = schema.pmApprovalDelegations;
const PIN = schema.pmSigningPins;
const CAT = schema.pmRateCatalogues;
const RI = schema.pmRateItems;
const WS = schema.pmWorkSettings;
const CU = schema.customers;
const U = schema.users;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const money = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'an amount as a decimal string');
const coord = z.string().regex(/^-?\d{1,3}(\.\d{1,7})?$/).nullable().optional();
const UNIT_ROLES = ['supervisor', 'requestor', 'planner', 'budget_owner'] as const;
const today = () => new Date().toISOString().slice(0, 10);

const SiteBody = z.object({
  customerId: z.string().uuid(),
  name: z.string().trim().min(1).max(160),
  code: z.string().trim().max(20).nullable().optional(),
  latitude: coord,
  longitude: coord,
  timeSystem: z.enum(['manual', 'gate', 'import']).optional(),
  isActive: z.boolean().optional(),
});
const UnitFields = z.object({
  number: z.string().trim().min(1).max(60),
  name: z.string().trim().max(160).optional(),
  groupLabel: z.string().trim().max(60).optional(),
  plannerGroup: z.string().trim().max(60).optional(),
  complexityClass: z.string().trim().max(10).optional(),
  isActive: z.boolean().optional(),
});
const UnitBody = UnitFields.extend({ siteId: z.string().uuid() });
const Access = z.object({
  siteIds: z.array(z.string().uuid()).max(200),
  unitRoles: z.array(z.object({ unitId: z.string().uuid(), role: z.enum(UNIT_ROLES) })).max(2000),
});
const LimitsBody = z.object({ tier1UserId: z.string().uuid(), tier1Limit: money, tier2UserId: z.string().uuid(), tier2Limit: money });
const DelegationBody = z.object({
  fromUserId: z.string().uuid(),
  toUserId: z.string().uuid(),
  startsOn: isoDate,
  endsOn: isoDate,
  reason: z.enum(['absence', 'conflict', 'other']).optional(),
  note: z.string().trim().max(500).optional(),
});
const CatalogueBody = z.object({ name: z.string().trim().min(1).max(160), customerId: z.string().uuid().nullable().optional(), effectiveFrom: isoDate });
const ImportBody = z.object({ csv: z.string().min(1).max(5_000_000), mode: z.enum(['replace', 'add']) });

/**
 * Work management set-up: sites and units, who works where and signs what,
 * approval limits and stand-ins, signing PINs, rate catalogues and the
 * organisation's work settings.
 */
@Controller('pm/work')
@RequiresModule('mod_commercial')
export class WorkSetupController {
  constructor(private readonly db: DatabaseService) {}

  // ================================================================ sites and units

  /** Sites this person can see, with their client, unit count and approval limits. */
  @Get('sites')
  @Permission('pm.view')
  sites(@CurrentUser() p: Principal, @Query('all') all?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      if (ids && !ids.length) return [];
      const rows = await tx
        .select({ s: S, customerName: CU.name, units: sql<number>`(select count(*)::int from pm_units u where u.site_id = ${S.id} and u.is_active)` })
        .from(S)
        .innerJoin(CU, eq(CU.id, S.customerId))
        .where(and(ids ? inArray(S.id, ids) : undefined, all === 'true' ? undefined : eq(S.isActive, true)))
        .orderBy(asc(CU.name), asc(S.name));
      const limits = rows.length ? await tx.select().from(L).where(inArray(L.siteId, rows.map((r) => r.s.id))) : [];
      return rows.map(({ s, customerName, units }) => ({ ...s, customerName, units, limits: limits.find((l) => l.siteId === s.id) ?? null }));
    });
  }

  @Post('sites')
  @Permission('pm.setup')
  async addSite(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(SiteBody)) body: z.infer<typeof SiteBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [s] = await tx.insert(S).values({ ...body, tenantId: p.tenantId }).returning();
        await this.audit(tx, p, 'pm_site.created', s!.id, { name: body.name, customerId: body.customerId });
        return s;
      });
    } catch (err) {
      ledgerError(err, 'This client already has a site with that name');
    }
  }

  @Patch('sites/:id')
  @Permission('pm.setup')
  async updateSite(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(SiteBody.partial())) body: Partial<z.infer<typeof SiteBody>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [s] = await tx.update(S).set(body).where(eq(S.id, id)).returning();
        if (!s) throw new NotFoundException('Site not found');
        await this.audit(tx, p, 'pm_site.updated', id, { changes: body });
        return s;
      });
    } catch (err) {
      ledgerError(err, 'This client already has a site with that name');
    }
  }

  @Get('sites/:id/units')
  @Permission('pm.view')
  units(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await assertSiteVisible(tx, p, id);
      const [units, roles] = await Promise.all([
        tx.select().from(UN).where(eq(UN.siteId, id)).orderBy(asc(UN.number)),
        tx.select({ unitId: UR.unitId, role: UR.role, userId: UR.userId, fullName: U.fullName }).from(UR).innerJoin(UN, eq(UN.id, UR.unitId)).innerJoin(U, eq(U.id, UR.userId)).where(eq(UN.siteId, id)),
      ]);
      return units.map((u) => ({ ...u, roles: roles.filter((r) => r.unitId === u.id).map(({ unitId: _u, ...r }) => r) }));
    });
  }

  @Post('units')
  @Permission('pm.setup')
  async addUnit(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(UnitBody)) body: z.infer<typeof UnitBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await this.checkComplexity(tx, p, body.complexityClass);
        const [u] = await tx.insert(UN).values({ ...body, tenantId: p.tenantId }).returning();
        await this.audit(tx, p, 'pm_unit.created', u!.id, { number: body.number, siteId: body.siteId });
        return u;
      });
    } catch (err) {
      ledgerError(err, 'That site already has a unit with that number');
    }
  }

  @Patch('units/:id')
  @Permission('pm.setup')
  async updateUnit(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(UnitFields.partial())) body: Partial<z.infer<typeof UnitFields>>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        await this.checkComplexity(tx, p, body.complexityClass);
        const [u] = await tx.update(UN).set(body).where(eq(UN.id, id)).returning();
        if (!u) throw new NotFoundException('Unit not found');
        await this.audit(tx, p, 'pm_unit.updated', id, { number: u.number, changes: body });
        return u;
      });
    } catch (err) {
      ledgerError(err, 'That site already has a unit with that number');
    }
  }

  /**
   * Bulk upload units from CSV: number, name, group, planner group, complexity.
   * Adds new units and updates existing ones by number; never deletes. Checks
   * every line first, then applies all or nothing.
   */
  @Post('sites/:id/units/import')
  @Permission('pm.setup')
  async importUnits(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) siteId: string, @Body(new ZodBodyPipe(z.object({ csv: z.string().min(1).max(1_000_000), dryRun: z.boolean().optional() }))) body: { csv: string; dryRun?: boolean }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [site] = await tx.select({ id: S.id }).from(S).where(eq(S.id, siteId));
      if (!site) throw new NotFoundException('Site not found');
      const settings = await this.settingsFor(tx);
      const classes = new Set(settings.complexityClasses.map((c) => c.code));
      const lines = body.csv.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
      const head = splitCsvLine(lines[0] ?? '').map((h) => h.toLowerCase());
      const at = (...names: string[]) => head.findIndex((h) => names.includes(h));
      const col = { number: at('number', 'unit', 'unit number'), name: at('name', 'description'), group: at('group', 'group label', 'pdr group'), planner: at('planner group', 'planner'), complexity: at('complexity', 'complexity class', 'complexity type') };
      if (col.number < 0) throw new BadRequestException('The file needs a "number" column');
      const errors: string[] = [];
      const rows = new Map<string, { number: string; name: string; groupLabel: string; plannerGroup: string; complexityClass: string }>();
      lines.slice(1).forEach((line, i) => {
        const c = splitCsvLine(line);
        const get = (k: keyof typeof col) => (col[k] >= 0 ? (c[col[k]] ?? '').trim() : '');
        const number = get('number');
        const complexity = get('complexity').toUpperCase();
        if (!number || number.length > 60) errors.push(`Line ${i + 2}: a unit number is required (up to 60 characters)`);
        else if (complexity && !classes.has(complexity)) errors.push(`Line ${i + 2}: complexity "${complexity}" is not one of ${[...classes].join(', ')}`);
        else if (rows.has(number)) errors.push(`Line ${i + 2}: unit ${number} appears twice`);
        else rows.set(number, { number, name: get('name').slice(0, 160), groupLabel: get('group').slice(0, 60), plannerGroup: get('planner').slice(0, 60), complexityClass: complexity });
      });
      const existing = await tx.select({ id: UN.id, number: UN.number }).from(UN).where(eq(UN.siteId, siteId));
      const byNumber = new Map(existing.map((e) => [e.number, e.id]));
      const summary = { added: [...rows.keys()].filter((n) => !byNumber.has(n)).length, updated: [...rows.keys()].filter((n) => byNumber.has(n)).length, errors };
      if (errors.length || body.dryRun) return { ...summary, applied: false };
      for (const r of rows.values()) {
        const id = byNumber.get(r.number);
        if (id) await tx.update(UN).set(r).where(eq(UN.id, id));
        else await tx.insert(UN).values({ ...r, siteId, tenantId: p.tenantId });
      }
      await this.audit(tx, p, 'pm_unit.imported', siteId, { added: summary.added, updated: summary.updated });
      return { ...summary, applied: true };
    });
  }

  // ================================================================ who works where, and signs what

  /** Everyone, with the sites they work on and their unit roles. */
  @Get('access')
  @Permission('pm.setup')
  access(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [users, sites, roles, pins] = await Promise.all([
        tx.select({ id: U.id, fullName: U.fullName, email: U.email, role: U.role }).from(U).where(and(eq(U.isActive, true), ne(U.role, 'client'))).orderBy(asc(U.fullName)),
        tx.select().from(US),
        tx.select({ userId: UR.userId, unitId: UR.unitId, role: UR.role }).from(UR),
        tx.select({ userId: PIN.userId, setAt: PIN.setAt }).from(PIN),
      ]);
      return users.map((u) => ({
        ...u,
        siteIds: sites.filter((s) => s.userId === u.id).map((s) => s.siteId),
        unitRoles: roles.filter((r) => r.userId === u.id).map(({ userId: _u, ...r }) => r),
        pinSetAt: pins.find((x) => x.userId === u.id)?.setAt ?? null,
      }));
    });
  }

  /** Replace one person's site allocations and unit roles. */
  @Put('access/:userId')
  @Permission('pm.setup')
  async setAccess(@CurrentUser() p: Principal, @Param('userId', ParseUUIDPipe) userId: string, @Body(new ZodBodyPipe(Access)) body: z.infer<typeof Access>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [user] = await tx.select({ id: U.id, role: U.role }).from(U).where(eq(U.id, userId));
        if (!user) throw new NotFoundException('User not found');
        if (user.role === 'client' && body.siteIds.length) throw new BadRequestException('Client accounts see work through the client portal, not site allocation');
        const siteIds = [...new Set(body.siteIds)];
        const unitRoles = [...new Map(body.unitRoles.map((r) => [`${r.unitId}|${r.role}`, r])).values()];
        const before = await tx.select({ siteId: US.siteId }).from(US).where(eq(US.userId, userId));
        await tx.delete(US).where(eq(US.userId, userId));
        await tx.delete(UR).where(eq(UR.userId, userId));
        if (siteIds.length) await tx.insert(US).values(siteIds.map((siteId) => ({ tenantId: p.tenantId, userId, siteId })));
        if (unitRoles.length) await tx.insert(UR).values(unitRoles.map((r) => ({ tenantId: p.tenantId, userId, ...r })));
        await this.audit(tx, p, 'pm_access.changed', userId, { sitesBefore: before.map((b) => b.siteId), sites: siteIds, unitRoles });
        return { siteIds, unitRoles };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ approval limits, stand-ins, PINs

  @Put('sites/:id/approval-limits')
  @Permission('pm.approval_setup')
  async setLimits(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) siteId: string, @Body(new ZodBodyPipe(LimitsBody)) body: z.infer<typeof LimitsBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [before] = await tx.select().from(L).where(eq(L.siteId, siteId));
        const [row] = await tx
          .insert(L)
          .values({ ...body, siteId, tenantId: p.tenantId })
          .onConflictDoUpdate({ target: [L.tenantId, L.siteId], set: { ...body } })
          .returning();
        await this.audit(tx, p, 'pm_approval_limits.set', siteId, { before: before ?? null, after: body });
        return row;
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23514') throw new BadRequestException('Tier 2 must be above tier 1, and the two approvers must be different people');
      ledgerError(err);
    }
  }

  @Delete('sites/:id/approval-limits')
  @Permission('pm.approval_setup')
  removeLimits(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) siteId: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [gone] = await tx.delete(L).where(eq(L.siteId, siteId)).returning();
      if (!gone) throw new NotFoundException('This site has no approval limits');
      await this.audit(tx, p, 'pm_approval_limits.removed', siteId, { before: gone });
      return { removed: true };
    });
  }

  @Get('delegations')
  @Permission('pm.approval_setup')
  delegations(@CurrentUser() p: Principal, @Query('current') current?: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx.select().from(D).where(current === 'true' ? sql`${D.endsOn} >= ${today()}` : undefined).orderBy(desc(D.startsOn));
      const names = await this.names(tx, rows.flatMap((r) => [r.fromUserId, r.toUserId]));
      return rows.map((r) => ({ ...r, fromName: names.get(r.fromUserId) ?? '', toName: names.get(r.toUserId) ?? '' }));
    });
  }

  @Post('delegations')
  @Permission('pm.approval_setup')
  async addDelegation(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(DelegationBody)) body: z.infer<typeof DelegationBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [d] = await tx.insert(D).values({ ...body, tenantId: p.tenantId, createdBy: p.userId }).returning();
        await this.audit(tx, p, 'pm_delegation.created', d!.id, body);
        return d;
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23514') throw new BadRequestException('A stand-in must be someone else, and the end date cannot be before the start');
      ledgerError(err);
    }
  }

  /** End a stand-in arrangement today (kept as a record), or remove one that has not started. */
  @Delete('delegations/:id')
  @Permission('pm.approval_setup')
  endDelegation(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [d] = await tx.select().from(D).where(eq(D.id, id));
      if (!d) throw new NotFoundException('Stand-in not found');
      const t = today();
      if (d.startsOn > t) await tx.delete(D).where(eq(D.id, id));
      else if (d.endsOn >= t) await tx.update(D).set({ endsOn: t }).where(eq(D.id, id));
      await this.audit(tx, p, 'pm_delegation.ended', id, { fromUserId: d.fromUserId, toUserId: d.toUserId, endedOn: t });
      return { ended: true };
    });
  }

  @Put('pins/:userId')
  @Permission('pm.approval_setup')
  async setPin(@CurrentUser() p: Principal, @Param('userId', ParseUUIDPipe) userId: string, @Body(new ZodBodyPipe(z.object({ pin: z.string().regex(/^\d{5}$/, 'A PIN is five digits') }))) body: { pin: string }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [user] = await tx.select({ id: U.id }).from(U).where(eq(U.id, userId));
      if (!user) throw new NotFoundException('User not found');
      const { salt, pinHash } = newPin(body.pin);
      await tx
        .insert(PIN)
        .values({ tenantId: p.tenantId, userId, salt, pinHash, setBy: p.userId })
        .onConflictDoUpdate({ target: [PIN.tenantId, PIN.userId], set: { salt, pinHash, setBy: p.userId, setAt: new Date() } });
      await this.audit(tx, p, 'pm_pin.set', userId, {}); // never the PIN itself
      return { set: true };
    });
  }

  @Delete('pins/:userId')
  @Permission('pm.approval_setup')
  clearPin(@CurrentUser() p: Principal, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await tx.delete(PIN).where(eq(PIN.userId, userId));
      await this.audit(tx, p, 'pm_pin.cleared', userId, {});
      return { cleared: true };
    });
  }

  // ================================================================ rate catalogues

  @Get('catalogues')
  @Permission('pm.view')
  catalogues(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) =>
      tx
        .select({ c: CAT, customerName: CU.name, rates: count(RI.id) })
        .from(CAT)
        .leftJoin(CU, eq(CU.id, CAT.customerId))
        .leftJoin(RI, eq(RI.catalogueId, CAT.id))
        .groupBy(CAT.id, CU.name)
        .orderBy(asc(CAT.status), desc(CAT.effectiveFrom))
        .then((rows) => rows.map(({ c, customerName, rates }) => ({ ...c, customerName, rates }))),
    );
  }

  @Get('catalogues/:id')
  @Permission('pm.view')
  catalogue(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [c] = await tx.select({ c: CAT, customerName: CU.name }).from(CAT).leftJoin(CU, eq(CU.id, CAT.customerId)).where(eq(CAT.id, id));
      if (!c) throw new NotFoundException('Rate catalogue not found');
      const items = await tx.select().from(RI).where(eq(RI.catalogueId, id)).orderBy(asc(RI.discipline), asc(RI.rateKey), asc(RI.category), asc(RI.workType));
      return { ...c.c, customerName: c.customerName, items };
    });
  }

  @Post('catalogues')
  @Permission('pm.rates')
  async addCatalogue(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(CatalogueBody)) body: z.infer<typeof CatalogueBody>) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [c] = await tx.insert(CAT).values({ ...body, tenantId: p.tenantId, createdBy: p.userId }).returning();
        await this.audit(tx, p, 'pm_catalogue.created', c!.id, body);
        return c;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /**
   * Load rates from CSV into a draft catalogue. "replace" swaps the whole set
   * (rates missing from the file are gone); "add" adds and updates by rate key,
   * category and work type. Every line is checked first: all or nothing.
   */
  @Post('catalogues/:id/import')
  @Permission('pm.rates')
  async importRates(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(ImportBody)) body: z.infer<typeof ImportBody>) {
    const { rows, errors } = parseCatalogueCsv(body.csv);
    if (errors.length) throw new BadRequestException({ message: `${errors.length} problem${errors.length === 1 ? '' : 's'} in the file; nothing was loaded`, errors: errors.slice(0, 200) });
    if (!rows.length) throw new BadRequestException('The file has no rates');
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const c = await this.draft(tx, id);
        if (body.mode === 'replace') await tx.delete(RI).where(eq(RI.catalogueId, id));
        for (let i = 0; i < rows.length; i += 500) {
          await tx
            .insert(RI)
            .values(rows.slice(i, i + 500).map((r) => ({ ...r, tenantId: p.tenantId, catalogueId: id })))
            .onConflictDoUpdate({
              target: [RI.catalogueId, RI.rateKey, RI.category, RI.workType],
              set: { code: sql`excluded.code`, discipline: sql`excluded.discipline`, description: sql`excluded.description`, unit: sql`excluded.unit`, unitPrice: sql`excluded.unit_price`, isFactor: sql`excluded.is_factor` },
            });
        }
        const [{ n }] = (await tx.select({ n: count() }).from(RI).where(eq(RI.catalogueId, id))) as [{ n: number }];
        await this.audit(tx, p, 'pm_catalogue.imported', id, { name: c.name, mode: body.mode, rows: rows.length, total: n });
        return { loaded: rows.length, total: n };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** A new draft with every rate of this catalogue: how rates change once a catalogue is live. */
  @Post('catalogues/:id/copy')
  @Permission('pm.rates')
  async copyCatalogue(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(CatalogueBody.partial())) body: Partial<z.infer<typeof CatalogueBody>>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [src] = await tx.select().from(CAT).where(eq(CAT.id, id));
      if (!src) throw new NotFoundException('Rate catalogue not found');
      const [c] = await tx
        .insert(CAT)
        .values({ tenantId: p.tenantId, name: body.name ?? `${src.name} (copy)`.slice(0, 160), customerId: body.customerId === undefined ? src.customerId : body.customerId, effectiveFrom: body.effectiveFrom ?? today(), createdBy: p.userId })
        .returning();
      await tx.execute(sql`
        insert into pm_rate_items (tenant_id, catalogue_id, code, rate_key, category, work_type, discipline, description, unit, unit_price, is_factor)
        select tenant_id, ${c!.id}, code, rate_key, category, work_type, discipline, description, unit, unit_price, is_factor from pm_rate_items where catalogue_id = ${id}`);
      await this.audit(tx, p, 'pm_catalogue.copied', c!.id, { from: id, name: c!.name });
      return c;
    });
  }

  /** Put a draft live. The client's previous live catalogue is retired in the same step. */
  @Post('catalogues/:id/activate')
  @Permission('pm.rates')
  async activate(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const c = await this.draft(tx, id);
        const sameClient = c.customerId ? eq(CAT.customerId, c.customerId) : sql`${CAT.customerId} is null`;
        const retired = await tx.update(CAT).set({ status: 'retired' }).where(and(eq(CAT.status, 'active'), sameClient)).returning({ id: CAT.id, name: CAT.name });
        const [live] = await tx.update(CAT).set({ status: 'active' }).where(eq(CAT.id, id)).returning();
        await this.audit(tx, p, 'pm_catalogue.activated', id, { name: c.name, retired });
        return live;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Post('catalogues/:id/retire')
  @Permission('pm.rates')
  async retire(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [c] = await tx.update(CAT).set({ status: 'retired' }).where(and(eq(CAT.id, id), eq(CAT.status, 'active'))).returning();
        if (!c) throw new BadRequestException('Only a live catalogue can be retired');
        await this.audit(tx, p, 'pm_catalogue.retired', id, { name: c.name });
        return c;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  @Delete('catalogues/:id')
  @Permission('pm.rates')
  async deleteCatalogue(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const c = await this.draft(tx, id);
        await tx.delete(CAT).where(eq(CAT.id, id));
        await this.audit(tx, p, 'pm_catalogue.deleted', id, { name: c.name });
        return { deleted: true };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ work settings

  @Get('settings')
  @Permission('pm.view')
  settings(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [row] = await tx.select().from(WS).where(eq(WS.tenantId, p.tenantId));
      return { settings: effectiveSettings(row?.settings), overrides: row?.settings ?? {}, updatedAt: row?.updatedAt ?? null };
    });
  }

  /** Change part of the settings; send `null` for a section to put it back to the defaults. */
  @Patch('settings')
  @Permission('pm.rates')
  changeSettings(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.record(z.string(), z.unknown()))) change: Record<string, unknown>) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [row] = await tx.select().from(WS).where(eq(WS.tenantId, p.tenantId));
      const stored = { ...(row?.settings ?? {}) };
      const reset = Object.keys(change).filter((k) => change[k] === null);
      for (const k of reset) delete stored[k];
      const rest = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== null));
      const result = applySettingsChange(stored, rest);
      if (!result.success) throw new BadRequestException({ message: 'Some settings are not valid', errors: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
      const overrides = diffFromDefaults(result.data);
      await tx
        .insert(WS)
        .values({ tenantId: p.tenantId, settings: overrides, updatedBy: p.userId })
        .onConflictDoUpdate({ target: WS.tenantId, set: { settings: overrides, updatedBy: p.userId } });
      await this.audit(tx, p, 'pm_settings.changed', p.tenantId, { sections: Object.keys(change), reset });
      return { settings: result.data, overrides };
    });
  }

  // ================================================================ helpers

  private async settingsFor(tx: Tx) {
    const [row] = await tx.select({ settings: WS.settings }).from(WS);
    return effectiveSettings(row?.settings);
  }

  private async checkComplexity(tx: Tx, _p: Principal, cls: string | undefined) {
    if (!cls) return;
    const s = await this.settingsFor(tx);
    if (!s.complexityClasses.some((c) => c.code === cls)) throw new BadRequestException(`Complexity class must be one of ${s.complexityClasses.map((c) => c.code).join(', ')}`);
  }

  private async draft(tx: Tx, id: string) {
    const [c] = await tx.select().from(CAT).where(eq(CAT.id, id));
    if (!c) throw new NotFoundException('Rate catalogue not found');
    if (c.status !== 'draft') throw new BadRequestException('This rate catalogue is in use: copy it to a new draft to change rates');
    return c;
  }

  private async names(tx: Tx, ids: string[]) {
    const unique = [...new Set(ids)];
    const rows = unique.length ? await tx.select({ id: U.id, fullName: U.fullName }).from(U).where(inArray(U.id, unique)) : [];
    return new Map(rows.map((r) => [r.id, r.fullName]));
  }

  private audit(tx: Tx, p: Principal, action: string, entityId: string, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType: action.split('.')[0]!, entityId, payload });
  }
}
