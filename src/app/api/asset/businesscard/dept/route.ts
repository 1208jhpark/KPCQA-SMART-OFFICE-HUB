import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import { getKSTDateString } from '@/utils/dateUtils';
import { nextBusinessCardPostNumber } from '@/lib/businesscard-post-number';
import {
  attachDeptRequestToOrderBatch,
  healOrphanDeptOrderBatches,
} from '@/lib/businesscard-order-batch';
import { stripBusinessCardEnPlus } from '@/lib/businesscard-phone';
import {
  assertRowInBusinessCardDeptScope,
  businessCardDeptListWhere,
  resolveBusinessCardDeptScope,
  resolveScopedBusinessCardUnitId,
  rowInBusinessCardDeptScope,
} from '@/lib/businesscard-dept-scope';

export const dynamic = 'force-dynamic';

/** 부서용(외부 심사원 등) 명함 — 개인 my-page와 분리 */
const MENU_PATH = '/asset/businesscard/dept';
const APPLICANT_TYPE = '부서';

const WRITABLE_FIELDS = [
  'userName',
  'userNameEn',
  'deptName',
  'deptNameEn',
  'deptHead',
  'deptHeadEn',
  'title',
  'titleEn',
  'additionalKo',
  'additionalEn',
  'mobile',
  'mobileEn',
  'phone',
  'phoneEn',
  'fax',
  'faxEn',
  'addressId',
  'zipCode',
  'addressKo',
  'addressEn',
  'email',
  'emailEn',
  'emailExtra',
  'emailExtraEn',
  'quantity',
] as const;

function pickWritable(body: Record<string, unknown>) {
  const data: Record<string, string | number | null> = {};
  for (const key of WRITABLE_FIELDS) {
    if (body[key] === undefined) continue;
    if (key === 'quantity') {
      const q = Number(body[key]);
      data.quantity = Number.isFinite(q) && q > 0 ? Math.min(99, Math.round(q)) : 1;
      continue;
    }
    const v = body[key];
    if (v == null) {
      data[key] = null;
      continue;
    }
    const s = String(v);
    data[key] =
      key === 'mobileEn' || key === 'phoneEn' || key === 'faxEn'
        ? stripBusinessCardEnPlus(s)
        : s;
  }
  return data;
}

function pickDesignType(body: Record<string, unknown>) {
  const raw = String(body.designType ?? '').trim();
  return raw ? raw.slice(0, 80) : null;
}

async function setDesignType(id: string, designType: string | null) {
  await prisma.$executeRawUnsafe(
    `UPDATE "BusinessCardRequest" SET "designType" = $1 WHERE id = $2`,
    designType,
    id
  );
}

async function setShippingFields(
  id: string,
  ship: {
    receiverName: string | null;
    receiverPhone: string | null;
    shippingZipCode: string | null;
    shippingAddressRoad: string | null;
    shippingAddressDetail: string | null;
  }
) {
  await prisma.$executeRawUnsafe(
    `UPDATE "BusinessCardRequest"
     SET "receiverName" = $1,
         "receiverPhone" = $2,
         "shippingZipCode" = $3,
         "shippingAddressRoad" = $4,
         "shippingAddressDetail" = $5
     WHERE id = $6`,
    ship.receiverName,
    ship.receiverPhone,
    ship.shippingZipCode,
    ship.shippingAddressRoad,
    ship.shippingAddressDetail,
    id
  );
}

function pickShipping(body: Record<string, unknown>) {
  const receiverName = String(body.receiverName ?? '').trim().slice(0, 100) || null;
  const receiverPhone = String(body.receiverPhone ?? '').trim().slice(0, 40) || null;
  const zip = String(body.shippingZipCode ?? '').trim().slice(0, 20) || null;
  const road = String(body.shippingAddressRoad ?? '').trim().slice(0, 300) || null;
  const detail = String(body.shippingAddressDetail ?? '').trim().slice(0, 200) || null;
  return {
    receiverName,
    receiverPhone,
    shippingZipCode: zip,
    shippingAddressRoad: road,
    shippingAddressDetail: detail,
  };
}

