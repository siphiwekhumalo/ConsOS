import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Decimal } from '@constructos/dsl-parser';

// ============================================================================ rates

export interface RateLike {
  rateKey: string;
  category: string;
  workType: string;
  unitPrice: string;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * The catalogue rate for a rate key, category and work type. The most specific
 * match wins:
 *  - category: an exact match beats a list that contains it ("001,002"), and
 *    either beats a blank (any) category; no other category ever matches;
 *  - work type: the job's own work type beats a rate for any work type.
 */
export function resolveRate<T extends RateLike>(items: T[], rateKey: string, category = '', workType = ''): T | null {
  const want = norm(category);
  let best: T | null = null;
  let bestScore = -1;
  for (const it of items) {
    if (it.rateKey !== rateKey) continue;
    if (it.workType && it.workType !== workType) continue;
    const cat = norm(it.category);
    let c: number;
    if (cat === want) c = want ? 3 : 1;
    else if (want && cat.split(',').map((x) => x.trim()).includes(want)) c = 2;
    else if (!cat) c = 1;
    else continue;
    const score = c * 2 + (it.workType ? 1 : 0);
    if (score > bestScore) {
      best = it;
      bestScore = score;
    }
  }
  return best;
}

// ============================================================================ catalogue import

export const DISCIPLINES = ['scaffolding', 'labour', 'insulation', 'coatings', 'general'] as const;
export const WORK_TYPES = ['', 'maintenance', 'shutdown', 'project'] as const;

export interface CatalogueRow {
  code: string;
  rateKey: string;
  category: string;
  workType: (typeof WORK_TYPES)[number];
  discipline: (typeof DISCIPLINES)[number];
  description: string;
  unit: string;
  unitPrice: string;
  isFactor: boolean;
}

/** Header names people actually use, mapped to fields. */
const HEADER_ALIASES: Record<keyof CatalogueRow, string[]> = {
  code: ['code', 'activity', 'activity number', 'activity_number', 'service number', 'servno', 'item code'],
  rateKey: ['rate key', 'rate_key', 'key'],
  category: ['category', 'band', 'variant'],
  workType: ['work type', 'work_type', 'event'],
  discipline: ['discipline', 'trade', 'scope'],
  description: ['description', 'short text', 'short_text', 'text'],
  unit: ['unit', 'uom', 'unit of measure', 'unit_of_measure'],
  unitPrice: ['unit price', 'unit_price', 'rate', 'unit rate', 'unit_rate', 'price', 'factor'],
  isFactor: ['is factor', 'is_factor', 'factor?', 'type'],
};

/** Split one CSV line, honouring double quotes. */
export function splitCsvLine(line: string, sep = ','): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Amounts as people type them: "1 234,50", "R1,234.50", "0.15". */
export function parseAmount(raw: string): string | null {
  let s = raw.replace(/[R\s ]/g, '');
  if (!s) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(s)) s = s.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const d = new Decimal(s);
  return d.decimalPlaces() > 4 ? null : d.toFixed(4);
}

/**
 * Read a rate catalogue CSV. Columns are found by their heading (see
 * HEADER_ALIASES); rate key, discipline, unit and price are required. Returns
 * the good rows and every problem with its line number; nothing half-applies.
 */
