import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { schema, type ModuleId, type Tx, type UserRole } from '@constructos/db';
import { Decimal } from '@constructos/dsl-parser';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, RequiresModule, Permission } from '../auth/decorators';
import { EntitlementsService } from '../auth/entitlements.service';
import type { Principal } from '../auth/auth.types';
import { timeBarDaysLeft } from '../controls/calc';
import { complianceIssues, maintenanceDue } from '../operations/calc';
import { taxYearFor } from '../payroll/calc';
import { reorderSuggestions } from '../inventory/calc';
import {
  addDays,
  cashflowForecast,
  costByCategory,
  costValueTrend,
  monthEnd,
  monthKeys,
  payrollAnomalies,
  payrollOutflows,
  profitTrend,
  rankAlerts,
  type Alert,
  type CashItem,
} from './calc';

const COMMERCIAL: UserRole[] = ['owner', 'admin', 'project_manager', 'finance'];
const FINANCE: UserRole[] = ['owner', 'admin', 'finance'];
const BUYERS: UserRole[] = ['owner', 'admin', 'project_manager', 'finance'];
const STORES: UserRole[] = ['owner', 'admin', 'project_manager', 'finance', 'site_foreman'];
const FLEET: UserRole[] = ['owner', 'admin', 'project_manager', 'site_foreman', 'finance'];
const WORKFORCE: UserRole[] = ['owner', 'admin', 'finance', 'project_manager', 'site_foreman'];
const APPROVERS: UserRole[] = ['owner', 'admin', 'project_manager'];

const today = () => new Date().toISOString().slice(0, 10);
const intParam = (v: string | undefined, def: number, min: number, max: number) => {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestException(`Expected a whole number from ${min} to ${max}`);
  return n;
};
const sumOf = (rows: { v: string }[]) => rows.reduce((s, r) => s.plus(r.v), new Decimal(0)).toFixed(2);
/** Where each alert is dealt with: the module section in the web app (project alerts keep their project link). */
const SECTION_LINK: Record<string, string> = {
  'ar.overdue': '/finance/receivables',
  'ap.due': '/finance/payables',
  'ap.drafts': '/finance/payables',
  'bank.unmatched': '/finance/banking',
  'period.lock': '/finance/ledger',
  'po.awaiting': '/procurement/orders',
  'po.late': '/procurement/orders',
  'suppliers.bbbee': '/procurement/suppliers',
  'stores.reorder': '/procurement/stores',
  'plant.compliance_expired': '/fleet/register',
  'plant.compliance_expiring': '/fleet/register',
  'plant.maintenance': '/fleet/register',
  'plant.down': '/fleet/work-orders',
  'hse.unreported': '/hse/incidents',
  'hse.uninvestigated': '/hse/incidents',
  'hse.actions': '/hse/actions',
  'quality.ncrs': '/hse/ncrs',
  'people.tickets_expired': '/payroll/employees',
  'people.tickets_expiring': '/payroll/employees',
  'people.timesheets': '/payroll/time',
  'people.leave': '/payroll/leave',
  'payroll.tax_tables': '/payroll/runs',
  'payroll.checks': '/payroll/runs',
  'crm.closing': '/crm/pipeline',
  'crm.follow_ups': '/crm/activities',
};

