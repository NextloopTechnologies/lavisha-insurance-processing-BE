/**
 * One-off loader for the client's claims ("no import feature" — see the
 * claims-load decisions). It reads the SANITISED workbook that sanitize.ts
 * makes from the client's file, after that has been reviewed and corrected,
 * so what is loaded is exactly what was checked. Dry run by default.
 *
 *   npx ts-node -r tsconfig-paths/register src/scripts/claims-load/load-claims.ts \
 *     --file <sanitised.xlsx> [--only 2,15,300] [--apply]
 *   ... load-claims.ts --rollback <runId> [--force] [--apply]
 *
 * What it writes:
 * - one hospital account per hospital in the workbook, matched by name before
 *   one is created, with a placeholder login an admin replaces later;
 * - one patient per distinct patient name in each hospital, with no age;
 * - one claim per row of the Claims sheet, except rows marked Skip.
 *
 * Claims are written straight to the database, not through the claim
 * service: no notifications or chat messages go out for history, no documents
 * are required, and createdAt is the admission date so the claims sit in their
 * own month. Every claim carries the run's importRunId, which is what
 * --rollback removes.
 *
 * Re-runnable: a claim already loaded (same hospital, patient, claim number
 * and admission date, from any earlier run) is not loaded again.
 *
 * --only takes row numbers of the Claims sheet (as Excel shows them), to load
 * a handful first.
 */
import 'dotenv/config';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import * as bcrypt from 'bcrypt';
import { ClaimStatus, Prisma, PrismaClient, Role } from '@prisma/client';
import { readWorkbook, type Cell, type Sheet } from './xlsx';
import { patientKey } from './normalize';

/** Placeholder login for a hospital created by the load: the .invalid TLD can never receive mail. */
export const placeholderEmail = (hospitalName: string) =>
  `${hospitalName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}@hospitals.larisha.invalid`;

const nameKey = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

export type LoadRow = {
  sheetRow: number;
  hospital: string;
  patient: string;
  tpa: string | null;
  insurer: string | null;
  claimNo: string | null;
  doctor: string | null;
  diagnosis: string | null;
  doa: Date | null;
  dod: Date | null;
  bill: number | null;
  approved: number | null;
  deduction: number | null;
  discount: number | null;
  copay: number | null;
  paidBy: number | null;
  gross: number | null;
  tds: number | null;
  net: number | null;
  paidDate: Date | null;
  paymentUpdated: Date | null;
  /** the sheet's Month: the created date when nothing else dates the claim */
  month: Date | null;
  utr: string | null;
  status: ClaimStatus;
  remark: string | null;
  source: string | null;
};

export type HospitalPatients = { hospitalName: string; rows: number; patients: string[] };

const STATUS: Record<string, ClaimStatus> = { settled: ClaimStatus.SETTLED, 'not available': ClaimStatus.NOT_AVAILABLE };

/**
 * The claims of the sanitised workbook, typed, plus every hospital it names
 * (its Hospitals sheet includes hospitals with no claims). Rows marked Skip
 * are left out; a row that cannot be read is reported, not guessed at.
 */