export function parseCatalogueCsv(text: string): { rows: CatalogueRow[]; errors: string[] } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return { rows: [], errors: ['The file is empty'] };
  const sep = (lines[0]!.match(/;/g)?.length ?? 0) > (lines[0]!.match(/,/g)?.length ?? 0) ? ';' : ',';
  const head = splitCsvLine(lines[0]!, sep).map(norm);
  const col = {} as Record<keyof CatalogueRow, number>;
  for (const [field, names] of Object.entries(HEADER_ALIASES) as [keyof CatalogueRow, string[]][]) col[field] = head.findIndex((h) => names.includes(h));
  const missing = (['rateKey', 'discipline', 'unit', 'unitPrice'] as const).filter((f) => col[f] < 0);
  if (missing.length) return { rows: [], errors: [`Missing column${missing.length > 1 ? 's' : ''}: ${missing.map((m) => HEADER_ALIASES[m][0]).join(', ')}`] };

  const rows: CatalogueRow[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  lines.slice(1).forEach((line, i) => {
    const n = i + 2;
    const cells = splitCsvLine(line, sep);
    const get = (f: keyof CatalogueRow) => (col[f] >= 0 ? (cells[col[f]] ?? '').trim() : '');
    const rateKey = get('rateKey').toLowerCase();
    const discipline = get('discipline').toLowerCase() as CatalogueRow['discipline'];
    const workType = get('workType').toLowerCase() as CatalogueRow['workType'];
    const price = parseAmount(get('unitPrice'));
    const factorCell = get('isFactor').toLowerCase();
    const problems: string[] = [];
    if (!/^[a-z0-9_.:-]{1,80}$/.test(rateKey)) problems.push('rate key must be lower-case letters, digits and _ . : -');
    if (!DISCIPLINES.includes(discipline)) problems.push(`discipline must be one of ${DISCIPLINES.join(', ')}`);
    if (!WORK_TYPES.includes(workType)) problems.push('work type must be maintenance, shutdown, project or blank');
    if (!get('unit')) problems.push('unit is required');
    if (price === null) problems.push(`"${get('unitPrice')}" is not a price`);
    const key = `${rateKey}|${norm(get('category'))}|${workType}`;
    if (seen.has(key)) problems.push('the same rate key, category and work type appear twice');
    seen.add(key);
    if (problems.length) {
      errors.push(`Line ${n}: ${problems.join('; ')}`);
      return;
    }
    rows.push({
      code: get('code').slice(0, 40),
      rateKey,
      category: get('category').slice(0, 60),
      workType,
      discipline,
      description: get('description').slice(0, 300),
      unit: get('unit').slice(0, 20),
      unitPrice: price!,
      isFactor: ['true', 'yes', 'y', '1', 'factor'].includes(factorCell),
    });
  });
  return { rows, errors };
}

// ============================================================================ approvals

export interface ApprovalLimits {
  tier1UserId: string;
  tier1Limit: string;
  tier2UserId: string;
  tier2Limit: string;
}

export type ApprovalTier = 'none' | 'tier1' | 'both';

/**
 * Who must approve a value (excl. VAT): below tier 1 nobody; from tier 1 the
 * tier-1 approver; from tier 2 both. A site without limits cannot decide:
 * null, and the caller refuses to proceed (approval never silently skipped).
 */
export function approvalTier(total: string, limits: ApprovalLimits | null): ApprovalTier | null {
  if (!limits) return null;
  const t = new Decimal(total);
  if (t.lessThan(limits.tier1Limit)) return 'none';
  if (t.lessThan(limits.tier2Limit)) return 'tier1';
  return 'both';
}

export interface Delegation {
  fromUserId: string;
  toUserId: string;
  startsOn: string;
  endsOn: string;
}

/** Who can act for an approver on a date: themselves plus anyone covering for them. */
export function actingFor(approverId: string, delegations: Delegation[], on: string): string[] {
  return [approverId, ...delegations.filter((d) => d.fromUserId === approverId && d.startsOn <= on && d.endsOn >= on).map((d) => d.toUserId)];
}

// ============================================================================ signing PINs

export const PIN_RE = /^\d{5}$/;

export function hashPin(pin: string, salt: string) {
  return createHash('sha256').update(`${salt}:${pin}`).digest('hex');
}

export function newPin(pin: string) {
  if (!PIN_RE.test(pin)) throw new Error('A PIN is five digits');
  const salt = randomBytes(16).toString('hex');
  return { salt, pinHash: hashPin(pin, salt) };
}

export function pinMatches(pin: string, salt: string, pinHash: string) {
  if (!PIN_RE.test(pin)) return false;
  const a = Buffer.from(hashPin(pin, salt), 'hex');
  const b = Buffer.from(pinHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
