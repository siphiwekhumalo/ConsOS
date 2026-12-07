import { describe, expect, it } from 'vitest';
import {
  applyFilters,
  assign,
  campaignResults,
  closeMonth,
  duplicates,
  emailDomain,
  forecast,
  forecastCategory,
  funnel,
  leadScore,
  lossReasons,
  months,
  normaliseCompany,
  parseLeadsCsv,
  velocity,
  winLoss,
  type ForecastOpp,
  type Rule,
  type WinLossOpp,
} from '../src/crm/sales';

describe('lead score', () => {
  const base = { email: null, phone: null, jobTitle: null, sector: null, province: null, estimatedValue: null, rating: null, source: 'other' } as const;

  it('scores an empty lead zero and grades it D', () => {
    expect(leadScore(base, { recentActivities: 0, campaignResponses: 0 })).toMatchObject({ score: 0, grade: 'D', reasons: [] });
  });

  it('adds fit and engagement, explains each point and caps at 100', () => {
    const s = leadScore(
      { email: 'a@coal.co.za', phone: '011', jobTitle: 'Procurement Manager', sector: 'mining', province: 'MP', estimatedValue: '12000000.00', rating: 'hot', source: 'referral' },
      { recentActivities: 9, campaignResponses: 3 },
    );
    expect(s.score).toBe(100);
    expect(s.grade).toBe('A');
    expect(s.reasons.map((r) => r.why)).toContain('Senior or buying role');
  });

  it('penalises a cold rating but never below zero', () => {
    expect(leadScore({ ...base, rating: 'cold' }, { recentActivities: 0, campaignResponses: 0 }).score).toBe(0);
    const warm = leadScore({ ...base, email: 'x@y.z', sector: 'commercial', estimatedValue: '500000' }, { recentActivities: 1, campaignResponses: 0 });
    expect(warm.score).toBe(5 + 5 + 6 + 5);
    expect(warm.grade).toBe('D');
  });
});

describe('assignment rules', () => {
  const rule = (o: Partial<Rule>): Rule => ({ id: o.name ?? 'r', name: 'r', priority: 100, sectors: [], provinces: [], sources: [], assignees: ['u1'], nextIndex: 0, isActive: true, ...o });

  it('picks the first matching active rule by priority and rotates its people', () => {
    const rules = [
      rule({ name: 'catch-all', priority: 999, assignees: ['z'] }),
      rule({ name: 'mining MP', priority: 10, sectors: ['mining'], provinces: ['MP'], assignees: ['a', 'b'], nextIndex: 1 }),
      rule({ name: 'off', priority: 1, isActive: false }),
    ];
    expect(assign(rules, { sector: 'mining', province: 'MP', source: 'other' })).toEqual({ ruleId: 'mining MP', ruleName: 'mining MP', ownerId: 'b', nextIndex: 0 });
    expect(assign(rules, { sector: 'mining', province: 'GP', source: 'other' })?.ownerId).toBe('z');
    expect(assign(rules, { sector: null, province: 'MP', source: 'other' })?.ruleName).toBe('catch-all');
    expect(assign([rule({ sectors: ['power'] })], { sector: null, province: null, source: 'other' })).toBeNull();
  });

  it('copes with a next index beyond the list (people removed from the rule)', () => {
    expect(assign([rule({ assignees: ['a', 'b'], nextIndex: 7 })], { sector: null, province: null, source: 'x' })).toMatchObject({ ownerId: 'b', nextIndex: 0 });
  });
});

