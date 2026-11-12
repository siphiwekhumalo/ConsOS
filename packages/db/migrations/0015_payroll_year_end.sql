-- =============================================================================
-- 0015 — Payroll year-end: SARS tax tables for the 2027 tax year (1 March 2026 –
-- 28 February 2027) and the Employment Tax Incentive (ETI).
--
-- Source: SARS "Rates of tax for individuals" (2027 table, published
-- 25 February 2026), "Medical tax credit rates" (2027) and the UIF page
-- (ceiling R17 712 a month with effect from 1 June 2021, unchanged), read from
-- sars.gov.za on 12 November 2026.
--
-- Check: the under-65 tax threshold of R99 000 gives 18% × 99 000 = R17 820,
-- exactly the primary rebate, so tax is nil at the threshold.
-- =============================================================================

INSERT INTO tax_tables VALUES (
  '2026/27', '2026-03-01', '2027-02-28',
  '[{"from":0,"base":0,"rate":18},
    {"from":245101,"base":44118,"rate":26},
    {"from":383101,"base":79998,"rate":31},
    {"from":530201,"base":125599,"rate":36},
    {"from":695801,"base":185215,"rate":39},
    {"from":887001,"base":259783,"rate":41},
    {"from":1878601,"base":666339,"rate":45}]'::jsonb,
  17820, 9765, 3249, 17712, 376, 376, 254,
  'SARS rates of tax for individuals 2027 (published 25 Feb 2026); medical credits R376/R376/R254; UIF ceiling R17 712/month'
);

-- ---------------------------------------------------------------------------
-- Employment Tax Incentive. The employer opts in (it must qualify: registered
-- for PAYE, not a government entity, and so on); ETI is then worked out per
-- qualifying employee on each payslip. It reduces the PAYE the employer pays
-- over on the EMP201; it is not deducted from or added to the employee's pay.
-- Adding columns does not fire the freeze triggers on finalised pay runs.
-- ---------------------------------------------------------------------------
ALTER TABLE payroll_settings ADD COLUMN eti_eligible boolean NOT NULL DEFAULT false;
ALTER TABLE payslips ADD COLUMN eti numeric(12, 2) NOT NULL DEFAULT 0 CHECK (eti >= 0);
ALTER TABLE pay_runs ADD COLUMN eti_total numeric(18, 2) NOT NULL DEFAULT 0 CHECK (eti_total >= 0);