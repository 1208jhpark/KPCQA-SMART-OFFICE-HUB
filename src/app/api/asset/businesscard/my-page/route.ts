import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import { getKSTDateString } from '@/utils/dateUtils';
import { nextBusinessCardPostNumber } from '@/lib/businesscard-post-number';
import { stripBusinessCardEnPlus } from '@/lib/businesscard-phone';

export const dynamic = 'force-dynamic';

const MENU_PATH = '/asset/businesscard/my-page';
/** /asset/businesscard/dept 창구 신청 — my-page와 분리 */
const DEPT_APPLICANT_TYPE = '부서';

function isDeptRequest(row: { applicantType?: string | null }) {
  return String(row.applicantType || '').trim() === DEPT_APPLICANT_TYPE;
}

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

/** 선택 센터 OrgUnit.id — body.unitId 우선, 없으면 deptName으로 해석 */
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

function canSelfCancel(status: string | null | undefined) {
  const s = String(status || '').trim();
  return s === '대기중' || s === '반려';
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

/** 본인 명함 신청 이력 — Access */
export async function GET() {
  try {
    const auth = await authorizeApi(MENU_PATH);
    const emailRaw = String(auth.user.email || '').trim();
    if (!emailRaw) {
      return NextResponse.json({ message: '인증 정보가 누락되었습니다.' }, { status: 400 });
    }

    const myRequests = await prisma.businessCardRequest.findMany({
      where: {
        userEmail: { equals: emailRaw, mode: 'insensitive' },
        applicantType: { not: DEPT_APPLICANT_TYPE },
      },
      orderBy: { createdAt: 'desc' },
      select: {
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
      } as any,
    });

    const batchIds = Array.from(
      new Set(
        myRequests
          .map((r) => String((r as any).orderGroupId || '').trim())
          .filter(Boolean)
      )
    );
    const dispatchedByBatch = new Map<string, boolean>();
    if (batchIds.length > 0) {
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
          const rows = await prisma.$queryRawUnsafe<
            Array<{ id: string; dispatchedDate: string | null }>
          >(
            `SELECT id, "dispatchedDate" FROM "BusinessCardOrderBatch" WHERE id IN (${placeholders})`,
            ...batchIds
          );
          for (const b of rows) {
            dispatchedByBatch.set(
              b.id,
              Boolean(String(b.dispatchedDate || '').trim())
            );
          }
        } catch {
          /* ignore */
        }
      }
    }

    const shippingById = await loadShippingFields(myRequests.map((r) => r.id));

    return NextResponse.json(
      myRequests.map((r) => {
        const proofFileName = (r as any).proofFileName as string | null;
        const proofMailReviewedAt = (r as any).proofMailReviewedAt as
          | Date
          | string
          | null;
        const batchId = String((r as any).orderGroupId || '').trim();
        const ship = shippingById.get(r.id);
        return {
          ...r,
          applicantType: r.applicantType || '본인',
          applicantName: r.applicantName || null,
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
    console.error('[businesscard/my-page GET]', error);
    return NextResponse.json({ message: '데이터 로드 실패' }, { status: 500 });
  }
}

/** 신규 신청 / id 있으면 본인 레코드 수정 — Edit */
export async function POST(req: Request) {
  try {
    const auth = await authorizeApi(MENU_PATH, { requireEditor: true });
    const emailRaw = String(auth.user.email || '').trim();
    const emailKey = sessionEmail(auth.user);
    if (!emailRaw || !emailKey) {
      return NextResponse.json({ message: '인증 정보가 누락되었습니다.' }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const id = body?.id ? String(body.id) : '';
    const writable = pickWritable(body as Record<string, unknown>);
    const shipping = pickShipping(body as Record<string, unknown>);
    const unitId = await resolveUnitId(body as Record<string, unknown>);

    if (id) {
      const existing = await prisma.businessCardRequest.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
      }
      if (sessionEmail({ email: existing.userEmail }) !== emailKey || isDeptRequest(existing)) {
        return NextResponse.json({ message: '본인 신청만 수정할 수 있습니다.' }, { status: 403 });
      }
      if (!canSelfCancel(existing.adminStatus)) {
        return NextResponse.json({ message: '대기중·반려 상태에서만 수정할 수 있습니다.' }, { status: 400 });
      }

      const updatedRequest = await prisma.businessCardRequest.update({
        where: { id },
        data: {
          ...writable,
          unitId,
          adminStatus: '대기중',
        } as any,
      });
      await setShippingFields(id, shipping);
      return NextResponse.json({ ...updatedRequest, ...shipping });
    }

    const todayStr = getKSTDateString();
    const displayName = String(writable.userName || auth.user.name || '').trim() || null;
    const postNumberStr = await nextBusinessCardPostNumber(emailRaw);

    const newRequest = await prisma.businessCardRequest.create({
      data: {
        ...writable,
        unitId,
        postNumber: postNumberStr,
        applyDate: todayStr,
        userEmail: emailRaw,
        userStatus: '신청완료',
        adminStatus: '대기중',
        applicantType: '본인',
        applicantName: displayName,
        applicantEmail: emailRaw,
      } as any,
    });
    await setShippingFields(newRequest.id, shipping);

    return NextResponse.json({ ...newRequest, ...shipping });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/my-page POST]', error);
    return NextResponse.json({ message: '트랜잭션 실패', error: error.message }, { status: 500 });
  }
}

/** 대기중·반려 본인 신청 취소 */
export async function DELETE(req: Request) {
  try {
    const auth = await authorizeApi(MENU_PATH, { requireEditor: true });
    const emailKey = sessionEmail(auth.user);
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ message: '필수 식별자 누락' }, { status: 400 });
    }

    const existing = await prisma.businessCardRequest.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (sessionEmail({ email: existing.userEmail }) !== emailKey || isDeptRequest(existing)) {
      return NextResponse.json({ message: '본인 신청만 취소할 수 있습니다.' }, { status: 403 });
    }
    if (!canSelfCancel(existing.adminStatus)) {
      return NextResponse.json({ message: '대기중·반려 상태에서만 취소할 수 있습니다.' }, { status: 400 });
    }

    await prisma.businessCardRequest.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/my-page DELETE]', error);
    return NextResponse.json({ message: '삭제 쿼리 실행 실패' }, { status: 500 });
  }
}

