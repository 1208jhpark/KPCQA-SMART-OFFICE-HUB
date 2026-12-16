import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import {
  authorizeAnyMenuPaths,
  authErrorToResponse,
} from '@/lib/server-auth-guard';
import {
  buildProductionActorStamp,
  clearVendorDispatched,
  isCustomerDirectShip,
  withVendorDispatched,
} from '@/lib/production-shipping';
import {
  getOfficeQuoteLinesFromOptions,
  applyOfficeQuoteLinesToOptions,
  normalizeOfficeQuoteLines,
} from '@/lib/production-office-statement-match';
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
  resolveAccessibleProductionCategories,
} from '@/lib/production-line';

export const dynamic = 'force-dynamic';

const INSPECTION_WRITE_PATHS = productionDeptFamilyPaths('inspection');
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

function resolveBatchAppliedAt(items: Array<{ createdAt: Date; updatedAt: Date; options: unknown }>) {
  const fromOpts = items
    .map((i) => {
      const raw = asOptionsRecord(i.options).batchOrderedAt;
      const t = raw ? new Date(String(raw)).getTime() : 0;
      return Number.isFinite(t) ? t : 0;
    })
    .filter((t) => t > 0);
  if (fromOpts.length > 0) return new Date(Math.min(...fromOpts)).toISOString();

  // 레거시: 발주확정 전이면 updatedAt, 확정 후면 createdAt 대신 최소 updatedAt 추정 불가 → createdAt 폴백 지양
  // vendorDispatchedAt 이 있으면 그보다 이전의 updatedAt 후보가 없으므로 항목 최초 생성일 중 최신(묶음 시점 근사) 사용
  const dispatchedAts = items
    .map((i) => {
      const opts = asOptionsRecord(i.options);
      if (opts.vendorDispatched !== true) return 0;
      const raw = opts.vendorDispatchedAt;
      return raw ? new Date(String(raw)).getTime() : 0;
    })
    .filter((t) => t > 0);
  if (dispatchedAts.length > 0) {
    const minDispatch = Math.min(...dispatchedAts);
    const beforeDispatch = items
      .map((i) => new Date(i.updatedAt || i.createdAt).getTime())
      .filter((t) => t > 0 && t < minDispatch);
    if (beforeDispatch.length > 0) return new Date(Math.max(...beforeDispatch)).toISOString();
  }

  const updated = items
    .map((i) => new Date(i.updatedAt || i.createdAt).getTime())
    .filter((t) => t > 0);
  return updated.length > 0 ? new Date(Math.min(...updated)).toISOString() : null;
}

function resolveBatchDispatchedAt(items: Array<{ options: unknown }>) {
  const times = items
    .map((i) => {
      const opts = asOptionsRecord(i.options);
      if (opts.vendorDispatched !== true) return 0;
      const raw = opts.vendorDispatchedAt;
      return raw ? new Date(String(raw)).getTime() : 0;
    })
    .filter((t) => t > 0);
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
}

function buildInspectionScope(auth: Parameters<typeof resolveProductionDeptScopeFromAuth>[0]) {
  return resolveProductionDeptScopeFromAuth(auth, 'write');
}

function assertRowInDeptScope(
  scope: ProductionDeptScope | null,
  row: { unitId?: string | null; deptName?: string | null }
) {
  return assertProductionRowInDeptScope(scope, row);
}

