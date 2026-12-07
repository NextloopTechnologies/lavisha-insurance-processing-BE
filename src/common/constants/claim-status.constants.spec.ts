import { ClaimStatus } from '@prisma/client';
import {
  CLAIM_STAGES,
  CLAIM_STATUS_LABELS,
  expandStatusFilterForHospital,
  isStatusHiddenFromHospital,
  maskStatusForHospital,
} from './claim-status.constants';

describe('claim status constants', () => {
  it('labels every status', () => {
    for (const status of Object.values(ClaimStatus)) {
      expect(CLAIM_STATUS_LABELS[status]).toBeTruthy();
    }
  });

  it('places every status in exactly one stage', () => {
    const placed = CLAIM_STAGES.flatMap((stage) => stage.statuses);
    expect([...new Set(placed)]).toHaveLength(placed.length);
    expect(placed.sort()).toEqual(Object.values(ClaimStatus).sort());
  });
});

describe('maskStatusForHospital', () => {
  it('hides both invoicing statuses behind SETTLED', () => {
    expect(maskStatusForHospital(ClaimStatus.INVOICE_RAISED)).toBe(ClaimStatus.SETTLED);
    expect(maskStatusForHospital(ClaimStatus.INVOICE_SETTLED)).toBe(ClaimStatus.SETTLED);
  });

  it('leaves every other status untouched', () => {
    const invoicing: ClaimStatus[] = [ClaimStatus.INVOICE_RAISED, ClaimStatus.INVOICE_SETTLED];
    for (const status of Object.values(ClaimStatus)) {
      if (invoicing.includes(status)) continue;
      expect(maskStatusForHospital(status)).toBe(status);
    }
  });

  it('never leaks an invoicing status, whatever the input', () => {
    const shown = Object.values(ClaimStatus).map(maskStatusForHospital);
    expect(shown).not.toContain(ClaimStatus.INVOICE_RAISED);
    expect(shown).not.toContain(ClaimStatus.INVOICE_SETTLED);
  });
});

describe('expandStatusFilterForHospital', () => {
  it('matches the invoicing rows when a hospital filters on SETTLED', () => {
    expect(expandStatusFilterForHospital(ClaimStatus.SETTLED).sort()).toEqual(
      [ClaimStatus.SETTLED, ClaimStatus.INVOICE_RAISED, ClaimStatus.INVOICE_SETTLED].sort(),
    );
  });

  it('leaves an unmasked status as a filter of one', () => {
    expect(expandStatusFilterForHospital(ClaimStatus.QUERIED)).toEqual([ClaimStatus.QUERIED]);
  });

  /**
   * A hand-written ?status=INVOICE_RAISED must come back empty. Returning the
   * rows and masking them to SETTLED would still disclose, by which claims came
   * back, exactly what the mask exists to hide.
   */
  it('matches nothing for a status hospitals are never shown', () => {
    expect(expandStatusFilterForHospital(ClaimStatus.INVOICE_RAISED)).toEqual([]);
    expect(expandStatusFilterForHospital(ClaimStatus.INVOICE_SETTLED)).toEqual([]);
  });

  /**
   * The filter and the display have to agree: a hospital filtering on what it
   * was shown must get back exactly the rows that mask to that status.
   */
  it('agrees with the mask for every status', () => {
    for (const shown of Object.values(ClaimStatus)) {
      for (const real of expandStatusFilterForHospital(shown)) {
        expect(maskStatusForHospital(real)).toBe(shown);
      }
    }
  });
});

describe('isStatusHiddenFromHospital', () => {
  it('is true for exactly the invoicing statuses', () => {
    const hidden = Object.values(ClaimStatus).filter(isStatusHiddenFromHospital);
    expect(hidden.sort()).toEqual([ClaimStatus.INVOICE_RAISED, ClaimStatus.INVOICE_SETTLED].sort());
  });

  /**
   * The read path masks and the write path refuses off the same mask, so the
   * two can never drift apart: whatever is hidden on a read is refused on a
   * write.
   */
  it('agrees with the mask for every status', () => {
    for (const status of Object.values(ClaimStatus)) {
      expect(isStatusHiddenFromHospital(status)).toBe(maskStatusForHospital(status) !== status);
    }
  });
});
