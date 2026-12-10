-- 부서용 명함 시안(디자인) 선택
ALTER TABLE "BusinessCardRequest" ADD COLUMN IF NOT EXISTS "designType" TEXT;