async function loadDesignTypes(ids: string[]) {
  const map = new Map<string, string | null>();
  if (ids.length === 0) return map;
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await prisma.$queryRawUnsafe<Array<{ id: string; designType: string | null }>>(
    `SELECT id, "designType" FROM "BusinessCardRequest" WHERE id IN (${placeholders})`,
    ...ids
  );
  for (const r of rows) map.set(r.id, r.designType);
  return map;
}

async function loadShippingFields(ids: string[]) {
  const map = new Map<
    string,
    {
      receiverName: string | null;
      receiverPhone: string | null;
      shippingZipCode: string | null;
      shippingAddressRoad: string | null;
      shippingAddressDetail: string | null;
    }
  >();
  if (ids.length === 0) return map;
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      receiverName: string | null;
      receiverPhone: string | null;
      shippingZipCode: string | null;
      shippingAddressRoad: string | null;
      shippingAddressDetail: string | null;
    }>
  >(
    `SELECT id, "receiverName", "receiverPhone",
            "shippingZipCode", "shippingAddressRoad", "shippingAddressDetail"
     FROM "BusinessCardRequest" WHERE id IN (${placeholders})`,
    ...ids
  );
  for (const r of rows) {
    map.set(r.id, {
      receiverName: r.receiverName,
      receiverPhone: r.receiverPhone,
      shippingZipCode: r.shippingZipCode,
      shippingAddressRoad: r.shippingAddressRoad,
      shippingAddressDetail: r.shippingAddressDetail,
    });
  }
  return map;
}

async function resolveUnitId(body: Record<string, unknown>): Promise<string | null> {
  const fromBody = String(body.unitId || '').trim();
  if (fromBody) {
    const found = await prisma.orgUnit.findFirst({
      where: { id: fromBody, is_deleted: false },
      select: { id: true },
    });
    if (found) return found.id;
  }
  const deptName = String(body.deptName || '').trim();
  if (!deptName) return null;
  const byName = await prisma.orgUnit.findFirst({
    where: { unit_name: deptName, is_deleted: false },
    select: { id: true },
  });
  return byName?.id || null;
}

function sessionEmail(user: { email?: string | null }) {
  return String(user?.email || '').trim().toLowerCase();
}

/** 시안·발주확정(processDate) 전까지만 수정·취소 가능 */
function canMutateDeptRequest(row: {
  adminStatus?: string | null;
  processDate?: string | null;
}) {
  if (String(row.processDate || '').trim()) return false;
  const s = String(row.adminStatus || '').trim();
  if (s === '수령완료' || s === '지급완료') return false;
  return true;
}

function isDeptRequest(row: { applicantType?: string | null }) {
  return String(row.applicantType || '').trim() === APPLICANT_TYPE;
}

async function attachOrderDispatchFlags<T extends { orderGroupId?: string | null }>(rows: T[]) {
  const batchIds = Array.from(
    new Set(rows.map((r) => String(r.orderGroupId || '').trim()).filter(Boolean))
  );
  const dispatchedByBatch = new Map<string, boolean>();
  if (batchIds.length === 0) return dispatchedByBatch;

  try {
    const batches = await prisma.businessCardOrderBatch.findMany({
      where: { id: { in: batchIds } },
      select: { id: true, dispatchedDate: true },
    });
    for (const b of batches) {
      dispatchedByBatch.set(b.id, Boolean(String(b.dispatchedDate || '').trim()));
    }
  } catch {
    try {
      const placeholders = batchIds.map((_, i) => `$${i + 1}`).join(', ');
      const raw = await prisma.$queryRawUnsafe<
        Array<{ id: string; dispatchedDate: string | null }>
      >(
        `SELECT id, "dispatchedDate" FROM "BusinessCardOrderBatch" WHERE id IN (${placeholders})`,
        ...batchIds
      );
      for (const b of raw) {
        dispatchedByBatch.set(b.id, Boolean(String(b.dispatchedDate || '').trim()));
      }
    } catch {
      /* ignore */
    }
  }
  return dispatchedByBatch;
}

