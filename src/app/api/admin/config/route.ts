import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeAdminApi, authErrorToResponse, requireSessionUser } from '@/lib/server-auth-guard';
import {
  normalizeAlarmMailEnabled,
  normalizeAlarmMailTemplates,
} from '@/lib/alarm-mail-catalog';

const DEFAULT_TAGLINE = 'Workplace Innovative System for Efficiency';

async function readTagline(): Promise<string> {
  try {
    const rows = await prisma.$queryRaw<Array<{ tagline: string | null }>>`
      SELECT "tagline" FROM "SystemConfig" WHERE id = 'global'
    `;
    const v = String(rows[0]?.tagline ?? '').trim();
    return v || DEFAULT_TAGLINE;
  } catch {
    return DEFAULT_TAGLINE;
  }
}

async function writeTagline(value: string) {
  await prisma.$executeRawUnsafe(
    `UPDATE "SystemConfig" SET "tagline" = $1, "updatedAt" = NOW() WHERE id = 'global'`,
    value
  );
}

async function readAlarmMailEnabled(): Promise<Record<string, boolean>> {
  try {
    const rows = await prisma.$queryRaw<Array<{ alarm_mail_enabled: unknown }>>`
      SELECT "alarm_mail_enabled" FROM "SystemConfig" WHERE id = 'global'
    `;
    return normalizeAlarmMailEnabled(rows[0]?.alarm_mail_enabled);
  } catch {
    return normalizeAlarmMailEnabled({});
  }
}

async function writeAlarmMailEnabled(value: Record<string, boolean>) {
  await prisma.$executeRawUnsafe(
    `UPDATE "SystemConfig" SET "alarm_mail_enabled" = $1::jsonb, "updatedAt" = NOW() WHERE id = 'global'`,
    JSON.stringify(value)
  );
}

async function readAlarmMailTemplates() {
  try {
    const rows = await prisma.$queryRaw<Array<{ alarm_mail_templates: unknown }>>`
      SELECT "alarm_mail_templates" FROM "SystemConfig" WHERE id = 'global'
    `;
    return normalizeAlarmMailTemplates(rows[0]?.alarm_mail_templates);
  } catch {
    return normalizeAlarmMailTemplates({});
  }
}

async function writeAlarmMailTemplates(value: ReturnType<typeof normalizeAlarmMailTemplates>) {
  await prisma.$executeRawUnsafe(
    `UPDATE "SystemConfig" SET "alarm_mail_templates" = $1::jsonb, "updatedAt" = NOW() WHERE id = 'global'`,
    JSON.stringify(value)
  );
}

/**
 * [GET] 시스템 글로벌 설정 불러오기
 * - 홈·서비스 화면에서도 사용 → 로그인만 필수 (LV_1 잠금 금지)
 * - 비로그인 공개 차단
 */
