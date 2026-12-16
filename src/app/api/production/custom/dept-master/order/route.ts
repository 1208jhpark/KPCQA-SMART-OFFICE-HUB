import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { getKSTDateString } from '@/utils/dateUtils';
import {
  authorizeAnyMenuPaths,
  authErrorToResponse,
} from '@/lib/server-auth-guard';
import {
  mergeBatchShippingIntoOptions,
  shouldApplyBatchShippingToItem,
  validateBatchShippingInput,
  type BatchShippingApplyScope,
  type BatchShippingInput,
} from '@/lib/production-shipping';
import {
  assertProductionRowInDeptScope,
  buildProductionDeptScopeWhere,
  isProductionScopeEmpty,
  PRODUCTION_NO_UNIT_MESSAGE,
  resolveProductionDeptScopeFromAuth,
  withProductionDeptDisplayNames,
  type ProductionDeptScope,
} from '@/lib/production-dept-scope';
import { productionStatusChangedStamp } from '@/lib/production-status';
import {
  isProductionCategoryAllowed,
  productionCategoryWhere,
  productionDeptFamilyPaths,
  productionInspectionPathForCategory,
  resolveAccessibleProductionCategories,
  type ProductionLineLeaf,
} from '@/lib/production-line';

export const dynamic = 'force-dynamic';

const ORDER_WRITE_PATHS = productionDeptFamilyPaths('order');
const READ_PATHS = productionDeptFamilyPaths();

function asOptionsRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asInputJson(value: Record<string, unknown>): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function formatBatchId(prefix: string, sequence: number) {
  return `${prefix}-${String(sequence).padStart(3, '0')}`;
}

/** 당일 부서별 기존 묶음 번호 최대값 다음 시퀀스 */
async function getNextBatchSequenceStart(deptName: string) {
  const todayStr = getKSTDateString().replace(/-/g, '');
  const prefix = `BATCH-${deptName}-${todayStr}`;
  const rows = await prisma.productionRequest.findMany({
    where: { batchId: { startsWith: prefix } },
    select: { batchId: true },
    distinct: ['batchId'],
  });
  let maxSeq = 0;
  for (const row of rows) {
    const matched = String(row.batchId || '').match(/-(\d{3})$/);
    if (matched) maxSeq = Math.max(maxSeq, parseInt(matched[1], 10));
  }
  return { prefix, startSeq: maxSeq + 1 };
}

async function applyBatchShippingToBatch(
  batchId: string,
  batchShipping: BatchShippingInput,
  batchShippingScope: BatchShippingApplyScope
) {
  const rows = await prisma.productionRequest.findMany({
    where: { batchId },
  });
  for (const row of rows) {
    if (
      !shouldApplyBatchShippingToItem(
        { category: row.category, options: asOptionsRecord(row.options) },
        batchShippingScope
      )
    ) {
      continue;
    }
    const prevOptions = asOptionsRecord(row.options);
    const existingBackup = prevOptions._backupShipping;
    const backupShipping =
      existingBackup && typeof existingBackup === 'object'
        ? existingBackup
        : {
            receiverName: prevOptions.receiverName ?? '',
            receiverPhone: prevOptions.receiverPhone ?? '',
            shippingZipCode: prevOptions.shippingZipCode ?? '',
            shippingAddressRoad: prevOptions.shippingAddressRoad ?? '',
            shippingAddressDetail: prevOptions.shippingAddressDetail ?? '',
            shippingAddress: prevOptions.shippingAddress ?? '',
            companyAddressLabel: prevOptions.companyAddressLabel ?? '',
            selectedCompanyAddressId: prevOptions.selectedCompanyAddressId ?? '',
            deliveryMode: prevOptions.deliveryMode ?? null,
            jebonBatchShipping: prevOptions.jebonBatchShipping ?? null,
          };

    const nextOptions = {
      ...mergeBatchShippingIntoOptions(prevOptions, batchShipping),
      _backupShipping: backupShipping,
    };

    await prisma.productionRequest.update({
      where: { id: row.id },
      data: {
        options: asInputJson(nextOptions),
      },
    });
  }
}

function buildOrderScope(auth: Parameters<typeof resolveProductionDeptScopeFromAuth>[0]) {
  return resolveProductionDeptScopeFromAuth(auth, 'write');
}

