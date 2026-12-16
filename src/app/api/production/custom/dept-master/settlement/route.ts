import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import {
  authorizeAnyMenuPaths,
  authErrorToResponse,
} from '@/lib/server-auth-guard';
import {
  assertProductionRowInDeptScope,
  buildProductionDeptScopeWhere,
  isProductionScopeEmpty,
  PRODUCTION_NO_UNIT_MESSAGE,
  resolveProductionDeptScopeFromAuth,
  withProductionDeptDisplayNames,
  type ProductionDeptScope,
} from '@/lib/production-dept-scope';
import {
  productionCategoryWhere,
  productionDeptFamilyPaths,
  resolveAccessibleProductionCategories,
} from '@/lib/production-line';
import { applyClearStatementItemMatch } from '@/lib/production-clear-statement-match';
import { compareProductionSettlementBatches } from '@/lib/production-batch-order';
import {
  applyInspectSnapshotToRequest,
  applyStatementMatchOptions,
} from '@/lib/production-persist-inspect';
import { buildProductionActorStamp } from '@/lib/production-shipping';

export const dynamic = 'force-dynamic';

const SETTLEMENT_WRITE_PATHS = productionDeptFamilyPaths('settlement');
const READ_PATHS = [
  ...productionDeptFamilyPaths(),
  '/production/custom/admin/dashboard',
];

function asOptionsRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asInputJson(value: Record<string, unknown>): Prisma.InputJsonValue {
  return value as unknown as Prisma.InputJsonValue;
}

function isMasterSettledArchived(options: unknown): boolean {
  return asOptionsRecord(options).masterSettledArchived === true;
}

/** 묶음 내 행 순서 고정 — updatedAt 갱신(대조 저장 등)에 흔들리지 않게 */
function sortBatchItemsStable<
  T extends { id: string; createdAt: Date | string; postNumber?: string | null },
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    if (ta !== tb) return ta - tb;
    const pa = String(a.postNumber || '');
    const pb = String(b.postNumber || '');
    if (pa !== pb) return pa.localeCompare(pb, 'ko');
    return String(a.id).localeCompare(String(b.id));
  });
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

function resolveBatchAppliedAt(items: Array<{ createdAt: Date; updatedAt: Date; options: unknown }>) {
  const fromOpts = items
    .map((i) => {
      const raw = asOptionsRecord(i.options).batchOrderedAt;
      const t = raw ? new Date(String(raw)).getTime() : 0;
      return Number.isFinite(t) ? t : 0;
    })
    .filter((t) => t > 0);
  if (fromOpts.length > 0) return new Date(Math.min(...fromOpts)).toISOString();
  const updated = items
    .map((i) => new Date(i.updatedAt || i.createdAt).getTime())
    .filter((t) => t > 0);
  return updated.length > 0 ? new Date(Math.min(...updated)).toISOString() : null;
}

function buildSettlementScope(auth: Parameters<typeof resolveProductionDeptScopeFromAuth>[0]) {
  return resolveProductionDeptScopeFromAuth(auth, 'write');
}

function assertRowInDeptScope(
  scope: ProductionDeptScope | null,
  row: { unitId?: string | null; deptName?: string | null }
) {
  return assertProductionRowInDeptScope(scope, row);
}

type InspectBatchInput = {
  batchId: string;
  inspectStatus: 'idle' | 'match' | 'mismatch';
  inspectFileName?: string | null;
  inspectResult?: unknown;
};

