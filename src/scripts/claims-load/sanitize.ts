/**
 * Turns the client's claims workbook (one sheet per hospital, every sheet laid
 * out differently) into one sanitised sheet in a single fixed layout. That
 * sheet is what gets reviewed, corrected by hand where it says so, and loaded.
 *
 *   npx ts-node -r tsconfig-paths/register src/scripts/claims-load/sanitize.ts --file <client.xlsx> --out <sanitised.xlsx>
 *
 * Nothing is dropped silently: a value that cannot go in its column (a status
 * typed into a date, "kyc" in an amount) moves to the Remark with its label,
 * and the row says why in "Needs Review". The Source column points back to
 * the client's sheet and row.
 *
 * Decisions this follows (client, 2026-12-08):
 * - hospital = sheet name; Month is kept only as the created date of a claim
 *   with no admission, discharge or payment date; insurance company is optional
 * - TPA mapped to the app's TPA list; where the TPA column names an insurer,
 *   it goes to Insurance Company and the TPA is left blank
 * - status: Settled where payment is done, Not Available everywhere else
 * - every remark column, labelled or not, goes into the one Remark field
 */
import { readFileSync, writeFileSync } from 'fs';
import { readWorkbook, type Cell, type Sheet } from './xlsx';
import { writeWorkbook, type OutCell, type OutSheet } from './xlsx-write';
import { classifyPayer, cleanPatientName, extraColumns, mapColumns, normHeader, type Field } from './normalize';

// ------------------------------------------------------------- cell parsing

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const NUMERIC = /^-?\d+(\.\d+)?(E[+-]?\d+)?$/i;

/** "1.23456789E8" -> "123456789", exactly, without going through a float. */
export function excelNumberToDigits(s: string): string | null {
  const m = s.trim().match(/^(\d+)(?:\.(\d+))?(?:E\+?(\d+))?$/i);
  if (!m) return null;
  const [, int, frac = '', exp = '0'] = m;
  const shift = Number(exp) - frac.length;
  let digits: string;
  if (shift >= 0) digits = int + frac + '0'.repeat(shift);
  else {
    const all = int + frac;
    const cut = all.length + shift;
    if (!/^0*$/.test(all.slice(cut))) return null; // a real fraction is not a claim number
    digits = all.slice(0, cut);
  }
  return digits.replace(/^0+(?=\d)/, '');
}

export type ClaimNo = { claimNo: string | null; note?: string; flags: string[] };

/**
 * The claim number, tidied. Labels like "Cliam No :" go, a note after the
 * number moves to the remark, and a number Excel stored as a number comes back
 * as digits. Excel keeps 15 significant digits, so a 16-digit number typed into
 * a number cell has had its last digit replaced by 0: that is flagged, not guessed.
 */
export function cleanClaimNo(raw: string | undefined, storedAsNumber: boolean): ClaimNo {
  if (!raw || !raw.trim()) return { claimNo: null, flags: [] };
  if (storedAsNumber && NUMERIC.test(raw.trim())) {
    const digits = excelNumberToDigits(raw);
    if (digits) {
      return {
        claimNo: digits,
        // Excel turns the 16th digit typed into a number cell into 0; a 16-digit
        // number ending in anything else was stored whole
        flags: digits.length > 15 && digits.endsWith('0') ? ['claim number may have been rounded by Excel: check the last digit'] : [],
      };
    }
  }
  const lines = raw.replace(/ /g, ' ').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const label = /^(claim\s*no\.?|cliam\s*no\.?|ccn)\s*[-:.]*\s*/i;
  const first = lines[0].replace(label, '').replace(/\s+/g, ' ').trim();
  const rest = lines.slice(1).join(' ');
  if (!/\d/.test(first)) return { claimNo: null, note: lines.join(' '), flags: ['no claim number'] };
  // "55556666 / 55557777", "44445555, old : 44446666", "66667777+ 66668888" -- but not
  // Star's own "CIR/2026/100001/1234567", whose slashes have no spaces round them
  const twoNumbers = /\d{5,}\s*(,|\+|\s\/|\/\s|\band\b|\bold\b)[^\n]*\d{5,}/i.test(first);
  const flags = twoNumbers ? ['two claim numbers in one cell: keep the right one'] : [];
  return { claimNo: first, ...(rest && { note: rest }), flags };
}

export type Parsed<T> = { value: T | null; note?: string; flags: string[] };

const utcDate = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
};

