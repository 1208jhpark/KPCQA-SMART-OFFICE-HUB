/**
 * 제작물 부서 스코프 — OrgUnit.id 우선, unitId 없는 레거시만 deptName 폴백.
 * admin/units 에서 조직명만 바꿔도 id가 같으면 필터·권한이 따라갑니다.
 *
 * LV_1: authorize 가드가 TOTAL로 승격해도 로그인 부서 보드만 (부서 없으면 null).
 */

import prisma from '@/lib/prisma';

export type ProductionScopeUnit = { id: string; unit_name: string };

export type ProductionDeptScope = {
  myUnit: ProductionScopeUnit;
  scopeUnits: ProductionScopeUnit[];
  scopeNames: string[];
  viewScope: string;
};

export type ProductionScopeAuth = {
  user: { unit?: { id: string; unit_name: string } | null };
  unitsList?: unknown[];
  permission: {
    viewScope?: string;
    editScope?: string;
    myRole?: string;
    isMaster?: boolean;
  };
};

/** 소속 미설정 — 스케줄러·주차권 등과 동일 문구 */
export const PRODUCTION_NO_UNIT_MESSAGE = '소속 정보가 없습니다.';

/**
 * 제작 부서 보드용 스코프 키.
 * - LV_1: 항상 DEPT(본인 부서+직계 하위) — auth TOTAL 승격 무시
 * - 메뉴 Master 쓰기: TOTAL
 * - 그 외: Interface view/editScope
 */
export function productionEffectiveDeptScopeKey(
  permission: ProductionScopeAuth['permission'],
  mode: 'view' | 'write'
): string {
  if (permission?.myRole === 'LV_1') return 'DEPT';
  if (mode === 'write' && permission?.isMaster) return 'TOTAL';
  if (mode === 'write') {
    return String(permission?.editScope || permission?.viewScope || 'DEPT').toUpperCase();
  }
  return String(permission?.viewScope || 'DEPT').toUpperCase();
}

export function resolveProductionScopeFromUnits(
  myUnit: { id: string; unit_name: string },
  allUnits: Array<{ id: string; unit_name: string; parent_id: string | null }>,
  viewScopeRaw: string
): ProductionDeptScope {
  const viewScope = String(viewScopeRaw || 'DEPT').toUpperCase();
  const scopeUnits: ProductionScopeUnit[] = [];
  const seen = new Set<string>();

  const push = (u: { id: string; unit_name: string } | null | undefined) => {
    if (!u?.id || !u.unit_name || seen.has(u.id)) return;
    seen.add(u.id);
    scopeUnits.push({ id: u.id, unit_name: u.unit_name });
  };

  push({ id: myUnit.id, unit_name: myUnit.unit_name });

  if (viewScope === 'DEPT') {
    allUnits
      .filter((u) => u.parent_id === myUnit.id)
      .sort((a, b) => a.unit_name.localeCompare(b.unit_name, 'ko'))
      .forEach((c) => push(c));
  } else if (viewScope === 'TOTAL') {
    const children: ProductionScopeUnit[] = [];
    const walk = (parentId: string) => {
      allUnits
        .filter((u) => u.parent_id === parentId)
        .forEach((c) => {
          children.push({ id: c.id, unit_name: c.unit_name });
          walk(c.id);
        });
    };
    walk(myUnit.id);
    children
      .sort((a, b) => a.unit_name.localeCompare(b.unit_name, 'ko'))
      .forEach((c) => push(c));
  }

  return {
    myUnit: { id: myUnit.id, unit_name: myUnit.unit_name },
    scopeUnits,
    scopeNames: scopeUnits.map((u) => u.unit_name),
    viewScope,
  };
}

