import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import {
  PARKING_HISTORY_PATH,
  PARKING_MONITORING_PATH,
  normalizeParkingCategory,
  normalizeParkingStatus,
} from '@/lib/parking-permit';
import { getKSTDateString } from '@/utils/dateUtils';

export const dynamic = 'force-dynamic';

const AUTH_PATHS = [PARKING_MONITORING_PATH, PARKING_HISTORY_PATH];
const AUTH_ERRORS = new Set([
  'UNAUTHORIZED',
  'UNAUTHORIZED_EXPIRED',
  'USER_NOT_FOUND',
  'FORBIDDEN',
  'FORBIDDEN_EDIT',
  'FORBIDDEN_ADMIN',
  'MENU_NOT_CONFIGURED',
]);

function toErrorResponse(error: unknown, fallback: string) {
  const msg = error instanceof Error ? error.message : String(error);
  if (AUTH_ERRORS.has(msg)) return authErrorToResponse(error);
  console.error('[parking monitoring]', error);
  return NextResponse.json({ error: fallback, details: msg }, { status: 500 });
}

async function authorizeParkingMaster(requireEditor = false) {
  const opts = requireEditor ? { requireEditor: true } : undefined;
  let lastError: unknown;
  for (const path of AUTH_PATHS) {
    try {
      return await authorizeApi(path, opts);
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      if (!AUTH_ERRORS.has(msg)) throw error;
    }
  }
  throw lastError;
}

