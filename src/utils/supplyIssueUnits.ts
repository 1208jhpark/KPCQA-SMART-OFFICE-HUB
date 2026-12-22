/**
 * 소모품 단위 — description JSON
 * - s_unit: 소기준(재고 저장 기준) 단위 1개 필수
 * - s_unit_2 + s_unit_2_ratio: 선택 대기준 단위 (1 대기준 = ratio 소기준)
 * - s_unit_issue / s_unit_2_issue: 사용자 신청(지급) 허용 여부 (미지정 = 허용)
 * 재고·알람 수치(current_stock·alert_qty)는 항상 소기준 개수로 저장한다.
 */

export type SupplyIssueUnits = {
  s_unit: string;
  s_unit_2: string;
  /** 1 × s_unit_2 = ratio × s_unit (재고 차감용) */
  s_unit_2_ratio: number;
  /** 소기준 단위로 신청 허용 */
  issue_s: boolean;
  /** 대기준 단위로 신청 허용 (대기준 없으면 false) */
  issue_2: boolean;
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
  const hasUnit2 = s_unit_2_ratio >= 1 && s_unit_2 !== s_unit;
  let issue_s = ext.s_unit_issue !== false;
  const issue_2 = hasUnit2 && ext.s_unit_2_issue !== false;
  if (!issue_s && !issue_2) issue_s = true;
  return {
    s_unit,
    s_unit_2: hasUnit2 ? s_unit_2 : '',
    s_unit_2_ratio: hasUnit2 ? s_unit_2_ratio : 0,
    issue_s,
    issue_2,
  };
}

/** 소기준 개수 → 대기준 몫 + 소기준 나머지 */
export function splitSupplyQty(
  description: unknown,
  baseQty: number
): { large: number; small: number; units: SupplyIssueUnits } {
  const units = getSupplyIssueUnits(description);
  const n = Math.max(0, Math.floor(Number(baseQty) || 0));
  if (!units.s_unit_2 || units.s_unit_2_ratio < 1) return { large: 0, small: n, units };
  return {
    large: Math.floor(n / units.s_unit_2_ratio),
    small: n % units.s_unit_2_ratio,
    units,
  };
}

/** 재고·알람 표기 — 대기준 있으면 "200장 / 1박스", 없으면 "200장" */
export function formatSupplyQty(description: unknown, baseQty: number): string {
  const { large, small, units } = splitSupplyQty(description, baseQty);
  if (!units.s_unit_2) return `${small.toLocaleString()}${units.s_unit}`;
  return `${small.toLocaleString()}${units.s_unit} / ${large.toLocaleString()}${units.s_unit_2}`;
}

/**
 * 지급단위 기준 표기 — 소·대 모두 지급이면 "200장 / 1박스",
 * 한 단위만 지급이면 그 단위 한 줄 (대기준만이면 몫, 나머지 소기준은 remainder로 분리)
 */
export function formatSupplyQtyByIssue(
  description: unknown,
  baseQty: number
): { text: string; remainder: string } {
  const { large, small, units } = splitSupplyQty(description, baseQty);
  const total = Math.max(0, Math.floor(Number(baseQty) || 0));
  if (!units.s_unit_2) return { text: `${total.toLocaleString()}${units.s_unit}`, remainder: '' };
  if (units.issue_s && units.issue_2) {
    return { text: formatSupplyQty(description, baseQty), remainder: '' };
  }
  if (units.issue_2) {
    return {
      text: `${large.toLocaleString()}${units.s_unit_2}`,
      remainder: small > 0 ? `${small.toLocaleString()}${units.s_unit}` : '',
    };
  }
  return { text: `${total.toLocaleString()}${units.s_unit}`, remainder: '' };
}

/** 사용자 화면 현재고 줄 — 소·대 모두 지급이면 [소, 대] 두 줄, 한 단위면 그 단위 한 줄 (잔량 미표시) */
export function supplyIssueQtyLines(description: unknown, baseQty: number): string[] {
  const { large, small, units } = splitSupplyQty(description, baseQty);
  if (units.s_unit_2 && units.issue_s && units.issue_2) {
    return [`${small.toLocaleString()}${units.s_unit}`, `${large.toLocaleString()}${units.s_unit_2}`];
  }
  return [formatSupplyQtyByIssue(description, baseQty).text];
}

/** 목록/라벨용 — 신청 가능한 단위만, 환산 표기 없이. 예: "번들(BDL) / 박스(BOX)" */
export function formatSupplyIssueUnitsLabel(description: unknown): string {
  const u = getSupplyIssueUnits(description);
  const parts: string[] = [];
  if (u.issue_s) parts.push(u.s_unit);
  if (u.issue_2) parts.push(u.s_unit_2);
  return parts.join(' / ') || u.s_unit;
}

/** 사용자 신청 가능한 단위 (첫 번째 = 기본 선택) */
export function listSupplyIssueUnitOptions(description: unknown): string[] {
  const u = getSupplyIssueUnits(description);
  const out: string[] = [];
  if (u.issue_s) out.push(u.s_unit);
  if (u.issue_2) out.push(u.s_unit_2);
  return out.length ? out : [u.s_unit];
}

export function defaultSupplyIssueUnit(description: unknown): string {
  return listSupplyIssueUnitOptions(description)[0];
}

/** 신청 수량(선택 단위) → 재고 차감(소기준) */
export function toBaseIssueQty(
  description: unknown,
  issueUnit: string,
  qty: number
): { baseQty: number; error?: string } {
  const u = getSupplyIssueUnits(description);
  const options = listSupplyIssueUnitOptions(description);
  const unit = String(issueUnit || options[0]).trim() || options[0];
  const n = Math.floor(Number(qty));
  if (!Number.isFinite(n) || n < 1) return { baseQty: 0, error: '신청 수량은 1 이상의 정수여야 합니다.' };
  if (!options.includes(unit)) return { baseQty: 0, error: '선택할 수 없는 지급단위입니다.' };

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