describe('duplicates', () => {
  it('normalises company names and ignores free-mail domains', () => {
    expect(normaliseCompany('The Coal Co (Pty) Ltd')).toBe('coal co');
    expect(emailDomain('x@Gmail.com')).toBeNull();
    expect(emailDomain('x@Sasol.com')).toBe('sasol.com');
  });

  it('ranks exact email, same name, same domain and similar names', () => {
    const found = duplicates({ company: 'Exxaro Resources (Pty) Ltd', email: 'thandi@exxaro.com' }, [
      { kind: 'account', id: 'a1', name: 'Exxaro Resources Ltd' },
      { kind: 'contact', id: 'c1', name: 'T M', company: 'Other', email: 'THANDI@exxaro.com' },
      { kind: 'lead', id: 'l1', name: 'J', company: 'Unrelated', email: 'j@exxaro.com' },
      { kind: 'account', id: 'a2', name: 'Exxaro Coal Resources' },
      { kind: 'account', id: 'a3', name: 'Glencore', website: 'https://www.glencore.com' },
    ]);
    expect(found.map((f) => [f.id, f.why])).toEqual([
      ['c1', 'Same email address'],
      ['a1', 'Same company name'],
      ['l1', 'Same email domain'],
      ['a2', 'Similar company name'],
    ]);
  });

  it('matches an account by its website domain', () => {
    const found = duplicates({ company: 'G', email: 'p@glencore.com' }, [{ kind: 'account', id: 'a3', name: 'Glencore SA', website: 'https://www.glencore.com/za' }]);
    expect(found[0]).toMatchObject({ id: 'a3', why: 'Same email domain' });
  });
});

describe('forecast', () => {
  const opp = (o: Partial<ForecastOpp>): ForecastOpp => ({
    id: Math.random().toString(36),
    ownerId: 'u1',
    stage: 'qualifying',
    forecastCategory: null,
    estimatedValue: '100.00',
    awardedValue: null,
    expectedAwardOn: '2027-01-20',
    closingAt: null,
    closedAt: null,
    ...o,
  });

  it('derives categories from the stage, with overrides only while open', () => {
    expect(forecastCategory('submitted', null)).toBe('commit');
    expect(forecastCategory('tendering', 'commit')).toBe('commit');
    expect(forecastCategory('won', 'pipeline')).toBe('closed');
    expect(forecastCategory('lost', 'commit')).toBe('omitted');
  });

  it('dates closed deals by close date and open ones by expected award, else closing date', () => {
    expect(closeMonth(opp({ stage: 'won', closedAt: '2026-12-03T10:00:00Z' }))).toBe('2026-12-01');
    expect(closeMonth(opp({ expectedAwardOn: null, closingAt: '2027-02-28T09:00:00Z' }))).toBe('2027-02-01');
    expect(closeMonth(opp({ expectedAwardOn: null }))).toBeNull();
  });

  it('builds months across a year end', () => {
    expect(months('2026-11-01', 4)).toEqual(['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01']);
  });

  it('rolls up commit into best case into pipeline, and measures closed against quota', () => {
    const opps = [
      opp({ stage: 'submitted', estimatedValue: '300.00' }),
      opp({ stage: 'tendering', estimatedValue: '200.00' }),
      opp({ stage: 'qualifying', estimatedValue: '100.00' }),
      opp({ stage: 'qualifying', estimatedValue: '50.00', forecastCategory: 'omitted' }),
      opp({ stage: 'won', awardedValue: '400.00', closedAt: '2027-01-05T00:00:00Z', ownerId: 'u2' }),
      opp({ stage: 'lost', closedAt: '2027-01-06T00:00:00Z' }),
      opp({ stage: 'qualifying', expectedAwardOn: null, id: 'undated' }),
    ];
    const f = forecast(opps, [{ userId: 'u1', period: '2027-01-01', amount: '500.00' }, { userId: 'u2', period: '2027-01-01', amount: '1000.00' }], ['2027-01-01'], ['u1', 'u2']);
    expect(f.team.months[0]).toMatchObject({ closed: '400.00', commit: '300.00', bestCase: '500.00', pipeline: '600.00', quota: '1500.00', attainment: '26.7', gap: '1100.00' });
    expect(f.owners[0]!.total).toMatchObject({ closed: '0.00', commit: '300.00', attainment: '0.0' });
    expect(f.owners[1]!.total).toMatchObject({ closed: '400.00', attainment: '40.0', gap: '600.00' });
    expect(f.undated).toEqual(['undated']);
  });
});

