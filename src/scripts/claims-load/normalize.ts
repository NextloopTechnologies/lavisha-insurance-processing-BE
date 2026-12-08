
/**
 * Turning the client's claims workbook into something loadable.
 *
 * The workbook has one sheet per hospital, and no two sheets share a template:
 * the same column is "Final Approved Amt", "FINAL APROVED AMT", "Approval" or
 * "Total Final Approved Amount" depending on who kept the sheet. Columns are
 * found by header name; SHEET_FIXES covers the sheets whose headers lie.
 */

export type Field =
  | 'patient' | 'tpa' | 'insurer' | 'claimNo' | 'doa' | 'dod'
  | 'bill' | 'approved' | 'deduction' | 'discount' | 'copay' | 'paidBy'
  | 'gross' | 'net' | 'tds' | 'paidDate' | 'paymentUpdated' | 'utr' | 'status' | 'month';

const SYNONYMS: Record<Field, string[]> = {
  patient: ['name of patient', 'name of pt', 'name', 'name of the patient', 'pt name', 'patient name'],
  tpa: ['tpa', 'tpa name', 'tpa/ic', 'corporate name', 'company', 'corporate'],
  insurer: ['ins co', 'ic name', 'insurance'],
  claimNo: ['claim id', 'claimid', 'claim number', 'claim no', 'ccn no'],
  doa: ['doa', 'date of admission'],
  dod: ['dod', 'date of discharge', 'date of dis'],
  bill: ['bill amt', 'total bill amt', 'final bill amount', 'total final bill', 'final bill', 'comp. bill amt', 'total final bill amount/package amount'],
  approved: ['final approved amt', 'final aproved amt', 'approved amount', 'approval', 'total final approved amount', 'approve amount', 'approved amt'],
  deduction: ['deduction', 'deductions(inr)*', 'deduction amt', 'diduction', 'didc', 'deducted', 'dedction', 'deduction amount'],
  discount: ['hospital discount', 'discount', 'discount amt', 'hos dis', 'disc', 'discnt'],
  copay: ['copay', 'co pay', 'co-pay collect(co-pay+paid nmc)', 'ded/co pay'],
  paidBy: ['paid by', 'paid by patient'],
  gross: ['grossamt', 'gross amt', 'gross', 'groos amt', 'settled + tds', 'settled amt', 'gross amount'],
  net: ['net settled amt', 'net settled', 'net amount', 'net amt', 'net amout', 'net amoun', 'net setteled amount', 'net'],
  tds: ['tds amt', 'tds', 'tds amount'],
  paidDate: ['paid date', 'payment recived date', 'payment received date', 'payment rec date', 'received date', 'payment received on date', 'paymnet received on date'],
  paymentUpdated: ['payment updated date', 'payment update date', 'payment date update', 'updated date', 'updated date by me', 'payment details updated on'],
  utr: ['utr', 'utr no', 'utr number/bank transaction no.'],
  status: ['status', 'staus', 'final status for zinnia', 'status by team maccare', 'new flowwoup status'],
  // only the created date of a claim with no other date
  month: ['month'],
};

const LOOKUP = new Map<string, Field>();
for (const [field, names] of Object.entries(SYNONYMS) as [Field, string[]][]) {
  for (const n of names) LOOKUP.set(n, field);
}

