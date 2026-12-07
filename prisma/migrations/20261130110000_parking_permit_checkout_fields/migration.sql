-- 주차권: 구분·수량·지급처·반출 정보
ALTER TABLE "ParkingPermitRequest" ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ParkingPermitRequest" ADD COLUMN IF NOT EXISTS "quantity" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ParkingPermitRequest" ADD COLUMN IF NOT EXISTS "payee" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ParkingPermitRequest" ADD COLUMN IF NOT EXISTS "checkoutDate" TEXT;
ALTER TABLE "ParkingPermitRequest" ADD COLUMN IF NOT EXISTS "checkoutByName" TEXT NOT NULL DEFAULT '';
