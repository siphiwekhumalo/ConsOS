import { useEffect, useState } from 'react';
import { CheckCircle2, Download, FileCheck2, OctagonAlert, Printer, Receipt, Scale, Wallet } from 'lucide-react';
import { api, type TaxCertificate, type YearEnd as YearEndData } from '../../api';
import { useAsync } from '../../lib/useAsync';
import { date, zar } from '../../lib/format';
import { Alert, Badge, Button, Card, CardHeader, Dialog, Select, Skeleton, Stat, StatusPill, Table, Td, Th, Tr, errorMessage } from '../../components/ui';

const currentTaxYear = () => {
  const [y, m] = new Date().toISOString().slice(0, 7).split('-').map(Number) as [number, number];
  const start = m >= 3 ? y : y - 1;
  return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
};
const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** EMP501 reconciliation and employee tax certificates for a tax year. */
export function YearEnd() {
  const settings = useAsync(() => api.payroll.settings(), []);
  const [taxYear, setTaxYear] = useState(currentTaxYear());
  const [kind, setKind] = useState<'interim' | 'annual'>('annual');
  const [data, setData] = useState<YearEndData>();
  const [error, setError] = useState<string | null>(null);
  const [cert, setCert] = useState<string | null>(null);
  useEffect(() => {
    setData(undefined);
    setError(null);
    void api.payroll.yearEnd(taxYear, kind).then(setData, (e) => setError(errorMessage(e)));
  }, [taxYear, kind]);
  const years = [...new Set([currentTaxYear(), ...(settings.data?.taxTables.map((t) => t.taxYear) ?? [])])].sort().reverse();

  const csv = () => {
    if (!data) return;
    const head = ['Employee no', 'Name', 'Certificate', 'IT3(a) reason', 'Period from', 'Period to', '3699 Gross remuneration', '4102 PAYE', '4141 UIF', '4142 SDL', 'ETI'];
    const rows = data.certificates.map((c) => [c.employeeNo, c.name, c.type, c.reasonCode ?? '', c.periodFrom, c.periodTo, c.gross, c.paye, c.uif, c.sdl, c.eti]);
    const text = [head, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `certificates-${taxYear.replace('/', '-')}-${kind}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={taxYear} onChange={(e) => setTaxYear(e.target.value)} className="w-44" aria-label="Tax year">
          {years.map((y) => <option key={y} value={y}>Tax year {y}</option>)}
        </Select>
        <Select value={kind} onChange={(e) => setKind(e.target.value as 'interim' | 'annual')} className="w-64" aria-label="Reconciliation">
          <option value="interim">Interim (March to August)</option>
          <option value="annual">Annual (March to February)</option>
        </Select>
        {data && <span className="ml-auto">{data.balanced ? <StatusPill status="good">Reconciles</StatusPill> : <StatusPill status="warning">Does not reconcile yet</StatusPill>}</span>}
      </div>
      <p className="text-[13px] text-ink-2">
        A working paper for the EMP501 and the employees' IRP5 and IT3(a) certificates. Submit them through SARS e@syFile; the figures here come from finalised pay runs and the payments posted to PAYE, UIF and SDL payable.
      </p>
      {error && <Alert>{error}</Alert>}
      {!data ? <Skeleton className="h-96" /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="PAYE declared" icon={Receipt} value={zar(data.declared.paye)} hint={Number(data.declared.etiUsed) > 0 ? `less ETI ${zar(data.declared.etiUsed)}` : data.etiEligible ? 'no ETI in the period' : 'ETI not claimed'} />
            <Stat label="UIF and SDL" icon={Scale} value={zar(Number(data.declared.uif) + Number(data.declared.sdl))} hint={`UIF ${zar(data.declared.uif)} · SDL ${zar(data.declared.sdl)}`} />
            <Stat label="Payable to SARS" icon={FileCheck2} value={zar(data.declared.payable)} hint="per the EMP201s" />
            <Stat label="Paid to SARS" icon={Wallet} value={zar(data.declared.paid)} hint={Number(data.declared.payable) === Number(data.declared.paid) ? 'matches' : `${zar(Number(data.declared.payable) - Number(data.declared.paid))} difference`} />
          </div>

          <Card>
            <CardHeader title="Checks" />
            <ul className="mt-3 space-y-2 text-sm">
              {data.checks.map((c) => (
                <li key={c.message} className="flex items-start gap-2">
                  {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-good-ink" aria-label="OK" /> : <OctagonAlert className="mt-0.5 size-4 shrink-0 text-warning-ink" aria-label="Attention" />}
                  <span className={c.ok ? 'text-ink-2' : 'text-ink'}>{c.message}</span>
                </li>
              ))}
            </ul>
          </Card>

          <Card padded={false}>
            <div className="p-5 pb-4"><CardHeader title="EMP201 by month" subtitle="Each month's declaration, and what was paid by the 7th of the next month" /></div>
            <div className="overflow-x-auto">
              <Table>
                <thead><tr><Th>Month</Th><Th>Pay run</Th><Th right>PAYE</Th><Th right>ETI set off</Th><Th right>UIF</Th><Th right>SDL</Th><Th right>Payable</Th><Th right>Paid</Th><Th right>Difference</Th></tr></thead>
                <tbody>
                  {data.rows.map((r) => (
                    <Tr key={r.period}>
                      <Td className="whitespace-nowrap">{monthName(r.period)}</Td>
                      <Td>{r.status === 'finalised' ? <Badge tone="good" dot>Finalised</Badge> : r.status === 'draft' ? <Badge tone="warning" dot>Draft</Badge> : <span className="text-xs text-ink-3">No pay run</span>}</Td>
                      <Td right>{zar(r.paye, true)}</Td>
                      <Td right className="text-ink-2">{Number(r.etiUsed) ? `−${zar(r.etiUsed, true)}` : '—'}</Td>
                      <Td right>{zar(r.uif, true)}</Td>
                      <Td right>{zar(r.sdl, true)}</Td>
                      <Td right className="font-medium">{zar(r.payable, true)}</Td>
                      <Td right>{zar(r.paid, true)}</Td>
                      <Td right className={Number(r.difference) !== 0 ? 'font-medium text-critical-ink' : 'text-ink-3'}>{Number(r.difference) !== 0 ? zar(r.difference, true) : '—'}</Td>
                    </Tr>
                  ))}
                  <Tr className="font-semibold"><Td>Total</Td><Td /><Td right>{zar(data.declared.paye, true)}</Td><Td right>{Number(data.declared.etiUsed) ? `−${zar(data.declared.etiUsed, true)}` : '—'}</Td><Td right>{zar(data.declared.uif, true)}</Td><Td right>{zar(data.declared.sdl, true)}</Td><Td right>{zar(data.declared.payable, true)}</Td><Td right>{zar(data.declared.paid, true)}</Td><Td /></Tr>
                </tbody>
              </Table>
            </div>
          </Card>

          <Card padded={false}>
            <div className="p-5 pb-4">
              <CardHeader
                title="Employee tax certificates"
                subtitle={`An IRP5 where tax was withheld; an IT3(a) where it was not. Totals: PAYE ${zar(data.certificateTotals.paye)}, UIF ${zar(data.certificateTotals.uif)}, SDL ${zar(data.certificateTotals.sdl)}.`}
                actions={<Button size="sm" variant="secondary" icon={Download} disabled={!data.certificates.length} onClick={csv}>CSV</Button>}
              />
            </div>
            {data.certificates.length === 0 ? <p className="px-5 pb-5 text-sm text-ink-3">No finalised pay in this period.</p> : (
              <Table>
                <thead><tr><Th>Employee</Th><Th>Certificate</Th><Th>Period</Th><Th right>Gross</Th><Th right>PAYE</Th><Th right>UIF</Th><Th right>SDL</Th><Th right>ETI</Th></tr></thead>
                <tbody>
                  {data.certificates.map((c) => (
                    <Tr key={c.employeeId} onClick={() => setCert(c.employeeId)}>
                      <Td className="font-medium">{c.name}<div className="text-xs font-normal text-ink-3">{c.employeeNo}</div></Td>
                      <Td><Badge tone={c.type === 'IRP5' ? 'brand' : 'neutral'}>{c.type}</Badge>{c.reasonCode && <span className="ml-1 text-xs text-ink-3">reason {c.reasonCode}</span>}</Td>
                      <Td className="whitespace-nowrap text-ink-2">{date(c.periodFrom)} – {date(c.periodTo)}</Td>
                      <Td right>{zar(c.gross, true)}</Td>
                      <Td right>{zar(c.paye, true)}</Td>
                      <Td right>{zar(c.uif, true)}</Td>
                      <Td right>{zar(c.sdl, true)}</Td>
                      <Td right className="text-ink-2">{Number(c.eti) ? zar(c.eti, true) : '—'}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      )}
      <CertificateDialog employeeId={cert} taxYear={taxYear} onClose={() => setCert(null)} />
    </div>
  );
}

function CertificateDialog({ employeeId, taxYear, onClose }: { employeeId: string | null; taxYear: string; onClose: () => void }) {
  const [c, setC] = useState<TaxCertificate>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setC(undefined);
    setError(null);
    if (employeeId) void api.payroll.certificate(employeeId, taxYear).then(setC, (e) => setError(errorMessage(e)));
  }, [employeeId, taxYear]);
  return (
    <Dialog open={employeeId !== null} onClose={onClose} title={c ? `${c.type} · ${c.employee.firstName} ${c.employee.lastName}` : 'Tax certificate'} description={c ? `Certificate ${c.certificateNo} · tax year ${c.taxYear}` : undefined} wide>
      {error ? <Alert>{error}</Alert> : !c ? <Skeleton className="h-64" /> : (
        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
            <div><dt className="text-xs text-ink-3">Employee no.</dt><dd>{c.employee.employeeNo}</dd></div>
            <div><dt className="text-xs text-ink-3">ID number</dt><dd className="font-mono">{c.employee.idNumber ?? c.employee.passportNo ?? '—'}</dd></div>
            <div><dt className="text-xs text-ink-3">Income tax number</dt><dd className="font-mono">{c.employee.taxNumber ?? <span className="font-sans text-warning-ink">Missing</span>}</dd></div>
            <div><dt className="text-xs text-ink-3">Period employed</dt><dd>{date(c.periodFrom)} – {date(c.periodTo)}</dd></div>
            <div><dt className="text-xs text-ink-3">Employer PAYE reference</dt><dd className="font-mono">{c.employer.payeReference ?? <span className="font-sans text-warning-ink">Missing</span>}</dd></div>
            <div><dt className="text-xs text-ink-3">Pay periods</dt><dd>{c.months}</dd></div>
          </dl>
          {c.reasonCode && <Alert tone="info">No tax was withheld, so this is an IT3(a), reason code {c.reasonCode} (remuneration below the tax threshold).</Alert>}
          <div className="overflow-hidden rounded-lg border border-line">
            <Table>
              <thead><tr><Th>Code</Th><Th>Description</Th><Th right>Amount</Th></tr></thead>
              <tbody>
                {c.codes.map((x) => (
                  <Tr key={x.code}>
                    <Td mono>{x.code}</Td>
                    <Td>{x.description}</Td>
                    <Td right className={x.code === '3699' || x.code === '4149' ? 'font-semibold' : undefined}>{zar(x.amount, true)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-ink-3">Opening this certificate was recorded in the audit trail.</p>
            <Button variant="secondary" icon={Printer} onClick={() => window.print()}>Print</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
