-- Where the insurer settles a claim directly there is no TPA: 517 of the
-- client's historical claims name only an insurer.
ALTER TABLE "InsuranceRequest" ALTER COLUMN "tpaName" DROP NOT NULL;
