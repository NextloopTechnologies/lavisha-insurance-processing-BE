import { BadRequestException } from '@nestjs/common';
import { ClaimStatus, Role } from '@prisma/client';
import { InsuranceRequestsService } from './insurance-requests.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { FileService } from 'src/file/file.service';
import { CommonService } from 'src/common/common.service';

/**
 * The status-change side of update(): what it announces, and to whom.
 *
 * A status change normally goes through notifyClaimEvent, which posts it to the
 * claim's chat and notifies the hospital. For Larisha's invoicing that would
 * tell a hospital exactly what the read-side masking hides from them, so those
 * moves must reach the activity log and nothing else.
 *
 * Driven off stubs, so no database is needed.
 */
describe('InsuranceRequestsService.update status changes', () => {
  function setup({ from, invoiceAmount, settlementDate = null }: { from: ClaimStatus; invoiceAmount?: number | null; settlementDate?: Date | null }) {
    const prisma = {
      insuranceRequest: {
        findUnique: jest.fn().mockResolvedValue({ id: 'claim-1', assignedTo: 'staff-1', status: from, isPreAuth: false, settlementDate }),
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({ id: 'claim-1', refNumber: 'CLM-00001', status: data.status, patient: { hospital: { id: 'hosp-1' } } }),
        ),
      },
      claimBilling: {
        findUnique: jest.fn().mockResolvedValue(invoiceAmount === undefined ? null : { invoiceAmount }),
      },
    };
    const common = {
      logActivity: jest.fn().mockResolvedValue(undefined),
      notifyClaimEvent: jest.fn().mockResolvedValue({ notifiedTo: [] }),
    };
    const service = new InsuranceRequestsService(
      prisma as unknown as PrismaService,
      {} as FileService,
      common as unknown as CommonService,
    );
    const move = (status: ClaimStatus) =>
      service.update({
        where: { refNumber: 'CLM-00001' },
        data: { status } as any,
        uploadedBy: 'admin-1',
        userName: 'Admin',
        viewerRole: Role.ADMIN,
      });
    return { prisma, common, move };
  }

  const statusMessages = (common: { logActivity: jest.Mock; notifyClaimEvent: jest.Mock }) => ({
    logged: common.logActivity.mock.calls.map((c) => c[1] as string).filter((m) => m.includes('updated status')),
    announced: common.notifyClaimEvent.mock.calls.map((c) => c[0].message as string),
  });

  it('announces an ordinary status change in chat and to the hospital', async () => {
    const { common, move } = setup({ from: ClaimStatus.SETTLEMENT_INITIATED });
    await move(ClaimStatus.SETTLED);

    expect(statusMessages(common).announced).toHaveLength(1);
  });

  it.each([
    ['Settled -> Invoice Raised', ClaimStatus.SETTLED, ClaimStatus.INVOICE_RAISED],
    ['Invoice Raised -> Invoice Settled', ClaimStatus.INVOICE_RAISED, ClaimStatus.INVOICE_SETTLED],
  ])('keeps %s out of the chat and the hospital\'s notifications', async (_, from, to) => {
    const { common, move } = setup({ from, invoiceAmount: 20000 });
    await move(to);

    const { logged, announced } = statusMessages(common);
    expect(announced).toHaveLength(0);
    expect(logged).toHaveLength(1);
  });

  describe('re-saving the settlement on an invoiced claim', () => {
    // the settlement popup always sends status SETTLED
    it.each([
      ['a hospital', Role.HOSPITAL],
      ['Larisha', Role.ADMIN],
    ])('from %s keeps the claim in invoicing and announces nothing', async (_, role) => {
      const { prisma, common } = setup({ from: ClaimStatus.INVOICE_SETTLED });
      const service = new InsuranceRequestsService(
        prisma as unknown as PrismaService,
        {} as FileService,
        common as unknown as CommonService,
      );
      await service.update({
        where: { refNumber: 'CLM-00001' },
        data: { status: ClaimStatus.SETTLED, settlementSummary: 'corrected' } as any,
        uploadedBy: 'user-1',
        userName: 'User',
        viewerRole: role,
      });

      const written = prisma.insuranceRequest.update.mock.calls[0][0].data;
      expect(written.status).toBeUndefined();
      expect(written.settlementSummary).toBe('corrected');
      const { logged, announced } = statusMessages(common);
      expect(announced).toHaveLength(0);
      expect(logged).toHaveLength(0);
    });

    it('still lets an ordinary claim be settled', async () => {
      const { prisma, move } = setup({ from: ClaimStatus.SETTLEMENT_INITIATED });
      await move(ClaimStatus.SETTLED);

      expect(prisma.insuranceRequest.update.mock.calls[0][0].data.status).toBe(ClaimStatus.SETTLED);
    });
  });

  describe('the settlement date', () => {
    it('is set to today when a claim is first settled', async () => {
      const { prisma, move } = setup({ from: ClaimStatus.NOT_AVAILABLE });
      await move(ClaimStatus.SETTLED);

      const written = prisma.insuranceRequest.update.mock.calls[0][0].data;
      expect(written.settlementDate).toBeInstanceOf(Date);
      expect(written.updatedSettlementDate).toBeInstanceOf(Date);
    });

    it('is kept when the settlement is saved again (a loaded claim keeps the date it was paid)', async () => {
      const { prisma, move } = setup({ from: ClaimStatus.SETTLED, settlementDate: new Date(Date.UTC(2026, 7, 18)) });
      await move(ClaimStatus.SETTLED);

      const written = prisma.insuranceRequest.update.mock.calls[0][0].data;
      expect(written).not.toHaveProperty('settlementDate');
      expect(written.updatedSettlementDate).toBeInstanceOf(Date);
    });
  });

  describe('raising an invoice', () => {
    it('is refused when no invoice amount has been recorded', async () => {
      const { prisma, move } = setup({ from: ClaimStatus.SETTLED });

      await expect(move(ClaimStatus.INVOICE_RAISED)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.insuranceRequest.update).not.toHaveBeenCalled();
    });

    it('is refused when the billing record exists but has no amount', async () => {
      const { prisma, move } = setup({ from: ClaimStatus.SETTLED, invoiceAmount: null });

      await expect(move(ClaimStatus.INVOICE_RAISED)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.insuranceRequest.update).not.toHaveBeenCalled();
    });

    it('goes through once the amount is recorded', async () => {
      const { prisma, move } = setup({ from: ClaimStatus.SETTLED, invoiceAmount: 20000 });
      await move(ClaimStatus.INVOICE_RAISED);

      expect(prisma.insuranceRequest.update).toHaveBeenCalled();
    });
  });
});