/** 본인 신청 수정 — Edit */
export async function PUT(req: Request) {
  try {
    const auth = await authorizeApi(MENU_PATH, { requireEditor: true });
    const emailKey = sessionEmail(auth.user);
    const body = await req.json().catch(() => ({}));
    const id = body?.id ? String(body.id) : '';

    if (!id) {
      return NextResponse.json({ message: '수정할 데이터의 식별자가 없습니다.' }, { status: 400 });
    }

    const existing = await prisma.businessCardRequest.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (sessionEmail({ email: existing.userEmail }) !== emailKey || isDeptRequest(existing)) {
      return NextResponse.json({ message: '본인 신청만 수정할 수 있습니다.' }, { status: 403 });
    }
    if (!canSelfCancel(existing.adminStatus)) {
      return NextResponse.json({ message: '대기중·반려 상태에서만 수정할 수 있습니다.' }, { status: 400 });
    }

    const writable = pickWritable(body as Record<string, unknown>);
    const shipping = pickShipping(body as Record<string, unknown>);
    const unitId = await resolveUnitId(body as Record<string, unknown>);
    const updatedRequest = await prisma.businessCardRequest.update({
      where: { id },
      data: {
        ...writable,
        unitId,
        adminStatus: '대기중',
      } as any,
    });
    await setShippingFields(id, shipping);

    return NextResponse.json({ ...updatedRequest, ...shipping });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/my-page PUT]', error);
    return NextResponse.json({ message: '데이터베이스 업데이트 실패', error: error.message }, { status: 500 });
  }
}
