import { Decimal } from '@constructos/dsl-parser';
import { parseDate } from './planning';
import { parseAmount, splitCsvLine } from './rules';

/**
 * Invoicing: the claim on a client's job completion certificate (JCC), and
 * remittances read from the client's payment advice. Pure.
 */

type Dec = InstanceType<typeof Decimal>;
const D = (v: string | number | null | undefined) => new Decimal(v ?? 0);
const q2 = (d: Dec) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export interface JccClientLine {
  item: string;
  code: string;
  description: string;
  orderQty: string;
  unitCost: string;
  lineValue: string;
}
export interface PricedRow {
  code: string;
  description: string;
  qty: string;
  unitPrice: string;
  total: string;
}
export interface JccClaimLine extends JccClientLine {
  deliveredQty: string;
  deliveredValue: string;
  source: 'priced' | 'manual' | 'none';
  qtyCapped: boolean;
  valueCapped: boolean;
}

/**
 * Match the client's certificate lines to our invoice by code and claim what
 * was delivered, never more than the order allows:
 *  - quantity = the invoiced quantity, capped at the order quantity (a lump-sum
 *    line, unit cost 1, is claimed as its invoiced value);
 *  - value = invoiced total when not capped, else capped quantity × unit cost;
 *  - a value over the line's value is capped at the line's value and quantity.
 * Invoiced work the certificate has no line for is unclaimable (stranded).
 */
export function buildClaim(client: JccClientLine[], priced: PricedRow[]) {
  const byCode = new Map<string, { qty: Dec; total: Dec; description: string }>();
  for (const r of priced) {
    if (!r.code) continue;
    const x = byCode.get(r.code) ?? { qty: new Decimal(0), total: new Decimal(0), description: r.description };
    x.qty = x.qty.plus(r.qty);
    x.total = x.total.plus(r.total);
    byCode.set(r.code, x);
  }
  const lines: JccClaimLine[] = client.map((c) => {
    const p = byCode.get(c.code);
    if (!p) return { ...c, deliveredQty: '0.000', deliveredValue: '0.00', source: 'none', qtyCapped: false, valueCapped: false };
    const lumpSum = D(c.unitCost).equals(1);
    let qty = lumpSum ? p.total : p.qty;
    let qtyCapped = false;
    if (!lumpSum && D(c.orderQty).greaterThan(0) && qty.greaterThan(c.orderQty)) {
      qty = D(c.orderQty);
      qtyCapped = true;
    }
    let value = qtyCapped ? q2(qty.times(c.unitCost)) : q2(p.total);
    let valueCapped = false;
    if (D(c.lineValue).greaterThan(0) && value.greaterThan(c.lineValue)) {
      value = D(c.lineValue);
      qty = D(c.orderQty).greaterThan(0) ? D(c.orderQty) : qty;
      valueCapped = true;
    }
    return { ...c, deliveredQty: qty.toFixed(3), deliveredValue: value.toFixed(2), source: 'priced', qtyCapped, valueCapped };
  });
  const onCert = new Set(client.map((c) => c.code));
  const unclaimable = [...byCode].filter(([code]) => !onCert.has(code)).map(([code, x]) => ({ code, description: x.description, total: x.total.toFixed(2) }));
  const claimed = lines.reduce((s, l) => s.plus(l.deliveredValue), new Decimal(0));
  const invoiced = [...byCode.values()].reduce((s, x) => s.plus(x.total), new Decimal(0));
  return { lines, unclaimable, claimedTotal: claimed.toFixed(2), strandedValue: Decimal.max(invoiced.minus(claimed), 0).toFixed(2) };
}

const HEAD: Record<keyof JccClientLine, string[]> = {
  item: ['item', 'po item', 'poitm', 'line'],
  code: ['code', 'service number', 'servno', 'service no', 'activity', 'activity number'],
  description: ['description', 'short text', 'text'],
  orderQty: ['order qty', 'quantity', 'po qty', 'qty'],
  unitCost: ['unit cost', 'rate', 'price', 'unit price'],
  lineValue: ['line value', 'po line value', 'value', 'net value'],
};

