import { describe, expect, it } from 'vitest';
import { buildClaim, parseJccCsv, parseRemittanceCsv, remittedExVat, transmittalRef } from '../src/pm/work/invoicing';

describe('JCC claim', () => {
  const priced = [
    { code: 'S1', description: 'Build', qty: '30', unitPrice: '100.00', total: '3000.00' },
    { code: 'S2', description: 'Hire', qty: '300', unitPrice: '2.00', total: '600.00' },
    { code: 'S3', description: 'Design', qty: '1200', unitPrice: '1.00', total: '1200.00' },
    { code: 'S9', description: 'Not on the certificate', qty: '1', unitPrice: '250.00', total: '250.00' },
  ];
  const client = [
    { item: '10', code: 'S1', description: 'Build', orderQty: '25', unitCost: '100', lineValue: '2500' },
    { item: '20', code: 'S2', description: 'Hire', orderQty: '1000', unitCost: '2', lineValue: '400' },
    { item: '30', code: 'S3', description: 'Design (lump sum)', orderQty: '1', unitCost: '1', lineValue: '5000' },
    { item: '40', code: 'S7', description: 'Nothing priced', orderQty: '5', unitCost: '10', lineValue: '50' },
  ];
  const r = buildClaim(client, priced);
  it('caps quantity at the order and values it at the client’s rate', () => {
    expect(r.lines[0]).toMatchObject({ deliveredQty: '25.000', deliveredValue: '2500.00', qtyCapped: true });
  });
  it('caps value at the line value', () => {
    expect(r.lines[1]).toMatchObject({ deliveredValue: '400.00', valueCapped: true, deliveredQty: '1000.000' });
  });
  it('claims a lump-sum line as its invoiced value', () => {
    expect(r.lines[2]).toMatchObject({ deliveredValue: '1200.00', deliveredQty: '1200.000', qtyCapped: false });
  });
  it('lines with nothing priced claim zero; priced work not on the certificate is stranded', () => {
    expect(r.lines[3]).toMatchObject({ deliveredValue: '0.00', source: 'none' });
    expect(r.unclaimable).toEqual([{ code: 'S9', description: 'Not on the certificate', total: '250.00' }]);
    expect(r.claimedTotal).toBe('4100.00');
    expect(r.strandedValue).toBe('950.00');
  });
});

describe('files', () => {
  it('reads JCC lines by common headings', () => {
    const { lines, errors } = parseJccCsv('PO Item;Service Number;Short Text;PO Qty;Unit Cost;PO Line Value\n10;S1;Build;25;100,00;2 500,00\n20;;x;1;1;1');
    expect(lines[0]).toMatchObject({ item: '10', code: 'S1', orderQty: '25.0000', unitCost: '100.0000', lineValue: '2500.0000' });
    expect(errors).toEqual(['Line 3: no code']);
  });
  it('reads remittances, folding letter suffixes on PO numbers and negative invoice amounts', () => {
    const { lines } = parseRemittanceCsv('Document,Clearing Document,PO Number,Amount,Payment Date\nINV1,CL1,4500001A,-1150.00,2026-11-14');
    expect(lines[0]).toMatchObject({ poNumber: '4500001', amount: '1150.00', paymentDate: '2026-11-14' });
    expect(remittedExVat(['1150.00', '575.00'], 0.15)).toBe('1500.00');
  });
  it('numbers transmittals by day', () => {
    expect(transmittalRef('TR', '2026-11-17', 3)).toBe('TR-20261117-03');
  });
});
