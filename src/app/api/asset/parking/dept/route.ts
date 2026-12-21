import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import {
  PARKING_DEPT_PATH,
  PARKING_HISTORY_PATH,
  PARKING_MONITORING_PATH,
  buildParkingPostNumber,
  isParkingAllDayCategory,
  normalizeParkingCategory,
  normalizeVehicleNumber,
  normalizeYmd,
} from '@/lib/parking-permit';

async function findUnitMember(unitId: string, userId: string) {
  if (!unitId || !userId) return null;
  return prisma.user.findFirst({
    where: {
      id: userId,
      status: 'Active',
      unit_id: unitId,
    },
    select: { id: true, name: true, email: true },
  });
}

export const dynamic = 'force-dynamic';

const AUTH_PATHS = [PARKING_DEPT_PATH, PARKING_MONITORING_PATH, PARKING_HISTORY_PATH];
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
  console.error('[parking dept]', error);
  return NextResponse.json({ error: fallback, details: msg }, { status: 500 });
}

async function authorizeParkingDept(requireEditor = false) {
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

function resolveUnit(user: {
  unit_id?: string | null;
  unit?: { id?: string; unit_name?: string | null; parent?: { unit_name?: string | null } | null } | null;
  dept_name?: string | null;
}) {
  const unitId = String(user.unit_id || user.unit?.id || '').trim();
  const unitName = String(user.unit?.unit_name || user.dept_name || '').trim();
  const deptHead = String(user.unit?.parent?.unit_name || '').trim();
  return { unitId, unitName, deptHead };
}

function mapRow(row: any) {
  return {
    id: row.id,
    postNumber: row.postNumber,
    unitId: row.unitId,
    unitName: row.unitName,
    deptHead: row.deptHead,
    applicantUserId: row.applicantUserId,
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
    issuedByEmail: row.issuedByEmail,
    rejectedAt: row.rejectedAt,
    rejectedByName: row.rejectedByName,
    rejectReason: row.rejectReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** GET — 본인 소속 부서 신청 목록 */
export async function GET(req: Request) {
  try {
    const auth = await authorizeParkingDept(false);
    const { unitId, unitName } = resolveUnit(auth.user as any);
    if (!unitId) {
      return NextResponse.json({ error: '소속 정보가 없습니다.' }, { status: 400 });
    }

    // 부서 화면은 발급 대기·반려만 — 발급완료·취소는 마스터에서 관리
    const rows = await prisma.parkingPermitRequest.findMany({
      where: {
        unitId,
        status: { in: ['PENDING', 'REJECTED'] },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 500,
    });

    return NextResponse.json({
      unitId,
      unitName,
      items: rows.map(mapRow),
    });
  } catch (error) {
    return toErrorResponse(error, '주차권 신청 목록 조회 실패');
  }
}

/** POST — 부서 주차권 신청 */
export async function POST(req: Request) {
  try {
    const auth = await authorizeParkingDept(true);
    const { unitId, unitName, deptHead } = resolveUnit(auth.user as any);
    if (!unitId) {
      return NextResponse.json({ error: '소속 정보가 없습니다.' }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const useDate = normalizeYmd(
      body.useDate ?? body.use_date ?? body.plannedCheckoutDate
    );
    if (!useDate) {
      return NextResponse.json({ error: '반출예정일을 선택해 주세요.' }, { status: 400 });
    }
    const category = normalizeParkingCategory(body.category).slice(0, 40);
    if (!category) {
      return NextResponse.json({ error: '구분을 입력해 주세요.' }, { status: 400 });
    }
    const quantity = Math.max(1, Math.min(9999, Math.round(Number(body.quantity) || 1)));
    const payee = String(body.payee || '')
      .trim()
      .slice(0, 80);
    if (!payee) {
      return NextResponse.json({ error: '지급처를 입력해 주세요.' }, { status: 400 });
    }
    const purpose = String(body.purpose || '')
      .trim()
      .slice(0, 200);
    if (!purpose) {
      return NextResponse.json({ error: '용도를 입력해 주세요.' }, { status: 400 });
    }
    const vehicleNumber =
      normalizeVehicleNumber(body.vehicleNumber ?? body.vehicle_number) || '-';

    const todayPrefix = buildParkingPostNumber(0).slice(0, 11); // PK-YYMMDD-
    const countToday = await prisma.parkingPermitRequest.count({
      where: { postNumber: { startsWith: todayPrefix } },
    });
    const postNumber = buildParkingPostNumber(countToday + 1);
    const loginName = String(auth.user.name || '').trim();
    const loginUserId = String(auth.user.id || '').trim() || null;
    const loginEmail = String(auth.user.email || '').trim();

    let applicantUserId = loginUserId;
    let applicantName = loginName;
    let applicantEmail = loginEmail;
    let checkoutByName = loginName;

    if (isParkingAllDayCategory(category)) {
      const drafterId = String(body.applicantUserId || body.drafterUserId || '').trim();
      const recipientId = String(body.recipientUserId || body.checkoutByUserId || '').trim();
      if (!drafterId) {
        return NextResponse.json({ error: '기안자를 선택해 주세요.' }, { status: 400 });
      }
      if (!recipientId) {
        return NextResponse.json({ error: '수령자를 선택해 주세요.' }, { status: 400 });
      }
      const drafter = await findUnitMember(unitId, drafterId);
      const recipient = await findUnitMember(unitId, recipientId);
      if (!drafter || !String(drafter.name || '').trim()) {
        return NextResponse.json({ error: '선택한 기안자를 확인할 수 없습니다.' }, { status: 400 });
      }
      if (!recipient || !String(recipient.name || '').trim()) {
        return NextResponse.json({ error: '선택한 수령자를 확인할 수 없습니다.' }, { status: 400 });
      }
      applicantUserId = drafter.id;
      applicantName = String(drafter.name || '').trim();
      applicantEmail = String(drafter.email || loginEmail).trim();
      checkoutByName = String(recipient.name || '').trim();
    }

    const created = await prisma.parkingPermitRequest.create({
      data: {
        id: randomUUID().replace(/-/g, '').slice(0, 25),
        postNumber,
        unitId,
        unitName,
        deptHead,
        applicantUserId,
        applicantName,
        applicantEmail,
        vehicleNumber,
        vehicleType: '',
        driverName: applicantName,
        category,
        quantity,
        payee,
        purpose,
        useDate,
        useEndDate: useDate,
        checkoutByName,
        note: '',
        status: 'PENDING',
      },
    });

    return NextResponse.json(mapRow(created));
  } catch (error) {
    return toErrorResponse(error, '주차권 신청 실패');
  }
}

/** PATCH — 대기 건 수정 / 반려 건 수정 후 재신청 / 본인·부서 취소 */
export async function PATCH(req: Request) {
  try {
    const auth = await authorizeParkingDept(true);
    const { unitId } = resolveUnit(auth.user as any);
    if (!unitId) {
      return NextResponse.json({ error: '소속 정보가 없습니다.' }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const id = String(body.id || '').trim();
    if (!id) return NextResponse.json({ error: 'ID가 없습니다.' }, { status: 400 });

    const existing = await prisma.parkingPermitRequest.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: '신청을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (existing.unitId !== unitId) {
      return NextResponse.json({ error: '다른 부서 신청은 수정할 수 없습니다.' }, { status: 403 });
    }
    const isRejected = existing.status === 'REJECTED';
    if (existing.status !== 'PENDING' && !isRejected) {
      return NextResponse.json(
        { error: '발급 대기·반려 상태만 변경할 수 있습니다.' },
        { status: 400 }
      );
    }

    const action = String(body.action || '').trim().toLowerCase();
    const isResubmit = action === 'resubmit';
    if (isRejected && action !== 'cancel' && !isResubmit) {
      return NextResponse.json(
        { error: '반려 건은 수정 후 재신청 또는 신청취소만 가능합니다.' },
        { status: 400 }
      );
    }
    if (isResubmit && !isRejected) {
      return NextResponse.json({ error: '반려 건만 재신청할 수 있습니다.' }, { status: 400 });
    }
    if (action === 'cancel') {
      const updated = await prisma.parkingPermitRequest.update({
        where: { id },
        data: { status: 'CANCELLED' },
      });
      return NextResponse.json(mapRow(updated));
    }

    const data: Record<string, unknown> = {};
    if (body.vehicleNumber != null || body.vehicle_number != null) {
      const vehicleNumber = normalizeVehicleNumber(body.vehicleNumber ?? body.vehicle_number);
      if (!vehicleNumber) {
        return NextResponse.json({ error: '차량번호를 입력해 주세요.' }, { status: 400 });
      }
      data.vehicleNumber = vehicleNumber;
    }
    if (body.vehicleType != null || body.vehicle_type != null) {
      data.vehicleType = String(body.vehicleType ?? body.vehicle_type ?? '')
        .trim()
        .slice(0, 40);
    }
    if (body.driverName != null || body.driver_name != null) {
      data.driverName = String(body.driverName ?? body.driver_name ?? '')
        .trim()
        .slice(0, 80);
    }
    if (body.category != null) {
      const category = normalizeParkingCategory(body.category).slice(0, 40);
      if (!category) {
        return NextResponse.json({ error: '구분을 입력해 주세요.' }, { status: 400 });
      }
      data.category = category;
    }
    if (body.quantity != null) {
      data.quantity = Math.max(1, Math.min(9999, Math.round(Number(body.quantity) || 1)));
    }
    if (body.payee != null) {
      const payee = String(body.payee || '')
        .trim()
        .slice(0, 80);
      if (!payee) {
        return NextResponse.json({ error: '지급처를 입력해 주세요.' }, { status: 400 });
      }
      data.payee = payee;
    }
    if (body.purpose != null) {
      const purpose = String(body.purpose || '')
        .trim()
        .slice(0, 200);
      if (!purpose) {
        return NextResponse.json({ error: '용도를 입력해 주세요.' }, { status: 400 });
      }
      data.purpose = purpose;
    }
    if (body.checkoutByName != null) {
      const name = String(body.checkoutByName || '').trim();
      if (!name) {
        return NextResponse.json({ error: '반출예정자를 선택해 주세요.' }, { status: 400 });
      }
      const currentName = String(existing.checkoutByName || existing.applicantName || '').trim();
      if (name !== currentName) {
        const member = await prisma.user.findFirst({
          where: { name, status: 'Active', unit_id: unitId },
          select: { id: true },
        });
        if (!member) {
          return NextResponse.json(
            { error: '반출예정자는 부서 소속원 중에서 선택해 주세요.' },
            { status: 400 }
          );
        }
      }
      data.checkoutByName = name.slice(0, 80);
    }
    if (body.note != null) {
      data.note = String(body.note || '')
        .trim()
        .slice(0, 500);
    }
    if (body.useDate != null || body.use_date != null) {
      const useDate = normalizeYmd(body.useDate ?? body.use_date);
      if (!useDate) {
        return NextResponse.json({ error: '반출예정일이 올바르지 않습니다.' }, { status: 400 });
      }
      data.useDate = useDate;
      data.useEndDate = useDate;
    }
    if (body.useEndDate != null || body.use_end_date != null) {
      const useEndDate = normalizeYmd(body.useEndDate ?? body.use_end_date);
      data.useEndDate = useEndDate;
    }

    if (isResubmit) {
      data.status = 'PENDING';
    } else if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: '수정할 항목이 없습니다.' }, { status: 400 });
    }

    const updated = await prisma.parkingPermitRequest.update({
      where: { id },
      data,
    });
    return NextResponse.json(mapRow(updated));
  } catch (error) {
    return toErrorResponse(error, '주차권 신청 수정 실패');
  }
}