/** 명세 검수 결과 저장 — PUT / POST action=inspect 공통 */
async function persistInspectBatches(
  scope: NonNullable<ReturnType<typeof buildSettlementScope>>,
  rows: InspectBatchInput[],
  allowedCategories: string[] | null = null
): Promise<{ ok: true; count: number } | { ok: false; status: number; message: string }> {
  if (rows.length === 0) {
    return { ok: false, status: 400, message: '저장할 검수 묶음이 없습니다.' };
  }
  if (Array.isArray(allowedCategories) && allowedCategories.length === 0) {
    return { ok: false, status: 403, message: '해당 제작 라인 정산 권한이 없습니다.' };
  }

  const scopeWhere = buildProductionDeptScopeWhere(scope);
  const categoryWhere = productionCategoryWhere(allowedCategories);
  let count = 0;

  for (const row of rows) {
    const batchId = String(row?.batchId || '').trim();
    if (!batchId) continue;
    const inspectStatus =
      row.inspectStatus === 'match' || row.inspectStatus === 'mismatch'
        ? row.inspectStatus
        : 'idle';
    const inspectFileName = row.inspectFileName
      ? String(row.inspectFileName).slice(0, 255)
      : null;
    const inspectResult = row.inspectResult ?? null;
    const inspectedAt = inspectStatus === 'idle' ? null : new Date().toISOString();

    const items = await prisma.productionRequest.findMany({
      where: {
        AND: [
          {
            batchId,
            isArchived: true,
            status: 'VERIFIED',
          },
          ...(scopeWhere ? [scopeWhere] : []),
          ...(categoryWhere ? [categoryWhere] : []),
        ],
      },
    });
    if (items.length === 0) continue;

    for (const item of items) {
      if (isMasterSettledArchived(item.options)) continue;
      const prevOpts = asOptionsRecord(item.options);
      const applied = applyInspectSnapshotToRequest({
        prevOpts,
        requestId: item.id,
        batchInspectStatus: inspectStatus,
        inspectFileName,
        inspectResult,
        inspectedAt,
      });

      await prisma.productionRequest.update({
        where: { id: item.id },
        data: {
          options: asInputJson(applied.options),
          ...(applied.finalPrice != null ? { finalPrice: applied.finalPrice } : {}),
        },
      });
    }
    count += 1;
  }

  if (count === 0) {
    return {
      ok: false,
      status: 400,
      message: '담당 부서 범위의 정산 대상 묶음이 없습니다.',
    };
  }
  return { ok: true, count };
}

