-- 명함 신청 배송지 (명함 인쇄 주소와 별도)
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "shippingZipCode" TEXT;
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "shippingAddressRoad" TEXT;
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "shippingAddressDetail" TEXT;
