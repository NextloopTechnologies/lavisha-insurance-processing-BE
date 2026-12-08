import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ClaimStatus, DocumentType } from "@prisma/client";
import { Transform, Type } from "class-transformer";
import { IsArray, IsBoolean, IsDateString, IsEnum, IsNumber, IsOptional, IsString, ValidateNested } from "class-validator";

class CreateDocumentInput {
    @ApiPropertyOptional({ example: 'doc-uuid' })
    @IsString()
    @IsOptional()
    id?: string;

    @ApiProperty({ example: 'folder/report.pdf' })
    @IsString()
    fileName: string;

    @ApiProperty({ enum: DocumentType, example: DocumentType.CLINIC_PAPER })
    @IsEnum(DocumentType)
    type: DocumentType;

    @ApiPropertyOptional({ example: 'Final Bill...' })
    @IsOptional()
    @IsString()
    remark?: string;
}

export class CreateInsuranceRequestDto {
    @ApiProperty({ example: 'patient-uuid' })
    @IsString()
    patientId: string;

    @ApiPropertyOptional({ example: 'Some description...' })
    @IsOptional()
    @IsString()
    description?: string;

    @ApiPropertyOptional({ example: true })
    @IsOptional()
    @IsBoolean()
    isPreAuth?: boolean;

    @ApiPropertyOptional({ example: 'Dr. John Smith' })
    @IsOptional()
    @IsString()
    doctorName?: string;

    @ApiPropertyOptional({ example: 'EXT-2024-5512', description: "The client's own claim identifier; searchable, not unique" })
    @IsOptional()
    @IsString()
    externalClaimNo?: string;

    @ApiPropertyOptional({ example: 'RAKSHA_TPA', description: 'Optional: none where the insurer settles directly' })
    @IsOptional()
    @IsString()
    tpaName?: string;

    @ApiPropertyOptional({ example: 'KOTAK', description: 'Optional: historical claims often name no insurer' })
    @IsOptional()
    @IsString()
    insuranceCompany?: string;

    @ApiProperty({ example: 'assigned-to-uuid' })
    @IsOptional()
    @IsString()
    assignedTo?: string;

    @ApiPropertyOptional({ enum: ClaimStatus, example: ClaimStatus.SENT_TO_TPA })
    @IsOptional()
    @IsEnum(ClaimStatus)
    status?: ClaimStatus;

    @ApiPropertyOptional({ example: "Some notes..."})
    @IsOptional()
    @IsString()
    additionalNotes?: string;

    @ApiPropertyOptional({ example: 'Discharge summary...' })
    @IsOptional()
    @IsString()
    dischargeSummary?: string;

    @ApiPropertyOptional({ example: 'Settlement summary...' })
    @IsOptional()
    @IsString()
    settlementSummary?: string;

    @ApiPropertyOptional({
        example: '85000.50',
        description: ' or 85000 no comma separated like 8,500'
    })
    @IsOptional()
    @IsString()
    settlementAmount?: string;

    @ApiPropertyOptional({
        example: '85000.50',
        description: ' or 85000 no comma separated like 8,500'
    })
    @IsOptional()
    @IsString()
    actualQuotedAmount?: string;

    @ApiPropertyOptional({ example: '100000', description: 'Total bill amount' })
    @IsOptional()
    @IsString()
    totalBill?: string;

    @ApiPropertyOptional({ example: '80000', description: 'Total approved amount' })
    @IsOptional()
    @IsString()
    totalApproval?: string;

    @ApiPropertyOptional({ example: 'txn-123456789', description: 'Transaction ID' })
    @IsOptional()
    @IsString()
    transactionId?: string;

    @ApiPropertyOptional({ example: '500', description: 'Tax Deducted at Source (TDS)' })
    @IsOptional()
    @IsString()
    tds?: string;

    @ApiPropertyOptional({ example: '2000', description: 'Deduction amount' })
    @IsOptional()
    @IsString()
    deduction?: string;

    @ApiPropertyOptional({ example: '2023-10-01', description: 'Settlement date' })
    @IsOptional()
    @IsString() // You could also use Date if you need Date validation
    settlementDate?: string;

    @ApiPropertyOptional({ example: '2023-10-02', description: 'Date when the settlement was last updated' })
    @IsOptional()
    @IsString() // You could also use Date if you need Date validation
    updatedSettlementDate?: string;

    @ApiPropertyOptional({ example: '2023-10-01', description: 'Date of patient admission (manually selected)' })
    @IsOptional()
    @Transform(({ value }) => value === '' ? undefined : value)
    @IsDateString()
    dateOfAdmission?: string;

    @ApiPropertyOptional({ example: '2023-10-10', description: 'Date of patient discharge (manually selected via discharge modal)' })
    @IsOptional()
    @Transform(({ value }) => value === '' ? undefined : value)
    @IsDateString()
    dateOfDischarge?: string;

    @ApiPropertyOptional({ example: 'Acute Appendicitis', description: 'Diagnosis details' })
    @IsOptional()
    @IsString()
    diagnosis?: string;

    @ApiPropertyOptional({ example: '50000', description: 'Provisional amount (no comma separated)' })
    @IsOptional()
    @IsString()
    provisionalAmount?: string;

    // Settlement money added for the claims load. Unlike the String? amounts
    // above these are Decimal(12,2) columns, so send JSON numbers, not strings:
    // the global ValidationPipe does not coerce (no `transform: true`).
    @ApiPropertyOptional({ example: 2500.5, description: 'Discount, in INR' })
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    discount?: number;

    @ApiPropertyOptional({ example: 1000, description: 'Co-pay borne by the patient, in INR' })
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    coPay?: number;

    @ApiPropertyOptional({ example: 5000, description: 'Amount paid by the insured, in INR' })
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    paidByInsured?: number;

    @ApiPropertyOptional({ example: 80000, description: 'Gross amount, in INR' })
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    grossAmount?: number;

    @ApiPropertyOptional({ example: 72000, description: 'Net amount (gross less TDS), in INR' })
    @IsOptional()
    @IsNumber({ maxDecimalPlaces: 2 })
    netAmount?: number;

    @ApiPropertyOptional({
        example: true,
        description: 'this is needed when unassigned claim needs a basic update when triggered from pencil edit icon on DRAFT and PENDING status'
    })

    @IsOptional()
    @IsBoolean()
    isBasicClaimUpdate?: boolean;

    @ApiProperty({ type: [CreateDocumentInput] })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => CreateDocumentInput)
    documents: CreateDocumentInput[];
}
