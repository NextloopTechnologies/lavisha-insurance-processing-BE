import { cleanClaimNo, COLUMNS, excelNumberToDigits, parseAmount, parseDate, sanitizeSheet, sanitizeWorkbook } from './sanitize';
import { readSanitised } from './load-claims';
import { readWorkbook, type Cell, type Sheet } from './xlsx';
import { writeWorkbook } from './xlsx-write';

const cell = (value: string, isDate = false): Cell => ({ value, isDate, isFormula: false });
const sheet = (name: string, rows: string[][]): Sheet => ({
  name,
  rows: rows.map((cells, i) => ({
    rowNumber: i + 1,
    cells: new Map(cells.flatMap((v, j) => (v ? [[j, cell(v)] as const] : []))),
  })),
});
const ymd = (d: Date | null) => d?.toISOString().slice(0, 10);

describe('sanitise: claim numbers', () => {
  it('turns a number Excel stored into its digits, exactly', () => {
    expect(excelNumberToDigits('1.23456789E8')).toBe('123456789');
    expect(excelNumberToDigits('7654321.0')).toBe('7654321');
    expect(excelNumberToDigits('2.1234567890123E15')).toBe('2123456789012300');
  });

  it('flags a 16-digit number ending in 0 as possibly rounded, but not one stored whole', () => {
    expect(cleanClaimNo('2.1234567890123E15', true).flags[0]).toMatch(/rounded/);
    expect(cleanClaimNo('2.123456789012345E15', true)).toEqual({ claimNo: '2123456789012345', flags: [] });
    expect(cleanClaimNo('1.23456789E8', true)).toEqual({ claimNo: '123456789', flags: [] });
  });

  it('removes labels and moves a note after the number to the remark', () => {
    expect(cleanClaimNo('Cliam No : 11112222', false)).toEqual({ claimNo: '11112222', flags: [] });
    expect(cleanClaimNo('Claim No - 2222333344\nClaim Ref No - 555666', false)).toEqual({ claimNo: '2222333344', note: 'Claim Ref No - 555666', flags: [] });
    expect(cleanClaimNo('333444555\n\nCashless Cancellled', false)).toEqual({ claimNo: '333444555', note: 'Cashless Cancellled', flags: [] });
  });

  it('leaves no claim number when the cell only holds a note', () => {
    expect(cleanClaimNo('pt not cashless', false)).toEqual({ claimNo: null, note: 'pt not cashless', flags: ['no claim number'] });
  });

  it("flags two numbers in one cell but not Star's slashed format", () => {
    expect(cleanClaimNo('44445555, old : 44446666', false).flags[0]).toMatch(/two claim numbers/);
    expect(cleanClaimNo('55556666 / 55557777', false).flags[0]).toMatch(/two claim numbers/);
    expect(cleanClaimNo('CIR/2026/100001/1234567', false)).toEqual({ claimNo: 'CIR/2026/100001/1234567', flags: [] });
  });
});

describe('sanitise: dates and amounts', () => {
  it('reads an Excel date serial', () => {
    expect(ymd(parseDate(cell('46281', true), 'DOA').value)).toBe('2026-09-16');
  });

  it.each([
    ['18.04.2025', '2025-04-18'],
    ['DOA:12/10/2026', '2026-10-12'],
    ['DOD:-28/07/2026', '2026-07-28'],
    ['3-11-21', '2021-11-03'],
  ])('reads the text date %p', (text, expected) => {
    expect(ymd(parseDate(cell(text), 'DOA').value)).toBe(expected);
  });

  it('corrects and flags the two typing slips', () => {
    const glued = parseDate(cell('22/102026'), 'DOA');
    expect(ymd(glued.value)).toBe('2026-10-22');
    expect(glued.flags[0]).toMatch(/corrected/);
    const year = parseDate(cell('29/10/0226'), 'DOD');
    expect(ymd(year.value)).toBe('2026-10-29');
    expect(year.flags[0]).toMatch(/year corrected/);
  });

  it('moves a word typed into a date to the remark', () => {
    expect(parseDate(cell('Admitted'), 'DOD')).toEqual({ value: null, note: 'DOD: Admitted', flags: ['DOD is not a date'] });
  });

  it('reads Indian-formatted amounts and moves words to the remark', () => {
    expect(parseAmount(cell('1,76,827/-'), 'Bill').value).toBe(176827);
    expect(parseAmount(cell('250000.45'), 'Bill').value).toBe(250000.45);
    expect(parseAmount(cell('kyc'), 'Discount')).toEqual({ value: null, note: 'Discount: kyc', flags: ['Discount is not an amount'] });
  });
});