describe('funnel and velocity', () => {
  it('counts each opportunity once per stage reached, including skipped earlier stages', () => {
    const f = funnel([
      { opportunityId: 'a', toStage: 'lead' },
      { opportunityId: 'a', toStage: 'qualifying' },
      { opportunityId: 'a', toStage: 'lead' }, // moved back: still counted once
      { opportunityId: 'b', toStage: 'qualifying' }, // started in qualifying
      { opportunityId: 'b', toStage: 'tendering' },
      { opportunityId: 'b', toStage: 'submitted' },
      { opportunityId: 'b', toStage: 'won' },
    ]);
    expect(f.map((s) => [s.stage, s.reached, s.toNext])).toEqual([
      ['lead', 2, '100.0'],
      ['qualifying', 2, '50.0'],
      ['tendering', 1, '100.0'],
      ['submitted', 1, '100.0'],
      ['won', 1, null],
    ]);
  });

  it('computes sales velocity from open count, win rate, deal size and cycle', () => {
    const o = (stage: ForecastOpp['stage'], extra: Partial<ForecastOpp & { createdAt: string }> = {}) => ({
      id: 'x', ownerId: 'u', stage, forecastCategory: null, estimatedValue: '0', awardedValue: null, expectedAwardOn: null, closingAt: null, closedAt: null, createdAt: '2026-01-01T00:00:00Z', ...extra,
    });
    const v = velocity([
      o('won', { awardedValue: '1000.00', closedAt: '2026-01-11T00:00:00Z' }),
      o('won', { awardedValue: '3000.00', closedAt: '2026-01-31T00:00:00Z' }),
      o('lost'),
      o('tendering'),
      o('qualifying'),
      o('lead'),
    ]);
    // 3 open × 66.7% × R2000 ÷ 20 days = R200/day
    expect(v).toMatchObject({ openCount: 3, winRate: '66.7', avgWonValue: '2000.00', avgCycleDays: 20, perDay: '200.00', perMonth: '6000.00' });
    expect(velocity([o('lead')]).perDay).toBeNull();
  });
});

describe('win/loss', () => {
  const w = (o: Partial<WinLossOpp>): WinLossOpp => ({ stage: 'won', source: 'client_rfq', sector: 'mining', competitor: null, closeReason: null, ownerId: 'u', estimatedValue: '100.00', awardedValue: '100.00', createdAt: '2026-01-01', closedAt: '2026-01-11', ...o });

  it('groups by a dimension with win rates; competitors only from losses', () => {
    const opps = [w({}), w({ stage: 'lost', competitor: 'Rival', closeReason: 'Price too high.' }), w({ stage: 'lost', competitor: 'Rival', closeReason: 'price too high' }), w({ stage: 'no_bid', closeReason: 'Capacity' }), w({ source: 'referral' }), w({ stage: 'qualifying' })];
    expect(winLoss(opps, 'source')).toEqual([
      { key: 'client_rfq', won: 1, lost: 2, noBid: 1, wonValue: '100.00', lostValue: '200.00', winRate: '33.3', avgDaysToWin: 10 },
      { key: 'referral', won: 1, lost: 0, noBid: 0, wonValue: '100.00', lostValue: '0.00', winRate: '100.0', avgDaysToWin: 10 },
    ]);
    expect(winLoss(opps, 'competitor')).toEqual([{ key: 'Rival', won: 0, lost: 2, noBid: 0, wonValue: '0.00', lostValue: '200.00', winRate: '0.0', avgDaysToWin: null }]);
    expect(lossReasons(opps)).toEqual([{ reason: 'price too high', count: 2 }, { reason: 'capacity', count: 1 }]);
  });
});