/** Read the client's JCC lines from CSV (headings recognised by common names). */
export function parseJccCsv(text: string): { lines: JccClientLine[]; errors: string[] } {
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!rows.length) return { lines: [], errors: ['The file is empty'] };
  const sep = (rows[0]!.match(/;/g)?.length ?? 0) > (rows[0]!.match(/,/g)?.length ?? 0) ? ';' : ',';
  const head = splitCsvLine(rows[0]!, sep).map((h) => h.toLowerCase());
  const col = Object.fromEntries(Object.entries(HEAD).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))])) as Record<keyof JccClientLine, number>;
  if (col.code < 0) return { lines: [], errors: ['The file needs a code (service number) column'] };
  const errors: string[] = [];
  const lines: JccClientLine[] = [];
  rows.slice(1).forEach((r, i) => {
    const c = splitCsvLine(r, sep);
    const g = (k: keyof JccClientLine) => (col[k] >= 0 ? (c[col[k]] ?? '').trim() : '');
    const amt = (k: 'orderQty' | 'unitCost' | 'lineValue') => {
      const raw = g(k);
      if (!raw) return '0';
      const v = parseAmount(raw);
      if (v === null) errors.push(`Line ${i + 2}: ${k} "${raw}" is not a number`);
      return v ?? '0';
    };
    if (!g('code')) return errors.push(`Line ${i + 2}: no code`);
    lines.push({ item: g('item') || String(i + 1), code: g('code'), description: g('description'), orderQty: amt('orderQty'), unitCost: amt('unitCost'), lineValue: amt('lineValue') });
  });
  return { lines, errors };
}

export interface RemittanceLine {
  document: string;
  clearingDocument: string;
  poNumber: string;
  reference: string;
  amount: string;
  paymentDate: string | null;
}

/** Read a remittance advice CSV: document, clearing document, PO number, reference, amount (incl. VAT), payment date. */
export function parseRemittanceCsv(text: string): { lines: RemittanceLine[]; errors: string[] } {
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!rows.length) return { lines: [], errors: ['The file is empty'] };
  const sep = (rows[0]!.match(/;/g)?.length ?? 0) > (rows[0]!.match(/,/g)?.length ?? 0) ? ';' : ',';
  const head = splitCsvLine(rows[0]!, sep).map((h) => h.toLowerCase());
  const at = (...n: string[]) => head.findIndex((h) => n.includes(h));
  const col = { document: at('document', 'document no', 'invoice'), clearing: at('clearing document', 'clearing', 'payment document'), po: at('po number', 'po', 'purchase order'), ref: at('reference', 'ref', 'assignment'), amount: at('amount', 'value', 'amount incl vat'), date: at('payment date', 'date', 'clearing date') };
  if (col.document < 0 || col.amount < 0) return { lines: [], errors: ['The file needs document and amount columns'] };
  const errors: string[] = [];
  const lines: RemittanceLine[] = [];
  rows.slice(1).forEach((r, i) => {
    const c = splitCsvLine(r, sep);
    const g = (k: keyof typeof col) => (col[k] >= 0 ? (c[col[k]] ?? '').trim() : '');
    const raw = g('amount').replace(/^-/, '');
    const amount = parseAmount(raw);
    if (!g('document') || amount === null) return errors.push(`Line ${i + 2}: ${!g('document') ? 'no document' : `amount "${g('amount')}" not understood`}`);
    lines.push({ document: g('document'), clearingDocument: g('clearing'), poNumber: g('po').replace(/[A-Za-z]+$/, ''), reference: g('ref'), amount: new Decimal(amount).toFixed(2), paymentDate: g('date') ? parseDate(g('date')) : null });
  });
  return { lines, errors };
}

/** A PO's remitted value excluding VAT. */
export const remittedExVat = (amountsInclVat: string[], vatRate: number) => q2(amountsInclVat.reduce((s, a) => s.plus(a), new Decimal(0)).div(1 + vatRate)).toFixed(2);

/** Transmittal reference for a date: TR-YYYYMMDD-NN. */
export const transmittalRef = (prefix: 'TR' | 'RTN', isoDate: string, n: number) => `${prefix}-${isoDate.replace(/-/g, '')}-${String(n).padStart(2, '0')}`;
