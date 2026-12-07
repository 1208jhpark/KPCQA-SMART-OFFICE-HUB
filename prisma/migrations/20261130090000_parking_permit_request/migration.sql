-- 주차권 신청·발급
CREATE TABLE IF NOT EXISTS "ParkingPermitRequest" (
  "id" TEXT NOT NULL,
  "postNumber" TEXT NOT NULL,
  "unitId" TEXT NOT NULL,
  "unitName" TEXT NOT NULL DEFAULT '',
  "deptHead" TEXT NOT NULL DEFAULT '',
  "applicantUserId" TEXT,
  "applicantName" TEXT NOT NULL DEFAULT '',
  "applicantEmail" TEXT NOT NULL DEFAULT '',
  "vehicleNumber" TEXT NOT NULL,
  "vehicleType" TEXT NOT NULL DEFAULT '',
  "driverName" TEXT NOT NULL DEFAULT '',
  "purpose" TEXT NOT NULL DEFAULT '',
  "useDate" TEXT NOT NULL,
  "useEndDate" TEXT,
  "note" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "permitCode" TEXT NOT NULL DEFAULT '',
  "issuedAt" TIMESTAMP(3),
  "issuedByName" TEXT NOT NULL DEFAULT '',
  "issuedByEmail" TEXT NOT NULL DEFAULT '',
  "rejectedAt" TIMESTAMP(3),
  "rejectedByName" TEXT NOT NULL DEFAULT '',
  "rejectReason" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ParkingPermitRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ParkingPermitRequest_postNumber_key"
  ON "ParkingPermitRequest"("postNumber");
CREATE INDEX IF NOT EXISTS "ParkingPermitRequest_unitId_idx"
  ON "ParkingPermitRequest"("unitId");
CREATE INDEX IF NOT EXISTS "ParkingPermitRequest_status_idx"
  ON "ParkingPermitRequest"("status");
CREATE INDEX IF NOT EXISTS "ParkingPermitRequest_useDate_idx"
  ON "ParkingPermitRequest"("useDate");
CREATE INDEX IF NOT EXISTS "ParkingPermitRequest_createdAt_idx"
  ON "ParkingPermitRequest"("createdAt");
CREATE INDEX IF NOT EXISTS "ParkingPermitRequest_applicantEmail_idx"
  ON "ParkingPermitRequest"("applicantEmail");
