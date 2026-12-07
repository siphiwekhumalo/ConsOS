import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, type PmJccLine, type Tx } from '@constructos/db';
import { DatabaseService } from '../../database/database.module';
import { CurrentUser, Permission, RequiresModule } from '../../auth/decorators';
import { ZodBodyPipe } from '../../common/zod-body.pipe';
import type { Principal } from '../../auth/auth.types';
import { ledgerError } from '../../ledger/ledger.service';
import { JobsService } from './jobs.service';
import { ALL_STATUSES, STATUSES, phaseOf, resolveTransition, type JobStatus } from './lifecycle';
import { documentRows } from './pricing';
import { buildClaim, parseJccCsv, parseRemittanceCsv, remittedExVat, transmittalRef, type JccClientLine } from './invoicing';
import { visibleSiteIds } from './scope';

const J = schema.pmJobs;
const JC = schema.pmJccs;
const TR = schema.pmTransmittals;
const TL = schema.pmTransmittalLines;
const RM = schema.pmRemittances;
const PO = schema.pmClientPos;
const PL = schema.pmPricingLines;
const H = schema.pmJobStatusHistory;
const UN = schema.pmUnits;
const U = schema.users;
const N = schema.pmNotifications;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date as YYYY-MM-DD');
const OUTGOING = ['new_calc', 'new_calc_scope_change', 'deviation_ours', 'deviation_client', 'final_sign_off', 'scope_change', 'filing'] as const;
const INCOMING = ['service_entry', 'deviation', 'original_card', 'scope_change_completed'] as const;
const ClientLine = z.object({ item: z.string().trim().max(20), code: z.string().trim().min(1).max(40), description: z.string().trim().max(300), orderQty: z.string().regex(/^\d+(\.\d+)?$/), unitCost: z.string().regex(/^\d+(\.\d+)?$/), lineValue: z.string().regex(/^\d+(\.\d+)?$/) });
const today = () => new Date().toISOString().slice(0, 10);

/** Invoicing: JCCs, transmittals and returns, remittances; work reports; notifications. */
@Controller('pm')
@RequiresModule('mod_commercial')
export class InvoicingController {
  constructor(
    private readonly db: DatabaseService,
    private readonly jobs: JobsService,
  ) {}

  // ================================================================ JCC