export function readSanitisedClaims(sheets: Sheet[]): { hospitals: string[]; rows: LoadRow[]; problems: string[] } {
  const byName = (name: string) => sheets.find((s) => s.name === name);
  const claims = byName('Claims');
  if (!claims) throw new Error('No "Claims" sheet: is this the sanitised workbook from sanitize.ts?');
  const [header, ...data] = claims.rows;
  const index = new Map([...header.cells].map(([i, c]) => [c.value.trim(), i]));
  const col = (h: string) => {
    const i = index.get(h);
    if (i === undefined) throw new Error(`The Claims sheet has no "${h}" column`);
    return i;
  };
  // a sanitised workbook made before Month was carried over has no such column
  const optionalCol = (h: string) => index.get(h) ?? -1;
  const C = {
    hospital: col('Hospital'), patient: col('Patient Name'), tpa: col('TPA'), insurer: col('Insurance Company'),
    claimNo: col('Claim No (External)'), doctor: col('Doctor Name'), diagnosis: col('Diagnosis'),
    doa: col('Date of Admission'), dod: col('Date of Discharge'), bill: col('Bill Amount'),
    approved: col('Approved / Settled Amount'), deduction: col('Deduction'), discount: col('Discount'),
    copay: col('Co-Pay'), paidBy: col('Paid by Insured'), gross: col('Gross Amount'), tds: col('TDS'),
    net: col('Net Amount'), paidDate: col('Payment Date'), paymentUpdated: col('Payment Updated Date'),
    month: optionalCol('Month'),
    utr: col('UTR / Transaction ID'), status: col('Status'), remark: col('Remark'), skip: col('Skip'), source: col('Source'),
  };

  const problems: string[] = [];
  const rows: LoadRow[] = [];
  const hospitals = new Set<string>();
  for (const r of byName('Hospitals')?.rows.slice(1) ?? []) {
    const h = r.cells.get(0)?.value?.replace(/\s+/g, ' ').trim();
    if (h) hospitals.add(h);
  }

  for (const r of data) {
    const get = (i: number): Cell | undefined => r.cells.get(i);
    const text = (i: number) => get(i)?.value?.replace(/\s+/g, ' ').trim() || null;
    const where = `Claims row ${r.rowNumber}`;
    const num = (i: number, label: string) => {
      const v = text(i);
      if (v === null) return null;
      const n = Number(v.replace(/[,\s₹]/g, ''));
      if (!Number.isFinite(n)) {
        problems.push(`${where}: ${label} "${v}" is not a number`);
        return null;
      }
      return n;
    };
    const date = (i: number, label: string) => {
      const v = text(i);
      if (v === null) return null;
      if (/^\d+(\.\d+)?$/.test(v)) return new Date(EXCEL_EPOCH + Math.round(Number(v)) * 86400000);
      const m = v.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/); // typed in by hand during review
      if (m) return new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
      problems.push(`${where}: ${label} "${v}" is not a date`);
      return null;
    };

    const hospital = text(C.hospital);
    const patient = text(C.patient);
    if (!hospital && !patient) continue;
    if (/^yes/i.test(text(C.skip) ?? '')) continue;
    if (!hospital || !patient) {
      problems.push(`${where}: no ${hospital ? 'patient name' : 'hospital'}`);
      continue;
    }
    const statusText = text(C.status) ?? '';
    const status = STATUS[statusText.toLowerCase()];
    if (!status) {
      problems.push(`${where}: status "${statusText}" is neither Settled nor Not Available`);
      continue;
    }
    hospitals.add(hospital);
    rows.push({
      sheetRow: r.rowNumber, hospital, patient,
      tpa: text(C.tpa), insurer: text(C.insurer), claimNo: get(C.claimNo)?.value?.trim() || null,
      doctor: text(C.doctor), diagnosis: text(C.diagnosis),
      doa: date(C.doa, 'Date of Admission'), dod: date(C.dod, 'Date of Discharge'),
      bill: num(C.bill, 'Bill Amount'), approved: num(C.approved, 'Approved / Settled Amount'),
      deduction: num(C.deduction, 'Deduction'), discount: num(C.discount, 'Discount'), copay: num(C.copay, 'Co-Pay'),
      paidBy: num(C.paidBy, 'Paid by Insured'), gross: num(C.gross, 'Gross Amount'), tds: num(C.tds, 'TDS'), net: num(C.net, 'Net Amount'),
      paidDate: date(C.paidDate, 'Payment Date'), paymentUpdated: date(C.paymentUpdated, 'Payment Updated Date'),
      month: date(C.month, 'Month'),
      utr: text(C.utr), status, remark: get(C.remark)?.value?.trim() || null, source: text(C.source),
    });
  }
  return { hospitals: [...hospitals], rows, problems };
}

