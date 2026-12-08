import { ClaimStatus } from '@prisma/client';

// Display names for claim statuses (same as the web app). DISCHARGED is "Discharge Approved".
export const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = {
  DRAFT: 'Draft',
  PENDING: 'Pre-Auth Pending',
  SENT_TO_TPA: 'Pre-Auth Sent to TPA',
  APPROVED: 'Pre-Auth Approved',
  QUERIED: 'Query',
  QUERY_REPLY_SENT: 'Query Reply Sent',
  ENHANCEMENT: 'Enhancement',
  DENIED: 'Pre-Auth Denied',
  DISCHARGE_INITIATED: 'Discharge Initiated',
  DISCHARGE_SENT: 'Discharge Sent',
  DISCHARGED: 'Discharge Approved',
  SETTLEMENT_INITIATED: 'Settlement Initiated',
  SETTLED: 'Settled',
  INVOICE_RAISED: 'Invoice Raised',
  INVOICE_SETTLED: 'Invoice Settled',
  NOT_AVAILABLE: 'Not Available',
};

// Dashboard grouping, following the requirement's end-to-end flow.
export const CLAIM_STAGES: { key: string; label: string; statuses: ClaimStatus[] }[] = [
  { key: 'PRE_AUTH', label: 'Pre-Auth', statuses: [ClaimStatus.PENDING, ClaimStatus.SENT_TO_TPA, ClaimStatus.APPROVED] },
  { key: 'QUERY', label: 'Query', statuses: [ClaimStatus.QUERIED, ClaimStatus.QUERY_REPLY_SENT] },
  { key: 'ENHANCEMENT', label: 'Enhancement', statuses: [ClaimStatus.ENHANCEMENT] },
  { key: 'DENIED', label: 'Denied', statuses: [ClaimStatus.DENIED] },
  { key: 'DISCHARGE', label: 'Discharge', statuses: [ClaimStatus.DISCHARGE_INITIATED, ClaimStatus.DISCHARGE_SENT, ClaimStatus.DISCHARGED] },
  { key: 'SETTLEMENT', label: 'Settlement', statuses: [ClaimStatus.SETTLEMENT_INITIATED] },
  { key: 'SETTLED', label: 'Settled', statuses: [ClaimStatus.SETTLED] },
  { key: 'INVOICE', label: 'Invoicing', statuses: [ClaimStatus.INVOICE_RAISED, ClaimStatus.INVOICE_SETTLED] },
  { key: 'DRAFT', label: 'Draft', statuses: [ClaimStatus.DRAFT] },
  { key: 'NOT_AVAILABLE', label: 'Not Available', statuses: [ClaimStatus.NOT_AVAILABLE] },
];

/**
 * Larisha's invoicing runs after the claim itself is settled, and the client has
 * not yet decided whether hospitals should see it. Until then a hospital sees
 * these as the last status that concerns them, SETTLED.
 *
 * To expose invoicing to hospitals later, empty this map — nothing else changes.
 */
const HOSPITAL_STATUS_MASK: Partial<Record<ClaimStatus, ClaimStatus>> = {
  [ClaimStatus.INVOICE_RAISED]: ClaimStatus.SETTLED,
  [ClaimStatus.INVOICE_SETTLED]: ClaimStatus.SETTLED,
};

/** Statuses a hospital user must never be shown, as their masked equivalents. */
export function maskStatusForHospital(status: ClaimStatus): ClaimStatus {
  return HOSPITAL_STATUS_MASK[status] ?? status;
}

/**
 * The real statuses behind a status a hospital was shown — the inverse of the
 * mask. Filtering on SETTLED must also return the invoicing rows, or a
 * hospital's own settled claims drop out of their list.
 *
 * Deliberately the full inverse rather than `[status, ...masked]`: asked for a
 * status hospitals never see, this returns nothing. Otherwise a hand-written
 * `?status=INVOICE_RAISED` would come back masked to SETTLED but still disclose,
 * by which rows it returned, which claims Larisha has invoiced.
 */
export function expandStatusFilterForHospital(status: ClaimStatus): ClaimStatus[] {
  return Object.values(ClaimStatus).filter((real) => maskStatusForHospital(real) === status);
}

/**
 * Whether a hospital user is kept from seeing this status.
 *
 * The write path needs this as well as the read path: masking a status on the
 * way out still leaves a hospital user free to PATCH a claim into it, moving it
 * into Larisha's invoicing stage while being shown "Settled" for it. Both paths
 * read the same mask, so a status added to HOSPITAL_STATUS_MASK closes on both.
 */
export function isStatusHiddenFromHospital(status: ClaimStatus): boolean {
  return maskStatusForHospital(status) !== status;
}

/**
 * Settled, and everything after it. A claim Larisha has invoiced is still a
 * settled claim, so a count of settlements has to include the invoicing
 * statuses or the total falls as invoices go out.
 *
 * Same set as the statuses a hospital is shown as SETTLED, which is not a
 * coincidence: invoicing is exactly the part of the settled claim that comes
 * after the hospital's involvement ends.
 */
export const SETTLED_OR_BEYOND: ClaimStatus[] = expandStatusFilterForHospital(ClaimStatus.SETTLED);
