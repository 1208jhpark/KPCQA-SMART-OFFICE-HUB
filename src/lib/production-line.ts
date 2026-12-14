/** 제작 라인(부서 마스터 통합 / 분류별 분리) — URL ↔ category 고정 */

import { checkMenuPermission } from '@/lib/permission-utils';

export type ProductionLineId = 'dept-master' | 'sign' | 'bind' | 'print';

export type ProductionLineLeaf =
  | 'apply'
  | 'order'
  | 'history'
  | 'inspection'
  | 'settlement'
  | 'archive';

/** null = 전 분류, 문자열 = 해당 category만 */
export const PRODUCTION_LINE_CATEGORY: Record<ProductionLineId, string | null> = {
  /** 현판·제본·기타는 분리 라인으로 이관 — dept-master는 사무용품만 */
  'dept-master': 'OFFICE_SUPPLIES',
  sign: 'SIGN',
  bind: 'JEBON',
  print: 'PRINT',
};

export const PRODUCTION_LINE_LABEL: Record<ProductionLineId, string> = {
  'dept-master': '사무용품',
  sign: '현판/명판/상패',
  bind: '제본',
  print: '기타 제작물',
};

export const PRODUCTION_LINE_IDS: ProductionLineId[] = [
  'dept-master',
  'sign',
  'bind',
  'print',
];

/** 분리 라인만 (dept-master 제외) — URL 세그먼트 순서 중요: 긴/구체적 경로 우선 */
const CATEGORY_LINES: ProductionLineId[] = ['sign', 'bind', 'print'];

export function resolveProductionLine(pathname: string | null | undefined): ProductionLineId {
  const p = String(pathname || '');
  for (const line of CATEGORY_LINES) {
    if (p.includes(`/production/custom/${line}`)) return line;
  }
  return 'dept-master';
}

export function productionLineBase(line: ProductionLineId): string {
  return `/production/custom/${line}`;
}

export function productionLinePath(line: ProductionLineId, leaf: ProductionLineLeaf): string {
  return `${productionLineBase(line)}/${leaf}`;
}

export function productionLineLockedCategory(pathname: string | null | undefined): string | null {
  const p = String(pathname || '');
  /** admin 대시보드·보관함 등은 전 분류 유지 — dept-master URL만 사무용품 고정 */
  if (p.includes('/production/custom/admin')) return null;
  const line = resolveProductionLine(pathname);
  if (line === 'dept-master' && !p.includes('/production/custom/dept-master')) {
    return null;
  }
  return PRODUCTION_LINE_CATEGORY[line];
}

/** Interface / API Access 허용 경로 — dept-master + 분류 라인 동일 leaf */
export function productionDeptFamilyPaths(leaf?: ProductionLineLeaf): string[] {
  const leaves: ProductionLineLeaf[] = leaf
    ? [leaf]
    : ['apply', 'order', 'history', 'inspection', 'settlement', 'archive'];
  return PRODUCTION_LINE_IDS.flatMap((line) =>
    leaves.map((l) => productionLinePath(line, l))
  );
}

/** category → 라인 (발주 후 inspection redirect 등) */
export function productionLineIdForCategory(
  category: string | null | undefined
): ProductionLineId {
  const cat = String(category || '').trim().toUpperCase();
  if (cat === 'SIGN') return 'sign';
  if (cat === 'JEBON') return 'bind';
  if (cat === 'PRINT') return 'print';
  return 'dept-master';
}

export function productionInspectionPathForCategory(
  category: string | null | undefined
): string {
  return productionLinePath(productionLineIdForCategory(category), 'inspection');
}

type ProductionAuthLike = {
  user: {
    id?: string;
    email?: string | null;
    roles?: unknown;
    unit_id?: string | null;
    unit?: unknown;
  };
  permission?: {
    isMaster?: boolean;
    myRole?: string;
  };
  allMenus?: Array<{ path?: string | null }>;
  unitsList?: unknown[];
};

/**
 * 해당 leaf 메뉴 권한이 있는 라인의 category 목록.
 * - 기본: Access 있는 라인 (조회·신청)
 * - requireEditor: Edit 있는 라인만 (발주·검수·정산 쓰기) — 라인별 Edit 분리 유지
 * null = 전체 허용(LV_1·메뉴 Master), [] = 해당 leaf 권한 없음.
 */
export function resolveAccessibleProductionCategories(
  auth: ProductionAuthLike,
  leaf: ProductionLineLeaf,
  options?: { requireEditor?: boolean }
): string[] | null {
  if (auth.permission?.myRole === 'LV_1' || auth.permission?.isMaster) {
    return null;
  }
  const needEditor = Boolean(options?.requireEditor);
  const menus = Array.isArray(auth.allMenus) ? auth.allMenus : [];
  const units = Array.isArray(auth.unitsList) ? auth.unitsList : [];
  const userForPerm = {
    id: auth.user?.id,
    email: auth.user?.email,
    roles: auth.user?.roles,
    dept_id: auth.user?.unit_id,
    unit: auth.user?.unit,
  };
  const normalize = (p: string) => String(p || '').replace(/\/$/, '').toLowerCase();
  /** 경영 dashboard/archive Access → 부서 공용 API에서도 전 분류 조회 허용 */
  if (!needEditor) {
    for (const adminPath of [
      '/production/custom/admin/dashboard',
      '/production/custom/admin/archive',
    ]) {
      const menu = menus.find((m) => normalize(String(m.path || '')) === normalize(adminPath));
      if (!menu) continue;
      if (checkMenuPermission(userForPerm, menu, menus, units).hasAccess) {
        return null;
      }
    }
  }
  const allowed: string[] = [];
  for (const line of PRODUCTION_LINE_IDS) {
    const menuPath = productionLinePath(line, leaf);
    const menu = menus.find(
      (m) => normalize(String(m.path || '')) === normalize(menuPath)
    );
    if (!menu) continue;
    const p = checkMenuPermission(userForPerm, menu, menus, units);
    if (needEditor) {
      if (!p.isEditor) continue;
    } else if (!p.hasAccess) {
      continue;
    }
    const cat = PRODUCTION_LINE_CATEGORY[line];
    if (cat) allowed.push(cat);
  }
  return allowed;
}

/** Prisma where 조각 — null이면 분류 제한 없음 */
export function productionCategoryWhere(
  allowed: string[] | null
): { category: { in: string[] } } | undefined {
  if (allowed === null) return undefined;
  return { category: { in: allowed } };
}

export function isProductionCategoryAllowed(
  allowed: string[] | null,
  category: string | null | undefined
): boolean {
  if (allowed === null) return true;
  const cat = String(category || '').trim().toUpperCase();
  return allowed.includes(cat);
}
