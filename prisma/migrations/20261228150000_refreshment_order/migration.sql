-- 다과신청 — 센터별 월간 진행 현황
CREATE TABLE IF NOT EXISTS "RefreshmentOrder" (
  "id" TEXT NOT NULL,
  "year" INTEGER NOT NULL,
  "month" INTEGER NOT NULL,
  "unitId" TEXT NOT NULL,
  "unitName" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'STARTED',
  "startedById" TEXT NOT NULL DEFAULT '',
  "startedByName" TEXT NOT NULL DEFAULT '',
  "startedAt" TIMESTAMP(3) NOT NULL,
  "cartById" TEXT NOT NULL DEFAULT '',
  "cartByName" TEXT NOT NULL DEFAULT '',
  "cartAt" TIMESTAMP(3),
  "orderedById" TEXT NOT NULL DEFAULT '',
  "orderedByName" TEXT NOT NULL DEFAULT '',
  "orderedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "RefreshmentOrder_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RefreshmentOrder_year_month_unitId_key"
  ON "RefreshmentOrder"("year", "month", "unitId");
CREATE INDEX IF NOT EXISTS "RefreshmentOrder_status_idx"
  ON "RefreshmentOrder"("status");
CREATE INDEX IF NOT EXISTS "RefreshmentOrder_unitId_idx"
  ON "RefreshmentOrder"("unitId");
