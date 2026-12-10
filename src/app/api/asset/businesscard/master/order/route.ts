import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getKSTDateString } from '@/utils/dateUtils';
import { authorizeApi, authorizeAnyMenuPaths, authErrorToResponse } from '@/lib/server-auth-guard';
import { healOrphanDeptOrderBatches } from '@/lib/businesscard-order-batch';

export const dynamic = 'force-dynamic';

const MENU_PATH = '/asset/businesscard/master/order';
const READ_PATHS = [
  '/asset/businesscard/master/order',
  '/asset/businesscard/master/archive',
  '/asset/businesscard/master/requests',
];

/** 발주 완료된 묶음(Batch) 대장 목록 */
export async function GET(req: Request) {
  try {
    await authorizeAnyMenuPaths(READ_PATHS);
    const { searchParams } = new URL(req.url);
    const isArchivedParam = searchParams.get('isArchived');

    // 부서용 신청(묶음 미연결) 백필 — order 목록에 즉시 노출
    if (isArchivedParam !== 'true') {
      try {
        await healOrphanDeptOrderBatches();
      } catch (e) {
        console.error('[businesscard/master/order GET heal]', e);
      }
    }

    const whereCondition =
      isArchivedParam === 'true' ? { isArchived: true } : { isArchived: false };

    const batches = await prisma.businessCardOrderBatch.findMany({
      where: whereCondition,
      include: {
        items: {
          orderBy: [{ applyDate: 'asc' }, { postNumber: 'asc' }],
        },
      },
      orderBy: { id: 'desc' },
    });

    // prisma generate 미반영 시에도 DB 컬럼 읽기
    const dispatchRows = await prisma.$queryRaw<
      Array<{ id: string; dispatchedDate: string | null }>
    >`SELECT id, "dispatchedDate" FROM "BusinessCardOrderBatch" WHERE "isArchived" = ${
      isArchivedParam === 'true'
    }`;
    const dispatchMap = new Map(
      dispatchRows.map((r) => [r.id, r.dispatchedDate ?? null] as const)
    );

    // prisma generate 미반영 시에도 시안·확정 컬럼 읽기
    const itemIds = batches.flatMap((b) => (b.items || []).map((i) => i.id));
    const proofMap = new Map<
      string,
      {
        proofFileName: string | null;
        proofMailReviewedAt: Date | null;
        proofMailReviewedBy: string | null;
        proofConfirmedAt: Date | null;
        proofConfirmedBy: string | null;
      }
    >();
    if (itemIds.length > 0) {
      const placeholders = itemIds.map((_, i) => `$${i + 1}`).join(', ');
      try {
        const proofRows = await prisma.$queryRawUnsafe<
          Array<{
            id: string;
            proofFileName: string | null;
            proofMailReviewedAt: Date | null;
            proofMailReviewedBy: string | null;
            proofConfirmedAt: Date | null;
            proofConfirmedBy: string | null;
          }>
        >(
          `SELECT id, "proofFileName", "proofMailReviewedAt", "proofMailReviewedBy",
                  "proofConfirmedAt", "proofConfirmedBy"
           FROM "BusinessCardRequest"
           WHERE id IN (${placeholders})`,
          ...itemIds
        );
        for (const r of proofRows) {
          proofMap.set(r.id, {
            proofFileName: r.proofFileName,
            proofMailReviewedAt: r.proofMailReviewedAt,
            proofMailReviewedBy: r.proofMailReviewedBy,
            proofConfirmedAt: r.proofConfirmedAt,
            proofConfirmedBy: r.proofConfirmedBy,
          });
        }
      } catch {
        const proofRows = await prisma.$queryRawUnsafe<
          Array<{
            id: string;
            proofFileName: string | null;
            proofConfirmedAt: Date | null;
            proofConfirmedBy: string | null;
          }>
        >(
          `SELECT id, "proofFileName", "proofConfirmedAt", "proofConfirmedBy"
           FROM "BusinessCardRequest"
           WHERE id IN (${placeholders})`,
          ...itemIds
        );
        for (const r of proofRows) {
          proofMap.set(r.id, {
            proofFileName: r.proofFileName,
            proofMailReviewedAt: null,
            proofMailReviewedBy: null,
            proofConfirmedAt: r.proofConfirmedAt,
            proofConfirmedBy: r.proofConfirmedBy,
          });
        }
      }
    }

    const merged = batches.map((b) => ({
      ...b,
      dispatchedDate: dispatchMap.get(b.id) ?? (b as { dispatchedDate?: string | null }).dispatchedDate ?? null,
      inspectStatus: b.inspectStatus || 'idle',
      items: (b.items || [])
        .map((item) => {
          const proof = proofMap.get(item.id);
          return {
            ...item,
            applicantType: item.applicantType || '본인',
            applicantName: item.applicantName || null,
            proofFileName:
              proof?.proofFileName ??
              (item as { proofFileName?: string | null }).proofFileName ??
              null,
            proofMailReviewedAt:
              proof?.proofMailReviewedAt ??
              (item as { proofMailReviewedAt?: Date | null }).proofMailReviewedAt ??
              null,
            proofMailReviewedBy:
              proof?.proofMailReviewedBy ??
              (item as { proofMailReviewedBy?: string | null }).proofMailReviewedBy ??
              null,
            proofConfirmedAt:
              proof?.proofConfirmedAt ??
              (item as { proofConfirmedAt?: Date | null }).proofConfirmedAt ??
              null,
            proofConfirmedBy:
              proof?.proofConfirmedBy ??
              (item as { proofConfirmedBy?: string | null }).proofConfirmedBy ??
              null,
          };
        })
        .sort((a, b) => {
          const da = String(a.applyDate || '');
          const db = String(b.applyDate || '');
          if (da !== db) return da.localeCompare(db);
          return String(a.postNumber || '').localeCompare(String(b.postNumber || ''));
        }),
    }));

    return NextResponse.json(merged, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('Batch GET Error:', error);
    return NextResponse.json({ message: '묶음 대장 로드 실패', error: error.message }, { status: 500 });
  }
}

/** 신규 묶음(Batch) 발주 생성 */
export async function POST(req: Request) {
  try {
    await authorizeApi(MENU_PATH, { requireEditor: true });
    const body = await req.json();

    const batchId = body.batchId || body.id;
    const targetRequestIds = body.targetRequestIds || body.itemIds;
    const { deptHeadGroup } = body;

    if (!targetRequestIds || targetRequestIds.length === 0) {
      return NextResponse.json({ message: '발주할 명함이 선택되지 않았습니다.' }, { status: 400 });
    }

    const isExist = await prisma.businessCardOrderBatch.findUnique({
      where: { id: batchId },
    });
    if (isExist) {
      return NextResponse.json({ message: '이미 존재하는 발주 번호입니다. 잠시 후 다시 시도하세요.' }, { status: 400 });
    }

    const todayStr = getKSTDateString();
    const orderDateRaw = String(body.orderDate || '').trim();
    const orderDate =
      /^\d{4}-\d{2}-\d{2}$/.test(orderDateRaw) ? orderDateRaw : todayStr;

    const result = await prisma.$transaction(async (tx) => {
      const newBatch = await tx.businessCardOrderBatch.create({
        data: {
          id: batchId,
          orderDate,
          totalCount: targetRequestIds.length,
          deptHeadGroup: deptHeadGroup || '전사종합',
          status: '발주완료',
          isArchived: false,
        },
      });

      await tx.businessCardRequest.updateMany({
        where: { id: { in: targetRequestIds } },
        data: {
          adminStatus: '발주완료',
          orderGroupId: batchId,
        },
      });

      return newBatch;
    });

    return NextResponse.json(result);
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('Batch POST Error:', error);
    return NextResponse.json({ message: '묶음 발주 생성 실패', error: error.message }, { status: 500 });
  }
}

/** 보관함 이관 */
export async function PUT(req: Request) {
  try {
    await authorizeApi(MENU_PATH, { requireEditor: true });
    const body = await req.json();
    const { batchIds } = body;

    if (!batchIds || batchIds.length === 0) {
      return NextResponse.json({ message: '이관할 묶음 ID가 없습니다.' }, { status: 400 });
    }

    const unpaid = await prisma.businessCardOrderBatch.findMany({
      where: { id: { in: batchIds }, NOT: { status: '지급완료' } },
      select: { id: true },
    });
    if (unpaid.length > 0) {
      return NextResponse.json(
        { message: '지급완료 처리된 묶음만 보관함으로 이관할 수 있습니다.' },
        { status: 400 }
      );
    }

    const inspectRows = await prisma.businessCardOrderBatch.findMany({
      where: { id: { in: batchIds } },
      select: { id: true, inspectStatus: true },
    });
    const notMatched = inspectRows.filter((row) => row.inspectStatus !== 'match');
    if (notMatched.length > 0) {
      return NextResponse.json(
        { message: '명세서 검수가 일치한 묶음만 보관함으로 이관할 수 있습니다.' },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.businessCardOrderBatch.updateMany({
        where: { id: { in: batchIds }, status: '지급완료' },
        data: { isArchived: true },
      });

      await tx.businessCardRequest.updateMany({
        where: { orderGroupId: { in: batchIds } },
        data: { isArchived: true },
      });

      return { success: true, count: batchIds.length };
    });

    return NextResponse.json(result);
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('Batch PUT Error:', error);
    return NextResponse.json({ message: '보관함 이관 처리 실패', error: error.message }, { status: 500 });
  }
}

/**
 * PATCH
 * - action: 'confirm-dispatch' + batchId + dispatchedDate → 발주완료일 기록
 * - action: 'confirm-receive' + requestId → 건별 수령확인 (발주완료 → 수령완료)
 * - batchId (기본) → 묶음 지급완료 (전 건 수령완료 후)
 */
export async function PATCH(req: Request) {
  try {
    await authorizeApi(MENU_PATH, { requireEditor: true });
    const body = await req.json();
    const action = String(body.action || '').trim();

    /** 발주완료일 기록 (제작물 inspection confirm-dispatch 대응) */
    if (action === 'confirm-dispatch') {
      const batchId = String(body.batchId || '').trim();
      const dispatchedDate =
        typeof body.dispatchedDate === 'string' && body.dispatchedDate.trim()
          ? body.dispatchedDate.trim()
          : '';
      if (!batchId) {
        return NextResponse.json({ message: '묶음 ID가 없습니다.' }, { status: 400 });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dispatchedDate)) {
        return NextResponse.json({ message: '발주완료일을 선택해주세요.' }, { status: 400 });
      }

      const batch = await prisma.businessCardOrderBatch.findUnique({
        where: { id: batchId },
        include: { items: { select: { id: true } } },
      });
      if (!batch) {
        return NextResponse.json({ message: '묶음을 찾을 수 없습니다.' }, { status: 404 });
      }
      if (batch.isArchived) {
        return NextResponse.json({ message: '보관된 묶음은 발주완료일을 기록할 수 없습니다.' }, { status: 400 });
      }

      // prisma generate 미반영 대비 — 시안확정 여부 raw 확인
      const itemIds = (batch.items || []).map((i) => i.id);
      let unconfirmed = 0;
      if (itemIds.length === 0) {
        return NextResponse.json(
          { message: '묶음에 신청 건이 없어 발주확정할 수 없습니다.' },
          { status: 400 }
        );
      }
      const placeholders = itemIds.map((_, i) => `$${i + 1}`).join(', ');
      const proofRows = await prisma.$queryRawUnsafe<
        Array<{ id: string; proofConfirmedAt: Date | null }>
      >(
        `SELECT id, "proofConfirmedAt" FROM "BusinessCardRequest" WHERE id IN (${placeholders})`,
        ...itemIds
      );
      unconfirmed = proofRows.filter((r) => !r.proofConfirmedAt).length;
      // include 결과가 있으면 raw 없을 때 fallback
      if (proofRows.length === 0) {
        unconfirmed = (batch.items || []).filter(
          (i) => !(i as { proofConfirmedAt?: Date | null }).proofConfirmedAt
        ).length;
      }
      if (unconfirmed > 0) {
        return NextResponse.json(
          {
            message: `시안확정이 끝나지 않은 건이 ${unconfirmed}건 있습니다. 상세보기에서 시안확정 후 발주확정해 주세요.`,
          },
          { status: 400 }
        );
      }

      await prisma.$executeRaw`
        UPDATE "BusinessCardOrderBatch"
        SET "dispatchedDate" = ${dispatchedDate}, "updatedAt" = CURRENT_TIMESTAMP
        WHERE id = ${batchId}
      `;

      return NextResponse.json({
        success: true,
        message: '발주완료 처리되었습니다.',
        batch: { ...batch, dispatchedDate },
      });
    }

    /** 건별 수령확인 */
    if (action === 'confirm-receive') {
      const requestId = String(body.requestId || '').trim();
      if (!requestId) {
        return NextResponse.json({ message: '신청 ID가 없습니다.' }, { status: 400 });
      }

      const result = await prisma.$transaction(async (tx) => {
        const item = await tx.businessCardRequest.findUnique({ where: { id: requestId } });
        if (!item) {
          throw Object.assign(new Error('신청 건을 찾을 수 없습니다.'), { status: 404 });
        }
        if (item.isArchived) {
          throw Object.assign(new Error('보관된 건은 수령확인할 수 없습니다.'), { status: 400 });
        }
        if (item.adminStatus === '수령완료' || item.adminStatus === '지급완료') {
          return { success: true, already: true, batchStatus: null as string | null };
        }
        if (item.adminStatus !== '발주완료') {
          throw Object.assign(new Error('발주완료 상태의 건만 수령확인할 수 있습니다.'), {
            status: 400,
          });
        }
        if (!item.orderGroupId) {
          throw Object.assign(new Error('발주 묶음에 속하지 않은 건입니다.'), { status: 400 });
        }

        const dispatchCheck = await tx.$queryRaw<Array<{ dispatchedDate: string | null }>>`
          SELECT "dispatchedDate" FROM "BusinessCardOrderBatch" WHERE id = ${item.orderGroupId} LIMIT 1
        `;
        if (!dispatchCheck[0]?.dispatchedDate) {
          throw Object.assign(
            new Error('발주완료일을 먼저 기록한 뒤 수령확인할 수 있습니다.'),
            { status: 400 }
          );
        }

        await tx.businessCardRequest.update({
          where: { id: requestId },
          data: { adminStatus: '수령완료' },
        });

        const siblings = await tx.businessCardRequest.findMany({
          where: { orderGroupId: item.orderGroupId },
          select: { adminStatus: true },
        });
        const allReceived = siblings.every(
          (s) => s.adminStatus === '수령완료' || s.adminStatus === '지급완료'
        );

        let batchStatus: string | null = null;
        if (allReceived) {
          await tx.businessCardOrderBatch.update({
            where: { id: item.orderGroupId },
            data: { status: '수령완료' },
          });
          batchStatus = '수령완료';
        }

        return { success: true, already: false, batchStatus };
      });

      return NextResponse.json({
        ...result,
        message: result.already ? '이미 수령확인된 건입니다.' : '수령확인 처리되었습니다.',
      });
    }

    /** 묶음 지급완료 */
    const batchId = String(body.batchId || '').trim();
    if (!batchId) {
      return NextResponse.json({ message: '묶음 ID가 없습니다.' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (tx) => {
      const batch = await tx.businessCardOrderBatch.findUnique({ where: { id: batchId } });
      if (!batch) {
        throw Object.assign(new Error('묶음을 찾을 수 없습니다.'), { status: 404 });
      }
      if (batch.isArchived) {
        throw Object.assign(new Error('보관된 묶음은 지급처리할 수 없습니다.'), { status: 400 });
      }
      if (batch.status === '지급완료') {
        return { success: true, already: true };
      }

      const items = await tx.businessCardRequest.findMany({
        where: { orderGroupId: batchId },
        select: { id: true, adminStatus: true },
      });
      if (items.length === 0) {
        throw Object.assign(new Error('묶음에 신청 건이 없습니다.'), { status: 400 });
      }
      const notReceived = items.filter(
        (i) => i.adminStatus !== '수령완료' && i.adminStatus !== '지급완료'
      );
      if (notReceived.length > 0) {
        throw Object.assign(
          new Error(
            `수령검수가 끝나지 않은 건이 ${notReceived.length}건 있습니다. 상세보기에서 수령확인을 먼저 완료해 주세요.`
          ),
          { status: 400 }
        );
      }

      await tx.businessCardOrderBatch.update({
        where: { id: batchId },
        data: { status: '지급완료' },
      });

      await tx.businessCardRequest.updateMany({
        where: { orderGroupId: batchId },
        data: { adminStatus: '지급완료' },
      });

      return { success: true, already: false };
    });

    return NextResponse.json(result);
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    const status = Number(error?.status) || 500;
    if (status !== 500) {
      return NextResponse.json({ message: error.message || '처리 실패' }, { status });
    }
    console.error('Batch PATCH Error:', error);
    return NextResponse.json({ message: '지급 완료 처리 실패', error: error.message }, { status: 500 });
  }
}

/** 발주 묶음 취소 → 접수완료 대기열 복귀 / purge=1 → 보관함 영구 삭제(LV_1) */
export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const batchId = searchParams.get('batchId');
    const purge = searchParams.get('purge') === '1';

    if (!batchId) {
      return NextResponse.json({ message: '묶음 ID가 없습니다.' }, { status: 400 });
    }

    /** 보관함 영구 삭제 — LV_1만 · 보관된 묶음만 */
    if (purge) {
      const auth = await authorizeAnyMenuPaths(
        ['/asset/businesscard/master/archive', '/asset/businesscard/master/order'],
        { requireEditor: true }
      );
      if (auth.permission.myRole !== 'LV_1') {
        return NextResponse.json(
          { message: '보관함 영구 삭제는 LV_1만 가능합니다.' },
          { status: 403 }
        );
      }

      const batch = await prisma.businessCardOrderBatch.findUnique({ where: { id: batchId } });
      if (!batch) {
        return NextResponse.json({ message: '묶음을 찾을 수 없습니다.' }, { status: 404 });
      }
      if (!batch.isArchived) {
        return NextResponse.json(
          { message: '보관함으로 이관된 묶음만 영구 삭제할 수 있습니다.' },
          { status: 400 }
        );
      }

      await prisma.$transaction(async (tx) => {
        await tx.businessCardRequest.deleteMany({ where: { orderGroupId: batchId } });
        await tx.businessCardOrderBatch.delete({ where: { id: batchId } });
      });

      return NextResponse.json({ success: true });
    }

    await authorizeApi(MENU_PATH, { requireEditor: true });

    const batch = await prisma.businessCardOrderBatch.findUnique({ where: { id: batchId } });
    if (!batch) {
      return NextResponse.json({ message: '묶음을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (batch.isArchived) {
      return NextResponse.json(
        { message: '보관된 묶음은 발주대기로 되돌릴 수 없습니다.' },
        { status: 400 }
      );
    }
    if (batch.status === '지급완료' || batch.status === '수령완료') {
      return NextResponse.json(
        { message: '수령·지급 처리된 묶음은 발주대기로 되돌릴 수 없습니다.' },
        { status: 400 }
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.businessCardRequest.updateMany({
        where: { orderGroupId: batchId },
        data: {
          adminStatus: '접수완료',
          orderGroupId: null,
        },
      });
      await tx.businessCardOrderBatch.delete({ where: { id: batchId } });
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[businesscard/master/order DELETE]', error);
    return NextResponse.json({ message: '발주대기 복귀 실패' }, { status: 500 });
  }
}