/** [GET] 묶음 발주(ORDERED+) 건 → 외주 발주 묶음 관리 대장 */
export async function GET() {
  try {
    const auth = await authorizeAnyMenuPaths(READ_PATHS);

    const scope = resolveProductionDeptScopeFromAuth(auth, 'view');
    if (!scope) {
      return NextResponse.json({ error: PRODUCTION_NO_UNIT_MESSAGE }, { status: 403 });
    }

    const allowedCategories = resolveAccessibleProductionCategories(
      auth,
      'inspection'
    );
    if (
      scope.viewScope === 'NONE' ||
      isProductionScopeEmpty(scope) ||
      (Array.isArray(allowedCategories) && allowedCategories.length === 0)
    ) {
      return NextResponse.json({
        batches: [],
        scopeUnits: scope.scopeUnits,
        myDeptName: scope.myUnit.unit_name,
        viewScope: scope.viewScope,
      });
    }

    const scopeWhere = buildProductionDeptScopeWhere(scope);
    const categoryWhere = productionCategoryWhere(allowedCategories);
    const requests = await withProductionDeptDisplayNames(
      await prisma.productionRequest.findMany({
        where: {
          AND: [
            { isArchived: false },
            { status: { in: ['ORDERED', 'VERIFIED'] } },
            { batchId: { not: null } },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
      })
    );

    const byBatch = new Map<string, typeof requests>();
    for (const row of requests) {
      const key = String(row.batchId || '').trim();
      if (!key) continue;
      const list = byBatch.get(key) || [];
      list.push(row);
      byBatch.set(key, list);
    }

    const batches = Array.from(byBatch.entries())
      .map(([id, items]) => {
        const vendors = Array.from(
          new Set(
            items
              .map((i) => {
                const opts = i.options as Record<string, unknown> | null;
                return opts && typeof opts.vendor === 'string' ? opts.vendor : '';
              })
              .filter(Boolean)
          )
        );
        const allVerified = items.length > 0 && items.every((i) => i.status === 'VERIFIED');
        const orderedAt = resolveBatchAppliedAt(items);
        const dispatchedAt = resolveBatchDispatchedAt(items);
        return {
          id,
          status: allVerified ? 'VERIFIED' : 'ORDERED',
          totalCount: items.length,
          totalQuantity: items.reduce((sum, i) => sum + (i.quantity || 0), 0),
          vendors,
          orderedAt,
          dispatchedAt,
          items: [...items].sort(
            (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          ),
        };
      })
      .sort((a, b) => {
        const ta = a.orderedAt ? new Date(a.orderedAt).getTime() : 0;
        const tb = b.orderedAt ? new Date(b.orderedAt).getTime() : 0;
        return tb - ta;
      });

    return NextResponse.json({
      batches,
      scopeUnits: scope.scopeUnits,
      myDeptName: scope.myUnit.unit_name,
      viewScope: scope.viewScope,
    });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[production/dept-master/inspection GET]', error);
    return NextResponse.json({ error: '발주 묶음 조회 실패' }, { status: 500 });
  }
}

/** [POST] 외주 발주확인 / 수령완료 / 발주 취소 / 보관함 이동 / 단가승인 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || '').trim().toLowerCase();
    /** 발주확정·송부취소·물품수령은 Access 허용 / 신청대기판 복구·명세대조 등은 Edit */
    const accessActions = new Set([
      'confirm-dispatch',
      'cancel-dispatch',
      'confirm-receive',
      'cancel-receive',
      'confirm-receive-line',
    ]);
    const requireEditor = !accessActions.has(action);

    const auth = await authorizeAnyMenuPaths(INSPECTION_WRITE_PATHS, {
      requireEditor,
    });
    const allowedCategories = resolveAccessibleProductionCategories(
      auth,
      'inspection',
      { requireEditor }
    );

    const scope = buildInspectionScope(auth);
    if (!scope || isProductionScopeEmpty(scope)) {
      return NextResponse.json(
        { message: PRODUCTION_NO_UNIT_MESSAGE },
        { status: 403 }
      );
    }
    if (Array.isArray(allowedCategories) && allowedCategories.length === 0) {
      return NextResponse.json(
        { message: '해당 제작 라인 검수 권한이 없습니다.' },
        { status: 403 }
      );
    }
    const scopeWhere = buildProductionDeptScopeWhere(scope);
    const categoryWhere = productionCategoryWhere(allowedCategories);

    if (action === 'confirm-dispatch') {
      const batchId = String(body.batchId || '').trim();
      const dispatchedDate =
        typeof body.dispatchedDate === 'string' && body.dispatchedDate.trim()
          ? body.dispatchedDate.trim()
          : undefined;
      if (!batchId) {
        return NextResponse.json({ message: '묶음 번호가 필요합니다.' }, { status: 400 });
      }
      const rows = await prisma.productionRequest.findMany({
        where: {
          AND: [
            { batchId, status: 'ORDERED', isArchived: false },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
      });
      if (rows.length === 0) {
        return NextResponse.json(
          { message: '담당 부서 범위의 발주진행(ORDERED) 건이 없습니다.' },
          { status: 400 }
        );
      }

      const vendorDispatchedBy = buildProductionActorStamp(auth.user);

      let dispatched = 0;
      let autoReceived = 0;
      for (const row of rows) {
        const prev = asOptionsRecord(row.options);
        if (prev.vendorDispatched === true) continue;
        const nextOpts = withVendorDispatched(prev, dispatchedDate, vendorDispatchedBy);
        const direct = isCustomerDirectShip({
          category: row.category,
          options: nextOpts,
        });
        await prisma.productionRequest.update({
          where: { id: row.id },
          data: {
            options: asInputJson(nextOpts),
            ...productionStatusChangedStamp(),
            ...(direct ? { status: 'VERIFIED' } : {}),
          },
        });
        dispatched += 1;
        if (direct) autoReceived += 1;
      }

      return NextResponse.json({
        message:
          autoReceived > 0
            ? `${dispatched}건 외주 발주전송 처리했습니다. (고객사 직발송 ${autoReceived}건 → 완료이력)`
            : `${dispatched}건 외주 발주전송 처리했습니다.`,
        count: dispatched,
        autoReceived,
      });
    }

    if (action === 'cancel-dispatch') {
      const batchId = String(body.batchId || '').trim();
      if (!batchId) {
        return NextResponse.json({ message: '묶음 번호가 필요합니다.' }, { status: 400 });
      }
      const rows = await prisma.productionRequest.findMany({
        where: {
          AND: [
            {
              batchId,
              isArchived: false,
              status: { in: ['ORDERED', 'VERIFIED'] },
            },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
      });
      if (rows.length === 0) {
        return NextResponse.json(
          { message: '담당 부서 범위의 발주 건이 없습니다.' },
          { status: 400 }
        );
      }

      /** 수령검수 완료(비직발송 VERIFIED)가 남아 있으면 먼저 수령취소 필요 */
      const hasReceivedVerified = rows.some((row) => {
        if (row.status !== 'VERIFIED') return false;
        return !isCustomerDirectShip({
          category: row.category,
          options: asOptionsRecord(row.options),
        });
      });
      if (hasReceivedVerified) {
        return NextResponse.json(
          {
            message:
              '수령완료된 건이 있습니다. 물품수령검수에서 「수령취소」 후 발주확정을 취소해 주세요.',
          },
          { status: 400 }
        );
      }

      let cleared = 0;
      for (const row of rows) {
        const prev = asOptionsRecord(row.options);
        if (prev.vendorDispatched !== true) continue;
        const nextOpts = clearVendorDispatched(prev);
        const direct = isCustomerDirectShip({
          category: row.category,
          options: nextOpts,
        });
        /** 직발송 자동 VERIFIED → 발주확정 취소 시 ORDERED 복귀 */
        const revertVerified = direct && row.status === 'VERIFIED';
        await prisma.productionRequest.update({
          where: { id: row.id },
          data: {
            options: asInputJson(nextOpts),
            ...productionStatusChangedStamp(),
            ...(revertVerified ? { status: 'ORDERED' } : {}),
          },
        });
        cleared += 1;
      }

      if (cleared === 0) {
        return NextResponse.json(
          { message: '발주메일 송부완료 상태인 건이 없습니다.' },
          { status: 400 }
        );
      }

      return NextResponse.json({
        message: `${cleared}건 발주메일 송부완료를 취소했습니다.`,
        count: cleared,
      });
    }

    if (action === 'cancel-receive') {
      const requestId = String(body.requestId || '').trim();
      if (!requestId) {
        return NextResponse.json({ message: '신청 ID가 필요합니다.' }, { status: 400 });
      }
      const row = await prisma.productionRequest.findUnique({ where: { id: requestId } });
      if (!row || row.isArchived || row.status !== 'VERIFIED') {
        return NextResponse.json(
          { message: '수령완료(VERIFIED) 상태의 건만 수령취소할 수 있습니다.' },
          { status: 400 }
        );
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
      const opts = asOptionsRecord(row.options);
      if (isCustomerDirectShip({ category: row.category, options: opts })) {
        return NextResponse.json(
          {
            message:
              '고객사 직발송 건은 발주확정 취소로 되돌립니다. (수령취소 대상이 아닙니다)',
          },
          { status: 400 }
        );
      }
      if (opts.vendorDispatched !== true) {
        return NextResponse.json(
          { message: '발주확정 상태가 아닌 건입니다.' },
          { status: 400 }
        );
      }

      const nextOpts = { ...opts };
      delete nextOpts.suppliesReceivedLineNos;
      await prisma.productionRequest.update({
        where: { id: requestId },
        data: {
          status: 'ORDERED',
          options: asInputJson(nextOpts),
          ...productionStatusChangedStamp(),
        },
      });

      return NextResponse.json({
        message: '수령완료를 취소했습니다. 다시 수령확정할 수 있습니다.',
        id: requestId,
      });
    }

    if (action === 'confirm-receive') {
      const requestId = String(body.requestId || '').trim();
      if (!requestId) {
        return NextResponse.json({ message: '신청 ID가 필요합니다.' }, { status: 400 });
      }
      const row = await prisma.productionRequest.findUnique({ where: { id: requestId } });
      if (!row || row.isArchived || row.status !== 'ORDERED') {
        return NextResponse.json(
          { message: '수령대기(발주확정 후) 상태의 건만 수령완료할 수 있습니다.' },
          { status: 400 }
        );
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
      const opts = asOptionsRecord(row.options);
      if (opts.vendorDispatched !== true) {
        return NextResponse.json(
          { message: '묶음 「발주확정」 처리 후 수령확인할 수 있습니다.' },
          { status: 400 }
        );
      }
      if (isCustomerDirectShip({ category: row.category, options: opts })) {
        return NextResponse.json(
          { message: '고객사 직발송 건은 수령검수가 필요하지 않습니다.' },
          { status: 400 }
        );
      }

      const quoteLines =
        String(row.category || '').toUpperCase() === 'OFFICE_SUPPLIES'
          ? getOfficeQuoteLinesFromOptions(opts)
          : [];
      const nextOpts =
        quoteLines.length > 0
          ? {
              ...opts,
              suppliesReceivedLineNos: quoteLines.map((l) => l.lineNo),
            }
          : opts;

      await prisma.productionRequest.update({
        where: { id: requestId },
        data: {
          status: 'VERIFIED',
          ...productionStatusChangedStamp(),
          ...(quoteLines.length > 0 ? { options: asInputJson(nextOpts) } : {}),
        },
      });
      return NextResponse.json({ message: '수령완료 처리되었습니다.', id: requestId });
    }

    if (action === 'confirm-receive-line') {
      const requestId = String(body.requestId || '').trim();
      const lineNo = Number(body.lineNo);
      const received = body.received !== false;
      if (!requestId || !Number.isFinite(lineNo) || lineNo <= 0) {
        return NextResponse.json(
          { message: '신청 ID와 견적 줄번호가 필요합니다.' },
          { status: 400 }
        );
      }

      const row = await prisma.productionRequest.findUnique({ where: { id: requestId } });
      if (!row || row.isArchived) {
        return NextResponse.json({ message: '신청 건을 찾을 수 없습니다.' }, { status: 404 });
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
      if (String(row.category || '').toUpperCase() !== 'OFFICE_SUPPLIES') {
        return NextResponse.json(
          { message: '줄 단위 수령은 사무문구류만 지원합니다.' },
          { status: 400 }
        );
      }
      if (row.status !== 'ORDERED' && row.status !== 'VERIFIED') {
        return NextResponse.json(
          { message: '발주진행/수령완료 상태에서만 줄 수령을 변경할 수 있습니다.' },
          { status: 400 }
        );
      }

      const opts = asOptionsRecord(row.options);
      if (opts.vendorDispatched !== true && row.status !== 'VERIFIED') {
        return NextResponse.json(
          { message: '묶음 「발주완료」 처리 후 수령할 수 있습니다.' },
          { status: 400 }
        );
      }
      if (isCustomerDirectShip({ category: row.category, options: opts })) {
        return NextResponse.json(
          { message: '고객사 직발송 건은 수령검수가 필요하지 않습니다.' },
          { status: 400 }
        );
      }

      const quoteLines = getOfficeQuoteLinesFromOptions(opts);
      if (quoteLines.length === 0) {
        return NextResponse.json(
          { message: '견적 붙여넣기에서 제품 리스트를 파싱하지 못했습니다.' },
          { status: 400 }
        );
      }
      if (!quoteLines.some((l) => l.lineNo === lineNo)) {
        return NextResponse.json(
          { message: `견적 ${lineNo}번 줄을 찾을 수 없습니다.` },
          { status: 400 }
        );
      }

      const set = new Set(
        (Array.isArray(opts.suppliesReceivedLineNos) ? opts.suppliesReceivedLineNos : [])
          .map((n) => Number(n))
          .filter((n) => Number.isFinite(n) && n > 0)
      );
      // 이미 신청건 VERIFIED면 전체 줄 수령으로 간주한 뒤 부분 해제 허용
      if (row.status === 'VERIFIED' && set.size === 0) {
        quoteLines.forEach((l) => set.add(l.lineNo));
      }
      if (received) set.add(lineNo);
      else set.delete(lineNo);

      const allReceived = quoteLines.every((l) => set.has(l.lineNo));
      const nextOpts = {
        ...opts,
        suppliesReceivedLineNos: Array.from(set).sort((a, b) => a - b),
      };

      const nextStatus = allReceived ? 'VERIFIED' : 'ORDERED';
      await prisma.productionRequest.update({
        where: { id: requestId },
        data: {
          status: nextStatus,
          options: asInputJson(nextOpts),
          ...(nextStatus !== row.status ? productionStatusChangedStamp() : {}),
        },
      });

      return NextResponse.json({
        message: allReceived
          ? '모든 품목 수령 · 신청건 수령확정되었습니다.'
          : received
            ? `${lineNo}번 품목 수령 체크했습니다.`
            : `${lineNo}번 품목 수령을 해제했습니다.`,
        id: requestId,
        allReceived,
        receivedCount: set.size,
        totalLines: quoteLines.length,
      });
    }

    if (action === 'save-office-quote-lines') {
      const requestId = String(body.requestId || '').trim();
      if (!requestId) {
        return NextResponse.json({ message: '신청 ID가 필요합니다.' }, { status: 400 });
      }
      const lines = normalizeOfficeQuoteLines(body.lines);
      if (lines.length === 0) {
        return NextResponse.json(
          { message: '저장할 제품 항목이 없습니다. 최소 1개 이상 입력해 주세요.' },
          { status: 400 }
        );
      }

      const row = await prisma.productionRequest.findUnique({ where: { id: requestId } });
      if (!row || row.isArchived) {
        return NextResponse.json(
          { message: '검수 중인 신청 건만 수정할 수 있습니다. (정산 이동 후에는 부서에서 수정 불가)' },
          { status: 400 }
        );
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
      if (String(row.category || '').toUpperCase() !== 'OFFICE_SUPPLIES') {
        return NextResponse.json(
          { message: '사무문구류 견적 리스트만 수정할 수 있습니다.' },
          { status: 400 }
        );
      }
      if (row.status !== 'ORDERED' && row.status !== 'VERIFIED') {
        return NextResponse.json(
          { message: '발주진행/수령완료 상태에서만 수정할 수 있습니다.' },
          { status: 400 }
        );
      }

      const opts = asOptionsRecord(row.options);
      const nextOpts = applyOfficeQuoteLinesToOptions(opts, lines);
      const receivedNos = Array.isArray(nextOpts.suppliesReceivedLineNos)
        ? (nextOpts.suppliesReceivedLineNos as number[])
        : [];
      const allReceived =
        lines.length > 0 && lines.every((l) => receivedNos.includes(l.lineNo));

      const nextStatus =
        row.status === 'VERIFIED' && !allReceived
          ? 'ORDERED'
          : row.status === 'ORDERED' && allReceived
            ? 'VERIFIED'
            : row.status;
      await prisma.productionRequest.update({
        where: { id: requestId },
        data: {
          options: asInputJson(nextOpts),
          // 줄 수정으로 수령 체크가 깨지면 ORDERED로 되돌림
          status: nextStatus,
          ...(nextStatus !== row.status ? productionStatusChangedStamp() : {}),
        },
      });

      return NextResponse.json({
        message: `견적 리스트 ${lines.length}품목을 저장했습니다.`,
        id: requestId,
        lineCount: lines.length,
        updatedBy: String(auth.user?.name || '').trim() || undefined,
      });
    }

    if (action === 'cancel-batch') {
      const batchId = String(body.batchId || '').trim();
      if (!batchId) {
        return NextResponse.json({ message: '묶음 번호가 필요합니다.' }, { status: 400 });
      }
      const rows = await prisma.productionRequest.findMany({
        where: {
          AND: [
            {
              batchId,
              status: { in: ['ORDERED', 'VERIFIED'] },
              isArchived: false,
            },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
      });
      if (rows.length === 0) {
        return NextResponse.json(
          { message: '담당 부서 범위의 발주진행·수령완료 건만 취소할 수 있습니다.' },
          { status: 400 }
        );
      }
      const anyDispatched = rows.some(
        (row) => asOptionsRecord(row.options).vendorDispatched === true
      );
      if (anyDispatched) {
        return NextResponse.json(
          {
            message:
              '발주메일 송부완료(발주확정) 상태에서는 신청대기판으로 되돌릴 수 없습니다. 송부완료를 먼저 취소해 주세요.',
          },
          { status: 400 }
        );
      }
      for (const row of rows) {
        const prev = asOptionsRecord(row.options);
        const {
          vendorDispatched: _vd,
          vendorDispatchedAt: _at,
          vendorDispatchedBy: _by,
          _backupShipping,
          ...rest
        } = prev;
        let restoredOptions = { ...rest };
        if (_backupShipping && typeof _backupShipping === 'object') {
          const b = _backupShipping as Record<string, unknown>;
          restoredOptions = {
            ...restoredOptions,
            receiverName: b.receiverName ?? '',
            receiverPhone: b.receiverPhone ?? '',
            shippingZipCode: b.shippingZipCode ?? '',
            shippingAddressRoad: b.shippingAddressRoad ?? '',
            shippingAddressDetail: b.shippingAddressDetail ?? '',
            shippingAddress: b.shippingAddress ?? '',
            companyAddressLabel: b.companyAddressLabel ?? '',
            selectedCompanyAddressId: b.selectedCompanyAddressId ?? '',
            deliveryMode: b.deliveryMode ?? undefined,
            jebonBatchShipping: b.jebonBatchShipping ?? undefined,
          };
        }
        await prisma.productionRequest.update({
          where: { id: row.id },
          data: {
            status: 'PENDING',
            ...productionStatusChangedStamp(),
            batchId: null,
            options: asInputJson(restoredOptions),
          },
        });
      }
      return NextResponse.json({
        message: `${rows.length}건 묶음을 해제하고 신청대기판으로 되돌렸습니다.`,
        count: rows.length,
      });
    }

    if (action === 'archive-batch') {
      const batchId = String(body.batchId || '').trim();
      if (!batchId) {
        return NextResponse.json({ message: '묶음 번호가 필요합니다.' }, { status: 400 });
      }
      const rows = await prisma.productionRequest.findMany({
        where: {
          AND: [
            { batchId, status: 'VERIFIED', isArchived: false },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
      });
      if (rows.length === 0) {
        return NextResponse.json(
          { message: '담당 부서 범위의 수령완료(VERIFIED) 건만 보관함으로 이동할 수 있습니다.' },
          { status: 400 }
        );
      }

      const settlementMovedBy = buildProductionActorStamp(auth.user);
      const settlementMovedAt = new Date().toISOString();

      let updated = 0;
      for (const row of rows) {
        const prevOpts = asOptionsRecord(row.options);
        await prisma.productionRequest.update({
          where: { id: row.id },
          data: {
            isArchived: true,
            options: asInputJson({
              ...prevOpts,
              settlementMovedBy,
              settlementMovedAt,
            }),
          },
        });
        updated += 1;
      }

      return NextResponse.json({
        message: '해당 발주 묶음이 명세대조로 이동되었습니다.',
        count: updated,
      });
    }

    const { requestId, finalPrice } = body;
    if (!requestId || finalPrice === undefined) {
      return NextResponse.json({ message: '필수 파라미터가 누락되었습니다.' }, { status: 400 });
    }

    const priceRow = await prisma.productionRequest.findUnique({ where: { id: String(requestId) } });
    if (
      !priceRow ||
      !assertRowInDeptScope(scope, priceRow) ||
      !isProductionCategoryAllowed(allowedCategories, priceRow.category)
    ) {
      return NextResponse.json(
        { message: '담당 부서·제작 라인 범위 밖의 신청 건입니다.' },
        { status: 403 }
      );
    }

    const updatedRequest = await prisma.productionRequest.update({
      where: { id: String(requestId) },
      data: {
        finalPrice: Number(finalPrice),
        status: 'VERIFIED',
        ...(priceRow.status !== 'VERIFIED' ? productionStatusChangedStamp() : {}),
      },
    });

    return NextResponse.json({
      message: '성공적으로 정산 단가 대조가 승인되었습니다.',
      data: updatedRequest,
    });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[production/dept-master/inspection POST]', error);
    return NextResponse.json({ message: '검증 처리 중 오류' }, { status: 500 });
  }
}
