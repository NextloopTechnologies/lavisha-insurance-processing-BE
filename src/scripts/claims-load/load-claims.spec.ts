import { ClaimStatus } from '@prisma/client';
import { claimData, loadKey, readSanitisedClaims, runIdFor, runLoadedAt, workedOn } from './load-claims';
import { sanitizeWorkbook } from './sanitize';
import { readWorkbook, type Sheet } from './xlsx';
import { writeWorkbook } from './xlsx-write';

const sheet = (name: string, rows: string[][]): Sheet => ({
  name,
  rows: rows.map((cells, i) => ({
    rowNumber: i + 1,
    cells: new Map(cells.flatMap((v, j) => (v ? [[j, { value: v, isDate: false, isFormula: false }] as const] : []))),
  })),
});

// a client sheet, cleaned and written, then read back the way the loader reads it
const client = sheet('Joshi Hospital', [
  ['Name of Patient', 'TPA', 'CLAIM ID', 'DOA', 'DOD', 'Bill Amt', 'Final Approved Amt', 'Discount', 'TDS Amt', 'Gross Amt', 'Net Settled AMT', 'Paid Date', 'UTR', 'Status'],
  ['Demo Patient', 'Medi Assist', '1.23456789E8', '46281', '46284', '35103', '21916', '', '', '', '', '', '', 'Under Process'],
  ['Ravi Patil', 'Star', 'CIR/2026/100001/1234567', '46281', '46285', '50000', '45000', '500.5', '4500', '45000', '40500', '46300', 'UTR9', 'Settled'],
  ['Ravi Patil', 'Star', 'CIR/2026/100001/1234567', '46281', '46285', '50000', '45000', '500.5', '4500', '45000', '40500', '46300', 'UTR9', 'Settled'],
]);
const sanitised = () => readWorkbook(writeWorkbook(sanitizeWorkbook([client])));

describe('loader: reading the sanitised workbook', () => {
  it('reads every claim with its types, leaving out rows marked Skip', () => {
    const { hospitals, rows, problems } = readSanitisedClaims(sanitised());
    expect(problems).toEqual([]);
    expect(hospitals).toEqual(['Joshi Hospital']);
    expect(rows).toHaveLength(2); // the exact copy is marked Skip
    expect(rows[0]).toMatchObject({
      sheetRow: 2, hospital: 'Joshi Hospital', patient: 'Demo Patient', tpa: 'MEDI ASSIST', insurer: null,
      claimNo: '123456789', bill: 35103, approved: 21916, status: ClaimStatus.NOT_AVAILABLE,
    });
    expect(rows[0].doa?.toISOString().slice(0, 10)).toBe('2026-09-16');
    expect(rows[1]).toMatchObject({ tpa: null, insurer: 'STAR HEALTH', discount: 500.5, net: 40500, utr: 'UTR9', status: ClaimStatus.SETTLED });
  });

  it('reports a status someone typed in during review instead of guessing', () => {
    const sheets = sanitised();
    const claims = sheets[0];
    const statusCol = [...claims.rows[0].cells].find(([, c]) => c.value === 'Status')![0];
    claims.rows[1].cells.set(statusCol, { value: 'Pending', isDate: false, isFormula: false });
    const { rows, problems } = readSanitisedClaims(sheets);
    expect(rows).toHaveLength(1);
    expect(problems).toEqual(['Claims row 2: status "Pending" is neither Settled nor Not Available']);
  });

  it('accepts a date typed in by hand during review', () => {
    const sheets = sanitised();
    const claims = sheets[0];
    const dodCol = [...claims.rows[0].cells].find(([, c]) => c.value === 'Date of Discharge')![0];
    claims.rows[1].cells.set(dodCol, { value: '20/09/2026', isDate: false, isFormula: false });
    expect(readSanitisedClaims(sheets).rows[0].dod?.toISOString().slice(0, 10)).toBe('2026-09-20');
  });
});

