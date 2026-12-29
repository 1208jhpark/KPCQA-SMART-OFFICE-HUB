-- /admin/settings 알람 메일 제목·본문
ALTER TABLE "SystemConfig"
  ADD COLUMN IF NOT EXISTS "alarm_mail_templates" JSONB NOT NULL DEFAULT '{}'::jsonb;