describe('sanitise: a sheet', () => {
  const header = ['Sr.No', 'MONTH', 'Name of Patient ', 'TPA ', 'CLAIM ID', 'DOA', 'DOD', 'Bill Amt ', 'Final Approved Amt', 'Net Settled  AMT', 'Paid Date', 'UTR ', 'Status', 'Remark', 'A'];
  const { rows } = sanitizeSheet(
    sheet('Joshi Hospital ', [
      header,
      ['1', '46266', 'Demo  Patient', 'Medi Assist', '1.23456789E8', '46281', '46284', '35103', '21916', '', '', '', 'Under Process', 'Claim Approved', '0'],
      ['2', '46266', 'Ravi Patil', 'Star', 'CIR/2026/100001/1234567', '46281', 'Admitted', '50000', '45000', '40500', '46300', 'UTR9', 'Settled', '', '0', 'call done'],
      ['2', '46266', 'Ravi Patil', 'Star', 'CIR/2026/100001/1234567', '46281', 'Admitted', '50000', '45000', '40500', '46300', 'UTR9', 'Settled', '', '0', 'call done'],
    ]),
  );

  it('fills the hospital from the sheet name and tidies the patient', () => {
    expect(rows[0]).toMatchObject({ hospital: 'Joshi Hospital', patient: 'Demo Patient', tpa: 'MEDI ASSIST', claimNo: '123456789', source: 'Joshi Hospital, row 2' });
  });

  it('puts an insurer named in the TPA column under Insurance Company and leaves the TPA blank', () => {
    expect(rows[1]).toMatchObject({ insurer: 'STAR HEALTH' });
    expect(rows[1].tpa).toBeUndefined();
  });

  it('is Settled where payment is done and Not Available otherwise', () => {
    expect(rows[0].status).toBe('Not Available');
    expect(rows[1].status).toBe('Settled');
  });

  it('collects status, remarks, unlabelled columns and moved values into the remark', () => {
    expect(rows[0].remark).toBe('Status: Under Process | Claim Approved');
    expect(rows[1].remark).toBe('Status: Settled | call done | DOD: Admitted');
    expect(rows[1].dod).toBeNull();
  });

  it("keeps the sheets' check-formula numbers out of the remark", () => {
    const [row] = sanitizeSheet(
      sheet('Y', [
        ['Name of Patient', 'Remark', 'MR No', 'File received date', ''],
        ['Asha Patil', 'mail sent', '66740', '0', '-123456.0'],
      ]),
    ).rows;
    expect(row.remark).toBe('mail sent | MR No: 66740');
  });

  it('writes a labelled number the way it was typed, not as Excel stored it', () => {
    const [row] = sanitizeSheet(
      sheet('KCC', [
        ['Patient Name', 'MR No', 'IP No'],
        ['Savita Raut', '52349.0', '81138.0'],
      ]),
    ).rows;
    expect(row.remark).toBe('MR No: 52349 | IP No: 81138');
  });

  it('keeps the Month as a date, and out of the remark', () => {
    expect((rows[0].month as { date: Date }).date.toISOString().slice(0, 10)).toBe('2026-09-01');
    expect(rows[0].remark).not.toContain('MONTH');
  });

  it('flags a claim with no date at all and no Month', () => {
    const [row] = sanitizeSheet(sheet('X', [['Name of Patient', 'Status'], ['Asha Patil', 'Under process']])).rows;
    expect(row.flags).toContain('no date at all: created date will be the day it is loaded');
  });

  it('marks an exact copy of an earlier row to skip', () => {
    expect(rows[2].skip).toBe('Yes: same as row 3');
    expect(rows[1].skip).toBeUndefined();
  });
});

describe('sanitise: the workbook round trip', () => {
  it('writes a workbook the loader reads back: hospitals, patients, skipped rows left out', () => {
    const out = sanitizeWorkbook([
      sheet('KCC', [
        ['Month ', 'Patient Name', 'Company', 'claim No'],
        ['46000', 'Asha Patil', 'Star', '82525011'],
        ['46000', 'Asha Patil', 'Star', '82525011'],
        ['46000', 'MRS. ASHA PATIL', 'Care', '7777888'],
        ['46000', 'Vinod Rao', 'Care', '9022803'],
      ]),
      sheet('SAI SANGHVI', [['', '', 'NO PENDING']]),
    ]);
    expect(out.map((s) => s.name)).toEqual(['Claims', 'Hospitals', 'TPA mapping', 'Read me']);
    expect(out[0].columns.map((c) => c.header)).toEqual(COLUMNS.map((c) => c.header));

    const back = readSanitised(readWorkbook(writeWorkbook(out)));
    expect(back).toEqual([
      { hospitalName: 'KCC', rows: 3, patients: ['Asha Patil', 'Vinod Rao'] },
      { hospitalName: 'SAI SANGHVI', rows: 0, patients: [] },
    ]);
  });

  it('keeps a claim number as text through the round trip', () => {
    const out = sanitizeWorkbook([sheet('X', [['Name of Patient', 'Claim ID'], ['A B', '1.23456789E8']])]);
    const claims = readWorkbook(writeWorkbook(out))[0];
    const col = COLUMNS.findIndex((c) => c.key === 'claimNo');
    expect(claims.rows[1].cells.get(col)?.value).toBe('123456789');
  });
});
