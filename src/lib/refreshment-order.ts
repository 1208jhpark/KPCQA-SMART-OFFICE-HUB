export const REFRESHMENT_STATUS_PATH = '/production/refreshments/status';
export const REFRESHMENT_DEPT_PATH = '/production/refreshments/dept';

/** 진행보드 「경영기획센터 결제대기」 — admin/units 조직코드 */
export const REFRESHMENT_PAY_UNIT_CODES = ['PMD', 'PMC'] as const;

export function isRefreshmentPayUnitCode(code: unknown): boolean {
  const normalized = String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return (REFRESHMENT_PAY_UNIT_CODES as readonly string[]).includes(normalized);
}

/** QUEUED 순번대기 → READY 진행보드 신청대기 → STARTED → CART_DONE → ORDERED */
export type RefreshmentStatus = 'QUEUED' | 'READY' | 'STARTED' | 'CART_DONE' | 'ORDERED';
export type RefreshmentAction = 'queue' | 'start' | 'cart' | 'order' | 'undo';

export type RefreshmentOrderRow = {
  id: string;
  year: number;
  month: number;
  unitId: string;
  unitName: string;
  status: RefreshmentStatus;
  startedByName: string;
  startedAt: string;
  cartByName: string;
  cartAt: string | null;
  orderedByName: string;
  orderedAt: string | null;
  /** 순번 등록 시각 — 대기보드 정렬 기준 */
  createdAt: string;
  /** 주문완료 이후 다른 센터가 시작했는지 — 주문완료 취소 불가 */
  followed?: boolean;
};

export type RefreshmentGroup = {
  id: string;
  name: string;
  centers: { id: string; name: string }[];
};

type UnitLike = {
  id: string;
  unit_name: string;
  unit_type: string;
  sort_order: number;
  parent_id: string | null;
};

/** admin/units 정렬 순서대로 본부(HQ) 아래 센터(CENTER)를 묶는다 */
export function groupRefreshmentCenters(units: UnitLike[]): RefreshmentGroup[] {
  const sorted = [...units].sort(
    (a, b) => a.sort_order - b.sort_order || a.unit_name.localeCompare(b.unit_name, 'ko')
  );
  const typeOf = (u: UnitLike) => String(u.unit_type || '').toUpperCase();
  const hqs = sorted.filter((u) => typeOf(u) === 'HQ');
  const centers = sorted.filter((u) => typeOf(u) === 'CENTER');
  const toCenter = (u: UnitLike) => ({ id: u.id, name: u.unit_name });

  const groups: RefreshmentGroup[] = hqs
    .map((hq) => ({
      id: hq.id,
      name: hq.unit_name,
      centers: centers.filter((c) => c.parent_id === hq.id).map(toCenter),
    }))
    .filter((g) => g.centers.length > 0);

  const hqIds = new Set(hqs.map((h) => h.id));
  const orphans = centers.filter((c) => !c.parent_id || !hqIds.has(c.parent_id));
  if (orphans.length > 0) {
    groups.push({ id: '__other', name: '기타', centers: orphans.map(toCenter) });
  }
  return groups;
}

export function parseRefreshmentYear(raw: unknown): number | null {
  const y = Number(raw);
  return Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : null;
}

export function parseRefreshmentMonth(raw: unknown): number | null {
  const m = Number(raw);
  return Number.isInteger(m) && m >= 1 && m <= 12 ? m : null;
}
