/**
 * 명세서 업로드 검수 · 수기 대조 저장을 신청 건 options에 반영
 * — 사무문구는 맞은 견적 줄만 정산액으로 남긴다.
 */

import {
  getOfficeQuoteLinesFromOptions,
  parseOfficeQuoteLineId,
} from '@/lib/production-office-statement-match';

export type OfficeLineSettlementRow = {
  lineNo: number;
  code: string;
  productName: string;
  qty: number;
  finalPrice: number;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function isOfficeDetailMatched(detail: Record<string, unknown>): boolean {
  if (detail.adminOverride === true) return true;
  const status = String(detail.matchStatus || '');
  return status === 'match' || status === 'manual';
}

/** 검수 스냅샷에서 이 신청의 일치 줄만 추림. 불일치 줄의 견적가는 제외. */
export function matchedOfficeSettlementsFromInspect(
  requestId: string,
  inspectResult: unknown
): OfficeLineSettlementRow[] {
  const details = asRecord(inspectResult).details;
  if (!Array.isArray(details)) return [];
  const out: OfficeLineSettlementRow[] = [];
  for (const raw of details) {
    if (!raw || typeof raw !== 'object') continue;
    const detail = raw as Record<string, unknown>;
    const parsed = parseOfficeQuoteLineId(String(detail.id || ''));
    if (!parsed || parsed.requestId !== requestId) continue;
    if (!isOfficeDetailMatched(detail)) continue;
    const price = Number(detail.docUnitPrice);
    if (!Number.isFinite(price) || price < 0) continue;
    out.push({
      lineNo: parsed.lineNo,
      code: String(detail.certType || ''),
      productName: String(detail.plateLabel || detail.title || ''),
      qty: Number(detail.quantity) || 0,
      finalPrice: Math.trunc(price),
    });
  }
  return out;
}

/**
 * 줄 정산액.
 * suppliesLineSettlements 가 있으면 그 목록만 본다.
 * 없으면 검수 스냅샷의 일치 줄만 본다. 불일치 줄에 남은 견적가는 넣지 않는다.
 */
export function officeConfirmedLinePrices(
  requestId: string,
  options: Record<string, unknown> | null | undefined
): Map<number, number> {
  const opts = asRecord(options);
  const map = new Map<number, number>();
  if (Array.isArray(opts.suppliesLineSettlements)) {
    for (const raw of opts.suppliesLineSettlements) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as { lineNo?: number; finalPrice?: number };
      const lineNo = Number(row.lineNo);
      const price = Number(row.finalPrice);
      if (!Number.isFinite(lineNo) || !Number.isFinite(price) || price < 0) continue;
      map.set(lineNo, Math.trunc(price));
    }
    return map;
  }
  for (const row of matchedOfficeSettlementsFromInspect(requestId, opts.inspectResult)) {
    map.set(row.lineNo, row.finalPrice);
  }
  return map;
}

export function officeQuoteLinesFullyPriced(
  options: Record<string, unknown> | null | undefined,
  settlements: Array<{ lineNo?: number; finalPrice?: number }>
): boolean {
  const quoteLines = getOfficeQuoteLinesFromOptions(options || undefined);
  if (quoteLines.length === 0 || settlements.length === 0) return false;
  return quoteLines.every((line) =>
    settlements.some((row) => {
      const price = Number(row.finalPrice);
      return Number(row.lineNo) === line.lineNo && Number.isFinite(price) && price >= 0;
    })
  );
}

function inspectResultLooksLikeOffice(
  inspectResult: unknown,
  prevOpts: Record<string, unknown>,
  requestId: string
): boolean {
  if (getOfficeQuoteLinesFromOptions(prevOpts).length > 0) return true;
  const details = asRecord(inspectResult).details;
  if (!Array.isArray(details)) return false;
  return details.some((row) => {
    if (!row || typeof row !== 'object') return false;
    const parsed = parseOfficeQuoteLineId(String((row as { id?: string }).id || ''));
    return parsed?.requestId === requestId;
  });
}

