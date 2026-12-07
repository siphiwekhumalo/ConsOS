import { describe, expect, it } from 'vitest';
import { nextVariationRef, variationFromSource } from '../src/controls/variation-source';

describe('variation from a source', () => {
  it('dates a site instruction’s variation from the instruction', () => {
    const v = variationFromSource({ kind: 'si', ref: 'SI-004', subject: 'Clad line 4', detail: 'Add 0.8 mm aluminium', party: 'Sasol engineer', raisedOn: '2026-11-03', response: null, respondedOn: null, timeImpactDays: 3 });
    expect(v).toMatchObject({ title: 'Clad line 4', instructionRef: 'SI-004 (Sasol engineer)', notifiedOn: '2026-11-03', timeImpactDays: 3 });
    expect(v.description).toBe('Site instruction SI-004 from Sasol engineer.\n\nAdd 0.8 mm aluminium');
  });

  it('dates an RFI’s variation from its answer, or from when it was raised', () => {
    const base = { kind: 'rfi' as const, ref: 'RFI-012', subject: 'Insulation thickness', detail: '', party: 'Consultant', raisedOn: '2026-11-01', timeImpactDays: 0 };
    const answered = variationFromSource({ ...base, response: 'Use 75 mm', respondedOn: '2026-11-09' });
    expect(answered.notifiedOn).toBe('2026-11-09');
    expect(answered.description).toBe('RFI RFI-012 to Consultant.\n\nResponse (2026-11-09): Use 75 mm');
    expect(variationFromSource({ ...base, response: null, respondedOn: null }).notifiedOn).toBe('2026-11-01');
  });

  it('carries an issue and its action', () => {
    const v = variationFromSource({ kind: 'issue', ref: 'R-007', title: 'Client access delayed', description: 'Permit office closed', mitigation: 'Claim standing time', raisedOn: '2026-11-05' });
    expect(v).toMatchObject({ instructionRef: 'R-007', notifiedOn: '2026-11-05', timeImpactDays: 0 });
    expect(v.description).toBe('From issue R-007.\n\nPermit office closed\n\nAction: Claim standing time');
  });

  it('keeps within the variation’s field limits', () => {
    const v = variationFromSource({ kind: 'issue', ref: 'R-1', title: 'x'.repeat(300), description: 'y'.repeat(6000), mitigation: '', raisedOn: '2026-11-05' });
    expect(v.title.length).toBe(200);
    expect(v.description.length).toBe(5000);
  });

  it('numbers variations after the highest VO', () => {
    expect(nextVariationRef([])).toBe('VO-001');
    expect(nextVariationRef(['VO-002', 'vo-010', 'CE-99', 'VO-3'])).toBe('VO-011');
  });
});
