-- BusinessCardRequest: optional secondary email (KO/EN)
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "emailExtra" TEXT;
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "emailExtraEn" TEXT;