export async function GET() {
  try {
    await requireSessionUser();

    let config = await prisma.systemConfig.findUnique({
      where: { id: 'global' },
    });

    // 만약 최초 실행이라 설정 데이터가 없다면 기본 레코드를 생성합니다.
    if (!config) {
      config = await prisma.systemConfig.create({
        data: {
          id: 'global',
          main_headline: 'KPCQA WISE',
          sub_headline: 'KPCQA 통합업무지원시스템',
          home_grid_cols: 4,
          layout_type: 'horizontal',
          audit_baseline: '',
        },
      });
      await writeTagline(DEFAULT_TAGLINE);
    }

    const tagline =
      typeof (config as any).tagline === 'string' && String((config as any).tagline).trim()
        ? String((config as any).tagline).trim()
        : await readTagline();

    const alarm_mail_enabled = await readAlarmMailEnabled();
    const alarm_mail_templates = await readAlarmMailTemplates();

    return NextResponse.json(
      { ...config, tagline, alarm_mail_enabled, alarm_mail_templates },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('Config GET Error:', error);
    return NextResponse.json({ message: '설정 로드 실패' }, { status: 500 });
  }
}

/** global_mgmt_dept: OrgUnit.id 로 정규화 (레거시 명칭 → id) */
async function normalizeGlobalMgmtDept(raw: unknown): Promise<string> {
  const ref = String(raw ?? '').trim();
  if (!ref) return '';

  const byId = await prisma.orgUnit.findFirst({
    where: { id: ref, is_deleted: false },
    select: { id: true },
  });
  if (byId) return byId.id;

  const byName = await prisma.orgUnit.findFirst({
    where: { unit_name: ref, is_deleted: false },
    select: { id: true },
  });
  if (byName) return byName.id;

  // 삭제·미존재 참조는 빈 값으로 두지 않고 거절
  throw Object.assign(new Error(`총괄 관리 부서를 찾을 수 없습니다: ${ref}`), {
    code: 'INVALID_GLOBAL_MGMT_DEPT',
  });
}

/**
 * [PATCH] 시스템 글로벌 설정 수정하기 — LV_1만
 */
export async function PATCH(req: Request) {
  try {
    await authorizeAdminApi();
    const body = await req.json();

    const allowedFields = [
      'main_headline',
      'sub_headline',
      'tagline',
      'home_grid_cols',
      'layout_type',
      'audit_baseline',
      'client_category_group',
      'supply_category_group',
      'unit_category_group',
      'it_category_group',
      'it_rental_group',
      'it_master_group',
      'global_mgmt_dept',
      'linked_sites',
      // 레거시(미사용): 직책/직급은 /admin/users SystemConfig 옵션으로 이전
      'job_duty_group',
      'job_grade_group',
      'bc_sheets_per_pack',
      'outsourcing_vendor_group',
      'outsourcing_item_group',
      'outsourcing_detail1_group',
      'outsourcing_detail2_group',
      'alarm_mail_enabled',
      'alarm_mail_templates',
    ];

    const updateData: any = {};
    for (const key of allowedFields) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      if (key === 'linked_sites' && typeof body[key] === 'string') {
        try {
          updateData[key] = JSON.parse(body[key]);
        } catch {
          updateData[key] = body[key];
        }
      } else if (key === 'global_mgmt_dept') {
        updateData[key] = await normalizeGlobalMgmtDept(body[key]);
      } else {
        updateData[key] = body[key];
      }
    }

    // tagline: Prisma client 미재생성 환경 대비 raw 저장
    const nextTagline =
      updateData.tagline !== undefined ? String(updateData.tagline ?? '') : null;
    delete updateData.tagline;

    const nextAlarmMail =
      updateData.alarm_mail_enabled !== undefined
        ? normalizeAlarmMailEnabled(updateData.alarm_mail_enabled)
        : null;
    delete updateData.alarm_mail_enabled;

    const nextAlarmMailTemplates =
      updateData.alarm_mail_templates !== undefined
        ? normalizeAlarmMailTemplates(updateData.alarm_mail_templates)
        : null;
    delete updateData.alarm_mail_templates;

    if (Object.keys(updateData).length > 0) {
      await prisma.systemConfig.update({
        where: { id: 'global' },
        data: updateData,
      });
    }
    if (nextTagline !== null) {
      await writeTagline(nextTagline);
    }
    if (nextAlarmMail !== null) {
      await writeAlarmMailEnabled(nextAlarmMail);
    }
    if (nextAlarmMailTemplates !== null) {
      await writeAlarmMailTemplates(nextAlarmMailTemplates);
    }

    const updated = await prisma.systemConfig.findUnique({ where: { id: 'global' } });
    const tagline = nextTagline !== null ? nextTagline : await readTagline();
    const alarm_mail_enabled = nextAlarmMail !== null ? nextAlarmMail : await readAlarmMailEnabled();
    const alarm_mail_templates =
      nextAlarmMailTemplates !== null ? nextAlarmMailTemplates : await readAlarmMailTemplates();

    return NextResponse.json({ ...updated, tagline, alarm_mail_enabled, alarm_mail_templates });
  } catch (error: any) {
    if (error?.code === 'INVALID_GLOBAL_MGMT_DEPT') {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    if (error instanceof Error) {
      const res = authErrorToResponse(error);
      if (res.status !== 500) return res;
    }
    console.error('🔥 [시스템 설정 PATCH DB 에러 상세]:', error.message || error);
    return NextResponse.json({ message: '저장 실패', error: error.message }, { status: 500 });
  }
}
