import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import jwt from 'jsonwebtoken';
import prisma from '@/lib/prisma';
import { checkMenuPermission, pickWidestPermissionScope } from './permission-utils';
import {
  resolveTopOrgName,
  canEditTopOrgMarketingAsset,
  getChildUnitNames,
  getChildUnitIds,
  parseSupplyOwnerUnitIds,
} from '@/utils/orgUnits';

import { JWT_SECRET } from '@/lib/jwt';

/** 마케팅 leaf 메뉴 (설계상 API 타깃과 1:1에 가깝게 매핑) */
export const MARKETING_MENU = {
  dashboard: '/marketing/dashboard',
  catalog: '/marketing/distribution/catalog',
  register: '/marketing/distribution/register',
  dept: '/marketing/distribution/dept',
} as const;

/** 제작물 코너 고객사 주소관리 (동일 clients API 공유) */
export const PRODUCTION_CLIENT_ADDRESS = '/production/custom/clients' as const;

/**
 * @deprecated 전 마케팅 OR — leaf별 authorizeMarketing* 사용 권장.
 * 하위 호환·대시보드 등 광역 조회용으로만 유지.
 */
export const MARKETING_MENU_PATHS = [
  '/marketing',
  MARKETING_MENU.dashboard,
  '/marketing/distribution',
  MARKETING_MENU.catalog,
  MARKETING_MENU.register,
  MARKETING_MENU.dept,
];

type MarketingAuthOptions = { requireEditor?: boolean };

/** 물품(items) 조회: catalog·register·dept·dashboard */
export function authorizeMarketingItemsRead(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths(
    [
      MARKETING_MENU.catalog,
      MARKETING_MENU.register,
      MARKETING_MENU.dept,
      MARKETING_MENU.dashboard,
    ],
    options
  );
}

/** 물품 CRUD: catalog(+ dept 종료/강제삭제 UI) */
export function authorizeMarketingItemsWrite(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths(
    [MARKETING_MENU.catalog, MARKETING_MENU.dept],
    { ...options, requireEditor: true }
  );
}

/** 입고(purchases): catalog 입고 + dept 입고대장 */
export function authorizeMarketingPurchasesRead(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths(
    [MARKETING_MENU.catalog, MARKETING_MENU.dept],
    options
  );
}

export function authorizeMarketingPurchasesWrite(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths(
    [MARKETING_MENU.catalog, MARKETING_MENU.dept],
    { ...options, requireEditor: true }
  );
}

/** 고객사 조회: 제작물 client(+ register lite 선택용) */
export function authorizeMarketingClientsRead(options?: {
  requireEditor?: boolean;
  /** lite=지급신청·제작 실배송지 고객사 주소 — register·production apply 접근도 허용 */
  forRegisterLite?: boolean;
}) {
  const { forRegisterLite, ...authOpts } = options || {};
  const paths = forRegisterLite
    ? [
        PRODUCTION_CLIENT_ADDRESS,
        '/production/custom/my-orders/request',
        '/production/custom/dept-master/apply',
        '/production/custom/sign/apply',
        '/production/custom/bind/apply',
        '/production/custom/print/apply',
        MARKETING_MENU.register,
      ]
    : [PRODUCTION_CLIENT_ADDRESS];
  return authorizeAnyMenuPaths(paths, authOpts);
}

/** 고객사 쓰기: 제작물 client */
export function authorizeMarketingClientsWrite(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths([PRODUCTION_CLIENT_ADDRESS], {
    ...options,
    requireEditor: true,
  });
}

/** 고객사 신규 등록: 제작물 client 접근자 전원 (편집자 불필요) */
export function authorizeMarketingClientsCreate(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths([PRODUCTION_CLIENT_ADDRESS], options);
}

/** 지급 이력 조회: register·dept·catalog·dashboard */
export function authorizeMarketingDistributionsRead(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths(
    [
      MARKETING_MENU.register,
      MARKETING_MENU.dept,
      MARKETING_MENU.catalog,
      MARKETING_MENU.dashboard,
    ],
    options
  );
}

