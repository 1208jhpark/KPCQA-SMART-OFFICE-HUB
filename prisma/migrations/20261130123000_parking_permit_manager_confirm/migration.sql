-- AlterTable
ALTER TABLE "ParkingPermitRequest" ADD COLUMN IF NOT EXISTS "managerConfirmedBy" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ParkingPermitRequest" ADD COLUMN IF NOT EXISTS "managerConfirmedAt" TIMESTAMP(3);
