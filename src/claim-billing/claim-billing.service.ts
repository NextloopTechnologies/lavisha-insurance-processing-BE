import { Injectable, NotFoundException } from '@nestjs/common';
import { ClaimBilling } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { RequestUser } from 'src/common/utils/access.utils';
import { UpsertClaimBillingDto } from './dto/upsert-claim-billing.dto';

/**
 * Larisha's own invoicing against a claim.
 *
 * Reaching this service at all requires CLAIM_BILLING_* , which only
 * SUPER_ADMIN and ADMIN hold, so there is no hospital scoping here: a hospital
 * user is refused by the guard before any of it runs.
 *
 * Nothing here calls CommonService.notifyClaimEvent. That writes a SYSTEM
 * comment into the claim's chat history, which hospital users can read — it
 * would announce Larisha's invoicing to the very people it is hidden from.
 * Billing changes are recorded in the activity log only.
 */
@Injectable()
export class ClaimBillingService {
  constructor(private readonly prisma: PrismaService) {}

  private async claimIdFor(refNumber: string): Promise<string> {
    const claim = await this.prisma.insuranceRequest.findUnique({
      where: { refNumber },
      select: { id: true },
    });
    if (!claim) throw new NotFoundException(`No claim ${refNumber}`);
    return claim.id;
  }

  /** Billing for a claim, or null when none has been recorded yet. */
  async findOne(refNumber: string): Promise<ClaimBilling | null> {
    const insuranceRequestId = await this.claimIdFor(refNumber);
    return this.prisma.claimBilling.findUnique({ where: { insuranceRequestId } });
  }

  async upsert(
    refNumber: string,
    data: UpsertClaimBillingDto,
    user: RequestUser,
  ): Promise<ClaimBilling> {
    const insuranceRequestId = await this.claimIdFor(refNumber);

    const values = {
      ...(data.invoiceRaisedDate !== undefined && { invoiceRaisedDate: new Date(data.invoiceRaisedDate) }),
      ...(data.invoiceAmount !== undefined && { invoiceAmount: data.invoiceAmount }),
      ...(data.invoiceReceivedAmount !== undefined && { invoiceReceivedAmount: data.invoiceReceivedAmount }),
      ...(data.invoiceSettleDate !== undefined && { invoiceSettleDate: new Date(data.invoiceSettleDate) }),
    };

    const [billing] = await this.prisma.$transaction([
      this.prisma.claimBilling.upsert({
        where: { insuranceRequestId },
        create: { insuranceRequestId, ...values },
        update: values,
      }),
      this.prisma.activityLog.create({
        data: {
          userId: user.userId,
          action: `${user.name ?? 'A Larisha user'} updated invoicing for ${refNumber}`,
          targetType: 'ClaimBilling',
          targetId: insuranceRequestId,
        },
      }),
    ]);

    return billing;
  }
}
