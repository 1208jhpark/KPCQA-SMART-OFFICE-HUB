-- /admin/settings 알람 메일 자동발송 선택값
ALTER TABLE "SystemConfig"
  ADD COLUMN IF NOT EXISTS "alarm_mail_enabled" JSONB NOT NULL DEFAULT '{}'::jsonb;