/**
 * A date from an Excel date serial or from text in the formats the sheets use
 * ("18.04.2025", "DOA:12/10/2026", "DOD:-28/07/2026", "3-11-21"). Two typing
 * slips are corrected and flagged: a year written "0226" for 2026, and a
 * missing slash in "22/102026".
 */
export function parseDate(cell: Cell | undefined, label: string): Parsed<Date> {
  if (!cell) return { value: null, flags: [] };
  const v = cell.value.trim();
  if (NUMERIC.test(v)) {
    const serial = Number(v);
    if (serial >= 30000 && serial <= 60000) return { value: new Date(EXCEL_EPOCH + Math.round(serial) * 86400000), flags: [] };
    return { value: null, note: `${label}: ${v}`, flags: [`${label} is not a date`] };
  }
  let text = v.replace(/^(doa|dod)\s*[:\-]*\s*/i, '');
  const flags: string[] = [];
  const glued = text.match(/^(\d{1,2})\/(\d{2})(\d{4})$/);
  if (glued) {
    text = `${glued[1]}/${glued[2]}/${glued[3]}`;
    flags.push(`${label} corrected from "${v}"`);
  }
  const m = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (m) {
    let year = Number(m[3]);
    if (m[3].length === 2) year += 2000;
    else if (/^02\d\d$/.test(m[3])) {
      year = 2000 + Number(m[3].slice(2));
      flags.push(`${label} year corrected from ${m[3]}`);
    }
    const date = utcDate(year, Number(m[2]), Number(m[1]));
    if (date) return { value: date, flags };
  }
  return { value: null, note: `${label}: ${v}`, flags: [`${label} is not a date`] };
}

/** An amount from a number cell or text like "1,76,827/-". Anything else moves to the remark. */
export function parseAmount(cell: Cell | undefined, label: string): Parsed<number> {
  if (!cell) return { value: null, flags: [] };
  const v = cell.value.trim();
  const cleaned = v.replace(/[,\s₹]/g, '').replace(/\/-?$/, '');
  if (cleaned && NUMERIC.test(cleaned)) return { value: Math.round(Number(cleaned) * 100) / 100, flags: [] };
  return { value: null, note: `${label}: ${v}`, flags: [`${label} is not an amount`] };
}

// ---------------------------------------------------------------- the sheet

export const COLUMNS: { key: string; header: string; width?: number }[] = [
  { key: 'hospital', header: 'Hospital', width: 16 },
  { key: 'patient', header: 'Patient Name', width: 26 },
  { key: 'tpa', header: 'TPA', width: 20 },
  { key: 'insurer', header: 'Insurance Company', width: 22 },
  { key: 'claimNo', header: 'Claim No (External)', width: 22 },
  { key: 'doctor', header: 'Doctor Name', width: 18 },
  { key: 'diagnosis', header: 'Diagnosis', width: 18 },
  { key: 'doa', header: 'Date of Admission', width: 13 },
  { key: 'dod', header: 'Date of Discharge', width: 13 },
  { key: 'month', header: 'Month', width: 13 },
  { key: 'bill', header: 'Bill Amount', width: 12 },
  { key: 'approved', header: 'Approved / Settled Amount', width: 13 },
  { key: 'deduction', header: 'Deduction', width: 11 },
  { key: 'discount', header: 'Discount', width: 11 },
  { key: 'copay', header: 'Co-Pay', width: 10 },
  { key: 'paidBy', header: 'Paid by Insured', width: 11 },
  { key: 'gross', header: 'Gross Amount', width: 12 },
  { key: 'tds', header: 'TDS', width: 10 },
  { key: 'net', header: 'Net Amount', width: 12 },
  { key: 'paidDate', header: 'Payment Date', width: 13 },
  { key: 'paymentUpdated', header: 'Payment Updated Date', width: 13 },
  { key: 'utr', header: 'UTR / Transaction ID', width: 24 },
  { key: 'status', header: 'Status', width: 13 },
  { key: 'remark', header: 'Remark', width: 60 },
  { key: 'skip', header: 'Skip', width: 18 },
  { key: 'review', header: 'Needs Review', width: 50 },
  { key: 'source', header: 'Source', width: 18 },
];

export type CleanRow = { flags: string[]; [column: string]: OutCell | string[] };