/** Hospitals and their distinct patients, from the rows that will be loaded. */
export function readSanitised(sheets: Sheet[]): HospitalPatients[] {
  const { hospitals, rows } = readSanitisedClaims(sheets);
  return hospitals.map((hospitalName) => {
    const mine = rows.filter((r) => r.hospital === hospitalName);
    const patients = new Map<string, string>();
    for (const r of mine) if (!patients.has(patientKey(r.patient))) patients.set(patientKey(r.patient), r.patient);
    return { hospitalName, rows: mine.length, patients: [...patients.values()] };
  });
}

const str = (n: number | null) => (n === null ? null : String(n));
const dec = (n: number | null) => (n === null ? null : new Prisma.Decimal(n));

/** The claim to create for a row. Money that the app keeps as text stays text. */
export function claimData(
  row: LoadRow,
  patientId: string,
  refNumber: string,
  importRunId: string,
  loadedAt = new Date(),
): Prisma.InsuranceRequestUncheckedCreateInput {
  return {
    refNumber,
    patientId,
    importRunId,
    status: row.status,
    tpaName: row.tpa,
    insuranceCompany: row.insurer,
    externalClaimNo: row.claimNo,
    doctorName: row.doctor,
    diagnosis: row.diagnosis,
    description: row.remark,
    dateOfAdmission: row.doa,
    dateOfDischarge: row.dod,
    totalBill: str(row.bill),
    // the app keeps one approved/settled amount; it reads settlementAmount first
    totalApproval: str(row.approved),
    settlementAmount: str(row.approved),
    deduction: str(row.deduction),
    tds: str(row.tds),
    discount: dec(row.discount),
    coPay: dec(row.copay),
    paidByInsured: dec(row.paidBy),
    grossAmount: dec(row.gross),
    netAmount: dec(row.net),
    transactionId: row.utr,
    settlementDate: row.paidDate,
    updatedSettlementDate: row.paymentUpdated,
    // history sits in its own month, not in the month it was loaded
    createdAt: row.doa ?? row.dod ?? row.paidDate ?? row.month ?? loadedAt,
    // every claim of a run gets the same time, so rollback can tell which ones
    // anyone has changed since (any save moves updatedAt on)
    updatedAt: loadedAt,
  };
}

export const runIdFor = (loadedAt: Date) => `claims-load-${loadedAt.toISOString().replace(/[-:]/g, '').slice(0, 15)}`;

