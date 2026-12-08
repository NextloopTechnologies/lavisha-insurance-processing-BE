-- A claim whose status is not known and whose payment has not been received.
-- The claims load gives it to historical rows it cannot place in the workflow.
ALTER TYPE "ClaimStatus" ADD VALUE 'NOT_AVAILABLE';

-- Most of the client's historical claims name no insurance company.
ALTER TABLE "InsuranceRequest" ALTER COLUMN "insuranceCompany" DROP NOT NULL;
