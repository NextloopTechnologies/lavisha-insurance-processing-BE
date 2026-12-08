import { Body, Controller, Get, Param, Put, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClaimBilling } from '@prisma/client';
import { JwtAuthGuard } from 'src/auth/jwt-auth.guard';
import { Permissions } from 'src/auth/permissions/permissions.decorator';
import { Permission } from 'src/auth/permissions/permissions.enum';
import { RequestUser } from 'src/common/utils/access.utils';
import { ClaimBillingService } from './claim-billing.service';
import { UpsertClaimBillingDto } from './dto/upsert-claim-billing.dto';

/**
 * Larisha's invoicing, kept off the claim endpoints on purpose: the claim read
 * returns a whole row, so billing as claim columns would reach hospital users.
 * CLAIM_BILLING_* is granted to SUPER_ADMIN and ADMIN only.
 *
 * Amounts come back as strings — Prisma serialises Decimal that way.
 */
@ApiTags('Claim billing')
@ApiBearerAuth('access_token')
@UseGuards(JwtAuthGuard)
@Controller('claims')
export class ClaimBillingController {
  constructor(private readonly claimBillingService: ClaimBillingService) {}

  @Get(':refNumber/billing')
  @Permissions(Permission.CLAIM_BILLING_READ)
  @ApiOperation({ summary: "Larisha's invoicing for a claim" })
  @ApiParam({ name: 'refNumber', example: 'CLM-00001' })
  @ApiResponse({ status: 200, description: 'Billing, or null when none is recorded yet' })
  findOne(@Param('refNumber') refNumber: string): Promise<ClaimBilling | null> {
    return this.claimBillingService.findOne(refNumber);
  }

  @Put(':refNumber/billing')
  @Permissions(Permission.CLAIM_BILLING_UPDATE)
  @ApiOperation({ summary: "Create or update Larisha's invoicing for a claim" })
  @ApiParam({ name: 'refNumber', example: 'CLM-00001' })
  @ApiResponse({ status: 200, description: 'The stored billing' })
  upsert(
    @Request() req: { user: RequestUser },
    @Param('refNumber') refNumber: string,
    @Body() dto: UpsertClaimBillingDto,
  ): Promise<ClaimBilling> {
    return this.claimBillingService.upsert(refNumber, dto, req.user);
  }
}
