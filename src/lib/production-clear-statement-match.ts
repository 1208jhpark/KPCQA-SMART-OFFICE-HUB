/**
 * 명세표 수기 대조·업로드 검수 반영분 건별 취소
 * — finalPrice / inspectMatchedPrice / 줄별 정산액 정리
 */

import {
  makeOfficeQuoteLineId,
  parseOfficeQuoteLineId,
} from '@/lib/production-office-statement-match';
import {
  matchedOfficeSettlementsFromInspect,
  officeQuoteLinesFullyPriced,
  type OfficeLineSettlementRow,
} from '@/lib/production-persist-inspect';

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** Prisma JSON 안전하게 평탄화 */
function plainJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function scrubInspectResultForItem(
  inspectResult: unknown,
  requestId: string,
  lineNos: number[] | null
): Record<string, unknown> | unknown {
  const ir = asRecord(inspectResult);
  if (Object.keys(ir).length === 0) return inspectResult;

  const next = { ...ir };
  const itemStatus = asRecord(next.itemStatus);
  const itemPrice = asRecord(next.itemPrice);

  if (lineNos == null || lineNos.length === 0) {
    next.itemStatus = { ...itemStatus, [requestId]: 'idle' };
    const prices = { ...itemPrice };
    delete prices[requestId];
    next.itemPrice = prices;
    if (Array.isArray(next.details)) {
      next.details = (next.details as Array<{ id?: string }>).filter((d) => {
        const id = String(d?.id || '');
        const parsed = parseOfficeQuoteLineId(id);
        if (parsed) return parsed.requestId !== requestId;
        return id !== requestId;
      });
    }
    return next;
  }

  const lineIdSet = new Set(lineNos.map((n) => makeOfficeQuoteLineId(requestId, n)));
  if (Array.isArray(next.details)) {
    next.details = (next.details as Array<Record<string, unknown>>).map((detail) => {
      if (!lineIdSet.has(String(detail?.id || ''))) return detail;
      return {
        ...detail,
        docUnitPrice: 0,
        matchStatus: 'mismatch',
        adminOverride: false,
        resultNote: '대조 취소',
      };
    });
  }
  return next;
}

function sumSettlementPrices(
  rows: Array<{ finalPrice?: number }>
): number {
  return rows.reduce((acc, row) => {
    const price = Number(row.finalPrice);
    return acc + (Number.isFinite(price) && price > 0 ? Math.trunc(price) : 0);
  }, 0);
}

function syncInspectRollup(
  inspectResult: unknown,
  requestId: string,
  status: 'match' | 'mismatch' | 'idle',
  price: number
): unknown {
  const ir = asRecord(inspectResult);
  if (Object.keys(ir).length === 0) return inspectResult;
  const next = { ...ir };
  const itemStatus = { ...asRecord(next.itemStatus), [requestId]: status };
  const itemPrice = { ...asRecord(next.itemPrice) };
  if (status === 'idle') delete itemPrice[requestId];
  else itemPrice[requestId] = price;
  next.itemStatus = itemStatus;
  next.itemPrice = itemPrice;
  return next;
}

/**
 * @param lineNos 지정 시 해당 견적 줄만 취소. 미지정(또는 빈 배열)이면 신청 건 전체 취소.
 */
export function applyClearStatementItemMatch(
  prevOpts: Record<string, unknown>,
  requestId: string,
  lineNos?: number[] | null
): { options: Record<string, unknown>; finalPrice: number } {
  const nextOpts: Record<string, unknown> = plainJson({ ...prevOpts });
  const normalizedLineNos =
    Array.isArray(lineNos) && lineNos.length > 0
      ? [...new Set(lineNos.filter((n) => Number.isFinite(n)))]
      : null;

  if (normalizedLineNos) {
    const saved = Array.isArray(nextOpts.suppliesLineSettlements)
      ? (nextOpts.suppliesLineSettlements as OfficeLineSettlementRow[])
      : [];
    const hadSaved = saved.length > 0;
    const remainingSaved = saved.filter(
      (row) => !normalizedLineNos.includes(Number(row.lineNo))
    );

    nextOpts.inspectResult = scrubInspectResultForItem(
      nextOpts.inspectResult,
      requestId,
      normalizedLineNos
    );

    // 저장분이 있으면 그 줄만 남긴다. 검수 반영만 있던 건은 아직 일치인 줄만 남긴다.
    const kept: OfficeLineSettlementRow[] = hadSaved
      ? remainingSaved
      : matchedOfficeSettlementsFromInspect(requestId, nextOpts.inspectResult);

    if (kept.length > 0) {
      nextOpts.suppliesLineSettlements = kept;
      const nextFinal = sumSettlementPrices(kept);
      const covered = officeQuoteLinesFullyPriced(nextOpts, kept);
      const status = covered ? 'match' : 'mismatch';
      nextOpts.inspectMatchedPrice = nextFinal;
      nextOpts.inspectStatus = status;
      nextOpts.inspectResult = syncInspectRollup(
        nextOpts.inspectResult,
        requestId,
        status,
        nextFinal
      );
      if (covered) {
        nextOpts.statementCompareConfirmed = true;
        delete nextOpts.statementCompareCleared;
      } else {
        delete nextOpts.statementCompareConfirmed;
        delete nextOpts.statementCompareCleared;
      }
      return { options: plainJson(nextOpts), finalPrice: nextFinal };
    }

    delete nextOpts.suppliesLineSettlements;
  } else {
    delete nextOpts.suppliesLineSettlements;
  }

  delete nextOpts.inspectMatchedPrice;
  delete nextOpts.settlementLastEdit;
  delete nextOpts.statementCompareConfirmed;
  delete nextOpts.suppliesLineSettlements;
  nextOpts.statementCompareCleared = true;
  nextOpts.inspectStatus = 'idle';
  nextOpts.inspectResult = scrubInspectResultForItem(
    nextOpts.inspectResult,
    requestId,
    null
  );

  return { options: plainJson(nextOpts), finalPrice: 0 };
}
