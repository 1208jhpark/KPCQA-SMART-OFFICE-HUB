import { getChildUnitIds, getChildUnitNames } from '@/utils/orgUnits';

/** authorizeApi 반환과 호환되는 최소 형태 */
export type BusinessCardDeptAuth = {
  user: {
    unit_id?: string | null;
    unit?: {
      id?: string | null;
      unit_name?: string | null;
      parent?: { unit_name?: string | null } | null;
    } | null;
  };
  permission: {
    isMaster?: boolean;
    myRole?: string | null;
    viewScope?: string | null;
    editScope?: string | null;
  };
  unitsList?: Array<{
    id: string;
    unit_name?: string | null;
    parent_id?: string | null;
    [key: string]: unknown;
  }>;
};

export type BusinessCardDeptScope = {
  isTotal: boolean;
  allowedUnitIds: string[];
  allowedUnitNames: string[];
  myUnitId: string;
  myUnitName: string;
  myDeptHead: string;
};

export type BusinessCardDeptRow = {
  unitId?: string | null;
  deptName?: string | null;
  deptHead?: string | null;
};

/** 로그인 사용자 소속 + view/edit 스코프 → 열람·수정 가능 조직 */
export function resolveBusinessCardDeptScope(auth: BusinessCardDeptAuth): BusinessCardDeptScope {
  const user = auth.user;
  const myUnitId = String(user.unit_id || user.unit?.id || '').trim();
  const myUnitName = String(user.unit?.unit_name || '').trim();
  const myDeptHead = String(user.unit?.parent?.unit_name || '').trim();
  const unitsList = auth.unitsList || [];

  const view = String(auth.permission.viewScope || '').toUpperCase();
  const edit = String(auth.permission.editScope || '').toUpperCase();
  const isTotal =
    Boolean(auth.permission.isMaster) ||
    auth.permission.myRole === 'LV_1' ||
    view === 'TOTAL' ||
    edit === 'TOTAL';

  if (isTotal) {
    return {
      isTotal: true,
      allowedUnitIds: [],
      allowedUnitNames: [],
      myUnitId,
      myUnitName,
      myDeptHead,
    };
  }

  const childIds = getChildUnitIds(myUnitId || null, unitsList as any);
  const childNames = getChildUnitNames(myUnitName || null, myUnitId || null, unitsList as any);
  const allowedUnitIds = Array.from(new Set([myUnitId, ...childIds].filter(Boolean)));
  const allowedUnitNames = Array.from(
    new Set([myUnitName, myDeptHead, ...childNames].filter(Boolean))
  );

  return {
    isTotal: false,
    allowedUnitIds,
    allowedUnitNames,
    myUnitId,
    myUnitName,
    myDeptHead,
  };
}

export function rowInBusinessCardDeptScope(
  row: BusinessCardDeptRow,
  scope: BusinessCardDeptScope
): boolean {
  if (scope.isTotal) return true;
  const uid = String(row.unitId || '').trim();
  if (uid) return scope.allowedUnitIds.includes(uid);
  // 레거시 unitId 없음 → 본부/센터 명칭 폴백
  const dn = String(row.deptName || '').trim();
  const dh = String(row.deptHead || '').trim();
  if (dn && scope.allowedUnitNames.includes(dn)) return true;
  if (dh && scope.myUnitName && dh === scope.myUnitName) return true;
  return false;
}

export function assertRowInBusinessCardDeptScope(
  row: BusinessCardDeptRow,
  scope: BusinessCardDeptScope
) {
  if (!rowInBusinessCardDeptScope(row, scope)) throw new Error('FORBIDDEN');
}

/** Prisma where: 부서 신청 + 스코프 */
export function businessCardDeptListWhere(scope: BusinessCardDeptScope, applicantType = '부서') {
  if (scope.isTotal) return { applicantType };
  if (scope.allowedUnitIds.length === 0 && scope.allowedUnitNames.length === 0) {
    return { applicantType, id: '__none__' };
  }
  const or: Array<Record<string, unknown>> = [];
  if (scope.allowedUnitIds.length > 0) {
    or.push({ unitId: { in: scope.allowedUnitIds } });
  }
  if (scope.allowedUnitNames.length > 0) {
    or.push({
      AND: [{ OR: [{ unitId: null }, { unitId: '' }] }, { deptName: { in: scope.allowedUnitNames } }],
    });
    or.push({
      AND: [{ OR: [{ unitId: null }, { unitId: '' }] }, { deptHead: { in: scope.allowedUnitNames } }],
    });
  }
  return { applicantType, OR: or };
}

/** 생성/수정 시 unitId가 스코프 안인지 검증 후 확정 unitId 반환 */
export function resolveScopedBusinessCardUnitId(
  scope: BusinessCardDeptScope,
  requestedUnitId: string | null,
  bodyDeptName: string
): string | null {
  if (scope.isTotal) {
    return requestedUnitId || scope.myUnitId || null;
  }
  if (!scope.myUnitId && scope.allowedUnitIds.length === 0) {
    throw new Error('FORBIDDEN');
  }
  const req = String(requestedUnitId || '').trim();
  if (req) {
    if (!scope.allowedUnitIds.includes(req)) throw new Error('FORBIDDEN');
    return req;
  }
  if (scope.myUnitId) return scope.myUnitId;
  const dn = String(bodyDeptName || '').trim();
  if (dn && scope.allowedUnitNames.includes(dn)) return null;
  throw new Error('FORBIDDEN');
}
