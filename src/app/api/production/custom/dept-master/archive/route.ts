import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  authorizeAnyMenuPaths,
  authErrorToResponse,
} from '@/lib/server-auth-guard';
import {
  buildProductionDeptScopeWhere,
  isProductionScopeEmpty,
  PRODUCTION_NO_UNIT_MESSAGE,
  resolveProductionDeptScopeFromAuth,
  withProductionDeptDisplayNames,
} from '@/lib/production-dept-scope';
import {
  productionCategoryWhere,
  productionDeptFamilyPaths,
  resolveAccessibleProductionCategories,
} from '@/lib/production-line';

export const dynamic = 'force-dynamic';

const READ_PATHS = [
  ...productionDeptFamilyPaths(),
  '/production/custom/admin/dashboard',
  '/production/custom/admin/archive',
];

function asOptionsRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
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

/** [GET] 마스터 정산완료 이관 후 부서 보관함 (조회 전용) */
export async function GET() {
  try {
    const auth = await authorizeAnyMenuPaths(READ_PATHS);

    const scope = resolveProductionDeptScopeFromAuth(auth, 'view');
    if (!scope) {
      return NextResponse.json({ error: PRODUCTION_NO_UNIT_MESSAGE }, { status: 403 });
    }

    const allowedCategories = resolveAccessibleProductionCategories(
      auth,
      'archive'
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
        const archivedAt = items.reduce((max, i) => {
          const opts = asOptionsRecord(i.options);
          const settledRaw = opts.masterSettledArchivedAt;
          const settledT = settledRaw ? new Date(String(settledRaw)).getTime() : 0;
          const t =
            Number.isFinite(settledT) && settledT > 0
              ? settledT
              : new Date(i.updatedAt || i.createdAt).getTime();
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
      .filter((b) => b.masterSettledArchived)
      .sort((a, b) => {
        const ta = a.dispatchedAt
          ? new Date(a.dispatchedAt).getTime()
          : a.archivedAt
            ? new Date(a.archivedAt).getTime()
            : 0;
        const tb = b.dispatchedAt
          ? new Date(b.dispatchedAt).getTime()
          : b.archivedAt
            ? new Date(b.archivedAt).getTime()
            : 0;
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
    console.error('[production/dept-master/archive GET]', error);
    return NextResponse.json({ error: '보관함 조회 실패' }, { status: 500 });
  }
}