describe('campaign results', () => {
  it('reports responses, conversions, sourced value and ROI on actual cost (else budget)', () => {
    const r = campaignResults(
      { actualCost: null, budgetedCost: '10000.00', expectedRevenue: null },
      [{ status: 'sent', leadId: 'a' }, { status: 'responded', leadId: 'b' }, { status: 'attended', leadId: null }, { status: 'planned', leadId: null }],
      [{ status: 'converted' }, { status: 'working' }],
      [{ stage: 'won', estimatedValue: '0', awardedValue: '50000.00' }, { stage: 'tendering', estimatedValue: '20000.00', awardedValue: null }, { stage: 'lost', estimatedValue: '1.00', awardedValue: null }],
    );
    expect(r).toEqual({
      members: 4, responded: 2, responseRate: '50.0', leads: 2, convertedLeads: 1, opportunities: 3,
      pipelineValue: '20000.00', won: 1, wonValue: '50000.00', cost: '10000.00', roi: '400.0', costPerLead: '5000.00',
    });
    expect(campaignResults({ actualCost: null, budgetedCost: null, expectedRevenue: null }, [], [], []).roi).toBeNull();
  });
});

describe('lead import', () => {
  it('maps flexible headers, normalises values and reports every bad line', async () => {
    const { splitCsvLine } = await import('../src/pm/work/rules');
    const csv =
      String.fromCharCode(0xfeff) +
      'Full Name,Company,E-mail,Industry,Province,Lead Source,Value\n' +
      'Thandi M,"Coal Co (Pty) Ltd",THANDI@coal.co.za,Mining,mp,Trade show,"R 1,500,000.00"\n' +
      ',Nameless,,,,,\n' +
      'Sam,Rail,not-an-email,,,,\n' +
      'Lee,Power,,,ZZ,,\n' +
      '\n' +
      'Ann,Plant,,,,,\n';
    const r = parseLeadsCsv(csv, (l) => splitCsvLine(l));
    expect(r.rows).toEqual([
      { line: 2, fullName: 'Thandi M', company: 'Coal Co (Pty) Ltd', email: 'thandi@coal.co.za', phone: null, jobTitle: null, sector: 'mining', province: 'MP', source: 'trade_show', estimatedValue: '1500000.00' },
      { line: 7, fullName: 'Ann', company: 'Plant', email: null, phone: null, jobTitle: null, sector: null, province: null, source: 'other', estimatedValue: null },
    ]);
    expect(r.errors).toEqual([
      'Line 3: name and company are required',
      'Line 4: "not-an-email" is not an email address',
      'Line 5: unknown province "ZZ" (use EC, FS, GP, KZN, LP, MP, NC, NW or WC)',
    ]);
    expect(parseLeadsCsv('Email\nx@y.z', (l) => l.split(',')).errors[0]).toMatch(/header/);
  });
});

describe('list view filters', () => {
  const rows = [
    { id: 1, search: 'Coal Co Thandi', status: 'new', ownerId: 'me1', sector: 'mining', value: '500.00', lastActivity: '2026-12-01', closingAt: null },
    { id: 2, search: 'Power Co', status: 'working', ownerId: 'u2', sector: 'power', value: '5000.00', lastActivity: '2026-10-01', closingAt: '2026-12-10T00:00:00Z' },
    { id: 3, search: 'Rail', status: 'working', ownerId: 'me1', sector: null, value: null, lastActivity: null, closingAt: '2027-03-01T00:00:00Z' },
  ];
  const now = new Date('2026-12-07T00:00:00Z');
  const ids = (f: Parameters<typeof applyFilters>[1]) => applyFilters(rows, f, 'me1', now).map((r) => r.id);

  it('filters by search, lists, "me", value range, closing window and idle days', () => {
    expect(ids({})).toEqual([1, 2, 3]);
    expect(ids({ search: 'co' })).toEqual([1, 2]);
    expect(ids({ status: ['working'], owner: 'me' })).toEqual([3]);
    expect(ids({ sector: ['mining', 'power'] })).toEqual([1, 2]);
    expect(ids({ minValue: '1000' })).toEqual([2]);
    expect(ids({ maxValue: '1000' })).toEqual([1, 3]);
    expect(ids({ closingWithinDays: 14 })).toEqual([2]);
    expect(ids({ idleDays: 30 })).toEqual([2, 3]);
  });
});
