-- 제작 외주업체: 라인(코너)별 분리 관리
ALTER TABLE "ProductionVendorMaster"
  ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT '';

-- 기존 우선연결 품목이 있으면 소속 라인으로 이관
UPDATE "ProductionVendorMaster"
SET "category" = "priorityCategory"
WHERE COALESCE(TRIM("category"), '') = ''
  AND COALESCE(TRIM("priorityCategory"), '') <> '';

-- 시드·잔여분 휴리스틱 (우선연결 비어 있던 건)
UPDATE "ProductionVendorMaster"
SET "category" = 'PRINT'
WHERE COALESCE(TRIM("category"), '') = ''
  AND (
    id IN ('seed_vend_hanseng_case', 'seed_vend_hanseng_bag')
    OR label IN ('한생미디어(상장케이스)', '한생미디어(쇼핑백, 달력)', '한생미디어(쇼핑백)')
  );

UPDATE "ProductionVendorMaster"
SET "category" = 'JEBON'
WHERE COALESCE(TRIM("category"), '') = ''
  AND (id = 'seed_vend_hanseng_jebon' OR label = '한생미디어(제본)');

UPDATE "ProductionVendorMaster"
SET "category" = 'SIGN'
WHERE COALESCE(TRIM("category"), '') = ''
  AND (id = 'seed_vend_artrolic' OR label = '아트로릭');

UPDATE "ProductionVendorMaster"
SET "category" = 'OFFICE_SUPPLIES'
WHERE COALESCE(TRIM("category"), '') = ''
  AND (id = 'seed_vend_dreamdepot' OR label = '드림디포');

CREATE INDEX IF NOT EXISTS "ProductionVendorMaster_category_isActive_idx"
  ON "ProductionVendorMaster"("category", "isActive");