const REQUEST_SELECT = {
  id: true,
  postNumber: true,
  userEmail: true,
  createdAt: true,
  isArchived: true,
  userName: true,
  applyDate: true,
  processDate: true,
  addressId: true,
  deptHead: true,
  deptName: true,
  unitId: true,
  title: true,
  additionalKo: true,
  quantity: true,
  mobile: true,
  phone: true,
  email: true,
  emailExtra: true,
  zipCode: true,
  addressKo: true,
  fax: true,
  userNameEn: true,
  deptHeadEn: true,
  deptNameEn: true,
  titleEn: true,
  additionalEn: true,
  addressEn: true,
  mobileEn: true,
  phoneEn: true,
  faxEn: true,
  emailEn: true,
  emailExtraEn: true,
  userStatus: true,
  adminStatus: true,
  adminFeedback: true,
  orderGroupId: true,
  updatedAt: true,
  processedBy: true,
  processedAt: true,
  isModifiedByAdmin: true,
  adminMemo: true,
  adminModifierName: true,
  adminModifiedAt: true,
  applicantType: true,
  applicantName: true,
  applicantEmail: true,
  proofFileName: true,
  proofMimeType: true,
  proofFileSize: true,
  proofUploadedAt: true,
  proofUploadedBy: true,
  proofMailReviewedAt: true,
  proofMailReviewedBy: true,
  proofConfirmedAt: true,
  proofConfirmedBy: true,
} as const;