/** null = 소속 미설정 */
export function resolveProductionDeptScopeFromAuth(
  auth: ProductionScopeAuth,
  mode: 'view' | 'write'
): ProductionDeptScope | null {
  const myUnit = auth.user?.unit;
  if (!myUnit?.id || !myUnit.unit_name) return null;

  const allUnits = (auth.unitsList || []).map((u: any) => ({
    id: u.id as string,
    unit_name: u.unit_name as string,
    parent_id: (u.parent_id ?? null) as string | null,
  }));

  return resolveProductionScopeFromUnits(
    { id: myUnit.id, unit_name: myUnit.unit_name },
    allUnits,
    productionEffectiveDeptScopeKey(auth.permission, mode)
  );
}

export type ProductionDeptRowRef = {
  unitId?: string | null;
  deptName?: string | null;
};

/** Prisma where: 스코프 내 제작 신청 (unitId 우선) */
export function buildProductionDeptScopeWhere(
  scope: ProductionDeptScope
): Record<string, unknown> | null {
  if (scope.viewScope === 'NONE') return null;
  const scopeIds = scope.scopeUnits.map((u) => u.id).filter(Boolean);
  if (scopeIds.length === 0 && scope.scopeNames.length === 0) return null;

  const orClauses: Record<string, unknown>[] = [];
  if (scopeIds.length > 0) {
    orClauses.push({ unitId: { in: scopeIds } });
  }
  if (scope.scopeNames.length > 0) {
    orClauses.push({
      AND: [{ unitId: null }, { deptName: { in: scope.scopeNames } }],
    });
  }
  if (orClauses.length === 0) return null;
  return { OR: orClauses };
}

export function assertProductionRowInDeptScope(
  scope: ProductionDeptScope | null | undefined,
  row: ProductionDeptRowRef
): boolean {
  if (!scope || scope.viewScope === 'NONE') return false;
  const scopeIds = new Set(scope.scopeUnits.map((u) => u.id).filter(Boolean));
  const unitId = String(row.unitId || '').trim();
  if (unitId) return scopeIds.has(unitId);
  if (scopeIds.size === 0 && scope.scopeNames.length === 0) return false;
  return scope.scopeNames.includes(String(row.deptName || '').trim());
}

export function isProductionScopeEmpty(scope: ProductionDeptScope | null | undefined): boolean {
  if (!scope || scope.viewScope === 'NONE') return true;
  return scope.scopeUnits.length === 0 && scope.scopeNames.length === 0;
}

/** 표시용: 현재 OrgUnit 명칭 우선 (개명 반영), 없으면 신청 스냅샷 */
export function overlayProductionDeptDisplay<
  T extends { unitId?: string | null; deptName?: string | null; deptHead?: string | null },
>(
  rows: T[],
  unitById: Map<string, { unit_name: string; parent_name?: string | null }>
): T[] {
  return rows.map((r) => {
    const id = String(r.unitId || '').trim();
    if (!id) return r;
    const u = unitById.get(id);
    if (!u) return r;
    return {
      ...r,
      deptName: u.unit_name || r.deptName,
      deptHead: u.parent_name || r.deptHead,
    };
  });
}

export async function loadProductionUnitDisplayMap(
  unitIds: Array<string | null | undefined>
): Promise<Map<string, { unit_name: string; parent_name?: string | null }>> {
  const ids = [...new Set(unitIds.map((id) => String(id || '').trim()).filter(Boolean))];
  const map = new Map<string, { unit_name: string; parent_name?: string | null }>();
  if (ids.length === 0) return map;
  const rows = await prisma.orgUnit.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      unit_name: true,
      parent: { select: { unit_name: true } },
    },
  });
  for (const r of rows) {
    map.set(r.id, {
      unit_name: r.unit_name,
      parent_name: r.parent?.unit_name ?? null,
    });
  }
  return map;
}

export async function withProductionDeptDisplayNames<
  T extends { unitId?: string | null; deptName?: string | null; deptHead?: string | null },
>(rows: T[]): Promise<T[]> {
  const map = await loadProductionUnitDisplayMap(rows.map((r) => r.unitId));
  return overlayProductionDeptDisplay(rows, map);
}