/** "R 852 035" for amounts inside alert text (the structured `amount` field keeps cents). */
const rands = (v: string) => `R ${Math.round(Number(v)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}`;
const plural =(n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Business intelligence: trends, the cash-flow forecast and the action centre.
 * Headline KPIs per module stay with their modules (portfolio CVR, HSE KPIs,
 * CRM pipeline, stock valuation); this adds what needs data from several.
 */
@Controller('analytics')
export class AnalyticsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** Month by month: portfolio cost vs certified value, the income statement, and project cost by category. */
  @Get('trends')
  @RequiresModule('mod_finance')
  @Permission('analytics.view')
  trends(@CurrentUser() p: Principal, @Query('months') monthsParam?: string) {
    const months = monthKeys(today(), intParam(monthsParam, 12, 3, 36));
    const from = `${months[0]}-01`;
    const to = monthEnd(months[months.length - 1]!);
    return this.db.forTenant(p.tenantId, async (tx) => {
      const CE = schema.costEntries;
      const month = (col: unknown) => sql<string>`to_char(${col}, 'YYYY-MM')`;
      const [certified, costs, gl] = await Promise.all([
        tx
          .select({ projectId: schema.valuations.projectId, periodEnd: schema.valuations.periodEnd, grossToDate: schema.valuations.grossToDate })
          .from(schema.valuations)
          .where(inArray(schema.valuations.status, ['certified', 'paid'])),
        // Monthly totals per category, including everything before the window (the trend is cumulative).
        tx
          .select({ month: month(CE.entryDate), category: sql<string>`${CE.category}::text`, amount: sql<string>`sum(${CE.amount})::text` })
          .from(CE)
          .where(lte(CE.entryDate, to))
          .groupBy(month(CE.entryDate), CE.category),
        tx
          .select({ month: month(schema.journals.entryDate), type: sql<string>`${schema.accounts.type}::text`, code: schema.accounts.code, net: sql<string>`sum(${schema.journalLines.debit} - ${schema.journalLines.credit})::text` })
          .from(schema.journalLines)
          .innerJoin(schema.journals, eq(schema.journals.id, schema.journalLines.journalId))
          .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
          .where(and(gte(schema.journals.entryDate, from), lte(schema.journals.entryDate, to), inArray(schema.accounts.type, ['income', 'expense'])))
          .groupBy(month(schema.journals.entryDate), schema.accounts.type, schema.accounts.code),
      ]);
      const costRows = costs.map((c) => ({ entryDate: `${c.month}-01`, category: c.category, amount: c.amount }));
      const cv = costValueTrend(months, certified, costRows);
      const pl = profitTrend(months, gl);
      return {
        from,
        to,
        months: months.map((m, i) => ({ ...cv[i]!, ...pl[i]! })),
        costByCategory: costByCategory(months, costRows),
      };
    });
  }

  /** Weekly cash forecast: bank today, plus receipts due, less suppliers, payroll and open orders. */
  @Get('cashflow')
  @RequiresModule('mod_finance')
  @Permission('analytics.cashflow')
  cashflow(@CurrentUser() p: Principal, @Query('weeks') weeksParam?: string) {
    const weeks = intParam(weeksParam, 13, 4, 26);
    const t = today();
    return this.db.forTenant(p.tenantId, async (tx) => {
      const A = schema.accounts;
      const JL = schema.journalLines;
      const CI = schema.customerInvoices;
      const SI = schema.supplierInvoices;
      const [[bank], [owed], ar, ap, [lastRun], commitments] = await Promise.all([
        tx.select({ v: sql<string>`coalesce(sum(${JL.debit} - ${JL.credit}), 0)::text` }).from(JL).innerJoin(A, eq(A.id, JL.accountId)).where(eq(A.isBank, true)),
        // Credit balances still owed on payroll accounts.
        tx
          .select({
            wages: sql<string>`coalesce(sum(${JL.credit} - ${JL.debit}) filter (where ${A.systemKey} = 'wages_payable'), 0)::text`,
            statutory: sql<string>`coalesce(sum(${JL.credit} - ${JL.debit}) filter (where ${A.systemKey} = 'payroll_liabilities'), 0)::text`,
          })
          .from(JL)
          .innerJoin(A, eq(A.id, JL.accountId))
          .where(inArray(A.systemKey, ['wages_payable', 'payroll_liabilities'])),
        tx
          .select({ date: CI.dueDate, amount: sql<string>`(${CI.total} - ${CI.amountPaid})::text`, no: CI.invoiceNo, who: schema.customers.name })
          .from(CI)
          .innerJoin(schema.customers, eq(schema.customers.id, CI.customerId))
          .where(inArray(CI.status, ['issued', 'part_paid'])),
        tx
          .select({ date: SI.dueDate, amount: sql<string>`(${SI.total} - ${SI.amountPaid})::text`, no: SI.invoiceNo, who: schema.suppliers.name })
          .from(SI)
          .innerJoin(schema.suppliers, eq(schema.suppliers.id, SI.supplierId))
          .where(inArray(SI.status, ['approved', 'part_paid'])),
        tx.select().from(schema.payRuns).where(eq(schema.payRuns.status, 'finalised')).orderBy(desc(schema.payRuns.period)).limit(1),
        this.openCommitments(tx, t),
      ]);
      const receivables: CashItem[] = ar.map((r) => ({ date: r.date, amount: r.amount, label: `INV-${String(r.no ?? '').padStart(5, '0')} ${r.who}` }));
      const payables: CashItem[] = ap.map((r) => ({ date: r.date, amount: r.amount, label: `${r.no} ${r.who}` }));
      const payroll = payrollOutflows(lastRun ?? null, t, weeks, owed);
      const forecast = cashflowForecast({ today: t, weeks, opening: bank!.v, receivables, payables, payroll, commitments });
      const end = addDays(t, weeks * 7 - 1);
      const top = (items: CashItem[]) => [...items].filter((x) => x.date <= end).sort((a, b) => Number(b.amount) - Number(a.amount)).slice(0, 8);
      return {
        today: t,
        weeks,
        ...forecast,
        largest: { receipts: top(receivables), payments: top([...payables, ...commitments]) },
        assumptions: [
          'Customers and suppliers pay on the due date; overdue amounts move in the first week.',
          lastRun
            ? `Unpaid wages and PAYE, UIF and SDL are taken from the ledger; later months repeat the ${lastRun.period} run, with net pay on day ${Number(lastRun.payDate.slice(8))} and SARS paid by the 7th of the next month.`
            : 'No finalised pay run yet, so payroll is not included.',
          'Approved orders not yet invoiced are paid on the supplier’s terms after the required-by date.',
          'VAT payments and refunds, loan repayments and new work are not included.',
        ],
      };
    });
  }

  /** Exceptions across every module the caller can see, most severe first. */
  @Get('alerts')
  @Permission('dashboard.view')
  async alerts(@CurrentUser() p: Principal) {
    const modules = await this.entitlements.activeModules(p.tenantId);
    const can = (m: ModuleId | null, roles: UserRole[]) => (m === null || modules.includes(m)) && roles.includes(p.role);
    const t = today();
    return this.db.forTenant(p.tenantId, async (tx) => {
      const out: Alert[] = [];
      if (can('mod_finance', COMMERCIAL)) out.push(...(await this.projectAlerts(tx, t)));
      if (can('mod_finance', FINANCE)) out.push(...(await this.financeAlerts(tx, t)));
      if (can('mod_procurement', BUYERS)) out.push(...(await this.procurementAlerts(tx, t)));
      if (can('mod_procurement', STORES)) out.push(...(await this.storesAlerts(tx)));
      if (can('mod_fleet', FLEET)) out.push(...(await this.plantAlerts(tx, t)));
      if (can('mod_hse', ['owner', 'admin', 'project_manager', 'finance', 'site_foreman', 'viewer'])) out.push(...(await this.hseAlerts(tx, t)));
      if (can('mod_payroll', WORKFORCE)) out.push(...(await this.workforceAlerts(tx, t, p.role)));
      if (can('mod_crm', COMMERCIAL)) out.push(...(await this.crmAlerts(tx, t)));
      if (can('mod_commercial', [...COMMERCIAL, 'site_foreman'])) out.push(...(await this.pmAlerts(tx, t, p)));
      const ranked = rankAlerts(out).map((a) => ({ ...a, link: SECTION_LINK[a.id.startsWith('payroll.checks.') ? 'payroll.checks' : a.id] ?? a.link }));
      return { asAt: t, counts: { critical: ranked.filter((a) => a.severity === 'critical').length, warning: ranked.filter((a) => a.severity === 'warning').length, info: ranked.filter((a) => a.severity === 'info').length }, alerts: ranked };
    });
  }

  // ================================================================ alert checks

  private async projectAlerts(tx: Tx, t: string): Promise<Alert[]> {
    const V = schema.variations;
    const VAL = schema.valuations;
    const [drafts, slow] = await Promise.all([
      tx
        .select({ v: V, code: schema.projects.code })
        .from(V)
        .innerJoin(schema.projects, eq(schema.projects.id, V.projectId))
        .where(and(eq(V.status, 'draft'), sql`${V.timeBarDays} is not null`)),
      tx
        .select({ projectId: VAL.projectId, no: VAL.valuationNo, code: schema.projects.code })
        .from(VAL)
        .innerJoin(schema.projects, eq(schema.projects.id, VAL.projectId))
        .where(and(eq(VAL.status, 'submitted'), lt(VAL.submittedAt, new Date(Date.parse(`${t}T00:00:00Z`) - 21 * 86_400_000)))),
    ]);
    const now = new Date(`${t}T00:00:00Z`);
    const bars = drafts
      .map((d) => ({ ...d, left: timeBarDaysLeft(d.v, now) }))
      .filter((d): d is typeof d & { left: number } => d.left !== null && d.left <= 14)
      .sort((a, b) => a.left - b.left);
    const lapsed = bars.filter((b) => b.left < 0);
    const closing = bars.filter((b) => b.left >= 0);
    const describe = (b: (typeof bars)[number]) => `${b.v.ref} on ${b.code}: ${b.left < 0 ? `lapsed ${-b.left} days ago` : b.left === 0 ? 'last day today' : `${b.left} days left`}`;
    return [
      {
        id: 'variations.time_bar',
        module: 'projects',
        severity: closing.some((b) => b.left <= 3) ? 'critical' : 'warning',
        title: `${plural(closing.length, 'variation')} close to the contractual time bar`,
        detail: closing.slice(0, 3).map(describe).join(' · '),
        count: closing.length,
        amount: sumOf(closing.map((b) => ({ v: b.v.valueClaimed }))),
        link: closing[0] ? `/projects/${closing[0].v.projectId}` : '/projects',
      },
      {
        id: 'variations.time_barred',
        module: 'projects',
        severity: 'critical',
        title: `${plural(lapsed.length, 'draft variation')} past the time bar`,
        detail: `${lapsed.slice(0, 3).map(describe).join(' · ')}. Notify now and record why it was late, or withdraw it.`,
        count: lapsed.length,
        amount: sumOf(lapsed.map((b) => ({ v: b.v.valueClaimed }))),
        link: lapsed[0] ? `/projects/${lapsed[0].v.projectId}` : '/projects',
      },
      {
        id: 'valuations.uncertified',
        module: 'projects',
        severity: 'warning',
        title: `${plural(slow.length, 'valuation')} submitted over 21 days ago and not certified`,
        detail: slow.slice(0, 4).map((s) => `${s.code} valuation ${s.no}`).join(' · '),
        count: slow.length,
        link: slow[0] ? `/projects/${slow[0].projectId}` : '/projects',
      },
    ];
  }

  private async financeAlerts(tx: Tx, t: string): Promise<Alert[]> {
    const CI = schema.customerInvoices;
    const SI = schema.supplierInvoices;
    const B = schema.bankStatementLines;
    const out = sql<string>`(${CI.total} - ${CI.amountPaid})::text`;
    const [overdue, payable, drafts, unmatched, [settings]] = await Promise.all([
      tx.select({ v: out, dueDate: CI.dueDate }).from(CI).where(and(inArray(CI.status, ['issued', 'part_paid']), lt(CI.dueDate, t))),
      tx.select({ v: sql<string>`(${SI.total} - ${SI.amountPaid})::text`, dueDate: SI.dueDate }).from(SI).where(and(inArray(SI.status, ['approved', 'part_paid']), lte(SI.dueDate, addDays(t, 7)))),
      tx.select({ v: SI.total }).from(SI).where(eq(SI.status, 'draft')),
      tx.select({ v: sql<string>`abs(${B.amount})::text` }).from(B).where(and(isNull(B.matchedLineId), lt(B.txnDate, addDays(t, -7)))),
      tx.select().from(schema.financeSettings),
    ]);
    const veryLate = overdue.filter((o) => o.dueDate < addDays(t, -60));
    const latePay = payable.filter((o) => o.dueDate < t);
    // Expect last month to be locked by mid-month, and the month before that in any case.
    const expected = monthEnd(monthKeys(t, Number(t.slice(8)) >= 15 ? 2 : 3)[0]!);
    const lockGap = !settings?.lockedThrough || settings.lockedThrough < expected;
    return [
      {
        id: 'ar.overdue',
        module: 'finance',
        severity: veryLate.length ? 'critical' : 'warning',
        title: `${plural(overdue.length, 'customer invoice')} overdue`,
        detail: veryLate.length ? `${veryLate.length} more than 60 days late (${rands(sumOf(veryLate))})` : 'Follow up with the client’s accounts payable team.',
        count: overdue.length,
        amount: sumOf(overdue),
        link: '/finance',
      },
      {
        id: 'ap.due',
        module: 'finance',
        severity: latePay.length ? 'warning' : 'info',
        title: `${plural(payable.length, 'supplier invoice')} due within 7 days`,
        detail: latePay.length ? `${latePay.length} already past due (${rands(sumOf(latePay))})` : 'Plan the next payment run.',
        count: payable.length,
        amount: sumOf(payable),
        link: '/finance',
      },
      { id: 'ap.drafts', module: 'finance', severity: 'info', title: `${plural(drafts.length, 'supplier invoice')} waiting for approval`, detail: 'Approval checks each one against its order and deliveries.', count: drafts.length, amount: sumOf(drafts), link: '/finance' },
      { id: 'bank.unmatched', module: 'finance', severity: 'warning', title: `${plural(unmatched.length, 'bank statement line')} unmatched for over a week`, detail: 'Match them to ledger entries or post the missing payments and charges.', count: unmatched.length, amount: sumOf(unmatched), link: '/finance' },
      { id: 'period.lock', module: 'finance', severity: 'info', title: 'Accounting period not locked', detail: `Locked through ${settings?.lockedThrough ?? 'never'}; lock up to ${expected} once the month is reconciled.`, count: lockGap ? 1 : 0, link: '/finance' },
    ];
  }

  private async procurementAlerts(tx: Tx, t: string): Promise<Alert[]> {
    const PO = schema.purchaseOrders;
    const [awaiting, late, certs] = await Promise.all([
      tx.select({ v: PO.subtotal }).from(PO).where(eq(PO.status, 'submitted')),
      tx
        .select({ no: PO.poNo, requiredBy: PO.requiredBy })
        .from(PO)
        .where(
          and(
            eq(PO.status, 'approved'),
            lt(PO.requiredBy, t),
            sql`exists (select 1 from purchase_order_lines l where l.po_id = ${PO.id}
                 and l.quantity > coalesce((select sum(g.quantity) from goods_receipt_lines g where g.po_line_id = l.id), 0))`,
          ),
        )
        .orderBy(asc(PO.requiredBy)),
      tx
        .select({ name: schema.suppliers.name, expiry: schema.suppliers.bbbeeExpiry })
        .from(schema.suppliers)
        .where(and(eq(schema.suppliers.isActive, true), sql`${schema.suppliers.bbbeeLevel} is not null`, lte(schema.suppliers.bbbeeExpiry, addDays(t, 30)))),
    ]);
    const expired = certs.filter((c) => c.expiry! < t);
    return [
      { id: 'po.awaiting', module: 'procurement', severity: 'info', title: `${plural(awaiting.length, 'purchase order')} awaiting approval`, detail: 'Site is waiting on these to order.', count: awaiting.length, amount: sumOf(awaiting), link: '/procurement' },
      {
        id: 'po.late',
        module: 'procurement',
        severity: 'warning',
        title: `${plural(late.length, 'order')} past the required-by date and not fully delivered`,
        detail: late.slice(0, 4).map((l) => `PO-${String(l.no).padStart(5, '0')} due ${l.requiredBy}`).join(' · '),
        count: late.length,
        link: '/procurement',
      },
      {
        id: 'suppliers.bbbee',
        module: 'procurement',
        severity: expired.length ? 'warning' : 'info',
        title: `${plural(certs.length, 'B-BBEE certificate')} expired or expiring within 30 days`,
        detail: `${certs.slice(0, 4).map((c) => `${c.name} (${c.expiry})`).join(' · ')}. Spend only counts at their level while the certificate is valid.`,
        count: certs.length,
        link: '/procurement',
      },
    ];
  }

  private async storesAlerts(tx: Tx): Promise<Alert[]> {
    const [items, totals] = await Promise.all([
      tx.select().from(schema.stockItems).where(eq(schema.stockItems.isActive, true)),
      tx.select({ itemId: schema.stockBalances.itemId, quantity: sql<string>`sum(${schema.stockBalances.quantity})::text` }).from(schema.stockBalances).groupBy(schema.stockBalances.itemId),
    ]);
    const low = reorderSuggestions(items, totals);
    return [{ id: 'stores.reorder', module: 'stores', severity: 'warning', title: `${plural(low.length, 'stock item')} at or below the reorder level`, detail: low.slice(0, 5).map((r) => `${r.name}: ${Number(r.onHand)} ${r.unit}`).join(' · '), count: low.length, link: '/procurement' }];
  }

  private async plantAlerts(tx: Tx, t: string): Promise<Alert[]> {
    const AS = schema.assets;
    const [assets, plans] = await Promise.all([
      tx.select().from(AS).where(sql`${AS.status} <> 'disposed'`),
      tx.select().from(schema.maintenancePlans).where(eq(schema.maintenancePlans.isActive, true)),
    ]);
    const compliance = assets.flatMap((a) => complianceIssues(a, t).map((c) => ({ ...c, assetNo: a.assetNo })));
    const expired = compliance.filter((c) => c.status === 'expired');
    const expiring = compliance.filter((c) => c.status === 'expiring');
    const overdue = plans
      .map((pl) => ({ pl, asset: assets.find((a) => a.id === pl.assetId) }))
      .filter((x) => x.asset && maintenanceDue(x.pl, x.asset.meterReading, t).status === 'overdue');
    const down = assets.filter((a) => a.status === 'broken_down');
    const label = (k: string) => k.replace('_', ' ');
    return [
      { id: 'plant.compliance_expired', module: 'plant', severity: 'critical', title: `${plural(expired.length, 'plant document')} expired`, detail: `${expired.map((c) => `${c.assetNo} ${label(c.kind)}`).join(' · ')}. Do not use the machine until renewed.`, count: expired.length, link: '/fleet' },
      { id: 'plant.compliance_expiring', module: 'plant', severity: 'warning', title: `${plural(expiring.length, 'plant document')} expiring within 30 days`, detail: expiring.map((c) => `${c.assetNo} ${label(c.kind)} in ${c.daysLeft} days`).join(' · '), count: expiring.length, link: '/fleet' },
      { id: 'plant.maintenance', module: 'plant', severity: 'warning', title: `${plural(overdue.length, 'service')} overdue`, detail: overdue.map((x) => `${x.asset!.assetNo}: ${x.pl.description}`).join(' · '), count: overdue.length, link: '/fleet' },
      { id: 'plant.down', module: 'plant', severity: 'warning', title: `${plural(down.length, 'machine')} broken down`, detail: down.map((a) => `${a.assetNo} ${a.name}`).join(' · '), count: down.length, link: '/fleet' },
    ];
  }

  private async hseAlerts(tx: Tx, t: string): Promise<Alert[]> {
    const I = schema.incidents;
    const CA = schema.correctiveActions;
    const N = schema.ncrs;
    const [unreported, actions, ncrs, stale] = await Promise.all([
      tx.select({ no: I.incidentNo, title: I.title }).from(I).where(sql`(${I.dolReportable} and ${I.dolReportedOn} is null) or (${I.coidaReportable} and ${I.coidaReportedOn} is null)`),
      tx.select({ action: CA.action, dueOn: CA.dueOn }).from(CA).where(and(eq(CA.status, 'open'), lt(CA.dueOn, t))),
      tx.select({ no: N.ncrNo, title: N.title }).from(N).where(and(sql`${N.status} <> 'closed'`, lt(N.dueOn, t))),
      tx.select({ no: I.incidentNo }).from(I).where(and(eq(I.status, 'reported'), lt(I.occurredAt, new Date(Date.parse(`${t}T00:00:00Z`) - 7 * 86_400_000)))),
    ]);
    return [
      { id: 'hse.unreported', module: 'hse', severity: 'critical', title: `${plural(unreported.length, 'incident')} not yet reported to the Department of Employment and Labour or the Compensation Fund`, detail: unreported.map((u) => `INC-${String(u.no).padStart(4, '0')} ${u.title}`).join(' · '), count: unreported.length, link: '/hse' },
      { id: 'hse.actions', module: 'hse', severity: 'warning', title: `${plural(actions.length, 'corrective action')} overdue`, detail: actions.slice(0, 3).map((a) => `${a.action} (due ${a.dueOn})`).join(' · '), count: actions.length, link: '/hse' },
      { id: 'quality.ncrs', module: 'hse', severity: 'warning', title: `${plural(ncrs.length, 'non-conformance')} past the due date`, detail: ncrs.map((n) => `NCR-${String(n.no).padStart(4, '0')} ${n.title}`).join(' · '), count: ncrs.length, link: '/hse' },
      { id: 'hse.uninvestigated', module: 'hse', severity: 'info', title: `${plural(stale.length, 'incident')} reported over a week ago and not yet under investigation`, detail: 'Start the investigation to record causes and actions.', count: stale.length, link: '/hse' },
    ];
  }

  private async workforceAlerts(tx: Tx, t: string, role: UserRole): Promise<Alert[]> {
    const E = schema.employees;
    const C = schema.certifications;
    const alerts: Alert[] = [];
    const tickets = await tx
      .select({ kind: C.kind, expiresOn: C.expiresOn, employeeNo: E.employeeNo, name: sql<string>`${E.firstName} || ' ' || ${E.lastName}` })
      .from(C)
      .innerJoin(E, eq(E.id, C.employeeId))
      .where(and(eq(E.status, 'active'), lte(C.expiresOn, addDays(t, 30))));
    // Only the latest ticket of each kind per person counts: a renewed ticket replaces the old one.
    const renewed = await tx
      .select({ employeeNo: E.employeeNo, kind: C.kind })
      .from(C)
      .innerJoin(E, eq(E.id, C.employeeId))
      .where(sql`${C.expiresOn} is null or ${C.expiresOn} > ${addDays(t, 30)}`);
    const live = tickets.filter((x) => !renewed.some((r) => r.employeeNo === x.employeeNo && r.kind === x.kind));
    const expired = live.filter((x) => x.expiresOn! < t);
    const soon = live.filter((x) => x.expiresOn! >= t);
    alerts.push(
      { id: 'people.tickets_expired', module: 'people', severity: 'critical', title: `${plural(expired.length, 'ticket')} expired on active employees`, detail: `${expired.slice(0, 4).map((x) => `${x.name}: ${x.kind}`).join(' · ')}. They may not do that work until it is renewed.`, count: expired.length, link: '/payroll' },
      { id: 'people.tickets_expiring', module: 'people', severity: 'warning', title: `${plural(soon.length, 'ticket')} expiring within 30 days`, detail: soon.slice(0, 4).map((x) => `${x.name}: ${x.kind} (${x.expiresOn})`).join(' · '), count: soon.length, link: '/payroll' },
    );
    if (APPROVERS.includes(role)) {
      const [time, leave] = await Promise.all([
        tx.select({ v: sql<string>`count(*)::text` }).from(schema.timeEntries).where(eq(schema.timeEntries.status, 'submitted')),
        tx.select({ v: sql<string>`count(*)::text` }).from(schema.leaveRequests).where(eq(schema.leaveRequests.status, 'requested')),
      ]);
      const nTime = Number(time[0]!.v);
      const nLeave = Number(leave[0]!.v);
      alerts.push(
        { id: 'people.timesheets', module: 'people', severity: 'info', title: `${plural(nTime, 'timesheet entry', 'timesheet entries')} waiting for approval`, detail: 'Only approved time is paid and costed to projects.', count: nTime, link: '/payroll' },
        { id: 'people.leave', module: 'people', severity: 'info', title: `${plural(nLeave, 'leave request')} waiting for a decision`, detail: 'Decide before the next pay run.', count: nLeave, link: '/payroll' },
      );
    }
    if (FINANCE.includes(role)) alerts.push(...(await this.payrollControl(tx, t)));
    return alerts;
  }

  /** Payroll control: missing tax tables and exceptions on draft pay runs. */
  private async payrollControl(tx: Tx, t: string): Promise<Alert[]> {
    const TT = schema.taxTables;
    const PR = schema.payRuns;
    const PS = schema.payslips;
    const year = taxYearFor(t);
    const [tables, drafts, [finalised]] = await Promise.all([
      tx.select({ y: TT.taxYear }).from(TT).where(and(lte(TT.startsOn, t), gte(TT.endsOn, t))),
      tx.select().from(PR).where(eq(PR.status, 'draft')),
      tx.select().from(PR).where(eq(PR.status, 'finalised')).orderBy(desc(PR.period)).limit(1),
    ]);
    const alerts: Alert[] = [
      {
        id: 'payroll.tax_tables',
        module: 'people',
        severity: 'critical',
        title: `SARS tax tables for ${year} are not loaded`,
        detail: 'Pay runs dated in this tax year are refused until the published tables are added.',
        count: tables.length ? 0 : 1,
        link: '/payroll',
      },
    ];
    if (!drafts.length) return alerts;
    const E = schema.employees;
    const slips = await tx
      .select({ payRunId: PS.payRunId, employeeId: PS.employeeId, gross: PS.gross, net: PS.net, name: sql<string>`${E.firstName} || ' ' || ${E.lastName}` })
      .from(PS)
      .innerJoin(E, eq(E.id, PS.employeeId))
      .where(inArray(PS.payRunId, [...drafts.map((d) => d.id), ...(finalised ? [finalised.id] : [])]));
    const previous = finalised ? slips.filter((s) => s.payRunId === finalised.id) : [];
    for (const run of drafts) {
      const issues = payrollAnomalies(slips.filter((s) => s.payRunId === run.id), previous);
      alerts.push({
        id: `payroll.checks.${run.period}`,
        module: 'people',
        severity: 'warning',
        title: `${plural(issues.length, 'exception')} to review on the ${run.period} pay run`,
        detail: issues.slice(0, 4).map((i) => `${i.name}: ${i.detail}`).join(' · '),
        count: issues.length,
        link: '/payroll',
      });
    }
    return alerts;
  }

  private async crmAlerts(tx: Tx, t: string): Promise<Alert[]> {
    const O = schema.opportunities;
    const A = schema.crmActivities;
    const [closing, followUps] = await Promise.all([
      tx
        .select({ title: O.title, closingAt: O.closingAt, ref: O.tenderRef })
        .from(O)
        .where(and(inArray(O.stage, ['lead', 'qualifying', 'tendering']), gte(O.closingAt, new Date()), lte(O.closingAt, new Date(Date.parse(`${addDays(t, 8)}T00:00:00Z`)))))
        .orderBy(asc(O.closingAt)),
      tx.select({ v: sql<string>`count(*)::text` }).from(A).where(and(eq(A.followUpDone, false), lt(A.followUpOn, t))),
    ]);
    const n = Number(followUps[0]!.v);
    return [
      {
        id: 'crm.closing',
        module: 'crm',
        severity: 'warning',
        title: `${plural(closing.length, 'tender')} closing within 7 days and not yet submitted`,
        detail: closing.map((c) => `${c.ref ?? c.title} closes ${c.closingAt!.toISOString().slice(0, 10)}`).join(' · '),
        count: closing.length,
        link: '/crm',
      },
      { id: 'crm.follow_ups', module: 'crm', severity: 'info', title: `${plural(n, 'client follow-up')} overdue`, detail: 'Promised call-backs and next steps that have slipped.', count: n, link: '/crm' },
    ];
  }

  /** Project management: overdue work (everyone's for managers, your own otherwise), milestones and risks. */
  private async pmAlerts(tx: Tx, t: string, p: Principal): Promise<Alert[]> {
    const T = schema.pmTasks;
    const M = schema.pmMilestones;
    const R = schema.pmRisks;
    const manager = APPROVERS.includes(p.role);
    const [overdue, lateMs, high, reviews] = await Promise.all([
      tx
        .select({ no: T.taskNo, title: T.title })
        .from(T)
        .where(and(sql`${T.status} <> 'done'`, lt(T.dueOn, t), manager ? undefined : eq(T.assigneeId, p.userId)))
        .orderBy(asc(T.dueOn)),
      manager ? tx.select({ name: M.name }).from(M).where(and(isNull(M.completedOn), lt(M.dueOn, t))) : Promise.resolve([]),
      tx.select({ no: R.riskNo, title: R.title, score: R.score }).from(R).where(and(sql`${R.status} <> 'closed'`, gte(R.score, 15))).orderBy(desc(R.score)),
      tx.select({ no: R.riskNo }).from(R).where(and(sql`${R.status} <> 'closed'`, lte(R.reviewOn, t), manager ? undefined : eq(R.ownerId, p.userId))),
    ]);
    const ref = (n: number) => `PT-${String(n).padStart(4, '0')}`;
    return [
      { id: 'pm.overdue', module: 'pm', severity: 'warning', title: `${plural(overdue.length, manager ? 'task' : 'of your tasks', manager ? 'tasks' : 'of your tasks')} overdue`, detail: overdue.slice(0, 3).map((o) => `${ref(o.no)} ${o.title}`).join(' · '), count: overdue.length, link: '/pm/tasks' },
      { id: 'pm.milestones_late', module: 'pm', severity: 'critical', title: `${plural(lateMs.length, 'milestone')} past due and not signed off`, detail: lateMs.slice(0, 3).map((m) => m.name).join(' · '), count: lateMs.length, link: '/pm/milestones' },
      { id: 'pm.high_risks', module: 'pm', severity: 'warning', title: `${plural(high.length, 'high risk')} open (score 15 or more)`, detail: high.slice(0, 3).map((r) => `R-${String(r.no).padStart(3, '0')} ${r.title} (${r.score})`).join(' · '), count: high.length, link: '/pm/risks' },
      { id: 'pm.reviews', module: 'pm', severity: 'info', title: `${plural(reviews.length, 'risk review')} due`, detail: 'Reassess likelihood and impact, and update the mitigation.', count: reviews.length, link: '/pm/risks' },
    ];
  }

  // ================================================================ helpers

  /**
   * Approved orders not yet invoiced, incl. VAT, expected to be paid on the
   * supplier's terms after the required-by date (or two weeks after ordering).
   */
  private async openCommitments(tx: Tx, t: string): Promise<CashItem[]> {
    const PO = schema.purchaseOrders;
    const L = schema.purchaseOrderLines;
    const rows = await tx
      .select({
        no: PO.poNo,
        orderDate: PO.orderDate,
        requiredBy: PO.requiredBy,
        terms: schema.suppliers.paymentTermsDays,
        who: schema.suppliers.name,
        amount: sql<string>`sum(greatest(${L.quantity} - coalesce((
            select sum(sil.quantity) from supplier_invoice_lines sil
            join supplier_invoices si on si.id = sil.invoice_id and si.status <> 'void'
            where sil.po_line_id = ${L.id}), 0), 0) * ${L.unitPrice} * (1 + ${L.vatRate} / 100))::numeric(18,2)::text`,
      })
      .from(PO)
      .innerJoin(L, eq(L.poId, PO.id))
      .innerJoin(schema.suppliers, eq(schema.suppliers.id, PO.supplierId))
      .where(eq(PO.status, 'approved'))
      .groupBy(PO.id, PO.poNo, PO.orderDate, PO.requiredBy, schema.suppliers.paymentTermsDays, schema.suppliers.name);
    return rows
      .filter((r) => new Decimal(r.amount).greaterThan(0))
      .map((r) => {
        const delivered = r.requiredBy ?? addDays(r.orderDate, 14);
        const due = addDays(delivered > t ? delivered : t, r.terms);
        return { date: due, amount: r.amount, label: `PO-${String(r.no).padStart(5, '0')} ${r.who}` };
      });
  }
}