/** 지급 신청(POST): register·catalog(카탈로그 신청 버튼) */
export function authorizeMarketingDistributionsApply(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths(
    [MARKETING_MENU.register, MARKETING_MENU.catalog],
    options
  );
}

/** 지급 이력 관리(PATCH/DELETE): register·dept */
export function authorizeMarketingDistributionsManage(options?: MarketingAuthOptions) {
  return authorizeAnyMenuPaths(
    [MARKETING_MENU.register, MARKETING_MENU.dept],
    options
  );
}

const safeArray = (val: any) => {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return val.split(',').map((s: string) => s.trim().replace(/['"\[\]]/g, ''));
    }
  }
  return [val];
};

function normalizePath(menuPath: string) {
  return menuPath.replace(/\/$/, '').toLowerCase();
}

function scopeRank(scope: string) {
  const s = String(scope || 'NONE').toUpperCase();
  if (s === 'TOTAL') return 3;
  if (s === 'DEPT') return 2;
  if (s === 'OWN') return 1;
  return 0;
}

/**
 * 단일 interface 메뉴 경로 권한 검사.
 * - 로그인 필수 (설문/IT QR 공개 링크 예외)
 * - hasAccess 없으면 FORBIDDEN
 * - requireEditor: true 이면 isEditor 없으면 FORBIDDEN_EDIT
 */
export async function authorizeApi(
  menuPath: string,
  options?: { requireEditor?: boolean }
) {
  const cleanPath = normalizePath(menuPath);

  const isSurveyOpenLink =
    cleanPath.includes('/survey/') && !cleanPath.includes('/admin') && !cleanPath.includes('/my-submissions');
  const isItAuditQrLink =
    cleanPath.includes('/equipment/it/master/audit') || cleanPath.includes('/equipment/it/audit');

  const cookieStore = await cookies();
  const token = cookieStore.get('token')?.value;

  if (!token) {
    if (isSurveyOpenLink || isItAuditQrLink) {
      return {
        user: {
          id: 'OPEN_LINK_USER',
          name: '링크 참여자',
          email: 'guest@kpcqa.jp',
          roles: ['GUEST'],
          unit_id: null,
          unit: null,
        },
        permission: {
          hasAccess: true,
          isMaster: false,
          isEditor: true,
          isViewer: true,
          viewScope: 'OWN',
          editScope: 'OWN',
          myRole: 'GUEST',
        },
        unitsList: [] as any[],
        systemConfig: null as any,
        allMenus: [] as any[],
      };
    }
    throw new Error('UNAUTHORIZED');
  }

  let decoded: any;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch {
    if (isSurveyOpenLink || isItAuditQrLink) {
      return {
        user: {
          id: 'OPEN_LINK_USER',
          name: '링크 참여자',
          email: 'guest@kpcqa.jp',
          roles: ['GUEST'],
          unit_id: null,
          unit: null,
        },
        permission: {
          hasAccess: true,
          isMaster: false,
          isEditor: true,
          isViewer: true,
          viewScope: 'OWN',
          editScope: 'OWN',
          myRole: 'GUEST',
        },
        unitsList: [] as any[],
        systemConfig: null as any,
        allMenus: [] as any[],
      };
    }
    throw new Error('UNAUTHORIZED_EXPIRED');
  }

  const user = await prisma.user.findFirst({
    where: { email: { equals: String(decoded.email || ''), mode: 'insensitive' } },
    include: { unit: { include: { parent: true } } },
  });
  if (!user) throw new Error('USER_NOT_FOUND');

  const [allMenus, unitsList, systemConfig] = await Promise.all([
    prisma.interfaceConfig.findMany(),
    prisma.orgUnit.findMany({
      where: { is_deleted: false, is_active: true },
      include: { parent: true },
    }),
    prisma.systemConfig.findUnique({ where: { id: 'global' } }),
  ]);

  const menu = allMenus.find((m) => m.path?.toLowerCase() === cleanPath);

  if (!menu) {
    if (isSurveyOpenLink || isItAuditQrLink) {
      return {
        user,
        permission: {
          hasAccess: true,
          isMaster: false,
          isEditor: true,
          isViewer: true,
          viewScope: 'OWN',
          editScope: 'OWN',
          myRole: 'LV_3',
        },
        unitsList,
        systemConfig,
        allMenus,
      };
    }
    throw new Error('MENU_NOT_CONFIGURED');
  }

  const permission = checkMenuPermission(
    { id: user.id, email: user.email, roles: user.roles, dept_id: user.unit_id, unit: user.unit },
    menu,
    allMenus,
    unitsList
  );

  if (!permission.hasAccess) throw new Error('FORBIDDEN');
  if (options?.requireEditor && !permission.isEditor) throw new Error('FORBIDDEN_EDIT');

  return { user, permission, unitsList, systemConfig, allMenus };
}

/**
 * 여러 interface 경로 중 하나라도 접근/편집 가능하면 통과.
 * (공유 API: items/distributions 등이 여러 L4에서 호출되는 경우)
 *
 * elevateMenuMaster (기본 true): 어느 한 경로의 menu Master여도 전사 Master(TOTAL)로 승격.
 * 장비처럼 경로별 Master가 달라야 하면 false — LV_1만 전역 Master.
 */
export async function authorizeAnyMenuPaths(
  menuPaths: string[],
  options?: { requireEditor?: boolean; elevateMenuMaster?: boolean }
) {
  const elevateMenuMaster = options?.elevateMenuMaster !== false;
  const cookieStore = await cookies();
  const token = cookieStore.get('token')?.value;
  if (!token) throw new Error('UNAUTHORIZED');

  let decoded: any;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch {
    throw new Error('UNAUTHORIZED_EXPIRED');
  }

  const user = await prisma.user.findFirst({
    where: { email: { equals: String(decoded.email || ''), mode: 'insensitive' } },
    include: { unit: { include: { parent: true } } },
  });
  if (!user) throw new Error('USER_NOT_FOUND');

  const [allMenus, unitsList, systemConfig] = await Promise.all([
    prisma.interfaceConfig.findMany(),
    prisma.orgUnit.findMany({
      where: { is_deleted: false, is_active: true },
      include: { parent: true },
    }),
    prisma.systemConfig.findUnique({ where: { id: 'global' } }),
  ]);

  const userForPerm = {
    id: user.id,
    email: user.email,
    roles: user.roles,
    dept_id: user.unit_id,
    unit: user.unit,
  };

  let matchedConfigured = 0;
  const merged = {
    hasAccess: false,
    isMaster: false,
    isEditor: false,
    isViewer: false,
    viewScope: 'NONE',
    editScope: 'NONE',
    myRole: 'LV_3',
  };

  for (const path of menuPaths) {
    const clean = normalizePath(path);
    const menu = allMenus.find((m) => m.path?.toLowerCase() === clean);
    if (!menu) continue;
    matchedConfigured += 1;

    const p = checkMenuPermission(userForPerm, menu, allMenus, unitsList);
    if (p.myRole) merged.myRole = p.myRole;

    // LV_1은 항상 전역 Master. menu Master 승격은 elevateMenuMaster일 때만.
    if (p.myRole === 'LV_1' || (elevateMenuMaster && p.isMaster)) {
      return {
        user,
        permission: {
          hasAccess: true,
          isMaster: true,
          isEditor: true,
          isViewer: true,
          viewScope: 'TOTAL',
          editScope: 'TOTAL',
          myRole: p.myRole,
        },
        unitsList,
        systemConfig,
        allMenus,
      };
    }

    if (p.hasAccess) {
      merged.hasAccess = true;
      merged.isViewer = true;
      if (scopeRank(p.viewScope) > scopeRank(merged.viewScope)) {
        merged.viewScope = p.viewScope;
      }
    }

    if (p.isEditor) {
      merged.isEditor = true;
      // edit_scopes 비어 있으면 TOTAL로 올리지 않음 (UI '제한'과 일치). Task Editor도 동일 Edit Scope 사용
      const rawEditScopes = safeArray(menu.edit_scopes);
      const effectiveEdit =
        rawEditScopes.length === 0
          ? String(p.editScope || 'NONE').toUpperCase()
          : String(p.editScope || 'OWN').toUpperCase();
      if (scopeRank(effectiveEdit) > scopeRank(merged.editScope)) {
        merged.editScope = effectiveEdit;
      }
    }
  }

  if (matchedConfigured === 0) {
    // 메뉴가 DB에 하나도 없으면 LV_1만 통과 (오설정으로 전면 개방 방지)
    const rolesArr = safeArray(user.roles);
    const levelMatch = String(rolesArr[0] || '').match(/\d+/);
    const myRole = levelMatch ? `LV_${levelMatch[0]}` : 'LV_3';
    if (myRole === 'LV_1') {
      return {
        user,
        permission: {
          hasAccess: true,
          isMaster: true,
          isEditor: true,
          isViewer: true,
          viewScope: 'TOTAL',
          editScope: 'TOTAL',
          myRole,
        },
        unitsList,
        systemConfig,
        allMenus,
      };
    }
    throw new Error('MENU_NOT_CONFIGURED');
  }

  if (!merged.hasAccess) throw new Error('FORBIDDEN');
  if (options?.requireEditor && !merged.isEditor) throw new Error('FORBIDDEN_EDIT');

  return { user, permission: merged, unitsList, systemConfig, allMenus };
}

export async function authorizeMarketingApi(options?: { requireEditor?: boolean }) {
  return authorizeAnyMenuPaths(MARKETING_MENU_PATHS, options);
}

/**
 * 장비 범주 코드 → interface 경로 (화면 page.tsx 와 동일 폴백)
 * /equipment/main/{category} → /equipment/main → /equipment
 */
export async function resolveEquipmentMenuPath(categoryCode?: string | null): Promise<string> {
  const code = String(categoryCode || '').trim();
  if (code) {
    const catPath = `/equipment/main/${code}`;
    const found = await prisma.interfaceConfig.findUnique({
      where: { path: catPath },
      select: { path: true },
    });
    if (found?.path) return found.path;
  }
  const main = await prisma.interfaceConfig.findUnique({
    where: { path: '/equipment/main' },
    select: { path: true },
  });
  if (main?.path) return main.path;
  return '/equipment';
}

/**
 * 장비 API 권한.
 * - categoryCode 있으면 해당 범주 메뉴만 검사 (화면과 동일). 쓰기는 범주 필수.
 * - 없으면 /equipment* 중 하나라도 조회 가능하면 통과. menu Master를 전사 Master로 올리지 않음.
 */
export async function authorizeEquipmentApi(options?: {
  requireEditor?: boolean;
  categoryCode?: string | null;
}) {
  const category = String(options?.categoryCode || '').trim();

  // 쓰기는 반드시 대상 범주 메뉴 기준 (한 범주 Master ≠ 전체 Master)
  if (options?.requireEditor) {
    if (!category) throw new Error('FORBIDDEN_EDIT');
    const path = await resolveEquipmentMenuPath(category);
    return authorizeApi(path, { requireEditor: true });
  }

  if (category) {
    const path = await resolveEquipmentMenuPath(category);
    return authorizeApi(path);
  }

  const menus = await prisma.interfaceConfig.findMany({ select: { path: true } });
  const paths = menus
    .map((m) => m.path)
    .filter((p): p is string => !!p && normalizePath(p).startsWith('/equipment'));
  const fallback = ['/equipment', '/equipment/main'];
  return authorizeAnyMenuPaths(paths.length > 0 ? paths : fallback, {
    elevateMenuMaster: false,
  });
}

/**
 * 대시보드(activeOnly)용: 접근 가능한 장비 범주 코드 목록.
 * - `/equipment/main/{code}` 메뉴에 등록된 코드만 (DB 잔존 `기본`/`a`/`window` 등 제외)
 * - LV_1 → 메뉴에 있는 전체 범주 코드
 * - 그 외 → Access 있는 범주 코드만
 */
export function listAccessibleEquipmentCategoryCodes(
  auth: Awaited<ReturnType<typeof authorizeEquipmentApi>>
): string[] {
  const isLv1 = auth.permission.myRole === 'LV_1';

  const userForPerm = {
    id: auth.user.id,
    email: auth.user.email,
    roles: auth.user.roles,
    dept_id: auth.user.unit_id,
    unit: auth.user.unit,
  };

  const codes: string[] = [];
  for (const menu of auth.allMenus || []) {
    const path = normalizePath(String(menu.path || ''));
    const m = path.match(/^\/equipment\/main\/([^/]+)$/);
    if (!m) continue;
    if (isLv1) {
      codes.push(m[1]);
      continue;
    }
    const p = checkMenuPermission(userForPerm, menu, auth.allMenus, auth.unitsList);
    if (p.hasAccess) codes.push(m[1]);
  }
  return codes;
}

export type OrgUnitRef = {
  unitId?: string | null;
  deptName?: string | null;
};

function normalizeOrgUnitRef(
  ref: string | null | undefined | OrgUnitRef
): { unitId: string; deptName: string } {
  if (ref != null && typeof ref === 'object') {
    return {
      unitId: String(ref.unitId || '').trim(),
      deptName: String(ref.deptName || '').trim(),
    };
  }
  return { unitId: '', deptName: String(ref || '').trim() };
}

/**
 * 장비 department 기준 편집 스코프 (EquipmentClient FE와 동일)
 * - unit_id 있으면 editable unit ids에 포함되는지 우선
 * - unit_id null이면 department 명칭 폴백
 * - Organization(최상위) 자산: LV_1 제외 GLOBAL_MGMT(+직속 하위)만 (TOTAL이어도 동일)
 * - TOTAL / Master / LV_1 → (최상위 제외) 전체
 * - DEPT → 내 unit + (HQ인 경우) 직속 하위
 */
export function assertCanEditEquipmentDepartment(
  auth: Awaited<ReturnType<typeof authorizeEquipmentApi>>,
  departmentOrRef: string | null | undefined | OrgUnitRef,
  options?: { requireEditor?: boolean }
) {
  const { user, permission, unitsList, systemConfig } = auth;
  if (permission.isMaster || permission.myRole === 'LV_1') return;
  const needEditor = options?.requireEditor !== false;
  if (needEditor) {
    if (!permission.isEditor) throw new Error('FORBIDDEN_EDIT');
  } else if (!permission.hasAccess && !permission.isEditor) {
    throw new Error('FORBIDDEN');
  }

  const { unitId, deptName: dept } = normalizeOrgUnitRef(departmentOrRef);
  const myDept = user.unit?.unit_name || '';
  const myUnitId = String(user.unit_id || '').trim();
  const myHq = (user.unit as any)?.parent?.unit_name as string | undefined;
  const topOrg = resolveTopOrgName(unitsList);
  const topOrgId = topOrg
    ? String(unitsList?.find((u: any) => String(u.unit_name || '').trim() === topOrg)?.id || '').trim()
    : '';
  const mgmtDept = systemConfig?.global_mgmt_dept;

  const isTopOrgAsset =
    (!!unitId && !!topOrgId && unitId === topOrgId) || (!!topOrg && !!dept && dept === topOrg);

  // Organization 자산 → settings GLOBAL_MGMT(+하위)만
  if (isTopOrgAsset) {
    if (
      canEditTopOrgMarketingAsset({
        ownerDept: dept || topOrg,
        topOrgName: topOrg,
        myUnitName: myDept,
        myHqName: myHq,
        myUnitId,
        globalMgmtDept: mgmtDept,
        units: unitsList,
      })
    ) {
      return;
    }
    throw new Error('FORBIDDEN_EDIT');
  }

  const scope = permission.isEditor
    ? String(permission.editScope || 'NONE').toUpperCase()
    : pickWidestPermissionScope([
        String((permission as { viewScope?: string }).viewScope || 'NONE'),
        String(permission.editScope || 'NONE'),
      ]);
  // 레거시 미지정(빈 department·unit_id) — TOTAL만 정리 허용
  if (!unitId && !dept) {
    if (scope === 'TOTAL') return;
    throw new Error('FORBIDDEN_EDIT');
  }
  if (scope === 'TOTAL') return;
  if (scope === 'DEPT') {
    if (unitId) {
      if (myUnitId && unitId === myUnitId) return;
      const childIds = getChildUnitIds(myUnitId || null, unitsList);
      if (childIds.includes(unitId)) return;
      throw new Error('FORBIDDEN_EDIT');
    }
    if (myDept && dept === myDept) return;
    const childNames = getChildUnitNames(myDept, myUnitId || null, unitsList);
    if (dept && childNames.includes(dept)) return;
    throw new Error('FORBIDDEN_EDIT');
  }
  throw new Error('FORBIDDEN_EDIT');
}

/**
 * 물품 owner_dept 기준 편집 스코프 (Catalog FE와 동일)
 * - owner_unit_id 우선, 없으면 명칭 폴백
 * - Organization(최상위) 자산: LV_1 제외 global_mgmt_dept만 (TOTAL이어도 동일)
 * - 그 외: TOTAL → 전체 / DEPT·OWN → 본인 소속 + (센터면) 상위 HQ
 * - HQ가 하위 센터 자산을 편집하진 않음 (지급 신청만)
 */
export function assertCanEditOwnerDept(
  auth: Awaited<ReturnType<typeof authorizeAnyMenuPaths>>,
  ownerDeptOrRef: string | null | undefined | OrgUnitRef
) {
  const { user, permission, unitsList, systemConfig } = auth;
  if (permission.isMaster || permission.myRole === 'LV_1') return;
  if (!permission.isEditor) throw new Error('FORBIDDEN_EDIT');

  const { unitId: ownerUnitId, deptName: ownerDept } = normalizeOrgUnitRef(ownerDeptOrRef);
  const myCenter = user.unit?.unit_name;
  const myUnitId = String(user.unit_id || '').trim();
  const myHq = (user.unit as any)?.parent?.unit_name as string | undefined;
  const myHqId = String(
    (user.unit as any)?.parent?.id ||
      unitsList?.find((u: any) => String(u.id || '').trim() === myUnitId)?.parent_id ||
      ''
  ).trim();
  const topOrg = resolveTopOrgName(unitsList);
  const topOrgId = topOrg
    ? String(unitsList?.find((u: any) => String(u.unit_name || '').trim() === topOrg)?.id || '').trim()
    : '';
  const mgmtDept = systemConfig?.global_mgmt_dept;

  const isTopOrgAsset =
    (!!ownerUnitId && !!topOrgId && ownerUnitId === topOrgId) ||
    (!!topOrg && !!ownerDept && ownerDept === topOrg);

  // Organization 자산 CRUD → settings GLOBAL_MGMT만
  if (isTopOrgAsset) {
    if (
      canEditTopOrgMarketingAsset({
        ownerDept: ownerDept || topOrg,
        topOrgName: topOrg,
        myUnitName: myCenter,
        myHqName: myHq,
        myUnitId,
        globalMgmtDept: mgmtDept,
        units: unitsList,
      })
    ) {
      return;
    }
    throw new Error('FORBIDDEN_EDIT');
  }

  const scope = String(permission.editScope || 'NONE').toUpperCase();
  if (scope === 'TOTAL') return;

  // 본인 소속 + Center면 상위 HQ (HQ→하위센터 편집 불가 — 지급 신청만)
  if (ownerUnitId) {
    if (myUnitId && ownerUnitId === myUnitId) return;
    if (myHqId && ownerUnitId === myHqId) return;
    throw new Error('FORBIDDEN_EDIT');
  }
  if (ownerDept && ownerDept === myCenter) return;
  if (ownerDept && myHq && ownerDept === myHq) return;

  throw new Error('FORBIDDEN_EDIT');
}

/**
 * 소모품 다중 owner_dept — owner_unit_ids 우선, 레거시 '전사'만 예외
 */
export function assertSupplyOwnerDeptsEditable(
  auth: any,
  ownerDepts: string[],
  ownerUnitIds?: unknown
) {
  if (auth.permission?.isMaster || auth.permission?.myRole === 'LV_1') return;
  const ids = parseSupplyOwnerUnitIds(ownerUnitIds);
  if (ids.length > 0) {
    for (const id of ids) {
      assertCanEditOwnerDept(auth, { unitId: id, deptName: null });
    }
    return;
  }
  if (!ownerDepts.length) throw new Error('FORBIDDEN_EDIT');
  for (const ownerDept of ownerDepts) {
    if (ownerDept === '전사') continue;
    assertCanEditOwnerDept(auth, ownerDept);
  }
}

export function authErrorToResponse(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  switch (msg) {
    case 'UNAUTHORIZED':
    case 'UNAUTHORIZED_EXPIRED':
    case 'USER_NOT_FOUND':
      return NextResponse.json({ error: '로그인 후 이용할 수 있습니다.' }, { status: 401 });
    case 'FORBIDDEN':
      return NextResponse.json(
        { error: '해당 메뉴에 대한 접근 권한이 없습니다.' },
        { status: 403 }
      );
    case 'FORBIDDEN_EDIT':
      return NextResponse.json(
        { error: '편집/등록 권한이 없거나, 해당 부서 자산에 대한 권한이 없습니다.' },
        { status: 403 }
      );
    case 'FORBIDDEN_ADMIN':
      return NextResponse.json(
        { error: '조직 관리 권한이 없습니다. (LV_1 필요)' },
        { status: 403 }
      );
    case 'MENU_NOT_CONFIGURED':
      return NextResponse.json(
        { error: '메뉴 권한이 설정되지 않았습니다. 관리자에게 문의하세요.' },
        { status: 403 }
      );
    default:
      console.error('[authErrorToResponse]', msg);
      return NextResponse.json({ error: '권한 확인 중 오류가 발생했습니다.' }, { status: 500 });
  }
}

/**
 * 로그인 세션만 검증 (메뉴 권한 불문). units 등 공통 조회용.
 * 토큰 없으면 null (throw 안 함).
 * @param bearerToken 쿠키 없을 때 Authorization Bearer / body accessToken 폴백 (모바일 HTTP)
 */
export async function tryGetSessionUser(bearerToken?: string | null) {
  const cookieStore = await cookies();
  const token = cookieStore.get('token')?.value || String(bearerToken || '').trim();
  if (!token) return null;

  let decoded: any;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch {
    return null;
  }

  const user = await prisma.user.findFirst({
    where: { email: { equals: String(decoded.email || ''), mode: 'insensitive' } },
    include: { unit: { include: { parent: true } } },
  });
  return user;
}

/** 로그인 필수 */
export async function requireSessionUser() {
  const cookieStore = await cookies();
  const token = cookieStore.get('token')?.value;
  if (!token) throw new Error('UNAUTHORIZED');

  let decoded: any;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch {
    throw new Error('UNAUTHORIZED_EXPIRED');
  }

  const user = await prisma.user.findFirst({
    where: { email: { equals: String(decoded.email || ''), mode: 'insensitive' } },
    include: { unit: { include: { parent: true } } },
  });
  if (!user) throw new Error('USER_NOT_FOUND');
  return user;
}

function roleLevel(roles: unknown): string {
  const arr = safeArray(roles);
  for (const r of arr) {
    const m = String(r).match(/(\d+)/);
    if (m) return `LV_${m[1]}`;
  }
  return 'LV_3';
}

/** 조직 CRUD 등 — LV_1만 */
export async function requireLv1SessionUser() {
  const user = await requireSessionUser();
  if (roleLevel(user.roles) !== 'LV_1') throw new Error('FORBIDDEN_ADMIN');
  return user;
}

/** admin/* API 공통 — LV_1 세션 필수 */
export async function authorizeAdminApi() {
  return requireLv1SessionUser();
}
