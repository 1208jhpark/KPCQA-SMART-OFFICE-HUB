-- 명함 배송 수령인 (제작물 receiverName/Phone 대응)
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "receiverName" TEXT;
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "receiverPhone" TEXT;