function mapRow(row: any) {
  return {
    id: row.id,
    postNumber: row.postNumber,
    unitId: row.unitId,
    unitName: row.unitName,
    deptHead: row.deptHead,
    applicantName: row.applicantName,
    applicantEmail: row.applicantEmail,
    vehicleNumber: row.vehicleNumber,
    vehicleType: row.vehicleType,
    driverName: row.driverName,
    category: row.category || '',
    quantity: Number(row.quantity ?? 1) || 1,
    payee: row.payee || '',
    purpose: row.purpose,
    useDate: row.useDate,
    useEndDate: row.useEndDate,
    checkoutDate: row.checkoutDate || null,
    checkoutByName: row.checkoutByName || '',
    note: row.note,
    status: row.status,
    permitCode: row.permitCode,
    issuedAt: row.issuedAt,
    issuedByName: row.issuedByName,
    rejectedAt: row.rejectedAt,
    rejectedByName: row.rejectedByName,
    rejectReason: row.rejectReason,
    managerConfirmedBy: row.managerConfirmedBy || '',
    managerConfirmedAt: row.managerConfirmedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** GET — 전사 신청 현황 (취소 제외, 상태 필터 선택) */
export async function GET(req: Request) {
  try {
    await authorizeParkingMaster(false);
    const url = new URL(req.url);
    const statusParam = String(url.searchParams.get('status') || '')
      .trim()
      .toUpperCase();
    const status =
      statusParam === 'ALL' || !statusParam
        ? null
        : normalizeParkingStatus(statusParam);
    const unitId = String(url.searchParams.get('unitId') || '').trim();

    const rows = await prisma.parkingPermitRequest.findMany({
      where: {
        ...(status ? { status } : { status: { not: 'CANCELLED' } }),
        ...(unitId ? { unitId } : {}),
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 500,
    });

    const pendingCount = await prisma.parkingPermitRequest.count({
      where: { status: 'PENDING' },
    });
    const todayYmd = getKSTDateString() || '';
    const todayStart = todayYmd ? new Date(`${todayYmd}T00:00:00+09:00`) : new Date(0);
    const issuedToday = await prisma.parkingPermitRequest.count({
      where: { status: 'ISSUED', issuedAt: { gte: todayStart } },
    });

    return NextResponse.json({
      items: rows.map(mapRow),
      summary: { pendingCount, issuedToday },
    });
  } catch (error) {
    return toErrorResponse(error, '주차권 모니터링 조회 실패');
  }
}

/** PATCH — 발급 / 반려 */
export async function PATCH(req: Request) {
  try {
    const auth = await authorizeParkingMaster(true);
    const body = await req.json().catch(() => ({}));
    const id = String(body.id || '').trim();
    if (!id) return NextResponse.json({ error: 'ID가 없습니다.' }, { status: 400 });

    const existing = await prisma.parkingPermitRequest.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: '신청을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (existing.status !== 'PENDING') {
      return NextResponse.json({ error: '발급 대기 건만 처리할 수 있습니다.' }, { status: 400 });
    }

    const action = String(body.action || '').trim().toLowerCase();
    const actorName = String(auth.user.name || '').trim();
    const actorEmail = String(auth.user.email || '').trim();

    if (action === 'confirm-checkout' || action === 'confirm_checkout') {
      // 반출 확인 = 지급/발급 완료 → 이력으로 이동
      const now = new Date();
      const checkoutDate = getKSTDateString(now) || '';
      if (!checkoutDate) {
        return NextResponse.json({ error: '반출일자를 확인할 수 없습니다.' }, { status: 500 });
      }

      const checkoutByName = String(
        body.checkoutByName ??
          body.checkout_by_name ??
          existing.checkoutByName ??
          existing.applicantName ??
          ''
      )
        .trim()
        .slice(0, 80);
      if (!checkoutByName) {
        return NextResponse.json({ error: '반출자를 선택해 주세요.' }, { status: 400 });
      }

      const category = normalizeParkingCategory(
        body.category ?? existing.category ?? ''
      ).slice(0, 40);
      if (!category) {
        return NextResponse.json({ error: '구분을 선택해 주세요.' }, { status: 400 });
      }

      const quantity = Math.max(
        1,
        Math.min(9999, Math.round(Number(body.quantity ?? existing.quantity) || 1))
      );

      const unitId = String(body.unitId ?? body.unit_id ?? existing.unitId ?? '').trim();
      if (!unitId) {
        return NextResponse.json({ error: '반출부서를 선택해 주세요.' }, { status: 400 });
      }
      const unit = await prisma.orgUnit.findFirst({
        where: { id: unitId, is_deleted: false },
        select: {
          id: true,
          unit_name: true,
          parent: { select: { unit_name: true } },
        },
      });
      if (!unit) {
        return NextResponse.json({ error: '반출부서를 찾을 수 없습니다.' }, { status: 400 });
      }
      const unitName =
        String(body.unitName ?? body.unit_name ?? unit.unit_name ?? '').trim() ||
        String(unit.unit_name || '').trim();
      const deptHead = String(
        body.deptHead ?? body.dept_head ?? unit.parent?.unit_name ?? existing.deptHead ?? ''
      ).trim();

      const updated = await prisma.parkingPermitRequest.update({
        where: { id },
        data: {
          status: 'ISSUED',
          permitCode: existing.permitCode || existing.postNumber,
          issuedAt: existing.issuedAt || now,
          issuedByName: existing.issuedByName || actorName,
          issuedByEmail: existing.issuedByEmail || actorEmail,
          managerConfirmedBy: existing.managerConfirmedBy || actorName,
          managerConfirmedAt: existing.managerConfirmedAt || now,
          checkoutDate,
          checkoutByName,
          category,
          quantity,
          unitId: unit.id,
          unitName,
          deptHead,
        },
      });
      return NextResponse.json(mapRow(updated));
    }

    if (action === 'issue') {
      const permitCode = String(body.permitCode || body.permit_code || '')
        .trim()
        .slice(0, 40);
      const now = new Date();
      const checkoutDate = getKSTDateString(now) || '';
      const updated = await prisma.parkingPermitRequest.update({
        where: { id },
        data: {
          status: 'ISSUED',
          permitCode: permitCode || existing.postNumber,
          issuedAt: now,
          issuedByName: actorName,
          issuedByEmail: actorEmail,
          checkoutDate: existing.checkoutDate || checkoutDate,
          checkoutByName:
            existing.checkoutByName || existing.applicantName || actorName,
          managerConfirmedBy: existing.managerConfirmedBy || actorName,
          managerConfirmedAt: existing.managerConfirmedAt || now,
        },
      });
      return NextResponse.json(mapRow(updated));
    }

    if (action === 'reject') {
      const rejectReason = String(body.rejectReason || body.reject_reason || '')
        .trim()
        .slice(0, 300);
      const updated = await prisma.parkingPermitRequest.update({
        where: { id },
        data: {
          status: 'REJECTED',
          rejectedAt: new Date(),
          rejectedByName: actorName,
          rejectReason,
        },
      });
      return NextResponse.json(mapRow(updated));
    }

    return NextResponse.json(
      { error: 'action은 confirm-checkout, issue 또는 reject 입니다.' },
      { status: 400 }
    );
  } catch (error) {
    return toErrorResponse(error, '주차권 처리 실패');
  }
}
