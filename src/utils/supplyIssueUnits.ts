/**
 * 소모품 지급단위 — description JSON
 * - s_unit: 기본(재고 기준) 단위 1개 필수
 * - s_unit_2 + s_unit_2_ratio: 선택 2번째 단위 (1 보조단위 = ratio 기본단위)
 */

export type SupplyIssueUnits = {
  s_unit: string;
  s_unit_2: string;
  /** 1 × s_unit_2 = ratio × s_unit (재고 차감용) */
  s_unit_2_ratio: number;
};

export type SupplyRequestNoteMeta = {
  /** 신청 시 선택한 지급단위 */
  u?: string;
  /** 선택 단위 수량 */
  q?: number;
  /** 재고(기본단위) 차감 수량 */
  bq?: number;
  /** 사용자 비고 */
  n?: string;
};

export function parseSupplyDescription(raw: unknown): Record<string, unknown> {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function getSupplyIssueUnits(description: unknown): SupplyIssueUnits {
  const ext = parseSupplyDescription(description);
  const s_unit = String(ext.s_unit || ext.r_unit || 'EA').trim() || 'EA';
  const s_unit_2 = String(ext.s_unit_2 || '').trim();
  const ratioRaw = Number(ext.s_unit_2_ratio);
  const s_unit_2_ratio =
    s_unit_2 && Number.isFinite(ratioRaw) && ratioRaw >= 1 ? Math.floor(ratioRaw) : 0;
  return {
    s_unit,
    s_unit_2: s_unit_2_ratio >= 1 ? s_unit_2 : '',
    s_unit_2_ratio: s_unit_2_ratio >= 1 ? s_unit_2_ratio : 0,
  };
}

/** 목록/라벨용 — 예: "장" 또는 "장 · 박스(×500)" */
export function formatSupplyIssueUnitsLabel(description: unknown): string {
  const u = getSupplyIssueUnits(description);
  if (!u.s_unit_2 || u.s_unit_2_ratio < 1) return u.s_unit;
  return `${u.s_unit} · ${u.s_unit_2}(×${u.s_unit_2_ratio})`;
}

export function listSupplyIssueUnitOptions(description: unknown): string[] {
  const u = getSupplyIssueUnits(description);
  if (u.s_unit_2 && u.s_unit_2_ratio >= 1 && u.s_unit_2 !== u.s_unit) {
    return [u.s_unit, u.s_unit_2];
  }
  return [u.s_unit];
}

/** 신청 수량(선택 단위) → 재고 차감(기본 단위) */
export function toBaseIssueQty(
  description: unknown,
  issueUnit: string,
  qty: number
): { baseQty: number; error?: string } {
  const u = getSupplyIssueUnits(description);
  const unit = String(issueUnit || u.s_unit).trim() || u.s_unit;
  const n = Math.floor(Number(qty));
  if (!Number.isFinite(n) || n < 1) return { baseQty: 0, error: '신청 수량은 1 이상의 정수여야 합니다.' };

  if (unit === u.s_unit) return { baseQty: n };
  if (u.s_unit_2 && unit === u.s_unit_2 && u.s_unit_2_ratio >= 1) {
    return { baseQty: n * u.s_unit_2_ratio };
  }
  return { baseQty: 0, error: '선택할 수 없는 지급단위입니다.' };
}

export function encodeSupplyRequestNote(
  meta: SupplyRequestNoteMeta,
  plainFallback = ''
): string {
  const hasMeta = Boolean(meta.u || meta.q || meta.bq);
  if (!hasMeta) return String(meta.n || plainFallback || '').trim();
  return JSON.stringify({
    u: meta.u || undefined,
    q: meta.q || undefined,
    bq: meta.bq || undefined,
    n: String(meta.n || '').trim() || undefined,
  });
}

export function parseSupplyRequestNote(raw: unknown): SupplyRequestNoteMeta & {
  displayUnit: string | null;
  displayQty: number | null;
  userNote: string;
} {
  const s = String(raw || '').trim();
  if (!s) {
    return { displayUnit: null, displayQty: null, userNote: '' };
  }
  try {
    const j = JSON.parse(s);
    if (j && typeof j === 'object' && !Array.isArray(j) && ('u' in j || 'bq' in j || 'q' in j)) {
      const u = String(j.u || '').trim() || null;
      const q = Number(j.q);
      const bq = Number(j.bq);
      return {
        u: u || undefined,
        q: Number.isFinite(q) && q > 0 ? Math.floor(q) : undefined,
        bq: Number.isFinite(bq) && bq > 0 ? Math.floor(bq) : undefined,
        n: String(j.n || '').trim() || undefined,
        displayUnit: u,
        displayQty: Number.isFinite(q) && q > 0 ? Math.floor(q) : null,
        userNote: String(j.n || '').trim(),
      };
    }
  } catch {
    /* plain note */
  }
  return { displayUnit: null, displayQty: null, userNote: s };
}