/** 부서용 명함 신청 목록 (applicantType=부서) · ?batchId= 시 묶음 전 건(발주서 엑셀용, 편집권한 필요) */
export async function GET(req: Request) {
  try {
    const batchId = String(new URL(req.url).searchParams.get('batchId') || '').trim();
    // 발주서 다운용 묶음 조회는 canEdit(편집)만 — 목록 조회는 열람 권한으로 충분
    const auth = batchId
      ? await authorizeApi(MENU_PATH, { requireEditor: true })
      : await authorizeApi(MENU_PATH);
    const scope = resolveBusinessCardDeptScope(auth);

    // 예전 부서 신청(묶음 없음) → master/order 백필
    try {
      await healOrphanDeptOrderBatches();
    } catch (e) {
      console.error('[businesscard/dept GET heal]', e);
    }

    if (batchId) {
      const items = await prisma.businessCardRequest.findMany({
        where: { orderGroupId: batchId, applicantType: APPLICANT_TYPE },
        orderBy: [{ applyDate: 'asc' }, { postNumber: 'asc' }],
        select: REQUEST_SELECT as any,
      });
      if (items.length === 0) {
        return NextResponse.json({ message: '발주 묶음을 찾을 수 없습니다.' }, { status: 404 });
      }
      const scopedItems = items.filter((r) => rowInBusinessCardDeptScope(r as any, scope));
      if (scopedItems.length === 0) {
        return NextResponse.json(
          { message: '다른 부서 발주 묶음은 조회할 수 없습니다.' },
          { status: 403 }
        );
      }
      const shippingById = await loadShippingFields(scopedItems.map((r) => r.id));
      return NextResponse.json(
        {
          id: batchId,
          items: scopedItems.map((r) => {
            const ship = shippingById.get(r.id);
            return {
              ...r,
              receiverName: ship?.receiverName || null,
              receiverPhone: ship?.receiverPhone || null,
              shippingZipCode: ship?.shippingZipCode || null,
              shippingAddressRoad: ship?.shippingAddressRoad || null,
              shippingAddressDetail: ship?.shippingAddressDetail || null,
            };
          }),
        },
        { headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    if (!scope.isTotal && !scope.myUnitId && scope.allowedUnitIds.length === 0) {
      return NextResponse.json([], {
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      });
    }

    const rows = await prisma.businessCardRequest.findMany({
      where: businessCardDeptListWhere(scope, APPLICANT_TYPE) as any,
      orderBy: { createdAt: 'desc' },
      select: REQUEST_SELECT as any,
    });
    const dispatchedByBatch = await attachOrderDispatchFlags(rows as any[]);
    const ids = rows.map((r) => r.id);
    const [designById, shippingById] = await Promise.all([
      loadDesignTypes(ids),
      loadShippingFields(ids),
    ]);

    return NextResponse.json(
      rows.map((r) => {
        const proofFileName = (r as any).proofFileName as string | null;
        const proofMailReviewedAt = (r as any).proofMailReviewedAt as Date | string | null;
        const batchId = String((r as any).orderGroupId || '').trim();
        const ship = shippingById.get(r.id);
        return {
          ...r,
          applicantType: r.applicantType || APPLICANT_TYPE,
          applicantName: r.applicantName || null,
          designType: designById.get(r.id) || null,
          receiverName: ship?.receiverName || null,
          receiverPhone: ship?.receiverPhone || null,
          shippingZipCode: ship?.shippingZipCode || null,
          shippingAddressRoad: ship?.shippingAddressRoad || null,
          shippingAddressDetail: ship?.shippingAddressDetail || null,
          hasProof: Boolean(proofFileName),
          hasMailReview: Boolean(proofMailReviewedAt),
          proofConfirmed: Boolean((r as any).proofConfirmedAt),
          orderDispatched: batchId ? Boolean(dispatchedByBatch.get(batchId)) : false,
        };
      }),
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/dept GET]', error);
    return NextResponse.json({ message: '데이터 로드 실패' }, { status: 500 });
  }
}

/** 부서용 신규 신청 / 수정 — 명함 대상 정보는 수동 입력(계정 연동 없음) */
export async function POST(req: Request) {
  try {
    const auth = await authorizeApi(MENU_PATH, { requireEditor: true });
    const scope = resolveBusinessCardDeptScope(auth);
    const emailRaw = String(auth.user.email || '').trim();
    if (!emailRaw) {
      return NextResponse.json({ message: '인증 정보가 누락되었습니다.' }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const id = body?.id ? String(body.id) : '';
    const writable = pickWritable(body as Record<string, unknown>);
    const designType = pickDesignType(body as Record<string, unknown>);
    const shipping = pickShipping(body as Record<string, unknown>);
    const requestedUnitId = await resolveUnitId(body as Record<string, unknown>);
    const unitId = resolveScopedBusinessCardUnitId(
      scope,
      requestedUnitId,
      String(writable.deptName || '')
    );

    if (id) {
      const existing = await prisma.businessCardRequest.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
      }
      if (!isDeptRequest(existing)) {
        return NextResponse.json({ message: '부서용 신청만 수정할 수 있습니다.' }, { status: 403 });
      }
      assertRowInBusinessCardDeptScope(existing as any, scope);
      if (!canMutateDeptRequest(existing as any)) {
        return NextResponse.json(
          { message: '시안·발주 확정 완료 후에는 수정할 수 없습니다.' },
          { status: 400 }
        );
      }

      const keepOrderStatus = Boolean(String((existing as any).orderGroupId || '').trim());
      const updatedRequest = await prisma.businessCardRequest.update({
        where: { id },
        data: {
          ...writable,
          unitId,
          adminStatus: keepOrderStatus
            ? existing.adminStatus === '반려'
              ? '발주완료'
              : existing.adminStatus
            : '대기중',
        } as any,
      });
      if (body.designType !== undefined) {
        await setDesignType(id, designType);
      }
      await setShippingFields(id, shipping);
      return NextResponse.json({ ...updatedRequest, designType, ...shipping });
    }

    const todayStr = getKSTDateString();
    const cardName = String(writable.userName || '').trim() || null;
    const postNumberStr = await nextBusinessCardPostNumber(emailRaw, 'dept');

    // 먼저 신청 생성 후 master/order 묶음 연결 (발주생성일 = 신청일자)
    const newRequest = await prisma.businessCardRequest.create({
      data: {
        ...writable,
        unitId,
        postNumber: postNumberStr,
        applyDate: todayStr,
        userEmail: emailRaw,
        userStatus: '신청완료',
        adminStatus: '발주완료',
        applicantType: APPLICANT_TYPE,
        applicantName: String(auth.user.name || '').trim() || cardName,
        applicantEmail: emailRaw,
      } as any,
    });
    let batchId: string | null = null;
    try {
      batchId = await attachDeptRequestToOrderBatch({
        requestId: newRequest.id,
        applyDate: todayStr,
        deptHead: String(writable.deptHead || ''),
        deptName: String(writable.deptName || ''),
      });
    } catch (e) {
      console.error('[businesscard/dept POST batch]', e);
    }
    await setDesignType(newRequest.id, designType);
    await setShippingFields(newRequest.id, shipping);

    return NextResponse.json({
      ...newRequest,
      designType,
      ...shipping,
      orderGroupId: batchId,
      adminStatus: batchId ? '발주완료' : newRequest.adminStatus,
    });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/dept POST]', error);
    return NextResponse.json({ message: '트랜잭션 실패', error: error.message }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const auth = await authorizeApi(MENU_PATH, { requireEditor: true });
    const scope = resolveBusinessCardDeptScope(auth);
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ message: '필수 식별자 누락' }, { status: 400 });
    }

    const existing = await prisma.businessCardRequest.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (!isDeptRequest(existing)) {
      return NextResponse.json({ message: '부서용 신청만 취소할 수 있습니다.' }, { status: 403 });
    }
    assertRowInBusinessCardDeptScope(existing as any, scope);
    if (!canMutateDeptRequest(existing as any)) {
      return NextResponse.json(
        { message: '시안·발주 확정 완료 후에는 취소할 수 없습니다.' },
        { status: 400 }
      );
    }

    const batchId = String((existing as any).orderGroupId || '').trim();
    await prisma.$transaction(async (tx) => {
      await tx.businessCardRequest.delete({ where: { id } });
      if (batchId) {
        const left = await tx.businessCardRequest.count({ where: { orderGroupId: batchId } });
        if (left === 0) {
          await tx.businessCardOrderBatch.delete({ where: { id: batchId } }).catch(() => null);
        }
      }
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/dept DELETE]', error);
    return NextResponse.json({ message: '삭제 쿼리 실행 실패' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const auth = await authorizeApi(MENU_PATH, { requireEditor: true });
    const scope = resolveBusinessCardDeptScope(auth);
    const body = await req.json().catch(() => ({}));
    const id = body?.id ? String(body.id) : '';

    if (!id) {
      return NextResponse.json({ message: '수정할 데이터의 식별자가 없습니다.' }, { status: 400 });
    }

    const existing = await prisma.businessCardRequest.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (!isDeptRequest(existing)) {
      return NextResponse.json({ message: '부서용 신청만 수정할 수 있습니다.' }, { status: 403 });
    }
    assertRowInBusinessCardDeptScope(existing as any, scope);
    if (!canMutateDeptRequest(existing as any)) {
      return NextResponse.json(
        { message: '시안·발주 확정 완료 후에는 수정할 수 없습니다.' },
        { status: 400 }
      );
    }

    const writable = pickWritable(body as Record<string, unknown>);
    const designType = pickDesignType(body as Record<string, unknown>);
    const shipping = pickShipping(body as Record<string, unknown>);
    const requestedUnitId = await resolveUnitId(body as Record<string, unknown>);
    const unitId = resolveScopedBusinessCardUnitId(
      scope,
      requestedUnitId,
      String(writable.deptName || existing.deptName || '')
    );
    const keepOrderStatus = Boolean(String((existing as any).orderGroupId || '').trim());
    const updatedRequest = await prisma.businessCardRequest.update({
      where: { id },
      data: {
        ...writable,
        unitId,
        adminStatus: keepOrderStatus
          ? existing.adminStatus === '반려'
            ? '발주완료'
            : existing.adminStatus
          : '대기중',
      } as any,
    });
    if (body.designType !== undefined) {
      await setDesignType(id, designType);
    }
    await setShippingFields(id, shipping);

    return NextResponse.json({ ...updatedRequest, designType, ...shipping });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/dept PUT]', error);
    return NextResponse.json({ message: '데이터베이스 업데이트 실패', error: error.message }, { status: 500 });
  }
}

/**
 * PATCH
 * - action: 'confirm-dispatch'
 *   → 처리일자(processDate) 기록. 발주 묶음이 있으면 dispatchedDate도 함께 반영
 */
export async function PATCH(req: Request) {
  try {
    const auth = await authorizeApi(MENU_PATH, { requireEditor: true });
    const scope = resolveBusinessCardDeptScope(auth);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || '').trim();

    if (action !== 'confirm-dispatch') {
      return NextResponse.json({ message: '지원하지 않는 요청입니다.' }, { status: 400 });
    }

    const requestId = String(body.requestId || body.id || '').trim();
    const batchId = String(body.batchId || body.orderGroupId || '').trim();
    const processDate =
      typeof body.processDate === 'string' && body.processDate.trim()
        ? body.processDate.trim()
        : typeof body.dispatchedDate === 'string' && body.dispatchedDate.trim()
          ? body.dispatchedDate.trim()
          : '';

    if (!requestId && !batchId) {
      return NextResponse.json({ message: '신청 ID가 없습니다.' }, { status: 400 });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(processDate)) {
      return NextResponse.json({ message: '발주완료일을 선택해주세요.' }, { status: 400 });
    }

    let target = requestId
      ? await prisma.businessCardRequest.findUnique({ where: { id: requestId } })
      : null;
    if (!target && batchId) {
      target = await prisma.businessCardRequest.findFirst({
        where: { orderGroupId: batchId, applicantType: APPLICANT_TYPE },
      });
    }
    if (!target) {
      return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (!isDeptRequest(target)) {
      return NextResponse.json({ message: '부서용 신청만 처리할 수 있습니다.' }, { status: 403 });
    }
    assertRowInBusinessCardDeptScope(target as any, scope);

    const resolvedBatchId = String(target.orderGroupId || batchId || '').trim();

    if (resolvedBatchId) {
      // 스코프 안 부서 건만 처리일자 반영 (타부서 건 동시 갱신 방지)
      const batchRows = await prisma.businessCardRequest.findMany({
        where: { orderGroupId: resolvedBatchId, applicantType: APPLICANT_TYPE },
        select: { id: true, unitId: true, deptName: true, deptHead: true },
      });
      const scopedIds = batchRows
        .filter((r) => rowInBusinessCardDeptScope(r as any, scope))
        .map((r) => r.id);
      if (scopedIds.length === 0) throw new Error('FORBIDDEN');
      await prisma.businessCardRequest.updateMany({
        where: { id: { in: scopedIds } },
        data: { processDate },
      });
      // 묶음 전체가 스코프 안일 때만 묶음 dispatchedDate 기록
      if (scope.isTotal || batchRows.every((r) => rowInBusinessCardDeptScope(r as any, scope))) {
        try {
          await prisma.$executeRaw`
            UPDATE "BusinessCardOrderBatch"
            SET "dispatchedDate" = ${processDate}, "updatedAt" = CURRENT_TIMESTAMP
            WHERE id = ${resolvedBatchId}
          `;
        } catch {
          /* 묶음 없으면 처리일자만 반영 */
        }
      }
    } else {
      await prisma.businessCardRequest.update({
        where: { id: target.id },
        data: { processDate },
      });
    }

    return NextResponse.json({
      success: true,
      message: '처리일자가 기록되었습니다.',
      requestId: target.id,
      batchId: resolvedBatchId || null,
      processDate,
      dispatchedDate: resolvedBatchId ? processDate : null,
    });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/dept PATCH]', error);
    return NextResponse.json(
      { message: '처리일자 기록에 실패했습니다.', error: error.message },
      { status: 500 }
    );
  }
}