export function applyInspectSnapshotToRequest(args: {
  prevOpts: Record<string, unknown>;
  requestId: string;
  batchInspectStatus: 'idle' | 'match' | 'mismatch';
  inspectFileName: string | null;
  inspectResult: unknown;
  inspectedAt: string | null;
}): { options: Record<string, unknown>; finalPrice?: number } {
  const prev = { ...args.prevOpts };
  const result = asRecord(args.inspectResult);

  if (inspectResultLooksLikeOffice(args.inspectResult, prev, args.requestId)) {
    const settlements = matchedOfficeSettlementsFromInspect(args.requestId, args.inspectResult);
    const covered = officeQuoteLinesFullyPriced(prev, settlements);
    const status: 'idle' | 'match' | 'mismatch' =
      settlements.length === 0 ? 'idle' : covered ? 'match' : 'mismatch';
    const sum = settlements.reduce((acc, row) => acc + (row.finalPrice > 0 ? row.finalPrice : 0), 0);
    const next: Record<string, unknown> = {
      ...prev,
      inspectStatus: status,
      inspectFileName: args.inspectFileName,
      inspectResult: args.inspectResult,
      inspectedAt: args.inspectedAt,
    };
    if (settlements.length > 0) {
      next.suppliesLineSettlements = settlements;
      next.inspectMatchedPrice = sum;
    } else {
      delete next.suppliesLineSettlements;
      delete next.inspectMatchedPrice;
    }
    if (status === 'match') {
      next.statementCompareConfirmed = true;
      delete next.statementCompareCleared;
    } else {
      delete next.statementCompareConfirmed;
      delete next.statementCompareCleared;
    }
    return { options: next, finalPrice: sum };
  }

  /**
   * 현판·제본·기타제작: 사무용품과 같이 "이번 검수에서 맞은 건만" 확정·금액 반영.
   * - 묶음 전체 match 상태로 미기재 건을 승격하지 않음
   * - 미매칭 건은 이전 확정·검수매칭가·finalPrice 잔상 제거
   */
  const statusMap = asRecord(result.itemStatus);
  const priceMap = asRecord(result.itemPrice);
  const hasExplicitStatus = Object.prototype.hasOwnProperty.call(
    statusMap,
    args.requestId
  );
  if (!hasExplicitStatus) {
    return {
      options: {
        ...prev,
        inspectFileName: args.inspectFileName,
        inspectResult: args.inspectResult,
        inspectedAt: args.inspectedAt,
      },
    };
  }

  const itemStatus = String(statusMap[args.requestId] || 'idle');
  const itemPrice = Number(priceMap[args.requestId] || 0);
  const matched = itemStatus === 'match' || itemStatus === 'manual';
  const next: Record<string, unknown> = {
    ...prev,
    inspectStatus: matched ? 'match' : itemStatus === 'idle' ? 'idle' : 'mismatch',
    inspectFileName: args.inspectFileName,
    inspectResult: args.inspectResult,
    inspectedAt: args.inspectedAt,
  };

  if (matched) {
    next.statementCompareConfirmed = true;
    delete next.statementCompareCleared;
    if (Number.isFinite(itemPrice) && itemPrice > 0) {
      next.inspectMatchedPrice = Math.trunc(itemPrice);
      return { options: next, finalPrice: Math.trunc(itemPrice) };
    }
    delete next.inspectMatchedPrice;
    return { options: next, finalPrice: 0 };
  }

  delete next.inspectMatchedPrice;
  delete next.statementCompareConfirmed;
  delete next.statementCompareCleared;
  return { options: next, finalPrice: 0 };
}

/** 수기 대조 저장. 사무문구는 넘어온 줄이 견적 줄을 다 채울 때만 대조확정. */
export function applyStatementMatchOptions(args: {
  prevOpts: Record<string, unknown>;
  settlementLastEdit: unknown;
  inspectMatchedPrice: number | null;
  suppliesLineSettlements?: unknown;
}): Record<string, unknown> {
  const prev = { ...args.prevOpts };
  const incoming = Array.isArray(args.suppliesLineSettlements)
    ? (args.suppliesLineSettlements as Array<{ lineNo?: number; finalPrice?: number }>)
    : null;
  const quoteLines = getOfficeQuoteLinesFromOptions(prev);
  const office = quoteLines.length > 0 && incoming != null;
  const next: Record<string, unknown> = {
    ...prev,
    settlementLastEdit: args.settlementLastEdit,
    ...(args.inspectMatchedPrice != null ? { inspectMatchedPrice: args.inspectMatchedPrice } : {}),
    ...(incoming ? { suppliesLineSettlements: incoming } : {}),
  };
  delete next.statementCompareCleared;

  if (office && incoming) {
    const covered = officeQuoteLinesFullyPriced(prev, incoming);
    next.inspectStatus = covered ? 'match' : 'mismatch';
    if (covered) next.statementCompareConfirmed = true;
    else delete next.statementCompareConfirmed;
    return next;
  }

  next.inspectStatus = 'match';
  next.statementCompareConfirmed = true;
  return next;
}
