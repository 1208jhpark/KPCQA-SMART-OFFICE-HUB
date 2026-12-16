/**
 * 부서 정산·마스터 대시보드 묶음 순서
 * — 발주확정일 최신이 위, 같으면 배치 id. 분류 탭을 바꿔도 이 순서의 부분만 남긴다.
 */

export type ProductionBatchOrderRow = {
  id: string;
  dispatchedAt?: string | null;
  archivedAt?: string | null;
};

function positiveTime(raw: string | null | undefined): number {
  if (!raw) return 0;
  const time = new Date(raw).getTime();
  return Number.isFinite(time) && time > 0 ? time : 0;
}

/** 발주확정일 우선. 없으면 정산 이관(archivedAt) 시각. */
export function productionSettlementBatchTime(row: ProductionBatchOrderRow): number {
  return positiveTime(row.dispatchedAt) || positiveTime(row.archivedAt);
}

/** 최신이 앞. 시각이 같으면 id로 고정해 화면마다 순서가 갈라지지 않게 한다. */
export function compareProductionSettlementBatches(
  a: ProductionBatchOrderRow,
  b: ProductionBatchOrderRow
): number {
  const diff = productionSettlementBatchTime(b) - productionSettlementBatchTime(a);
  if (diff !== 0) return diff;
  return String(b.id).localeCompare(String(a.id));
}
