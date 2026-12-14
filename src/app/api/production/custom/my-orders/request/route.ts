import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  authorizeAnyMenuPaths,
  authErrorToResponse,
} from '@/lib/server-auth-guard';
import { nextProductionPostNumber } from '@/lib/production-post-number';
import { normalizeOrgUnitCode } from '@/lib/org-unit-code';
import { checkMenuPermission } from '@/lib/permission-utils';
import {
  isProductionCategoryAllowed,
  resolveAccessibleProductionCategories,
} from '@/lib/production-line';
import { PRODUCTION_NO_UNIT_MESSAGE } from '@/lib/production-dept-scope';

export const dynamic = 'force-dynamic';

/** my-orders/request · 라인별 apply 동일 신청 API (분류는 Access 라인으로 서버 검증) */
const MY_ORDERS_REQUEST_PATH = '/production/custom/my-orders/request';
const APPLY_PATHS = [
  MY_ORDERS_REQUEST_PATH,
  '/production/custom/dept-master/apply',
  '/production/custom/sign/apply',
  '/production/custom/bind/apply',
  '/production/custom/print/apply',
];

const VALID_CATEGORIES = new Set(['SIGN', 'JEBON', 'PRINT', 'OFFICE_SUPPLIES']);

/** [POST] 제작물 신청 — 메뉴 Access (신청은 Edit 불필요) + 라인별 category 가드 */
export async function POST(req: Request) {
  try {
    const auth = await authorizeAnyMenuPaths(APPLY_PATHS);
    const user = auth.user;

    if (!String(user.unit_id || user.unit?.id || '').trim()) {
      return NextResponse.json({ message: PRODUCTION_NO_UNIT_MESSAGE }, { status: 400 });
    }

    const unitRow = user.unit_id
      ? await prisma.orgUnit.findUnique({
          where: { id: user.unit_id },
          select: {
            id: true,
            unit_code: true,
            unit_name: true,
            parent: { select: { id: true, unit_name: true } },
          },
        })
      : null;

    const body = await req.json();
    const { category, projectName, quantity, options, estimatedPrice } = body;
    const title = String(projectName || '').trim();
    const categoryNorm = String(category || '').trim().toUpperCase();

    if (!categoryNorm || !title || !quantity) {
      return NextResponse.json(
        { message: '필수 입력값이 누락되었습니다. (품목 분류, 관리용 제목, 수량)' },
        { status: 400 }
      );
    }
    if (!VALID_CATEGORIES.has(categoryNorm)) {
      return NextResponse.json(
        { message: '유효하지 않은 제작물 분류입니다.' },
        { status: 400 }
      );
    }

    /** 라인 apply Access → 해당 category만. LV_1·Master·admin은 전체 */
    let allowedCategories = resolveAccessibleProductionCategories(auth, 'apply');
    /**
     * 레거시 my-orders/request만 Access인 경우(라인 apply 없음) —
     * my-orders 삭제 전까지 전 분류 허용. 라인 Access가 하나라도 있으면 라인만.
     */
    if (Array.isArray(allowedCategories) && allowedCategories.length === 0) {
      const menus = Array.isArray(auth.allMenus) ? auth.allMenus : [];
      const units = Array.isArray(auth.unitsList) ? auth.unitsList : [];
      const normalize = (p: string) => String(p || '').replace(/\/$/, '').toLowerCase();
      const myOrdersMenu = menus.find(
        (m) => normalize(String(m.path || '')) === normalize(MY_ORDERS_REQUEST_PATH)
      );
      const userForPerm = {
        id: user.id,
        email: user.email,
        roles: user.roles,
        dept_id: user.unit_id,
        unit: user.unit,
      };
      if (
        myOrdersMenu &&
        checkMenuPermission(userForPerm, myOrdersMenu, menus, units).hasAccess
      ) {
        allowedCategories = null;
      }
    }
    if (!isProductionCategoryAllowed(allowedCategories, categoryNorm)) {
      return NextResponse.json(
        { message: '해당 제작 라인 신청 권한이 없는 분류입니다.' },
        { status: 403 }
      );
    }

    const unitCode = normalizeOrgUnitCode(unitRow?.unit_code || user.unit?.unit_code);
    if (!unitCode) {
      return NextResponse.json(
        {
          message:
            '소속 조직에 제작물 관리번호용 조직코드(unit_code)가 등록되지 않았습니다. 관리자(/admin/units)에게 문의하세요.',
        },
        { status: 400 }
      );
    }

    let newRequest = null;
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const newPostNumber = await nextProductionPostNumber(categoryNorm, unitCode);
      try {
        newRequest = await prisma.productionRequest.create({
          data: {
            postNumber: newPostNumber,
            category: categoryNorm,
            userEmail: user.email,
            userName: user.name,
            unitId: unitRow?.id || user.unit_id || null,
            deptHead: unitRow?.parent?.unit_name || user.unit?.parent?.unit_name || '본부 미지정',
            deptName: unitRow?.unit_name || user.unit?.unit_name || '조직 미지정',
            title: title,
            quantity: Number(quantity) || 1,
            estimatedPrice: Number(estimatedPrice) || 0,
            status: 'PENDING',
            statusChangedAt: new Date(),
            options: options || {},
          },
        });
        break;
      } catch (err: any) {
        lastError = err;
        if (err?.code !== 'P2002') throw err;
      }
    }

    if (!newRequest) {
      console.error('Production Request Error:', lastError);
      return NextResponse.json(
        { message: '관리번호 발급 중 충돌이 발생했습니다. 잠시 후 다시 시도해 주세요.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { message: '성공적으로 신청되었습니다.', data: newRequest },
      { status: 201 }
    );
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('Production Request Error:', error);
    return NextResponse.json({ message: '서버 내부 오류가 발생했습니다.' }, { status: 500 });
  }
}