/**
 * Claim create used to save the claim, send its "created" notifications and
 * only then save its documents, so a create refused at the documents step left
 * the claim behind. Now an empty list is refused before anything is written,
 * and the claim and its documents are saved in one transaction.
 */
describe('InsuranceRequestsService.create', () => {
  function setup({ documentsSaved, highestNumber = null }: { documentsSaved: number; highestNumber?: number | null }) {
    const tx = {
      insuranceRequest: {
        create: jest.fn().mockResolvedValue({
          id: 'claim-1', refNumber: 'CLM-00001', isPreAuth: false, patient: { hospital: { id: 'hosp-1' } },
        }),
      },
      document: {
        createManyAndReturn: jest.fn().mockResolvedValue(
          Array.from({ length: documentsSaved }, (_, i) => ({ id: `doc-${i}` })),
        ),
      },
    };
    const prisma = {
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'super-1' }) },
      patient: { findFirst: jest.fn().mockResolvedValue({ id: 'patient-1' }) },
      insuranceRequest: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
      $queryRaw: jest.fn().mockResolvedValue([{ max: highestNumber }]),
      $transaction: jest.fn().mockImplementation((work) => work(tx)),
    };
    const common = { notifyClaimEvent: jest.fn().mockResolvedValue({ notifiedTo: [] }), logActivity: jest.fn() };
    const service = new InsuranceRequestsService(
      prisma as unknown as PrismaService,
      {} as FileService,
      common as unknown as CommonService,
    );
    const create = (documents: unknown[]) =>
      service.create(
        { patientId: 'patient-1', tpaName: 'T', insuranceCompany: 'I', documents } as any,
        'user-1',
        'User',
      );
    return { prisma, tx, common, create };
  }

  it('refuses a claim with no documents before writing anything', async () => {
    const { prisma, tx, common, create } = setup({ documentsSaved: 0 });

    await expect(create([])).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.insuranceRequest.create).not.toHaveBeenCalled();
    expect(common.notifyClaimEvent).not.toHaveBeenCalled();
  });

  it('announces nothing when the documents fail to save inside the transaction', async () => {
    const { common, create } = setup({ documentsSaved: 0 });

    await expect(create([{ fileName: 'a.pdf', type: 'ICP' }])).rejects.toBeInstanceOf(BadRequestException);
    expect(common.notifyClaimEvent).not.toHaveBeenCalled();
  });

  it('numbers a new claim one past the highest number in use, not the newest claim', async () => {
    // loaded history is dated at admission, so the highest number need not be the newest claim
    const { tx, create } = setup({ documentsSaved: 1, highestNumber: 41 });

    await create([{ fileName: 'a.pdf', type: 'ICP' }]);
    expect(tx.insuranceRequest.create.mock.calls[0][0].data.refNumber).toBe('CLM-00042');
  });

  it('numbers the very first claim CLM-00001', async () => {
    const { tx, create } = setup({ documentsSaved: 1 });

    await create([{ fileName: 'a.pdf', type: 'ICP' }]);
    expect(tx.insuranceRequest.create.mock.calls[0][0].data.refNumber).toBe('CLM-00001');
  });

  it('saves the claim and its documents together, then announces it', async () => {
    const { prisma, tx, common, create } = setup({ documentsSaved: 1 });

    const result = await create([{ fileName: 'a.pdf', type: 'ICP' }]);
    expect(result.refNumber).toBe('CLM-00001');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.document.createManyAndReturn).toHaveBeenCalled();
    expect(common.notifyClaimEvent).toHaveBeenCalled();
  });
});