/** When a run was loaded, read back from its id (to the second). */
export function runLoadedAt(runId: string): Date | null {
  const m = /^claims-load-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(runId);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

/**
 * Claims of a run someone has worked on since it was loaded: any comment,
 * query, enhancement or billing, or any save at all (updatedAt moved on).
 */
export function workedOn<T extends { updatedAt: Date; billing: unknown; _count: { comments: number; queries: number; enhancements: number } }>(
  claims: T[],
  loadedAt: Date,
): T[] {
  const savedAfter = loadedAt.getTime() + 60_000; // the run's own writes are within its first minute
  return claims.filter(
    (c) => c._count.comments || c._count.queries || c._count.enhancements || c.billing || c.updatedAt.getTime() > savedAfter,
  );
}

/** Same claim already loaded: hospital, patient, claim number and admission date. */
export const loadKey = (hospitalId: string, patientId: string, claimNo: string | null, doa: Date | null) =>
  [hospitalId, patientId, claimNo ?? '', doa ? doa.toISOString().slice(0, 10) : ''].join('|');

async function load(prisma: PrismaClient, file: string, apply: boolean, only: Set<number> | null) {
  const { hospitals, rows: allRows, problems } = readSanitisedClaims(readWorkbook(readFileSync(file)));
  const rows = only ? allRows.filter((r) => only.has(r.sheetRow)) : allRows;
  if (only) for (const n of only) if (!rows.some((r) => r.sheetRow === n)) problems.push(`Claims row ${n}: not loadable (blank, marked Skip, or unreadable)`);
  const wanted = only ? [...new Set(rows.map((r) => r.hospital))] : hospitals;
  const loadedAt = new Date();
  const importRunId = runIdFor(loadedAt);

  console.log(`${apply ? 'APPLYING' : 'DRY RUN'}: ${file}${only ? ` (only rows ${[...only].join(', ')})` : ''}\n`);
  if (problems.length) console.log(`Rows that will not load:\n  ${problems.join('\n  ')}\n`);

  // hospitals
  const existing = await prisma.user.findMany({ where: { role: Role.HOSPITAL }, select: { id: true, name: true, hospitalName: true } });
  const hospitalId = new Map<string, string>();
  for (const h of existing) for (const n of [h.name, h.hospitalName]) if (n) hospitalId.set(nameKey(n), h.id);
  const newHospitals = wanted.filter((h) => !hospitalId.has(nameKey(h)));
  if (apply) {
    for (const h of newHospitals) {
      const created = await prisma.user.create({
        data: {
          name: h, hospitalName: h, email: placeholderEmail(h), role: Role.HOSPITAL,
          // nobody knows this password: an admin sets a real login later
          password: await bcrypt.hash(randomBytes(24).toString('hex'), 10),
        },
      });
      hospitalId.set(nameKey(h), created.id);
    }
  }

  // patients
  const patientId = new Map<string, string>(); // hospitalId|patientKey -> id
  const ids = [...new Set(wanted.map((h) => hospitalId.get(nameKey(h))).filter(Boolean) as string[])];
  for (const p of await prisma.patient.findMany({ where: { hospitalUserId: { in: ids } }, select: { id: true, name: true, hospitalUserId: true } })) {
    const k = `${p.hospitalUserId}|${patientKey(p.name)}`;
    if (!patientId.has(k)) patientId.set(k, p.id);
  }
  const newPatients = new Map<string, { hospital: string; name: string }>();
  for (const r of rows) {
    const h = hospitalId.get(nameKey(r.hospital)) ?? `new:${r.hospital}`;
    const k = `${h}|${patientKey(r.patient)}`;
    if (!patientId.has(k) && !newPatients.has(k)) newPatients.set(k, { hospital: r.hospital, name: r.patient });
  }
  if (apply) {
    for (const [k, p] of newPatients) {
      const created = await prisma.patient.create({ data: { name: p.name, hospitalUserId: hospitalId.get(nameKey(p.hospital))! } });
      patientId.set(k, created.id);
    }
  }

  // claims already loaded by an earlier run
  const loaded = new Set(
    (await prisma.insuranceRequest.findMany({
      where: { importRunId: { not: null }, patient: { hospitalUserId: { in: ids } } },
      select: { patientId: true, externalClaimNo: true, dateOfAdmission: true, patient: { select: { hospitalUserId: true } } },
    })).map((c) => loadKey(c.patient.hospitalUserId ?? '', c.patientId, c.externalClaimNo, c.dateOfAdmission)),
  );
  const toLoad: LoadRow[] = [];
  let already = 0;
  for (const r of rows) {
    const h = hospitalId.get(nameKey(r.hospital));
    const p = h && patientId.get(`${h}|${patientKey(r.patient)}`);
    if (h && p && loaded.has(loadKey(h, p, r.claimNo, r.doa))) already++;
    else toLoad.push(r);
  }

  let created: string[] = [];
  if (apply && toLoad.length) {
    created = await prisma.$transaction(
      async (tx) => {
        const [{ max }] = await tx.$queryRaw<{ max: number | null }[]>`
          SELECT MAX(CAST(SUBSTRING("refNumber" FROM 5) AS INTEGER)) AS max
          FROM "InsuranceRequest" WHERE "refNumber" ~ '^CLM-[0-9]+$'`;
        let next = (max ?? 0) + 1;
        const refs: string[] = [];
        for (const r of toLoad) {
          const h = hospitalId.get(nameKey(r.hospital))!;
          const refNumber = `CLM-${String(next++).padStart(5, '0')}`;
          await tx.insuranceRequest.create({ data: claimData(r, patientId.get(`${h}|${patientKey(r.patient)}`)!, refNumber, importRunId, loadedAt) });
          refs.push(`${refNumber}  <- Claims row ${r.sheetRow} (${r.source ?? r.hospital})`);
        }
        return refs;
      },
      { timeout: 10 * 60 * 1000 },
    );
  }

  const settled = toLoad.filter((r) => r.status === ClaimStatus.SETTLED).length;
  console.log(
    `Hospitals: ${newHospitals.length} ${apply ? 'created' : 'to create'}${newHospitals.length ? ` (${newHospitals.join(', ')})` : ''}, ${wanted.length - newHospitals.length} already there.\n` +
      `Patients: ${newPatients.size} ${apply ? 'created' : 'to create'}.\n` +
      `Claims: ${toLoad.length} ${apply ? 'loaded' : 'to load'} (${settled} Settled, ${toLoad.length - settled} Not Available), ${already} already loaded.` +
      (apply && created.length ? `\nRun id: ${importRunId}  (to undo: --rollback ${importRunId} --apply)\n  ${created.join('\n  ')}` : '') +
      (apply ? '' : '\n\nNothing written. Re-run with --apply to load.'),
  );
}

/**
 * Removes the claims of one run. Refuses when any of them has been worked on
 * since (a comment, query, enhancement or invoicing) unless --force, since
 * that work would go with them. Hospitals and patients are left in place.
 */
async function rollback(prisma: PrismaClient, runId: string, apply: boolean, force: boolean) {
  const claims = await prisma.insuranceRequest.findMany({
    where: { importRunId: runId },
    select: { id: true, refNumber: true, updatedAt: true, _count: { select: { comments: true, queries: true, enhancements: true } }, billing: { select: { id: true } } },
  });
  const loadedAt = runLoadedAt(runId);
  if (!loadedAt) throw new Error(`Not a run id: ${runId}`);
  const touched = workedOn(claims, loadedAt);
  console.log(`${apply ? 'ROLLING BACK' : 'DRY RUN'}: ${claims.length} claims in run ${runId}; ${touched.length} worked on since loading.`);
  if (touched.length) console.log(`  worked on: ${touched.map((c) => c.refNumber).join(', ')}`);
  if (touched.length && !force) {
    console.log('Refusing: add --force to remove them with that work.');
    return;
  }
  if (!apply) return console.log('Nothing removed. Re-run with --apply.');
  const ids = claims.map((c) => c.id);
  await prisma.$transaction([
    // documents uploaded since (their files stay in storage)
    prisma.document.deleteMany({ where: { insuranceRequestId: { in: ids } } }),
    prisma.comment.deleteMany({ where: { insuranceRequestId: { in: ids } } }),
    prisma.query.deleteMany({ where: { insuranceRequestId: { in: ids } } }),
    prisma.enhancement.deleteMany({ where: { insuranceRequestId: { in: ids } } }),
    prisma.insuranceRequest.deleteMany({ where: { id: { in: ids } } }), // billing goes with it (cascade)
  ]);
  console.log(`Removed ${ids.length} claims.`);
}

async function main() {
  const args = process.argv.slice(2);
  const at = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const apply = args.includes('--apply');
  const prisma = new PrismaClient();
  try {
    const runId = at('--rollback');
    if (runId) return await rollback(prisma, runId, apply, args.includes('--force'));
    const file = at('--file');
    if (!file) throw new Error('Usage: load-claims.ts --file <sanitised.xlsx> [--only 2,15] [--apply]  |  --rollback <runId> [--force] [--apply]');
    const onlyArg = at('--only');
    const only = onlyArg ? new Set(onlyArg.split(',').map((n) => Number(n.trim())).filter((n) => Number.isInteger(n))) : null;
    await load(prisma, file, apply, only);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
