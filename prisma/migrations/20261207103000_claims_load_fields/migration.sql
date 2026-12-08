-- Enum values QUERY_REPLY_SENT, DISCHARGE_INITIATED, DISCHARGE_SENT and
-- SETTLEMENT_INITIATED reached schema.prisma without a migration (db push), so
-- they are added here to put the history back in step. IF NOT EXISTS keeps this
-- safe on a database where the push already applied them.
-- INVOICE_RAISED / INVOICE_SETTLED are Larisha's own invoicing stage, after the
-- claim is settled.
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'QUERY_REPLY_SENT';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'DISCHARGE_INITIATED';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'DISCHARGE_SENT';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'SETTLEMENT_INITIATED';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'INVOICE_RAISED';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'INVOICE_SETTLED';

-- AlterTable: the loaded sheet carries no doctor name
ALTER TABLE "InsuranceRequest" ALTER COLUMN "doctorName" DROP NOT NULL;

-- AlterTable: settlement money from the claims sheet, plus the client's own
-- claim identifier and the loader's run marker
ALTER TABLE "InsuranceRequest"
  ADD COLUMN     "externalClaimNo" TEXT,
  ADD COLUMN     "discount" DECIMAL(12,2),
  ADD COLUMN     "coPay" DECIMAL(12,2),
  ADD COLUMN     "paidByInsured" DECIMAL(12,2),
  ADD COLUMN     "grossAmount" DECIMAL(12,2),
  ADD COLUMN     "netAmount" DECIMAL(12,2),
  ADD COLUMN     "importRunId" TEXT;

-- AlterTable: the loaded sheet carries no patient age
ALTER TABLE "Patient" ALTER COLUMN "age" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ClaimBilling" (
    "id" TEXT NOT NULL,
    "insuranceRequestId" TEXT NOT NULL,
    "invoiceRaisedDate" TIMESTAMP(3),
    "invoiceAmount" DECIMAL(12,2),
    "invoiceReceivedAmount" DECIMAL(12,2),
    "invoiceSettleDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimBilling_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClaimBilling_insuranceRequestId_key" ON "ClaimBilling"("insuranceRequestId");

-- CreateIndex
CREATE INDEX "InsuranceRequest_externalClaimNo_idx" ON "InsuranceRequest"("externalClaimNo");

-- CreateIndex
CREATE INDEX "InsuranceRequest_importRunId_idx" ON "InsuranceRequest"("importRunId");

-- AddForeignKey
ALTER TABLE "ClaimBilling" ADD CONSTRAINT "ClaimBilling_insuranceRequestId_fkey" FOREIGN KEY ("insuranceRequestId") REFERENCES "InsuranceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