  @Get('jobs/:id/jcc')
  @Permission('invoicing.view')
  jccs(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await this.jobs.job(tx, p, id);
      return tx.select({ j: JC, signedByName: U.fullName }).from(JC).leftJoin(U, eq(U.id, JC.signedBy)).where(eq(JC.jobId, id)).orderBy(desc(JC.version)).then((r) => r.map((x) => ({ ...x.j, signedByName: x.signedByName })));
    });
  }

  /** Start a JCC from the client's certificate lines (typed, or a CSV): the claim is worked out against the latest priced invoice. */
  @Post('jobs/:id/jcc')
  @Permission('invoicing.edit')
  async newJcc(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ lines: z.array(ClientLine).max(500).optional(), csv: z.string().max(2_000_000).optional(), clientPoId: z.string().uuid().nullable().optional() }))) body: { lines?: JccClientLine[]; csv?: string; clientPoId?: string | null }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.jobs.job(tx, p, id);
        let client = body.lines ?? [];
        if (body.csv) {
          const r = parseJccCsv(body.csv);
          if (r.errors.length) throw new BadRequestException({ message: 'The certificate file has problems', errors: r.errors });
          client = r.lines;
        }
        if (!client.length) throw new BadRequestException('Give the certificate’s lines');
        const v = await this.jobs.latestVersion(tx, job.id);
        if (!v) throw new BadRequestException('Price the job first');
        const lines = await tx.select().from(PL).where(eq(PL.versionId, v.id));
        const claim = buildClaim(client, documentRows(lines).map((r) => ({ ...r, unitPrice: r.unitPrice })));
        const [last] = await tx.select({ n: sql<number>`coalesce(max(${JC.version}), 0)` }).from(JC).where(eq(JC.jobId, job.id));
        const pos = await tx.select({ id: PO.id }).from(PO).where(eq(PO.jobId, job.id));
        const [jcc] = await tx
          .insert(JC)
          .values({ tenantId: p.tenantId, jobId: job.id, clientPoId: body.clientPoId ?? pos[0]?.id ?? null, version: (last?.n ?? 0) + 1, pricingVersionId: v.id, lines: claim.lines as PmJccLine[], unclaimable: claim.unclaimable, claimedTotal: claim.claimedTotal, strandedValue: claim.strandedValue, createdBy: p.userId })
          .returning();
        await this.jobs.audit(tx, p, 'pm_jcc.drafted', job.id, { job: this.jobs.ref(job), version: jcc!.version, claimed: claim.claimedTotal, stranded: claim.strandedValue });
        return jcc;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Change delivered figures on a draft. Over-claims are allowed with a warning flag (the client may reject them). */
  @Patch('jccs/:id')
  @Permission('invoicing.edit')
  async editJcc(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ lines: z.array(z.object({ item: z.string(), deliveredQty: z.string().regex(/^\d+(\.\d+)?$/), deliveredValue: z.string().regex(/^\d+(\.\d+)?$/) })).max(500).optional(), actualStart: isoDate.nullable().optional(), actualEnd: isoDate.nullable().optional() }))) body: { lines?: { item: string; deliveredQty: string; deliveredValue: string }[]; actualStart?: string | null; actualEnd?: string | null }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [j] = await tx.select().from(JC).where(eq(JC.id, id));
        if (!j) throw new NotFoundException('JCC not found');
        await this.jobs.job(tx, p, j.jobId);
        if (j.status !== 'draft') throw new BadRequestException('Only a draft JCC can be changed: start a new version');
        const lines = j.lines.map((l) => {
          const e = body.lines?.find((x) => x.item === l.item);
          return e ? { ...l, deliveredQty: e.deliveredQty, deliveredValue: Number(e.deliveredValue).toFixed(2), source: 'manual' as const, qtyCapped: Number(e.deliveredQty) > Number(l.orderQty) && Number(l.orderQty) > 0, valueCapped: Number(e.deliveredValue) > Number(l.lineValue) && Number(l.lineValue) > 0 } : l;
        });
        const claimed = lines.reduce((s, l) => s + Number(l.deliveredValue), 0).toFixed(2);
        const [u] = await tx.update(JC).set({ lines, claimedTotal: claimed, ...(body.actualStart !== undefined ? { actualStart: body.actualStart } : {}), ...(body.actualEnd !== undefined ? { actualEnd: body.actualEnd } : {}) }).where(eq(JC.id, id)).returning();
        return u;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Sign and issue the JCC; then Create JCC moves the job on. */
  @Post('jccs/:id/issue')
  @Permission('invoicing.edit')
  async issueJcc(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [j] = await tx.select().from(JC).where(eq(JC.id, id));
        if (!j) throw new NotFoundException('JCC not found');
        let job = await this.jobs.job(tx, p, j.jobId);
        if (j.status !== 'draft') throw new BadRequestException('This JCC is already issued');
        const [u] = await tx.update(JC).set({ status: 'issued', signedBy: p.userId, signedAt: new Date() }).where(eq(JC.id, id)).returning();
        if (resolveTransition(job.status as JobStatus, 'create_jcc', {}, true).ok) job = await this.jobs.apply(tx, p, job, 'create_jcc', {});
        await this.jobs.audit(tx, p, 'pm_jcc.issued', j.jobId, { job: this.jobs.ref(job), version: j.version, claimed: j.claimedTotal });
        return { jcc: u, status: job.status };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** The client accepted or rejected the JCC. Rejecting sends the job back to invoice approved for a new version. */
  @Post('jccs/:id/decide')
  @Permission('invoicing.edit')
  async decideJcc(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ accept: z.boolean(), note: z.string().trim().max(500).optional() }))) body: { accept: boolean; note?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [j] = await tx.select().from(JC).where(eq(JC.id, id));
        if (!j) throw new NotFoundException('JCC not found');
        let job = await this.jobs.job(tx, p, j.jobId);
        if (j.status !== 'issued') throw new BadRequestException('Only an issued JCC can be accepted or rejected');
        if (!body.accept && !body.note) throw new BadRequestException('Say why the client rejected it');
        await tx.update(JC).set({ status: body.accept ? 'accepted' : 'rejected', decidedBy: p.userId, decidedAt: new Date(), decisionNote: body.note ?? '' }).where(eq(JC.id, id));
        if (!body.accept && job.status === 'jcc_created') job = await this.jobs.apply(tx, p, job, 'reject_jcc', { reason: body.note });
        return { status: job.status };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ transmittals

  /** Set what the job goes out as, freeze its value, and make it ready to transmit. */
  @Post('jobs/:id/ready-for-transmittal')
  @Permission('invoicing.edit')
  async ready(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ outgoing: z.enum(OUTGOING) }))) body: { outgoing: (typeof OUTGOING)[number] }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const job = await this.jobs.job(tx, p, id);
        await tx.update(J).set({ outgoingCategory: body.outgoing }).where(eq(J.id, id));
        const next = await this.jobs.apply(tx, p, { ...job, outgoingCategory: body.outgoing }, 'mark_ready_for_transmittal', {});
        return { status: next.status };
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** Jobs ready to go, not already on an open transmittal. */
  @Get('transmittals/ready')
  @Permission('invoicing.view')
  readyJobs(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      if (ids && !ids.length) return [];
      const open = tx.select({ id: TL.jobId }).from(TL).innerJoin(TR, eq(TR.id, TL.transmittalId)).where(inArray(TR.status, ['draft', 'sent']));
      return tx
        .select({ id: J.id, jobNo: J.jobNo, number: J.number, workOrder: J.workOrder, operation: J.operation, outgoing: J.outgoingCategory, amount: J.transmittalAmount, unitNumber: UN.number, siteId: UN.siteId })
        .from(J)
        .leftJoin(UN, eq(UN.id, J.unitId))
        .where(and(eq(J.status, 'ready_for_transmission'), notInArray(J.id, open), ids ? inArray(UN.siteId, ids) : undefined))
        .then((r) => r.map((x) => ({ ...x, ref: this.jobs.ref(x) })));
    });
  }

  @Get('transmittals')
  @Permission('invoicing.view')
  transmittals(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx.select().from(TR).orderBy(desc(TR.createdAt)).limit(200);
      const counts = rows.length ? await tx.select({ id: TL.transmittalId, n: sql<number>`count(*)::int`, total: sql<string>`sum(${TL.amount})::text`, returned: sql<number>`count(*) filter (where ${TL.lineState} = 'returned')::int` }).from(TL).where(inArray(TL.transmittalId, rows.map((r) => r.id))).groupBy(TL.transmittalId) : [];
      return rows.map((r) => ({ ...r, lines: counts.find((c) => c.id === r.id)?.n ?? 0, total: counts.find((c) => c.id === r.id)?.total ?? '0', returned: counts.find((c) => c.id === r.id)?.returned ?? 0 }));
    });
  }

  @Get('transmittals/:id')
  @Permission('invoicing.view')
  transmittal(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) => this.transmittalView(tx, id));
  }

  private async transmittalView(tx: Tx, id: string) {
    {
      const [t] = await tx.select().from(TR).where(eq(TR.id, id));
      if (!t) throw new NotFoundException('Transmittal not found');
      const lines = await tx.select({ l: TL, jobNo: J.jobNo, number: J.number, status: J.status }).from(TL).innerJoin(J, eq(J.id, TL.jobId)).where(eq(TL.transmittalId, id)).orderBy(asc(TL.workOrder));
      return { ...t, lines: lines.map((x) => ({ ...x.l, ref: this.jobs.ref({ jobNo: x.jobNo, number: x.number }), jobStatus: x.status, jobStatusLabel: STATUSES[x.status as JobStatus]?.label })) };
    }
  }

  /** A draft batch of ready jobs, valued at what was frozen when each was marked ready. */
  @Post('transmittals')
  @Permission('invoicing.edit')
  async createTransmittal(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ jobIds: z.array(z.string().uuid()).max(500), recipient: z.string().trim().max(200).optional(), siteId: z.string().uuid().nullable().optional(), notes: z.string().max(2000).optional() }))) body: { jobIds: string[]; recipient?: string; siteId?: string | null; notes?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const n = await tx.select({ n: sql<number>`count(*)::int` }).from(TR).where(eq(TR.transmittalDate, today()));
        const [t] = await tx.insert(TR).values({ tenantId: p.tenantId, reference: transmittalRef('TR', today(), (n[0]?.n ?? 0) + 1), siteId: body.siteId ?? null, recipient: body.recipient ?? '', notes: body.notes ?? '', createdBy: p.userId }).returning();
        for (const jobId of body.jobIds) await this.addLine(tx, p, t!.id, jobId);
        return t;
      });
    } catch (err) {
      ledgerError(err, 'A transmittal with that reference already exists today: try again');
    }
  }

  @Post('transmittals/:id/lines')
  @Permission('invoicing.edit')
  async addLines(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ jobIds: z.array(z.string().uuid()).min(1).max(500) }))) body: { jobIds: string[] }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [t] = await tx.select().from(TR).where(eq(TR.id, id));
        if (!t || t.status !== 'draft') throw new BadRequestException('Only a draft transmittal can change');
        for (const jobId of body.jobIds) await this.addLine(tx, p, id, jobId);
        return { added: body.jobIds.length };
      });
    } catch (err) {
      ledgerError(err, 'That job is already on this transmittal');
    }
  }

  @Delete('transmittals/:id/lines/:jobId')
  @Permission('invoicing.edit')
  removeLine(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const [t] = await tx.select().from(TR).where(eq(TR.id, id));
      if (!t || t.status !== 'draft') throw new BadRequestException('Only a draft transmittal can change');
      await tx.delete(TL).where(and(eq(TL.transmittalId, id), eq(TL.jobId, jobId)));
      return { removed: true };
    });
  }

  /** Send it: each job is transmitted; the batch is sent. */
  @Post('transmittals/:id/finalise')
  @Permission('invoicing.edit')
  async finalise(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ recipient: z.string().trim().max(200).optional() }))) body: { recipient?: string }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [t] = await tx.select().from(TR).where(eq(TR.id, id)).for('update');
        if (!t || t.status !== 'draft') throw new BadRequestException('Only a draft transmittal can be sent');
        const lines = await tx.select().from(TL).where(eq(TL.transmittalId, id));
        if (!lines.length) throw new BadRequestException('The transmittal has no jobs');
        for (const l of lines) {
          const job = await this.jobs.job(tx, p, l.jobId);
          if (job.status !== 'ready_for_transmission') throw new BadRequestException(`${this.jobs.ref(job)} is no longer ready for transmission`);
          await this.jobs.apply(tx, p, job, 'transmit', { system: true, reason: t.reference });
        }
        await tx.update(TL).set({ lineState: 'transmitted' }).where(eq(TL.transmittalId, id));
        const [sent] = await tx.update(TR).set({ status: 'sent', sentAt: new Date(), ...(body.recipient !== undefined ? { recipient: body.recipient } : {}) }).where(eq(TR.id, id)).returning();
        await this.jobs.audit(tx, p, 'pm_transmittal.sent', id, { reference: t.reference, jobs: lines.length });
        return sent;
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  /** What came back for each job: routes the job (service entry, deviation back to invoicing, or scope change). */
  @Post('transmittals/:id/returns')
  @Permission('invoicing.edit')
  async returns(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(z.object({ lines: z.array(z.object({ jobId: z.string().uuid(), incoming: z.enum(INCOMING) })).min(1).max(500) }))) body: { lines: { jobId: string; incoming: (typeof INCOMING)[number] }[] }) {
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [t] = await tx.select().from(TR).where(eq(TR.id, id));
        if (!t || t.status !== 'sent') throw new BadRequestException('Returns are recorded on a sent transmittal');
        for (const r of body.lines) {
          const [l] = await tx.select().from(TL).where(and(eq(TL.transmittalId, id), eq(TL.jobId, r.jobId)));
          if (!l) throw new BadRequestException('That job is not on this transmittal');
          const job = await this.jobs.job(tx, p, r.jobId);
          if (job.status === 'transmitted') await this.jobs.apply(tx, p, job, 'record_return', { returnClass: r.incoming, reason: `${t.reference}: ${r.incoming.replace(/_/g, ' ')}` });
          await tx.update(TL).set({ incoming: r.incoming, lineState: 'returned', returnedAt: new Date() }).where(eq(TL.id, l.id));
        }
        const open = await tx.select({ n: sql<number>`count(*)::int` }).from(TL).where(and(eq(TL.transmittalId, id), sql`${TL.lineState} <> 'returned'`));
        if (!open[0]?.n) await tx.update(TR).set({ status: 'returned' }).where(eq(TR.id, id));
        return this.transmittalView(tx, id);
      });
    } catch (err) {
      ledgerError(err);
    }
  }

  // ================================================================ remittances

  @Get('remittances')
  @Permission('invoicing.view')
  remittances(@CurrentUser() p: Principal, @Query('status') status?: string) {
    return this.db.forTenant(p.tenantId, (tx) => tx.select().from(RM).where(status ? eq(RM.status, status as 'applied') : undefined).orderBy(desc(RM.importedAt)).limit(500));
  }

  /**
   * Load a remittance advice. Lines match POs by number; each paid PO's total
   * becomes the remitted value excluding VAT and its job is marked paid.
   */
  @Post('remittances/import')
  @Permission('invoicing.remittance')
  importRemittance(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ csv: z.string().min(1).max(5_000_000), dryRun: z.boolean().optional() }))) body: { csv: string; dryRun?: boolean }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const { lines, errors } = parseRemittanceCsv(body.csv);
      if (!lines.length) throw new BadRequestException({ message: 'No remittance lines could be read', errors });
      const settings = await this.jobs.settings(tx);
      const pos = await tx.select().from(PO).where(inArray(PO.poNumber, [...new Set(lines.map((l) => l.poNumber).filter(Boolean))].concat(['__none__'])));
      const existing = await tx.select({ d: RM.document, c: RM.clearingDocument }).from(RM).where(inArray(RM.document, lines.map((l) => l.document)));
      const seen = new Set(existing.map((e) => `${e.d}|${e.c}`));
      const fresh = lines.filter((l) => !seen.has(`${l.document}|${l.clearingDocument}`));
      const preview = { lines: lines.length, new: fresh.length, duplicate: lines.length - fresh.length, matched: fresh.filter((l) => pos.some((x) => x.poNumber === l.poNumber)).length, errors };
      if (body.dryRun) return { ...preview, applied: false };
      const touched = new Set<string>();
      for (const l of fresh) {
        const po = pos.find((x) => x.poNumber === l.poNumber);
        await tx.insert(RM).values({ tenantId: p.tenantId, document: l.document, clearingDocument: l.clearingDocument, poNumber: l.poNumber, reference: l.reference, amountInclVat: l.amount, paymentDate: l.paymentDate, clientPoId: po?.id ?? null, status: po ? 'applied' : 'unmatched', importedBy: p.userId });
        if (po) touched.add(po.id);
      }
      const paid: string[] = [];
      for (const poId of touched) {
        const applied = await tx.select({ a: RM.amountInclVat }).from(RM).where(and(eq(RM.clientPoId, poId), eq(RM.status, 'applied')));
        const remitted = remittedExVat(applied.map((x) => x.a), settings.vatRate);
        const [po] = await tx.update(PO).set({ remittedTotal: remitted, total: remitted }).where(eq(PO.id, poId)).returning();
        if (po?.jobId) {
          const [job] = await tx.select().from(J).where(eq(J.id, po.jobId));
          if (job && resolveTransition(job.status as JobStatus, 'payment_received', {}, false).ok) {
            await this.jobs.apply(tx, p, job, 'payment_received', { system: true, reason: `Remittance on PO ${po.poNumber}` });
            paid.push(this.jobs.ref(job));
          }
        }
      }
      await this.jobs.audit(tx, p, 'pm_remittance.imported', p.tenantId, { lines: fresh.length, pos: touched.size, paid: paid.length });
      return { ...preview, applied: true, paidJobs: paid };
    });
  }

  // ================================================================ reports

  /**
   * Value by status at two dates: what moved between them. A job's value is its
   * PO total, else its latest pricing; its status at a date is the last status
   * change on or before it.
   */
  @Get('reports/earned-value')
  @Permission('reports.view')
  earnedValue(@CurrentUser() p: Principal, @Query('start') start?: string, @Query('end') end?: string) {
    const e = end && isoDate.safeParse(end).success ? end : today();
    const s = start && isoDate.safeParse(start).success ? start : new Date(Date.parse(`${e}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      if (ids && !ids.length) return { start: s, end: e, rows: [] };
      const jobs = await tx.select({ id: J.id }).from(J).leftJoin(UN, eq(UN.id, J.unitId)).where(ids ? inArray(UN.siteId, ids) : undefined);
      const jobIds = jobs.map((j) => j.id);
      if (!jobIds.length) return { start: s, end: e, rows: [] };
      const at = async (d: string) =>
        tx.execute<{ job_id: string; status: string; value: string }>(sql`
          select h.job_id, h.to_status as status,
            coalesce((select sum(po.total) from pm_client_pos po where po.job_id = h.job_id and po.created_at::date <= ${d}),
                     (select v.total from pm_pricing_versions v where v.job_id = h.job_id and v.created_at::date <= ${d} order by v.version desc limit 1), 0)::text as value
          from (select distinct on (job_id) job_id, to_status from pm_job_status_history where at::date <= ${d} and job_id in (${sql.join(jobIds.map((x) => sql`${x}::uuid`), sql`, `)}) order by job_id, at desc, id desc) h`);
      const [a, b] = await Promise.all([at(s), at(e)]);
      const rows = ALL_STATUSES.map((st) => {
        const A = [...a].filter((r) => r.status === st);
        const B = [...b].filter((r) => r.status === st);
        const sum = (xs: { value: string }[]) => Math.round(xs.reduce((t, x) => t + Number(x.value), 0) * 100) / 100;
        return { status: st, label: STATUSES[st].label, phase: phaseOf(st), startCount: A.length, startValue: sum(A), endCount: B.length, endValue: sum(B), countChange: B.length - A.length, valueChange: Math.round((sum(B) - sum(A)) * 100) / 100 };
      }).filter((r) => r.startCount || r.endCount);
      return { start: s, end: e, rows };
    });
  }

  /** Who moved how much work through the key steps, and what is stuck where. */
  @Get('reports/admin-kpi')
  @Permission('reports.view')
  adminKpi(@CurrentUser() p: Principal, @Query('from') from?: string, @Query('to') to?: string) {
    const t = to && isoDate.safeParse(to).success ? to : today();
    const f = from && isoDate.safeParse(from).success ? from : new Date(Date.parse(`${t}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
    return this.db.forTenant(p.tenantId, async (tx) => {
      const throughput = await tx
        .select({ actor: U.fullName, action: H.action, n: sql<number>`count(*)::int` })
        .from(H)
        .leftJoin(U, eq(U.id, H.actorId))
        .where(and(sql`${H.at}::date between ${f} and ${t}`, inArray(H.action, ['complete_estimate', 'create_jcc', 'transmit', 'record_return', 'complete_service_entry', 'confirm_actuals', 'approve_actuals'])))
        .groupBy(U.fullName, H.action)
        .orderBy(asc(U.fullName));
      const open = await tx.execute<{ status: string; n: number; avg_days: string; oldest: string }>(sql`select status, count(*)::int as n, round(avg(extract(epoch from now() - status_changed_at) / 86400)::numeric, 1)::text as avg_days, min(status_changed_at)::date::text as oldest from pm_jobs where status not in ('closed', 'paid') group by status`);
      return {
        from: f,
        to: t,
        throughput,
        open: [...open].map((o) => ({ ...o, label: STATUSES[o.status as JobStatus]?.label ?? o.status, phase: phaseOf(o.status as JobStatus) })).sort((a, b) => ALL_STATUSES.indexOf(a.status as JobStatus) - ALL_STATUSES.indexOf(b.status as JobStatus)),
      };
    });
  }

  /** One row per job: squares, cubes, tons and manhours by phase. */
  @Get('reports/total-scope')
  @Permission('reports.view')
  totalScope(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const ids = await visibleSiteIds(tx, p);
      if (ids && !ids.length) return [];
      const settings = await this.jobs.settings(tx);
      const rows = await tx.execute<{ id: string; job_no: number; number: string | null; work_order: string; operation: string; scope_type: string | null; functional_location: string; po: string | null; sc_area: string; sc_vol: string; tons: string; sc_mh: string; ins_area: string; ins_vol: string; ins_mh: string; co_area: string; clean_mh: string; coat_mh: string }>(sql`
        select j.id, j.job_no, j.number, j.work_order, j.operation, j.scope_type, j.functional_location,
          (select string_agg(po.po_number, ', ') from pm_client_pos po where po.job_id = j.id) as po,
          coalesce((select sum(area_m2) from pm_scaffolds s where s.job_id = j.id and s.is_active), 0)::text as sc_area,
          coalesce((select sum(volume_m3) from pm_scaffolds s where s.job_id = j.id and s.is_active), 0)::text as sc_vol,
          coalesce((select sum(tons) from pm_scaffolds s where s.job_id = j.id and s.is_active), 0)::text as tons,
          coalesce((select sum(budgeted_manhours) from pm_scaffolds s where s.job_id = j.id and s.is_active), 0)::text as sc_mh,
          coalesce((select sum(i.area_m2) from pm_insulation_items i join pm_insulation_headers h on h.id = i.header_id where h.job_id = j.id), 0)::text as ins_area,
          coalesce((select sum(i.volume_m3) from pm_insulation_items i join pm_insulation_headers h on h.id = i.header_id where h.job_id = j.id), 0)::text as ins_vol,
          coalesce((select sum(i.budgeted_manhours) from pm_insulation_items i join pm_insulation_headers h on h.id = i.header_id where h.job_id = j.id), 0)::text as ins_mh,
          coalesce((select sum(i.area_m2) from pm_coating_items i join pm_coating_headers h on h.id = i.header_id where h.job_id = j.id), 0)::text as co_area,
          coalesce((select sum(i.clean_manhours) from pm_coating_items i join pm_coating_headers h on h.id = i.header_id where h.job_id = j.id), 0)::text as clean_mh,
          coalesce((select sum(i.coat_manhours) from pm_coating_items i join pm_coating_headers h on h.id = i.header_id where h.job_id = j.id), 0)::text as coat_mh
        from pm_jobs j left join pm_units u on u.id = j.unit_id
        where ${ids ? sql`u.site_id in (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)})` : sql`true`}
        order by j.job_no desc limit 2000`);
      const r1 = (v: string) => Math.round(Number(v) * 1000) / 1000;
      return [...rows].map((r) => ({
        id: r.id,
        ref: this.jobs.ref({ jobNo: r.job_no, number: r.number }),
        workOrder: r.work_order,
        operation: r.operation,
        po: r.po,
        scopeType: r.scope_type,
        functionalLocation: r.functional_location,
        squares: r1(r.sc_area) + r1(r.ins_area) + r1(r.co_area),
        cubes: r1(r.sc_vol) + r1(r.ins_vol),
        tons: r1(r.tons),
        erectMh: r1(String(Number(r.sc_mh) * settings.scaffold.erectShare)),
        dismantleMh: r1(String(Number(r.sc_mh) * (1 - settings.scaffold.erectShare))),
        blastMh: r1(r.clean_mh),
        paintMh: r1(r.coat_mh),
        removeMh: r1(String(Number(r.ins_mh) * settings.insulation.removeShare)),
        replaceMh: r1(String(Number(r.ins_mh) * (1 - settings.insulation.removeShare))),
      }));
    });
  }

  // ================================================================ notifications

  @Get('notifications')
  @Permission('jobs.view')
  notifications(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx.select().from(N).where(eq(N.userId, p.userId)).orderBy(desc(N.createdAt)).limit(50);
      return { unread: rows.filter((r) => !r.readAt).length, items: rows };
    });
  }

  @Post('notifications/read')
  @Permission('jobs.view')
  read(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(z.object({ ids: z.array(z.string().uuid()).max(200).optional() }))) body: { ids?: string[] }) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      await tx.update(N).set({ readAt: new Date() }).where(and(eq(N.userId, p.userId), isNull(N.readAt), body.ids?.length ? inArray(N.id, body.ids) : undefined));
      return { read: true };
    });
  }

  // ================================================================ helpers

  private async addLine(tx: Tx, p: Principal, transmittalId: string, jobId: string) {
    const job = await this.jobs.job(tx, p, jobId);
    if (job.status !== 'ready_for_transmission') throw new BadRequestException(`${this.jobs.ref(job)} is not ready for transmission`);
    const [po] = await tx.select().from(PO).where(eq(PO.jobId, jobId)).limit(1);
    const [u] = job.unitId ? await tx.select({ n: UN.number }).from(UN).where(eq(UN.id, job.unitId)) : [];
    const amount = job.transmittalAmount ?? (await this.jobs.latestVersion(tx, jobId))?.total ?? po?.total ?? '0';
    await tx.insert(TL).values({ tenantId: p.tenantId, transmittalId, jobId, clientPoId: po?.id ?? null, workOrder: `${job.workOrder}${job.operation ? `_${job.operation}` : ''}`, poNumber: po?.poNumber ?? '', description: job.scopeOfWork.slice(0, 300), unitNumber: u?.n ?? '', amount, outgoing: (job.outgoingCategory ?? 'new_calc') as (typeof OUTGOING)[number] });
  }
}