function assertRowInDeptScope(
  scope: ProductionDeptScope | null,
  row: { unitId?: string | null; deptName?: string | null }
) {
  return assertProductionRowInDeptScope(scope, row);
}

/**
 * 부서 스코프 제작 신청 목록.
 * - 발주 대장: includeArchived=false (진행 중만)
 * - 부서 전체 이력: includeArchived=true (정산보관 이관 후에도 유지)
 */
export async function getDeptMasterRequestList(options?: {
  includeArchived?: boolean;
  leaf?: ProductionLineLeaf;
}) {
  const includeArchived = options?.includeArchived === true;
  const leaf: ProductionLineLeaf =
    options?.leaf || (includeArchived ? 'history' : 'order');
  try {
    const auth = await authorizeAnyMenuPaths(READ_PATHS);
    const allowedCategories = resolveAccessibleProductionCategories(auth, leaf);

    const scope = resolveProductionDeptScopeFromAuth(auth, 'view');
    if (!scope) {
      return NextResponse.json({ error: PRODUCTION_NO_UNIT_MESSAGE }, { status: 403 });
    }

    if (
      scope.viewScope === 'NONE' ||
      isProductionScopeEmpty(scope) ||
      (Array.isArray(allowedCategories) && allowedCategories.length === 0)
    ) {
      return NextResponse.json({
        requests: [],
        scopeUnits: scope.scopeUnits,
        myDeptName: scope.myUnit.unit_name,
        myUnitId: scope.myUnit.id,
        viewScope: scope.viewScope,
      });
    }

    const scopeWhere = buildProductionDeptScopeWhere(scope);
    const categoryWhere = productionCategoryWhere(allowedCategories);
    const requests = await prisma.productionRequest.findMany({
      where: {
        AND: [
          ...(includeArchived ? [] : [{ isArchived: false }]),
          ...(scopeWhere ? [scopeWhere] : []),
          ...(categoryWhere ? [categoryWhere] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({
      requests: await withProductionDeptDisplayNames(requests),
      scopeUnits: scope.scopeUnits,
      myDeptName: scope.myUnit.unit_name,
      myUnitId: scope.myUnit.id,
      viewScope: scope.viewScope,
    });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error(
      `[production/dept-master/${includeArchived ? 'history' : 'order'} GET]`,
      error
    );
    return NextResponse.json({ error: '부서 제작 신청 내역 조회 실패' }, { status: 500 });
  }
}

/** [GET] 발주 대장 — 보관 이관 전 진행 건만 */
export async function GET() {
  return getDeptMasterRequestList({ includeArchived: false });
}

/** [POST] 선택 건 묶음 발주 — ACCEPTED(발주대기) → ORDERED + batchId → inspection */
export async function POST(req: Request) {
  try {
    const auth = await authorizeAnyMenuPaths(ORDER_WRITE_PATHS, {
      requireEditor: true,
    });
    const allowedCategories = resolveAccessibleProductionCategories(auth, 'order', {
      requireEditor: true,
    });
    const body = await req.json();
    const requestIds = Array.isArray(body.requestIds)
      ? body.requestIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
      : [];
    const batchShippingRaw = body.batchShipping;

    if (requestIds.length === 0) {
      return NextResponse.json({ message: '발주할 항목을 선택해주세요.' }, { status: 400 });
    }

    const scope = buildOrderScope(auth);
    if (!scope || isProductionScopeEmpty(scope)) {
      return NextResponse.json(
        { message: PRODUCTION_NO_UNIT_MESSAGE },
        { status: 403 }
      );
    }
    if (Array.isArray(allowedCategories) && allowedCategories.length === 0) {
      return NextResponse.json(
        { message: '해당 제작 라인 발주 권한이 없습니다.' },
        { status: 403 }
      );
    }

    let batchShipping: BatchShippingInput | null = null;
    if (batchShippingRaw && typeof batchShippingRaw === 'object') {
      batchShipping = {
        receiverName: String((batchShippingRaw as BatchShippingInput).receiverName || ''),
        receiverPhone: String((batchShippingRaw as BatchShippingInput).receiverPhone || ''),
        shippingZipCode: String((batchShippingRaw as BatchShippingInput).shippingZipCode || ''),
        shippingAddressRoad: String(
          (batchShippingRaw as BatchShippingInput).shippingAddressRoad || ''
        ),
        shippingAddressDetail: String(
          (batchShippingRaw as BatchShippingInput).shippingAddressDetail || ''
        ),
        companyAddressLabel: String(
          (batchShippingRaw as BatchShippingInput).companyAddressLabel || ''
        ),
      };
      const shippingErr = validateBatchShippingInput(batchShipping);
      if (shippingErr) {
        return NextResponse.json({ message: shippingErr }, { status: 400 });
      }
    }

    const myUnit = auth.user.unit;
    const deptName = myUnit?.unit_name || '부서';

    const scopeWhere = buildProductionDeptScopeWhere(scope);
    const categoryWhere = productionCategoryWhere(allowedCategories);
    const acceptedRows = await prisma.productionRequest.findMany({
      where: {
        AND: [
          { id: { in: requestIds } },
          { status: 'ACCEPTED' },
          ...(scopeWhere ? [scopeWhere] : []),
          ...(categoryWhere ? [categoryWhere] : []),
        ],
      },
    });

    if (acceptedRows.length === 0) {
      return NextResponse.json(
        {
          message:
            '발주대기(접수완료) 상태이면서 담당 부서·제작 라인 범위 안인 건만 묶음 발주할 수 있습니다. 먼저 접수 처리해 주세요.',
        },
        { status: 400 }
      );
    }

    const batchShippingScope: BatchShippingApplyScope =
      body.batchShippingScope === 'all' ? 'all' : 'deferred';

    const { prefix, startSeq } = await getNextBatchSequenceStart(deptName);
    const batchOrderedAt = new Date().toISOString();
    const bundleBatchId = formatBatchId(prefix, startSeq);

    const tx: Prisma.PrismaPromise<unknown>[] = acceptedRows.map((row) => {
      const prev = asOptionsRecord(row.options);
      return prisma.productionRequest.update({
        where: { id: row.id },
        data: {
          status: 'ORDERED',
          ...productionStatusChangedStamp(),
          batchId: bundleBatchId,
          options: asInputJson({ ...prev, batchOrderedAt }),
        },
      });
    });

    await prisma.$transaction(tx);

    if (batchShipping) {
      await applyBatchShippingToBatch(bundleBatchId, batchShipping, batchShippingScope);
    }

    const inspectionCategories = new Set(['SIGN', 'JEBON', 'PRINT', 'OFFICE_SUPPLIES']);
    const orderedCats = Array.from(
      new Set(
        acceptedRows
          .map((row) => String(row.category || '').trim().toUpperCase())
          .filter((cat) => inspectionCategories.has(cat))
      )
    );
    const primaryCat = orderedCats[0] || null;
    const inspectionPath = productionInspectionPathForCategory(primaryCat);
    const redirectTo =
      primaryCat != null
        ? `${inspectionPath}?category=${encodeURIComponent(primaryCat)}`
        : inspectionPath;

    return NextResponse.json({
      message: `${acceptedRows.length}건 묶음 발주 처리가 완료되었습니다. 발주/수령검수 탭에서 확인하세요.`,
      batchId: bundleBatchId,
      count: acceptedRows.length,
      category: orderedCats[0] || null,
      redirectTo,
    });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[production/dept-master/order POST]', error);
    return NextResponse.json({ message: '발주 처리 중 서버 오류' }, { status: 500 });
  }
}

/** [PATCH] 접수 / 반려 / 원문 수정(대기중·발주대기) */
export async function PATCH(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const id = String(body.id || '').trim();
    const action = String(body.action || '').trim().toLowerCase();
    /** 관리액션(취소/반려/묶음발주 취소) = Access / 접수·원문수정 = Edit */
    const manageActions = new Set(['cancel', 'reject', 'revert', 'unaccept']);
    const requireEditor = !manageActions.has(action);

    const auth = await authorizeAnyMenuPaths(ORDER_WRITE_PATHS, {
      requireEditor,
    });
    if (requireEditor && !auth.permission.isEditor) {
      throw new Error('FORBIDDEN_EDIT');
    }
    const allowedCategories = resolveAccessibleProductionCategories(auth, 'order', {
      requireEditor,
    });

    if (!id) {
      return NextResponse.json({ message: '신청 ID가 필요합니다.' }, { status: 400 });
    }

    const scope = buildOrderScope(auth);
    if (!scope || isProductionScopeEmpty(scope)) {
      return NextResponse.json(
        { message: PRODUCTION_NO_UNIT_MESSAGE },
        { status: 403 }
      );
    }

    const row = await prisma.productionRequest.findUnique({ where: { id } });
    if (!row) {
      return NextResponse.json({ message: '신청 내역을 찾을 수 없습니다.' }, { status: 404 });
    }
    if (!assertRowInDeptScope(scope, row)) {
      return NextResponse.json(
        { message: '담당 부서 범위 밖의 신청 건입니다.' },
        { status: 403 }
      );
    }
    if (!isProductionCategoryAllowed(allowedCategories, row.category)) {
      return NextResponse.json(
        { message: '해당 제작 라인 권한이 없는 신청 건입니다.' },
        { status: 403 }
      );
    }

    if (action === 'update') {
      if (row.status !== 'PENDING' && row.status !== 'ACCEPTED') {
        return NextResponse.json(
          { message: '접수대기·발주대기 상태인 건만 원문을 수정할 수 있습니다.' },
          { status: 400 }
        );
      }
      const prevOptions = asOptionsRecord(row.options);
      const nextOptions =
        body.options && typeof body.options === 'object' && !Array.isArray(body.options)
          ? { ...prevOptions, ...(body.options as Record<string, unknown>) }
          : prevOptions;
      const title = body.title != null ? String(body.title).trim() : row.title;
      if (!title) {
        return NextResponse.json({ message: '관리용 제목은 필수입니다.' }, { status: 400 });
      }
      const quantity =
        body.quantity != null ? Math.max(1, Number(body.quantity) || 1) : row.quantity;

      const updated = await prisma.productionRequest.update({
        where: { id },
        data: { title, quantity, options: asInputJson(nextOptions) },
      });
      return NextResponse.json({ message: '수정이 저장되었습니다.', data: updated });
    }

    if (action === 'revert' || action === 'unaccept') {
      if (row.status !== 'ACCEPTED') {
        return NextResponse.json(
          { message: '묶음발주대기 상태인 건만 신청검토로 되돌릴 수 있습니다.' },
          { status: 400 }
        );
      }
      const updated = await prisma.productionRequest.update({
        where: { id },
        data: { status: 'PENDING', ...productionStatusChangedStamp() },
      });
      return NextResponse.json({
        message: '신청검토 서류철로 되돌렸습니다.',
        data: updated,
      });
    }

    if (row.status !== 'PENDING') {
      return NextResponse.json(
        { message: '접수대기(미접수) 상태인 건만 접수확정·신청반려·신청취소할 수 있습니다.' },
        { status: 400 }
      );
    }

    if (action === 'approve' || action === 'accept') {
      const updated = await prisma.productionRequest.update({
        where: { id },
        data: { status: 'ACCEPTED', ...productionStatusChangedStamp() },
      });
      return NextResponse.json({
        message: '묶음발주대기로 이동했습니다.',
        data: updated,
      });
    }

    /** 사무용품(dept-master) 등 — 사유 없이 신청 취소 → 목록에서 제외 */
    if (action === 'cancel') {
      const prevOpts =
        row.options && typeof row.options === 'object' && !Array.isArray(row.options)
          ? (row.options as Record<string, unknown>)
          : {};
      const updated = await prisma.productionRequest.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          ...productionStatusChangedStamp(),
          options: {
            ...prevOpts,
            cancelledAt: getKSTDateString(),
            cancelledByDept: true,
          },
        },
      });
      return NextResponse.json({
        message: '신청취소 처리했습니다.',
        data: updated,
      });
    }

    if (action === 'reject') {
      const reason = String(body.rejectReason || body.reason || '').trim();
      if (!reason) {
        return NextResponse.json({ message: '반려 사유를 입력해 주세요.' }, { status: 400 });
      }
      const prevOpts =
        row.options && typeof row.options === 'object' && !Array.isArray(row.options)
          ? (row.options as Record<string, unknown>)
          : {};
      const updated = await prisma.productionRequest.update({
        where: { id },
        data: {
          status: 'REJECTED',
          ...productionStatusChangedStamp(),
          options: {
            ...prevOpts,
            rejectReason: reason,
            rejectedAt: getKSTDateString(),
          },
        },
      });
      return NextResponse.json({
        message: '신청반려 처리했습니다.',
        data: updated,
      });
    }

    return NextResponse.json({ message: '지원하지 않는 동작입니다.' }, { status: 400 });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[production/dept-master/order PATCH]', error);
    return NextResponse.json({ message: '처리 중 서버 오류' }, { status: 500 });
  }
}
