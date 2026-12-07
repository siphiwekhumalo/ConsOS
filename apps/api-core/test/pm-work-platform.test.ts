import { describe, expect, it } from 'vitest';
import { DEFAULT_WORK_SETTINGS, applySettingsChange, complexityUplift, deepMerge, diffFromDefaults, effectiveSettings } from '../src/pm/work/settings';
import { actingFor, approvalTier, hashPin, newPin, parseAmount, parseCatalogueCsv, pinMatches, resolveRate, splitCsvLine } from '../src/pm/work/rules';

const rate = (rateKey: string, category = '', workType = '', unitPrice = '1.0000') => ({ rateKey, category, workType, unitPrice });

describe('resolveRate', () => {
  const items = [
    rate('rate_build_structure', '', '', '10.0000'),
    rate('rate_build_structure', 'tower', '', '12.0000'),
    rate('rate_build_structure', 'tower', 'shutdown', '14.0000'),
    rate('rate_complexity_build', '001,002', '', '0.1000'),
    rate('rate_height_build', '10,20', '', '0.0500'),
  ];
  it('prefers an exact category, then the job’s own work type', () => {
    expect(resolveRate(items, 'rate_build_structure', 'tower', 'maintenance')?.unitPrice).toBe('12.0000');
    expect(resolveRate(items, 'rate_build_structure', 'tower', 'shutdown')?.unitPrice).toBe('14.0000');
    expect(resolveRate(items, 'rate_build_structure', 'Tower', 'shutdown')?.unitPrice).toBe('14.0000');
  });
  it('falls back to the any-category rate, never to another category', () => {
    expect(resolveRate(items, 'rate_build_structure', 'birdcage')?.unitPrice).toBe('10.0000');
    expect(resolveRate(items, 'rate_height_build', '20,30')).toBeNull();
  });
  it('matches a category inside a list, but a height band is a whole category', () => {
    expect(resolveRate(items, 'rate_complexity_build', '002')?.unitPrice).toBe('0.1000');
    expect(resolveRate(items, 'rate_complexity_build', '003')).toBeNull();
    expect(resolveRate(items, 'rate_height_build', '10,20')?.unitPrice).toBe('0.0500');
  });
  it('ignores rates for a different work type', () => {
    expect(resolveRate([rate('x', '', 'shutdown')], 'x', '', 'maintenance')).toBeNull();
  });
});

describe('catalogue CSV', () => {
  it('splits quoted cells', () => {
    expect(splitCsvLine('a,"b, c","say ""hi"""')).toEqual(['a', 'b, c', 'say "hi"']);
  });
  it('reads amounts as people type them', () => {
    expect(parseAmount('R1,234.50')).toBe('1234.5000');
    expect(parseAmount('1 234,5')).toBe('1234.5000');
    expect(parseAmount('0.15')).toBe('0.1500');
    expect(parseAmount('abc')).toBeNull();
    expect(parseAmount('1.123456')).toBeNull();
  });
  it('finds columns by heading and reports every bad line', () => {
    const csv = [
      'Activity Number;Rate Key;Category;Event;Discipline;Short Text;UoM;Unit Rate;Type',
      'S001;rate_build_structure;tower;;scaffolding;Build tower;m3;125,50;',
      'S002;rate_priority_build;1;shutdown;scaffolding;P1 surcharge;%;0.2;factor',
      ';BAD KEY;;;painting;x;;nope;',
      'S001;rate_build_structure;tower;;scaffolding;dup;m3;1;',
    ].join('\n');
    const { rows, errors } = parseCatalogueCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ code: 'S001', rateKey: 'rate_build_structure', category: 'tower', workType: '', unitPrice: '125.5000', isFactor: false });
    expect(rows[1]).toMatchObject({ workType: 'shutdown', isFactor: true, unitPrice: '0.2000' });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/^Line 4: rate key.*discipline.*unit is required.*not a price/);
    expect(errors[1]).toMatch(/^Line 5: .*appear twice/);
  });
  it('names missing required columns', () => {
    expect(parseCatalogueCsv('code,description\nx,y').errors[0]).toBe('Missing columns: rate key, discipline, unit, unit price');
  });
});

describe('approval tiers', () => {
  const limits = { tier1UserId: 'a', tier1Limit: '50000.00', tier2UserId: 'b', tier2Limit: '250000.00' };
  it('needs nobody, the tier-1 approver, or both', () => {
    expect(approvalTier('49999.99', limits)).toBe('none');
    expect(approvalTier('50000.00', limits)).toBe('tier1');
    expect(approvalTier('250000.00', limits)).toBe('both');
  });
  it('cannot decide without limits', () => {
    expect(approvalTier('1.00', null)).toBeNull();
  });
  it('a stand-in acts only inside their dates', () => {
    const d = [{ fromUserId: 'a', toUserId: 'c', startsOn: '2026-11-10', endsOn: '2026-11-20' }];
    expect(actingFor('a', d, '2026-11-15')).toEqual(['a', 'c']);
    expect(actingFor('a', d, '2026-11-21')).toEqual(['a']);
    expect(actingFor('b', d, '2026-11-15')).toEqual(['b']);
  });
});

describe('signing PINs', () => {
  it('hashes with a salt and checks in constant time', () => {
    const { salt, pinHash } = newPin('12345');
    expect(pinHash).toBe(hashPin('12345', salt));
    expect(pinMatches('12345', salt, pinHash)).toBe(true);
    expect(pinMatches('12346', salt, pinHash)).toBe(false);
    expect(pinMatches('1234', salt, pinHash)).toBe(false);
    expect(newPin('12345').salt).not.toBe(salt);
  });
  it('refuses a PIN that is not five digits', () => {
    expect(() => newPin('12a45')).toThrow(/five digits/);
  });
});

describe('work settings', () => {
  it('merges objects key by key and replaces arrays', () => {
    expect(deepMerge({ a: { b: 1, c: 2 }, l: [1, 2] }, { a: { c: 3 }, l: [9] })).toEqual({ a: { b: 1, c: 3 }, l: [9] });
  });
  it('layers an organisation’s overrides over the defaults', () => {
    const s = effectiveSettings({ scaffold: { manhoursPerTon: 30 } });
    expect(s.scaffold.manhoursPerTon).toBe(30);
    expect(s.scaffold.frameKgPerM3).toBe(20);
  });
  it('falls back to defaults when stored settings are broken', () => {
    expect(effectiveSettings({ scaffold: { manhoursPerTon: 'lots' } })).toEqual(DEFAULT_WORK_SETTINGS);
  });
  it('validates a change and stores only the difference', () => {
    const bad = applySettingsChange({}, { gate: { lunchHours: 30 } });
    expect(bad.success).toBe(false);
    const ok = applySettingsChange({}, { gate: { lunchHours: 0.5 } });
    expect(ok.success).toBe(true);
    expect(diffFromDefaults(ok.data)).toEqual({ gate: { lunchHours: 0.5 } });
  });
  it('looks up complexity uplift by class', () => {
    expect(complexityUplift(DEFAULT_WORK_SETTINGS, 'C')).toBe(0.3);
    expect(complexityUplift(DEFAULT_WORK_SETTINGS, '')).toBe(0);
    expect(complexityUplift(DEFAULT_WORK_SETTINGS, 'Z')).toBe(0);
  });
});
