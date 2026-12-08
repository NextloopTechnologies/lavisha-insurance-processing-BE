import { classifyPayer, cleanPatientName, extraColumns, mapColumns, patientKey } from './normalize';
import { placeholderEmail } from './load-claims';

const header = (...names: string[]) => new Map(names.map((n, i) => [i, n]));
describe('claims load: patient names', () => {
  it('tidies whitespace and drops the sunrise visit counter', () => {
    expect(cleanPatientName('  Demo  Middle Person - (8) ')).toBe('Demo Middle Person');
    expect(cleanPatientName('DEMO UPPERCASE\u00a0')).toBe('DEMO UPPERCASE');
  });

  it('keeps titles and capitalisation as written', () => {
    expect(cleanPatientName('MRS. DEMO SECOND')).toBe('MRS. DEMO SECOND');
  });

  it('refuses a stray number in the name column', () => {
    expect(cleanPatientName('44751.0')).toBeNull();
    expect(cleanPatientName('   ')).toBeNull();
    expect(cleanPatientName(undefined)).toBeNull();
  });

  it('treats title, case and punctuation differences as the same patient', () => {
    expect(patientKey('MRS. DEMO  SECOND')).toBe(patientKey('Demo Second'));
    expect(patientKey('Mrs.Demo third person')).toBe(patientKey('Demo Third Person'));
    expect(patientKey('Mr Ajay Daule')).toBe(patientKey('ajay daule'));
  });

  it('does not strip a name that only starts like a title', () => {
    expect(patientKey('Drupad Patil')).toBe('drupad patil');
    expect(patientKey('Mrunal Shah')).toBe('mrunal shah');
  });
});

describe('claims load: columns', () => {
  it('finds a column under any of its spellings', () => {
    expect(mapColumns('X', header('Sr.No', 'Name of Patient ', 'TPA ', 'CLAIM ID', 'FINAL APROVED AMT'))).toMatchObject({
      patient: 1, tpa: 2, claimNo: 3, approved: 4,
    });
  });

  it('reads SEVASADAN M one column left of its labels from "Ins Co" on', () => {
    const cols = mapColumns('SEVASADAN M', header('Sr.No', 'MONTH', 'Name of Patient ', 'TPA ', 'Ins Co', 'CLAIM ID', 'DOA', 'DOD', 'Bill Amt '));
    expect(cols).toMatchObject({ patient: 2, tpa: 3, claimNo: 4, doa: 5, dod: 6, bill: 7 });
    expect(cols.insurer).toBeUndefined();
  });

  it('reads the claim number from SHREE SAI\'s "Ins Co" column', () => {
    const cols = mapColumns('SHREE SAI', header('Sr.No', 'MONTH', 'Name of Patient ', 'TPA ', 'Ins Co', 'DOA'));
    expect(cols.claimNo).toBe(4);
    expect(cols.insurer).toBeUndefined();
  });

  it("reads KM's TPA from its unlabelled column and its admission dates from the right pair", () => {
    const cols = mapColumns('KM', header('SR NO', 'Month', 'Name of the patient', '', '', 'Claim No', 'Start Date', 'End Date ', 'Date of Admission', 'Date of Discharge'));
    expect(cols).toMatchObject({ tpa: 4, doa: 8, dod: 9 });
  });
});

describe('claims load: other columns', () => {
  it('keeps doctor and diagnosis, labels the rest for the remark, and skips helpers', () => {
    const h = header('Sr.No', 'Month', 'Name of Patient', 'Consultant Name / Hos Name ', 'Diagnosis', 'IP No', 'Remark', 'A', 'Short Payment');
    expect(extraColumns('X', h, 9)).toEqual([
      { index: 3, label: 'Consultant Name / Hos Name', role: 'doctor' },
      { index: 4, label: 'Diagnosis', role: 'diagnosis' },
      { index: 5, label: 'IP No', role: 'labelled' },
      { index: 6, label: 'Remark', role: 'remark' },
      { index: 9, label: '', role: 'remark' }, // data with no header
    ]);
  });

  it('reads JANAI one column left of its labels, like SEVASADAN M', () => {
    expect(mapColumns('JANAI', header('Sr.No', 'MONTH', 'Name of Patient ', 'TPA ', 'Ins Co', 'CLAIM ID', 'DOA'))).toMatchObject({ claimNo: 4, doa: 5 });
  });
});

describe('claims load: TPA column', () => {
  it.each([
    ['Medi Assist', 'MEDI ASSIST'], ['MEDIASSIST', 'MEDI ASSIST'], ['Medi asiist ', 'MEDI ASSIST'],
    ['HITPA - GIPSA', 'HEALTH INSURANCE TPA'], ['FHPL', 'FAMILY HEALTH TPA'], ['MD India', 'MD INDIA'],
  ])('maps %p to the TPA %p', (raw, name) => {
    expect(classifyPayer(raw)).toMatchObject({ kind: 'TPA', name });
  });

  it.each([
    ['Star', 'STAR HEALTH'], ['ICICI Lombard', 'ICICI LOMBARD'], ['Care Healthcare', 'CARE HEALTH'], ['NIVA BHUPA', 'Niva Bupa'],
  ])('recognises %p as the insurer %p, not a TPA', (raw, name) => {
    expect(classifyPayer(raw)).toMatchObject({ kind: 'INSURER', name });
  });

  it('reads the TATA AIG / Vidal spelling as both TPA and insurer', () => {
    expect(classifyPayer('TATA AIG General Insurance Co. Ltd. / Vidal Health TPA')).toMatchObject({ kind: 'TPA', name: 'VIDAL HEALTH TPA', insurer: 'TATA AIG' });
  });

  it.each(['THE NEW INDIA', 'ORIENTAL INSU', 'National Insurance Company Limited'])('knows the insurer-column spelling %p', (raw) => {
    expect(classifyPayer(raw).kind).toBe('INSURER');
  });

  it.each(['MPKAY', 'ESIC', 'TATA MOTORS', 'Indusind Gen'])('leaves %p for the client to decide', (raw) => {
    expect(classifyPayer(raw)).toEqual({ kind: 'UNKNOWN', name: raw });
  });
});

describe('claims load: hospital logins', () => {
  it('gives a created hospital a placeholder address that cannot receive mail', () => {
    expect(placeholderEmail('PHADKE HOSPITAL')).toBe('phadke-hospital@hospitals.larisha.invalid');
    expect(placeholderEmail('nashik road')).toBe('nashik-road@hospitals.larisha.invalid');
  });
});