const AMOUNTS: [Field, string][] = [
  ['bill', 'Bill'], ['approved', 'Approved'], ['deduction', 'Deduction'], ['discount', 'Discount'],
  ['copay', 'Co-Pay'], ['paidBy', 'Paid by'], ['gross', 'Gross'], ['tds', 'TDS'], ['net', 'Net'],
];
const DATES: [Field, string][] = [
  ['doa', 'DOA'], ['dod', 'DOD'], ['paidDate', 'Payment date'], ['paymentUpdated', 'Payment updated'],
];

const CASHLESS_UNUSED = /cashless[^|]*(not\s+utili|cancel|reject)|not\s+cashless/i;
const TODAY = () => new Date();

export function sanitizeSheet(sheet: Sheet): { rows: CleanRow[]; payerSpellings: Map<string, number> } {
  const hospital = sheet.name.replace(/\s+/g, ' ').trim();
  const [header, ...data] = sheet.rows;
  const payerSpellings = new Map<string, number>();
  if (!header) return { rows: [], payerSpellings };
  const headerText = new Map([...header.cells].map(([i, c]) => [i, c.value]));
  const cols = mapColumns(sheet.name, headerText);
  if (cols.patient === undefined) return { rows: [], payerSpellings };
  const lastColumn = Math.max(0, ...sheet.rows.flatMap((r) => [...r.cells.keys()]));
  const extras = extraColumns(sheet.name, headerText, lastColumn);

  const rows: CleanRow[] = [];
  const seen = new Map<string, number>(); // whole-row signature -> first row number
  const claimSeen = new Map<string, number>();

  for (const r of data) {
    const patient = cleanPatientName(r.cells.get(cols.patient)?.value);
    if (!patient) continue;
    const get = (f: Field) => (cols[f] === undefined ? undefined : r.cells.get(cols[f]!));
    const flags: string[] = [];
    const notes: string[] = [];
    const out: CleanRow = { hospital, patient, flags, source: `${hospital}, row ${r.rowNumber}` };

    // TPA / insurer
    const tpaRaw = get('tpa')?.value?.replace(/\s+/g, ' ').trim();
    const insRaw = get('insurer')?.value?.replace(/\s+/g, ' ').trim();
    if (tpaRaw) {
      payerSpellings.set(tpaRaw, (payerSpellings.get(tpaRaw) ?? 0) + 1);
      const p = classifyPayer(tpaRaw);
      if (p.kind === 'TPA') out.tpa = p.name;
      else if (p.kind === 'INSURER') out.insurer = p.name;
      else {
        out.tpa = p.name;
        flags.push(`TPA "${p.name}" is not in the app's TPA or insurer list`);
      }
      if (p.insurer) out.insurer = p.insurer;
    } else flags.push('no TPA');
    if (insRaw) {
      const i = classifyPayer(insRaw);
      if (i.kind === 'INSURER') out.insurer = i.name;
      else if (!out.insurer) {
        out.insurer = i.name;
        if (i.kind === 'UNKNOWN') flags.push(`insurance company "${i.name}" is not in the app's list`);
      }
    }

    // claim number
    const claimCell = get('claimNo');
    const claim = cleanClaimNo(claimCell?.value, !!claimCell && !claimCell.isDate && NUMERIC.test(claimCell.value.trim()));
    out.claimNo = claim.claimNo;
    flags.push(...claim.flags);
    if (claim.note) notes.push(`Claim no: ${claim.note}`);
    if (!claimCell) flags.push('no claim number');

    // dates and amounts
    const dates: Partial<Record<Field, Date>> = {};
    for (const [f, label] of DATES) {
      const p = parseDate(get(f), label);
      if (p.value) dates[f] = p.value;
      out[f] = p.value ? { date: p.value } : null;
      flags.push(...p.flags);
      if (p.note) notes.push(p.note);
    }
    // Month: the created date of a claim that has no other date. Anything that
    // is not a date ("Apr") is left out quietly: it is never shown on the claim.
    const monthCell = get('month');
    const month = monthCell ? parseDate(monthCell, 'Month').value : null;
    out.month = month ? { date: month } : null;
    if (!dates.doa && !dates.dod && !dates.paidDate && !month) flags.push('no date at all: created date will be the day it is loaded');

    const amounts: Partial<Record<Field, number>> = {};
    for (const [f, label] of AMOUNTS) {
      const p = parseAmount(get(f), label);
      if (p.value !== null) amounts[f] = p.value;
      out[f] = p.value;
      flags.push(...p.flags);
      if (p.note) notes.push(p.note);
    }
    const utr = get('utr')?.value?.trim();
    out.utr = utr || null;

    // doctor, diagnosis and everything for the remark
    const statusText = get('status')?.value?.replace(/\s+/g, ' ').trim();
    const remarks: string[] = statusText ? [`Status: ${statusText}`] : [];
    for (const x of extras) {
      const c = r.cells.get(x.index);
      if (!c || !c.value.trim()) continue;
      let v = c.value.replace(/\s+/g, ' ').trim();
      if (c.isDate && NUMERIC.test(v)) {
        const d = parseDate(c, x.label).value;
        if (d) v = d.toISOString().slice(0, 10).split('-').reverse().join('-');
      }
      if (/^#(VALUE|REF|N\/A|DIV\/0|NAME)!?/.test(v)) continue; // a broken formula in the client's sheet
      // the sheets' own check formulas (0, 1, TRUE, minus the bill) carry nothing; in a
      // remark column a bare number is one of those, so only text is kept there
      if (/^(-\d[\d.]*|0(\.0+)?|1(\.0+)?|TRUE|FALSE)$/i.test(v)) continue;
      if (x.role === 'remark' && NUMERIC.test(v)) continue;
      v = v.replace(/^(\d+)\.0+$/, '$1'); // a number Excel stored as 52349.0 reads as 52349
      if (x.role === 'doctor') out.doctor = v;
      else if (x.role === 'diagnosis') out.diagnosis = v;
      else if (x.role === 'remark') remarks.push(v);
      else remarks.push(`${x.label}: ${v}`);
    }
    remarks.push(...notes);
    out.remark = [...new Set(remarks)].join(' | ') || null;

    // status: Settled where payment is done, Not Available otherwise
    const paid = !!dates.paidDate || !!utr || (amounts.net ?? 0) > 0;
    out.status = paid ? 'Settled' : 'Not Available';

    // things a person should look at
    if (dates.doa && dates.dod && dates.dod < dates.doa) flags.push('discharge is before admission');
    if (dates.doa && dates.doa > TODAY()) flags.push('admission date is in the future');
    if (dates.doa && dates.doa.getUTCFullYear() < 2023) flags.push(`old claim (admitted ${dates.doa.getUTCFullYear()})`);
    if (dates.paidDate && dates.dod && dates.paidDate < dates.dod) flags.push('paid before discharge');
    if (amounts.bill !== undefined && amounts.approved !== undefined && amounts.approved > amounts.bill + 1) flags.push('approved amount is more than the bill');
    if (amounts.approved === undefined) flags.push('no approved amount');
    if (CASHLESS_UNUSED.test(out.remark ?? '')) flags.push('cashless not used / cancelled');

    // repeats
    const signature = JSON.stringify([...r.cells].map(([i, c]) => [i, c.value]));
    const first = seen.get(signature);
    if (first !== undefined) out.skip = `Yes: same as row ${first}`;
    else seen.set(signature, r.rowNumber);
    if (first === undefined && out.claimNo) {
      const firstClaim = claimSeen.get(String(out.claimNo));
      if (firstClaim !== undefined) flags.push(`same claim number as row ${firstClaim}`);
      else claimSeen.set(String(out.claimNo), r.rowNumber);
    }

    rows.push(out);
  }
  return { rows, payerSpellings };
}

// --------------------------------------------------------------- the output

export function sanitizeWorkbook(sheets: Sheet[]): OutSheet[] {
  const all: CleanRow[] = [];
  const spellings = new Map<string, number>();
  const perHospital: OutCell[][] = [];
  for (const s of sheets) {
    const { rows, payerSpellings } = sanitizeSheet(s);
    all.push(...rows);
    for (const [k, n] of payerSpellings) spellings.set(k, (spellings.get(k) ?? 0) + n);
    perHospital.push([
      s.name.replace(/\s+/g, ' ').trim(),
      rows.length,
      rows.filter((r) => r.status === 'Settled').length,
      rows.filter((r) => r.status === 'Not Available').length,
      rows.filter((r) => r.skip).length,
      rows.filter((r) => r.flags.length).length,
    ]);
  }

  const claims: OutSheet = {
    name: 'Claims',
    columns: COLUMNS,
    rows: all.map((r) => COLUMNS.map((c) => (c.key === 'review' ? [...new Set(r.flags)].join('; ') || null : (r[c.key] as OutCell)))),
  };

  const tpaRows = [...spellings]
    .map(([raw, n]) => ({ raw, n, p: classifyPayer(raw) }))
    .sort((a, b) => a.p.kind.localeCompare(b.p.kind) || a.p.name.localeCompare(b.p.name) || b.n - a.n);
  const tpa: OutSheet = {
    name: 'TPA mapping',
    columns: [
      { header: 'Written in the client sheet', width: 40 },
      { header: 'Rows', width: 8 },
      { header: 'Goes to', width: 18 },
      { header: 'As', width: 26 },
      { header: 'Note', width: 60 },
    ],
    rows: tpaRows.map(({ raw, n, p }) => [
      raw,
      n,
      p.kind === 'TPA' ? 'TPA' : p.kind === 'INSURER' ? 'Insurance Company' : 'NOT IN OUR LISTS',
      p.kind === 'UNKNOWN' ? null : p.name + (p.insurer ? ` (insurer: ${p.insurer})` : ''),
      p.note ?? (p.kind === 'INSURER' ? 'an insurer, not a TPA: TPA left blank' : p.kind === 'UNKNOWN' ? 'kept as written; decide what it should be' : null),
    ]),
  };

  const hospitals: OutSheet = {
    name: 'Hospitals',
    columns: [
      { header: 'Hospital (sheet name)', width: 22 },
      { header: 'Claims', width: 8 },
      { header: 'Settled', width: 9 },
      { header: 'Not Available', width: 13 },
      { header: 'Marked to skip', width: 14 },
      { header: 'Rows needing review', width: 18 },
    ],
    rows: perHospital,
  };

  const readme: OutSheet = {
    name: 'Read me',
    columns: [{ header: 'How this sheet was made from the client workbook', width: 140 }],
    rows: [
      ['One row per claim from every hospital sheet. Hospital = the sheet name.'],
      ['Month: used only as the claim\'s created date when it has no admission, discharge or payment date (it decides which month the claim counts in). It is not shown on the claim.'],
      ['Source = the hospital sheet and row the claim came from, to check anything against the original.'],
      ['TPA: every spelling is mapped to the app\'s TPA list (see "TPA mapping"). Where the client\'s TPA column names an insurer (Star, ICICI Lombard, Care, ...), it is put under Insurance Company and TPA is left blank.'],
      ['Insurance Company: from the sheet\'s own insurer column where it has one, or from the TPA column as above; blank otherwise.'],
      ['Status: "Settled" where the payment is done (a payment date, a UTR or a net amount is present), "Not Available" for every other claim. The status the hospital wrote is kept at the start of the Remark.'],
      ['Remark: every remark-type column of the sheet, labelled or not, joined with " | ". Values that could not go in their own column (a status typed into a date, "kyc" in an amount) are moved here with their label.'],
      ['Claim numbers are stored as text so Excel cannot round them again. Labels such as "Cliam No :" were removed; notes after the number were moved to the Remark.'],
      ['Skip: "Yes" marks an exact copy of an earlier row of the same sheet. Rows marked Yes will not be loaded; clear the cell to load the row after all.'],
      ['Needs Review: what to check or correct by hand before loading. Corrections can be made directly in this sheet; the loader reads it as it is.'],
      ['Sheet fixes applied: SEVASADAN M and JANAI values sat one column left of their headers from "Ins Co" on; SHREE SAI\'s "Ins Co" column held claim numbers; KM\'s TPA was in an unlabelled column.'],
    ],
  };

  return [claims, hospitals, tpa, readme];
}

function main() {
  const args = process.argv.slice(2);
  const at = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const file = at('--file');
  const out = at('--out');
  if (!file || !out) throw new Error('Usage: sanitize.ts --file <client.xlsx> --out <sanitised.xlsx>');
  const sheets = sanitizeWorkbook(readWorkbook(readFileSync(file)));
  writeFileSync(out, writeWorkbook(sheets));
  const claims = sheets[0].rows;
  const col = (key: string) => COLUMNS.findIndex((c) => c.key === key);
  const count = (key: string, pred: (v: OutCell) => boolean) => claims.filter((r) => pred(r[col(key)])).length;
  console.log(`Wrote ${out}`);
  console.log(`${claims.length} claims; ${count('status', (v) => v === 'Settled')} Settled, ${count('status', (v) => v === 'Not Available')} Not Available`);
  console.log(`${count('skip', (v) => !!v)} marked to skip; ${count('review', (v) => !!v)} rows need review`);
}

if (require.main === module) main();
