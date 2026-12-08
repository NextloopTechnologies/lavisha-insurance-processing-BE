import { ClaimStatus } from '@prisma/client';
import { DashboardService } from './dashboard.service';
import { PrismaService } from 'src/prisma/prisma.service';

/**
 * statusBreakdown is the one place a hospital's own dashboard is built from
 * every claim status at once, so it is where Larisha's invoicing leaks if the
 * hideInvoicing flag is ever dropped. These tests drive it off a stubbed
 * groupBy, so they need no database.
 */
describe('DashboardService.statusBreakdown', () => {
  const groups = [
    { status: ClaimStatus.PENDING, _count: { _all: 2 } },
    { status: ClaimStatus.SETTLED, _count: { _all: 5 } },
    { status: ClaimStatus.INVOICE_RAISED, _count: { _all: 3 } },
    { status: ClaimStatus.INVOICE_SETTLED, _count: { _all: 1 } },
  ];

  const service = new DashboardService({
    insuranceRequest: { groupBy: jest.fn().mockResolvedValue(groups) },
  } as unknown as PrismaService);

  describe('for Larisha (the default)', () => {
    it('reports the invoicing statuses on their own', async () => {
      const result = await service.statusBreakdown({});
      const byStatus = new Map(result.claimsByStatus.map((s) => [s.status, s.count]));

      expect(byStatus.get(ClaimStatus.SETTLED)).toBe(5);
      expect(byStatus.get(ClaimStatus.INVOICE_RAISED)).toBe(3);
      expect(byStatus.get(ClaimStatus.INVOICE_SETTLED)).toBe(1);
      expect(result.claimsByStage.map((s) => s.key)).toContain('INVOICE');
    });
  });

  describe('for a hospital', () => {
    it('shows no invoicing stage at all', async () => {
      const result = await service.statusBreakdown({}, { hideInvoicing: true });

      // not merely empty: an Invoicing stage with a zero count would still
      // tell a hospital that Larisha's invoicing exists
      expect(result.claimsByStage.map((s) => s.key)).not.toContain('INVOICE');
    });

    it('shows no invoicing status', async () => {
      const result = await service.statusBreakdown({}, { hideInvoicing: true });
      const statuses = result.claimsByStatus.map((s) => s.status);

      expect(statuses).not.toContain(ClaimStatus.INVOICE_RAISED);
      expect(statuses).not.toContain(ClaimStatus.INVOICE_SETTLED);
    });

    /**
     * The point of folding rather than dropping. A hospital with 9 claims must
     * see 9, and the 4 Larisha has invoiced are settled as far as they are
     * concerned -- hiding them by subtraction would leave their dashboard
     * short by exactly the number of claims Larisha has invoiced, which is
     * itself the fact being hidden.
     */
    it('counts an invoiced claim as settled', async () => {
      const result = await service.statusBreakdown({}, { hideInvoicing: true });
      const byStatus = new Map(result.claimsByStatus.map((s) => [s.status, s.count]));

      expect(byStatus.get(ClaimStatus.SETTLED)).toBe(5 + 3 + 1);
    });

    it('keeps every claim accounted for across the stages', async () => {
      const result = await service.statusBreakdown({}, { hideInvoicing: true });
      const counted = result.claimsByStage.reduce((sum, stage) => sum + stage.count, 0);

      expect(counted).toBe(2 + 5 + 3 + 1);
    });

    it('leaves a status with no masking alone', async () => {
      const result = await service.statusBreakdown({}, { hideInvoicing: true });
      const byStatus = new Map(result.claimsByStatus.map((s) => [s.status, s.count]));

      expect(byStatus.get(ClaimStatus.PENDING)).toBe(2);
    });
  });
});

describe('DashboardService.hospitalDashboard average settlement', () => {
  it('counts a claim Larisha has invoiced, not only one still at Settled', async () => {
    const findMany = jest.fn().mockResolvedValue([{ settlementAmount: '90', actualQuotedAmount: '100' }]);
    const service = new DashboardService({
      insuranceRequest: { count: jest.fn().mockResolvedValue(0), groupBy: jest.fn().mockResolvedValue([]), findMany },
      patient: { count: jest.fn().mockResolvedValue(0) },
    } as unknown as PrismaService);

    const result = await service.hospitalDashboard('hospital-1', { fromDate: '2026-01-01', toDate: '2026-12-31' } as never);

    const { status } = findMany.mock.calls[0][0].where;
    expect(status.in).toEqual(expect.arrayContaining([ClaimStatus.SETTLED, ClaimStatus.INVOICE_RAISED, ClaimStatus.INVOICE_SETTLED]));
    expect(result.averageSettlementPercentage).toBe('90.00');
  });
});