describe('loader: the claim it writes', () => {
  const [, settled] = readSanitisedClaims(sanitised()).rows;
  const data = claimData(settled, 'patient-1', 'CLM-00042', 'run-1');

  it('marks the claim with its run and dates it at admission', () => {
    expect(data).toMatchObject({ refNumber: 'CLM-00042', patientId: 'patient-1', importRunId: 'run-1', status: ClaimStatus.SETTLED });
    expect((data.createdAt as Date).toISOString().slice(0, 10)).toBe('2026-09-16');
  });

  it('keeps the app\'s text money columns as text and the new ones as decimals', () => {
    expect(data).toMatchObject({ totalBill: '50000', totalApproval: '45000', settlementAmount: '45000', tds: '4500', transactionId: 'UTR9' });
    expect(String(data.discount)).toBe('500.5');
    expect(String(data.netAmount)).toBe('40500');
    expect(data.tpaName).toBeNull();
    expect(data.insuranceCompany).toBe('STAR HEALTH');
  });

  it('puts the payment date in the settlement date', () => {
    expect((data.settlementDate as Date).toISOString().slice(0, 10)).toBe('2026-10-05');
  });
});

describe('loader: a claim with no date of its own', () => {
  // KCC has no admission or discharge column, only the Month
  const kcc = sheet('KCC', [
    ['Month ', 'Patient Name', 'Company', 'claim No', 'Comp. Bill Amt', 'STATUS'],
    ['46174', 'Savita Raut', 'Care Health Insurance Limited', '82028481', '42819', 'Under process'],
    ['', 'No Month Patient', 'Care Health Insurance Limited', '82028482', '1000', 'Under process'],
  ]);
  const read = () => readSanitisedClaims(readWorkbook(writeWorkbook(sanitizeWorkbook([kcc])))).rows;

  it('is created in its Month', () => {
    const [withMonth] = read();
    expect(withMonth.doa).toBeNull();
    expect(withMonth.month?.toISOString().slice(0, 10)).toBe('2026-06-01');
    expect((claimData(withMonth, 'p', 'CLM-00001', 'run').createdAt as Date).toISOString().slice(0, 10)).toBe('2026-06-01');
  });

  it('is created on the load day when it has no Month either', () => {
    const loadedAt = new Date(Date.UTC(2026, 11, 8));
    const [, noMonth] = read();
    expect(claimData(noMonth, 'p', 'CLM-00002', 'run', loadedAt).createdAt).toBe(loadedAt);
  });

  it('prefers the admission date to the Month', () => {
    const [, settled] = readSanitisedClaims(sanitised()).rows;
    expect((claimData({ ...settled, month: new Date(Date.UTC(2026, 0, 1)) }, 'p', 'CLM-00003', 'run').createdAt as Date).toISOString().slice(0, 10)).toBe('2026-09-16');
  });
});

describe('loader: the same claim twice', () => {
  it('matches on hospital, patient, claim number and admission date', () => {
    const doa = new Date(Date.UTC(2026, 8, 16));
    expect(loadKey('h', 'p', '123456789', doa)).toBe(loadKey('h', 'p', '123456789', new Date(Date.UTC(2026, 8, 16))));
    expect(loadKey('h', 'p', '123456789', doa)).not.toBe(loadKey('h', 'p', '123456780', doa));
    expect(loadKey('h', 'p', null, null)).toBe('h|p||');
  });
});

describe('loader: rollback', () => {
  const loadedAt = new Date(Date.UTC(2026, 11, 8, 4, 36, 27, 400));
  const claim = (ref: string, updatedAt: Date, extra: Partial<{ comments: number; billing: unknown }> = {}) => ({
    refNumber: ref,
    updatedAt,
    billing: extra.billing ?? null,
    _count: { comments: extra.comments ?? 0, queries: 0, enhancements: 0 },
  });

  it('reads the load time back from the run id', () => {
    expect(runIdFor(loadedAt)).toBe('claims-load-20261208T043627');
    expect(runLoadedAt('claims-load-20261208T043627')?.toISOString()).toBe('2026-12-08T04:36:27.000Z');
    expect(runLoadedAt('something-else')).toBeNull();
  });

  it('dates every claim of a run at the load time', () => {
    const [, settled] = readSanitisedClaims(sanitised()).rows;
    expect(claimData(settled, 'p', 'CLM-00001', 'run', loadedAt).updatedAt).toBe(loadedAt);
  });

  it('counts a claim that was only edited as worked on, not just one with comments or billing', () => {
    const later = new Date(loadedAt.getTime() + 3_600_000);
    const touched = workedOn(
      [claim('A', loadedAt), claim('B', later), claim('C', loadedAt, { comments: 1 }), claim('D', loadedAt, { billing: { id: 'b' } })],
      runLoadedAt(runIdFor(loadedAt))!,
    );
    expect(touched.map((c) => c.refNumber)).toEqual(['B', 'C', 'D']);
  });
});