export const normHeader = (h: string | undefined) => (h ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

export type Columns = Partial<Record<Field, number>>;

/**
 * Sheets whose headers do not describe their data, found by reading the rows.
 * Each fix rewrites the header, so everything downstream reads the sheet as if
 * it had been labelled correctly:
 * - SEVASADAN M and JANAI: the header has an "Ins Co" column the data never
 *   filled, so from there on every value sits one column left of its label.
 * - SHREE SAI: the column headed "Ins Co" holds the claim numbers.
 * - KM: the TPA is in the unlabelled fifth column, and the admission and
 *   discharge dates are the "Date of Admission"/"Date of Discharge" pair, not
 *   the "Start Date"/"End Date" one (which is left to the remark).
 */
const dropInsCoColumn = (header: Map<number, string>) => {
  const fixed = new Map<number, string>();
  for (const [i, h] of header) {
    if (i < 4) fixed.set(i, h);
    else if (i > 4) fixed.set(i - 1, h);
  }
  return fixed;
};

const SHEET_FIXES: Record<string, (header: Map<number, string>) => Map<number, string>> = {
  'SEVASADAN M': dropInsCoColumn,
  JANAI: dropInsCoColumn,
  'SHREE SAI': (header) =>
    new Map([...header].map(([i, h]) => [i, normHeader(h) === 'ins co' ? 'Claim ID' : h])),
  KM: (header) => new Map([...header, [4, 'TPA']]),
};

/** The header as it should have been written, after any SHEET_FIXES. */
export function fixHeader(sheetName: string, header: Map<number, string>): Map<number, string> {
  const fix = SHEET_FIXES[sheetName.trim()];
  return fix ? fix(header) : header;
}

export function mapColumns(sheetName: string, header: Map<number, string>): Columns {
  const cols: Columns = {};
  for (const [idx, h] of [...fixHeader(sheetName, header)].sort((a, b) => a[0] - b[0])) {
    const field = LOOKUP.get(normHeader(h));
    if (field && cols[field] === undefined) cols[field] = idx;
  }
  return cols;
}

/** Columns that carry nothing to load: serial numbers and the sheets' own helper formulas. */
const SKIP_COLUMNS = new Set(['sr.no', 'sr no', 'sr', 'n', 'sr. no', 'sr.no.', 'a', 'b', 'c', 't/f', 'short', 'short payment']);
/** Columns whose value goes into the remark as it is, without its label. */
const REMARK_COLUMNS = new Set([
  'remark', 'remark 2', 'remarks', 'document status', 'document sent remark', 'reply done', 'disallowed remarks',
  'reason for deductions', 'status', 'staus', 'final status for zinnia', 'status by team maccare', 'new flowwoup status', 'name', 'claim',
]);

export type ExtraColumn = { index: number; label: string; role: 'remark' | 'labelled' | 'doctor' | 'diagnosis' };

/**
 * What to do with every column that is not a claim field: the doctor and the
 * diagnosis have fields of their own; anything else that is not skipped is
 * written into the remark, labelled unless it is a remark column already.
 * A column with data but no header counts as a remark column.
 */
export function extraColumns(sheetName: string, header: Map<number, string>, lastColumn: number): ExtraColumn[] {
  const fixed = fixHeader(sheetName, header);
  const fields = new Set(Object.values(mapColumns(sheetName, header)));
  const out: ExtraColumn[] = [];
  for (let i = 0; i <= lastColumn; i++) {
    if (fields.has(i)) continue;
    const label = (fixed.get(i) ?? '').replace(/\s+/g, ' ').trim();
    const key = normHeader(label);
    if (SKIP_COLUMNS.has(key)) continue;
    if (key === 'consultant name / hos name') out.push({ index: i, label, role: 'doctor' });
    else if (key === 'diagnosis') out.push({ index: i, label, role: 'diagnosis' });
    else if (!key || REMARK_COLUMNS.has(key)) out.push({ index: i, label, role: 'remark' });
    else out.push({ index: i, label, role: 'labelled' });
  }
  return out;
}

// ---------------------------------------------------------------- patients

const TITLES = /^(mr|mrs|ms|miss|dr|smt|shri|kum|master)\b\.?\s*/i;

/**
 * A patient name as it should be stored: whitespace tidied, and the
 * " - (8)" visit counters the sunrise sheet appends removed. Titles and
 * capitalisation are kept as the hospital wrote them.
 */
export function cleanPatientName(raw: string | undefined): string | null {
  if (!raw) return null;
  const name = raw
    .replace(/\u00a0/g, ' ')
    .replace(/\s*-\s*\(\d+\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name || !/[a-z]/i.test(name)) return null; // stray numbers in the name column
  return name;
}

/** Same patient regardless of title, case or punctuation: "MRS. DEMO  SECOND" = "Demo Second". */
export function patientKey(name: string): string {
  let n = name.toLowerCase().replace(/\./g, '. ');
  while (TITLES.test(n)) n = n.replace(TITLES, '');
  return n.replace(/[^a-z0-9]+/g, ' ').trim();
}

// ------------------------------------------------------------------ payers

export type Payer = { kind: 'TPA' | 'INSURER' | 'UNKNOWN'; name: string; insurer?: string; note?: string };

const payerKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Every spelling of the TPA column in the client's workbook, mapped onto the
 * web app's TPA_OPTIONS / INSURANCE_COMPANIES lists (FE constants/menu.ts).
 * A spelling that matches neither has to be decided by the client before the
 * claims are loaded.
 */
const PAYERS: [Payer['kind'], string, string[], string?][] = [
  ['TPA', 'MEDI ASSIST', ['Medi Assist', 'MediAssist TPA', 'Medi Assist Insurance TPA Private Limited', 'MEDIASSIST', 'Medi asiist', 'Medi assist - GIPSA']],
  ['TPA', 'MD INDIA', ['MD india', 'MDIndia Health Insurance TPA Private Limited', 'MD INDIA - GIPSA']],
  ['TPA', 'HEALTH INDIA TPA', ['Health India', 'Health India TPA', 'Health India Insurance TPA Services Pvt Ltd']],
  ['TPA', 'FAMILY HEALTH TPA', ['FHPL', 'FHPL TPA', 'Family Health Plan Insurance TPA Limited']],
  ['TPA', 'VIDAL HEALTH TPA', ['Vidal Health', 'VIDAL', 'VIDAL TPA']],
  ['TPA', 'HEALTH INSURANCE TPA', ['HITPA', 'HEALTH INSURANCE TPA', 'HEALTH INSURANCE TPA OF INDIA', 'GIPSA HEALTH INSURANCE TPA OF INDIA LTD', 'HITPA - GIPSA']],
  ['TPA', 'HEALTH INSURANCE TPA', ['Health Insurance', 'HELTH INSURANCE'], '"Health Insurance" on its own, read as HITPA'],
  ['TPA', 'HERITAGE TPA', ['Heritage TPA', 'HERITAGE']],
  ['TPA', 'GOOD HEALTH INDIA TPA', ['Good Health TPA']],
  ['TPA', 'MEDSAVE TPA', ['Medsave TPA', 'Medsave']],
  ['TPA', 'Ericson TPA', ['Ericson TPA', 'Ericson']],
  ['TPA', 'PARAMOUNT TPA', ['Paramount TPA', 'PARAMONUT', 'GIPSA PARAMOUNT', 'Paramount - GIPSA']],
  ['TPA', 'PARK MEDICLAIM', ['Park Mediclaim']],
  ['TPA', 'SAFEWAY', ['SAFEWAY TPA', 'SAFE WAY', 'SafeWay TPA ( Health Assist TPA)']],
  ['TPA', 'SAFEWAY', ['Health Assist TPA'], 'the sheet writes "SafeWay TPA ( Health Assist TPA)", read as the same company'],
  ['TPA', 'VOLO', ['Volo', 'VOLO TPA', 'Volo Insurance (EW TPA)']],
  ['TPA', 'East West TPA', ['East West Assist Insurance TPA Pvt. Ltd.']],
  ['INSURER', 'STAR HEALTH', ['Star', 'Star Health', 'Star Health & Allied Insurance Co.Ltd.']],
  ['INSURER', 'ICICI LOMBARD', ['ICICI Lombard', 'ICICI Lombard General Insurance Company Limited']],
  ['INSURER', 'ICICI LOMBARD', ['ICICI'], '"ICICI" on its own, read as ICICI Lombard'],
  ['INSURER', 'CARE HEALTH', ['Care', 'Care Health Insurance Limited', 'Care Healthcare', 'Care Health', 'CARE INSURANCE']],
  ['INSURER', 'Niva Bupa', ['Niva Bupa', 'Niva Bupa Health Insurance.Co.Ltd.', 'Niva Bupa Health Insurance Company Limited', 'NIVA BHUPA']],
  ['INSURER', 'MANIPAL CIGNA', ['Manipal Cigna']],
  ['INSURER', 'SBI GENERAL INS', ['SBI General', 'SBI General Insurance Company Limited', 'SBI', 'SBI GIC', 'SBI INSURANCE']],
  ['INSURER', 'Aditya Birla', ['Aditya Birla', 'Aditya Birla Health']],
  ['INSURER', 'RELIANCE GENERAL INSURANCE', ['Reliance General', 'Reliance General Insurance Company', 'Reliance', 'Reliance Gen']],
  ['INSURER', 'HDFC Ergo', ['HDFC ERGO', 'HDFC']],
  ['INSURER', 'Bajaj Allianz', ['Bajaj General', 'Bajaj Insurance', 'BAJAJ', 'Bajaj Allianz General Insurance Co. Ltd.', 'BAJAJ ALLIANZ']],
  ['INSURER', 'TATA AIG', ['TATA Aig', 'Tata AIG GIC', 'Tata AIG General Insurance Company Limited']],
  ['INSURER', 'CHOLA MS', ['Chola MS']],
  ['INSURER', 'GO DIGIT', ['Go Digit']],
  ['INSURER', 'Universal Sompo', ['Universal Sompo', 'Univarsal Sompo']],
  ['INSURER', 'IFFCO TOKIO', ['Iffco - Tokio', 'Iffko Tokio Ins']],
  ['INSURER', 'FUTURE GENERALI', ['FUTURE GENERALLY', 'FUTURE GR.', 'Future Generali India Insurance Co. Ltd.']],
  ['INSURER', 'FUTURE GENERALI', ['Generali Central'], 'Future Generali now trades as Generali Central'],
  ['INSURER', 'NATIONAL INSURANCE COMP', ['National Insurance Co. Ltd.', 'National Insurance Co', 'NATIONAL INSURANCE', 'National Insurance Company Limited']],
  ['INSURER', 'NEW INDIA INSURANCE COMP', ['THE NEW INDIA']],
  ['INSURER', 'ORIENTAL INSURANCE COMP', ['ORIENTAL INSU', 'ORIENTAL INS', 'ORIENTAL INSURANCE', 'THE ORIENTAL', 'THE ORIENTAL INSURANCE']],
  ['INSURER', 'UNITED INDIA INSURANCE COMP', ['UNITED INDIA INSURANCE']],
  ['INSURER', 'ACKO GENERAL INSURANCE', ['ACKO INSURANCE']],
  ['INSURER', 'KOTAK', ['Zurich Kotak General Insurance Company (India) Limited'], 'Kotak General now trades as Zurich Kotak'],
  ['INSURER', 'ICICI PRUDENTIAL', ['ICICI PRUDENTIAL']],
];

const PAYER_LOOKUP = new Map<string, Payer>();
for (const [kind, name, spellings, note] of PAYERS) {
  for (const s of spellings) PAYER_LOOKUP.set(payerKey(s), { kind, name, ...(note && { note }) });
}
// one spelling names both: the TPA and, after the slash, the insurer
PAYER_LOOKUP.set(payerKey('TATA AIG General Insurance Co. Ltd. / Vidal Health TPA'), {
  kind: 'TPA', name: 'VIDAL HEALTH TPA', insurer: 'TATA AIG', note: 'names both the TPA and the insurer',
});

export function classifyPayer(raw: string): Payer {
  return PAYER_LOOKUP.get(payerKey(raw)) ?? { kind: 'UNKNOWN', name: raw.replace(/\s+/g, ' ').trim() };
}
