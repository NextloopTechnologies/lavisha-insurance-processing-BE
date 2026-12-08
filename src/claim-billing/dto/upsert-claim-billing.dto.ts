import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsNumber, IsOptional } from 'class-validator';

/**
 * Larisha's invoicing against a claim. Every field is optional: invoicing is
 * filled in over time, a raised invoice long before it is settled.
 *
 * Amounts are Decimal(12,2) columns, so send JSON numbers rather than strings —
 * the global ValidationPipe is not configured to coerce.
 */
export class UpsertClaimBillingDto {
  @ApiPropertyOptional({ example: '2026-03-14', description: 'Date Larisha raised the invoice' })
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsDateString()
  invoiceRaisedDate?: string;

  @ApiPropertyOptional({ example: 20000, description: 'Amount invoiced, in INR' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  invoiceAmount?: number;

  @ApiPropertyOptional({ example: 18500.75, description: 'Amount received against the invoice, in INR' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  invoiceReceivedAmount?: number;

  @ApiPropertyOptional({ example: '2026-04-02', description: 'Date the invoice was settled' })
  @IsOptional()
  @Transform(({ value }) => (value === '' ? undefined : value))
  @IsDateString()
  invoiceSettleDate?: string;
}
