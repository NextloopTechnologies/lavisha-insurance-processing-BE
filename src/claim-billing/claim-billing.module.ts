import { Module } from '@nestjs/common';
import { ClaimBillingService } from './claim-billing.service';
import { ClaimBillingController } from './claim-billing.controller';

@Module({
  controllers: [ClaimBillingController],
  providers: [ClaimBillingService],
})
export class ClaimBillingModule {}