/** [GET] 정산 대기·확정 묶음 (마스터 보관함 이관 전) */
export async function GET() {
  try {
    const auth = await authorizeAnyMenuPaths(READ_PATHS);

    const scope = resolveProductionDeptScopeFromAuth(auth, 'view');
    if (!scope) {
      return NextResponse.json({ error: PRODUCTION_NO_UNIT_MESSAGE }, { status: 403 });
    }

    const allowedCategories = resolveAccessibleProductionCategories(
      auth,
      'settlement'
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
            { isArchived: true },
            { status: 'VERIFIED' },
            { batchId: { not: null } },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
        orderBy: { updatedAt: 'desc' },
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
      .map(([id, rawItems]) => {
        const items = sortBatchItemsStable(rawItems);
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
        // 명세대조 이관 시각 우선 (없으면 updatedAt) — 연/월 필터·정렬용
        const archivedAt = items.reduce((max, i) => {
          const opts = asOptionsRecord(i.options);
          const movedRaw = opts.settlementMovedAt;
          const moved = movedRaw ? new Date(String(movedRaw)).getTime() : 0;
          const t = Number.isFinite(moved) && moved > 0 ? moved : new Date(i.updatedAt).getTime();
          return t > max ? t : max;
        }, 0);

        let inspectStatus: 'idle' | 'match' | 'mismatch' = 'idle';
        let inspectFileName: string | null = null;
        let inspectResult: any = null;
        let inspectedAt: string | null = null;

        const statuses = items.map((i) => {
          const opts = asOptionsRecord(i.options);
          if (!inspectFileName && opts.inspectFileName) inspectFileName = String(opts.inspectFileName);
          if (!inspectResult && opts.inspectResult) inspectResult = opts.inspectResult;
          if (!inspectedAt && opts.inspectedAt) inspectedAt = String(opts.inspectedAt);
          return typeof opts.inspectStatus === 'string' ? opts.inspectStatus : 'idle';
        });

        if (statuses.some((s) => s === 'mismatch')) {
          inspectStatus = 'mismatch';
        } else if (statuses.length > 0 && statuses.every((s) => s === 'match')) {
          inspectStatus = 'match';
        } else if (statuses.some((s) => s === 'match')) {
          inspectStatus = 'mismatch';
        } else {
          inspectStatus = 'idle';
        }

        return {
          id,
          status: 'VERIFIED',
          totalCount: items.length,
          totalQuantity: items.reduce((sum, i) => sum + (i.quantity || 0), 0),
          vendors,
          orderedAt: resolveBatchAppliedAt(items),
          dispatchedAt: resolveBatchDispatchedAt(items),
          archivedAt: archivedAt ? new Date(archivedAt).toISOString() : null,
          inspectStatus,
          inspectFileName,
          inspectResult,
          inspectedAt,
          masterSettledArchived:
            items.length > 0 && items.every((i) => isMasterSettledArchived(i.options)),
          items,
        };
      })
      .filter((b) => !b.masterSettledArchived)
      .sort(compareProductionSettlementBatches);

    return NextResponse.json({
      batches,
      scopeUnits: scope.scopeUnits,
      myDeptName: scope.myUnit.unit_name,
      viewScope: scope.viewScope,
    });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[production/dept-master/settlement GET]', error);
    return NextResponse.json({ error: '정산 목록 조회 실패' }, { status: 500 });
  }
}

/** [PUT] 명세서 검수 결과 저장 */
export async function PUT(req: Request) {
  try {
    const auth = await authorizeAnyMenuPaths(SETTLEMENT_WRITE_PATHS, { requireEditor: true });
    const allowedCategories = resolveAccessibleProductionCategories(auth, 'settlement', {
      requireEditor: true,
    });
    const scope = buildSettlementScope(auth);
    if (!scope || isProductionScopeEmpty(scope)) {
      return NextResponse.json(
        { message: PRODUCTION_NO_UNIT_MESSAGE },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rows: InspectBatchInput[] = Array.isArray(body?.batches) ? body.batches : [];
    const result = await persistInspectBatches(scope, rows, allowedCategories);
    if (!result.ok) {
      return NextResponse.json({ message: result.message }, { status: result.status });
    }
    return NextResponse.json({ success: true, count: result.count });
  } catch (error: any) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[production/dept-master/settlement PUT]', error);
    return NextResponse.json(
      { message: '검수 결과 저장 실패', error: error.message },
      { status: 500 }
    );
  }
}

/** [POST] 묶음 보관함 이관 / 명세표 대조(단가) 저장 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || '').trim().toLowerCase();

    if (action === 'inspect') {
      // UI는 PUT 사용. POST는 호환용 — 로직은 persistInspectBatches 한곳만.
      const auth = await authorizeAnyMenuPaths(SETTLEMENT_WRITE_PATHS, { requireEditor: true });
      const allowedCategories = resolveAccessibleProductionCategories(auth, 'settlement', {
        requireEditor: true,
      });
      const scope = buildSettlementScope(auth);
      if (!scope || isProductionScopeEmpty(scope)) {
        return NextResponse.json(
          { message: PRODUCTION_NO_UNIT_MESSAGE },
          { status: 403 }
        );
      }
      const rows: InspectBatchInput[] = Array.isArray(body?.batches) ? body.batches : [];
      const result = await persistInspectBatches(scope, rows, allowedCategories);
      if (!result.ok) {
        return NextResponse.json({ message: result.message }, { status: result.status });
      }
      return NextResponse.json({ success: true, count: result.count });
    }

    if (action === 'statement-match') {
      const auth = await authorizeAnyMenuPaths(SETTLEMENT_WRITE_PATHS, { requireEditor: true });
      const allowedCategories = resolveAccessibleProductionCategories(auth, 'settlement', {
        requireEditor: true,
      });
      const scope = buildSettlementScope(auth);
      if (!scope || isProductionScopeEmpty(scope)) {
        return NextResponse.json(
          { message: PRODUCTION_NO_UNIT_MESSAGE },
          { status: 403 }
        );
      }
      const scopeWhere = buildProductionDeptScopeWhere(scope);
      const categoryWhere = productionCategoryWhere(allowedCategories);

      const batchId = String(body.batchId || '').trim();
      const prices = Array.isArray(body.prices) ? body.prices : [];
      if (!batchId) {
        return NextResponse.json({ message: '묶음 번호가 필요합니다.' }, { status: 400 });
      }
      if (prices.length === 0) {
        return NextResponse.json({ message: '대조할 단가 정보가 없습니다.' }, { status: 400 });
      }

      const settlementLastEdit = buildProductionActorStamp(auth.user);

      let updated = 0;
      for (const row of prices) {
        const requestId = String(row?.requestId || '').trim();
        if (!requestId) continue;
        const finalPrice = Number(row?.finalPrice);
        if (!Number.isFinite(finalPrice) || finalPrice < 0) continue;
        const baselineRaw = Number(row?.baselinePrice);
        const baselinePrice =
          Number.isFinite(baselineRaw) && baselineRaw > 0 ? Math.trunc(baselineRaw) : null;

        const item = await prisma.productionRequest.findFirst({
          where: {
            AND: [
              {
                id: requestId,
                batchId,
                isArchived: true,
                status: 'VERIFIED',
              },
              ...(scopeWhere ? [scopeWhere] : []),
              ...(categoryWhere ? [categoryWhere] : []),
            ],
          },
          select: { options: true, unitId: true, deptName: true, category: true },
        });
        if (!item || !assertRowInDeptScope(scope, item)) continue;

        const prevOpts = asOptionsRecord(item.options);
        if (prevOpts.masterSettledArchived === true) {
          continue;
        }
        const existingMatched = Number(prevOpts.inspectMatchedPrice);
        const inspectMatchedPrice =
          Number.isFinite(existingMatched) && existingMatched >= 0
            ? Math.trunc(existingMatched)
            : baselinePrice;
        const nextOpts = applyStatementMatchOptions({
          prevOpts,
          settlementLastEdit,
          inspectMatchedPrice,
          suppliesLineSettlements: row?.suppliesLineSettlements,
        });

        const result = await prisma.productionRequest.updateMany({
          where: {
            AND: [
              {
                id: requestId,
                batchId,
                isArchived: true,
                status: 'VERIFIED',
              },
              ...(scopeWhere ? [scopeWhere] : []),
              ...(categoryWhere ? [categoryWhere] : []),
            ],
          },
          data: {
            finalPrice,
            options: asInputJson(nextOpts),
          },
        });
        updated += result.count;
      }

      return NextResponse.json({
        message: `${updated}건 명세표 대조(단가)를 저장했습니다.`,
        count: updated,
        settlementLastEdit,
      });
    }

    // 명세표 수기 대조·업로드 검수 반영 건별 취소
    if (action === 'clear-statement-item') {
      const auth = await authorizeAnyMenuPaths(SETTLEMENT_WRITE_PATHS, { requireEditor: true });
      const allowedCategories = resolveAccessibleProductionCategories(auth, 'settlement', {
        requireEditor: true,
      });
      const scope = buildSettlementScope(auth);
      if (!scope || isProductionScopeEmpty(scope)) {
        return NextResponse.json(
          { message: PRODUCTION_NO_UNIT_MESSAGE },
          { status: 403 }
        );
      }
      const scopeWhere = buildProductionDeptScopeWhere(scope);
      const categoryWhere = productionCategoryWhere(allowedCategories);

      const batchId = String(body.batchId || '').trim();
      const requestId = String(body.requestId || '').trim();
      const lineNosRaw = Array.isArray(body.lineNos) ? body.lineNos : null;
      const lineNos =
        lineNosRaw == null
          ? null
          : lineNosRaw
              .map((n: unknown) => Number(n))
              .filter((n: number) => Number.isFinite(n));

      if (!batchId || !requestId) {
        return NextResponse.json(
          { message: '묶음 번호와 신청 건이 필요합니다.' },
          { status: 400 }
        );
      }

      const item = await prisma.productionRequest.findFirst({
        where: {
          AND: [
            {
              id: requestId,
              batchId,
              isArchived: true,
              status: 'VERIFIED',
            },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
        select: { options: true, unitId: true, deptName: true, category: true },
      });
      if (!item || !assertRowInDeptScope(scope, item)) {
        return NextResponse.json(
          { message: '담당 부서 범위의 정산 건만 대조를 취소할 수 있습니다.' },
          { status: 400 }
        );
      }
      const prevOpts = asOptionsRecord(item.options);
      if (prevOpts.masterSettledArchived === true) {
        return NextResponse.json(
          { message: '정산완료 보관함으로 이동된 건은 대조를 취소할 수 없습니다.' },
          { status: 400 }
        );
      }

      const cleared = applyClearStatementItemMatch(prevOpts, requestId, lineNos);

      await prisma.productionRequest.update({
        where: { id: requestId },
        data: {
          finalPrice: cleared.finalPrice,
          options: asInputJson(cleared.options),
        },
      });

      return NextResponse.json({
        message: '해당 건의 명세 대조를 취소했습니다.',
        requestId,
        finalPrice: cleared.finalPrice,
        cleared: true,
      });
    }

    // 정산 → 검수 되돌리기 (inspection의 archive-batch 반대)
    if (action === 'revert-to-inspection') {
      const auth = await authorizeAnyMenuPaths(SETTLEMENT_WRITE_PATHS, { requireEditor: true });
      const allowedCategories = resolveAccessibleProductionCategories(auth, 'settlement', {
        requireEditor: true,
      });
      const scope = buildSettlementScope(auth);
      if (!scope || isProductionScopeEmpty(scope)) {
        return NextResponse.json(
          { message: PRODUCTION_NO_UNIT_MESSAGE },
          { status: 403 }
        );
      }

      const batchId = String(body.batchId || '').trim();
      if (!batchId) {
        return NextResponse.json({ message: '묶음 번호가 필요합니다.' }, { status: 400 });
      }

      const scopeWhere = buildProductionDeptScopeWhere(scope);
      const categoryWhere = productionCategoryWhere(allowedCategories);
      const rows = await prisma.productionRequest.findMany({
        where: {
          AND: [
            { batchId, status: 'VERIFIED', isArchived: true },
            ...(scopeWhere ? [scopeWhere] : []),
            ...(categoryWhere ? [categoryWhere] : []),
          ],
        },
      });
      if (rows.length === 0) {
        return NextResponse.json(
          {
            message:
              '담당 부서 범위의 정산(명세대조) 묶음만 검수로 되돌릴 수 있습니다.',
          },
          { status: 400 }
        );
      }
      if (rows.some((r) => isMasterSettledArchived(r.options))) {
        return NextResponse.json(
          {
            message:
              '정산완료 보관함으로 이동된 묶음은 검수로 되돌릴 수 없습니다.',
          },
          { status: 400 }
        );
      }

      let updated = 0;
      for (const row of rows) {
        const nextOpts = { ...asOptionsRecord(row.options) };
        delete nextOpts.settlementMovedBy;
        delete nextOpts.settlementMovedAt;
        await prisma.productionRequest.update({
          where: { id: row.id },
          data: {
            isArchived: false,
            options: asInputJson(nextOpts),
          },
        });
        updated += 1;
      }

      return NextResponse.json({
        message: `${updated}건을 수령검수 화면으로 되돌렸습니다.`,
        count: updated,
      });
    }

    // 정상 UI는 inspection `archive-batch` 사용.
    // settlement에도 동일 action·메타를 맞춰 두면 경로가 갈라져도 이관자 기록이 비지 않음.
    if (action === 'archive-batch') {
      const auth = await authorizeAnyMenuPaths(SETTLEMENT_WRITE_PATHS, { requireEditor: true });
      const allowedCategories = resolveAccessibleProductionCategories(auth, 'settlement', {
        requireEditor: true,
      });
      const scope = buildSettlementScope(auth);
      if (!scope || isProductionScopeEmpty(scope)) {
        return NextResponse.json(
          { message: PRODUCTION_NO_UNIT_MESSAGE },
          { status: 403 }
        );
      }

      const batchId = String(body.batchId || '').trim();
      if (!batchId) {
        return NextResponse.json({ message: '묶음 번호가 필요합니다.' }, { status: 400 });
      }

      const scopeWhere = buildProductionDeptScopeWhere(scope);
      const categoryWhere = productionCategoryWhere(allowedCategories);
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
          {
            message:
              '담당 부서 범위의 수령완료(VERIFIED) 건만 보관함으로 이동할 수 있습니다.',
          },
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
        message: '해당 발주 묶음이 성공적으로 보관함으로 이관되었습니다.',
        count: updated,
      });
    }

    return NextResponse.json(
      {
        message:
          '지원하지 않는 요청입니다. (inspect | statement-match | clear-statement-item | archive-batch | revert-to-inspection)',
      },
      { status: 400 }
    );
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('[production/dept-master/settlement POST]', error);
    return NextResponse.json({ message: '아카이브 이관 중 오류' }, { status: 500 });
  }
}
