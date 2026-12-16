'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { StatementFileRecord } from '@/app/api/production/custom/admin/statement-file/route';
import * as XLSX from 'xlsx';
import { getKSTDateString, getKSTNowYearMonth, getKSTYearMonthParts } from '@/utils/dateUtils';
import LoadingState from '@/components/common/LoadingState';
import WindowedPagination from '@/components/common/WindowedPagination';
import { resolveInterfaceEditState, isSystemLv1User } from '@/lib/permission-utils';
import ProductionRequestDetailModal from '@/components/production/ProductionRequestDetailModal';
import ProductionStatementCompareModal from '@/components/production/ProductionStatementCompareModal';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';
import {
  getProductionCategoryBadgeClass,
  getProductionCategoryBoardBarClass,
  getProductionCategoryFolderTabClasses,
} from '@/lib/production-category-theme';
import {
  PRODUCTION_STATUS,
  productionStatusLabel,
  productionStatusTextClass,
} from '@/lib/production-status';
import {
  buildOfficeSuppliesOrderExcelRows,
  jebonArchiveDetailFields,
  printSelectedItemName,
  signArchiveDetailFields,
  writeArchiveSelectedExcelBuffer,
  type ArchiveSelectedListHeader,
  writeJebonOrderExcelBuffer,
  writePrintOrderExcelBuffer,
  writeSignOrderExcelBuffer,
} from '@/lib/production-sign-excel';
import {
  getOfficeQuoteLinesFromOptions,
  makeOfficeQuoteLineId,
  normalizeOfficeQuoteLines,
  OFFICE_QUOTE_LINE_SEP,
  parseOfficeQuoteLineId,
  type OfficeQuoteLine,
} from '@/lib/production-office-statement-match';
import { officeConfirmedLinePrices } from '@/lib/production-persist-inspect';
import { downloadOfficeOrderFileBundle } from '@/lib/production-office-order-bundle';
import { compareProductionSettlementBatches } from '@/lib/production-batch-order';
import {
  productionLineLockedCategory,
  productionLinePath,
  resolveProductionLine,
} from '@/lib/production-line';

const MASTER_MENU_PATH = '/production/custom/admin/dashboard';
const DEPT_SETTLEMENT_API_PATH = '/api/production/custom/dept-master/settlement';
const DEPT_ARCHIVE_API_PATH = '/api/production/custom/dept-master/archive';
const MASTER_API_PATH = '/api/production/custom/admin/dashboard';
const BATCH_PAGE_SIZE = 10;
const DISABLED_ACTION_BTN =
  'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-70 shadow-none';

const HISTORY_CATEGORIES = [
  { id: 'SIGN', label: '현판/명판/상패', icon: '📛' },
  { id: 'JEBON', label: '제본', icon: '📚' },
  { id: 'PRINT', label: '기타 제작물', icon: '📜' },
  { id: 'OFFICE_SUPPLIES', label: '사무용품', icon: '📎' },
];

/** 마스터 대장 칩: 사무용품 → 현판 → 제본 → 기타제작물 */
const MASTER_HISTORY_CATEGORY_ORDER = [
  'OFFICE_SUPPLIES',
  'SIGN',
  'JEBON',
  'PRINT',
] as const;

const CATEGORY_LABEL: Record<string, string> = {
  SIGN: '현판/명판/상패',
  JEBON: '제본',
  PRINT: '기타 제작물',
  OFFICE_SUPPLIES: '사무용품',
};

type BatchItem = {
  id: string;
  postNumber: string;
  category: string;
  title: string;
  quantity: number;
  status: string;
  userName: string;
  unitId?: string | null;
  deptName: string;
  deptHead?: string;
  createdAt: string;
  finalPrice?: number | null;
  options?: Record<string, unknown>;
};

type ArchiveBatch = {
  id: string;
  status: string;
  totalCount: number;
  totalQuantity: number;
  vendors: string[];
  depts?: string[];
  deptHeads?: string[];
  orderedAt: string | null;
  dispatchedAt?: string | null;
  archivedAt: string | null;
  items: BatchItem[];
  inspectStatus?: 'idle' | 'match' | 'mismatch';
  inspectFileName?: string | null;
  inspectResult?: any;
  inspectedAt?: string | null;
  masterSettledArchived?: boolean;
};

type DeptArchivePanelProps = {
  /** dept: 부서 정산 / dept-archive: 부서 정산완료 보관함 / master: 마스터 대시보드 / master-archive: 마스터 정산완료 아카이브 */
  variant?: 'dept' | 'dept-archive' | 'master' | 'master-archive';
};

function formatQuantityUnit(item: BatchItem) {
  if (item.category === 'JEBON') return '부';
  if (item.category === 'OFFICE_SUPPLIES') return '개';
  if (item.category === 'PRINT') {
    const label = (item.options as any)?.printItemMasterInfo?.unitLabel;
    if (label) return String(label);
  }
  return 'EA';
}

function getOfficeQuoteStats(item: BatchItem): {
  lines: OfficeQuoteLine[];
  lineCount: number;
  qtySum: number;
  amountSum: number;
} {
  const lines = getOfficeQuoteLinesFromOptions(
    (item.options || {}) as Record<string, unknown>
  );
  return {
    lines,
    lineCount: lines.length,
    qtySum: lines.reduce((s, l) => s + (l.qty || 0), 0),
    amountSum: lines.reduce((s, l) => s + (l.supplyPrice || 0), 0),
  };
}

/** 발주서 파일과 동일: 코드(+단가) 같으면 수량·공급가 합산 */
function mergeOfficeQuoteLinesByCode(lines: OfficeQuoteLine[]): OfficeQuoteLine[] {
  const map = new Map<string, OfficeQuoteLine>();
  const order: string[] = [];
  for (const line of lines) {
    const code = String(line.code || '').replace(/\s+/g, '').trim();
    const name = String(line.productName || '').replace(/\s+/g, '').trim();
    const price = Number(line.unitPrice) || 0;
    const key = code ? `${code}|${price}` : `n:${name}|${price}`;
    const prev = map.get(key);
    if (prev) {
      prev.qty += Number(line.qty) || 0;
      prev.supplyPrice += Number(line.supplyPrice) || 0;
    } else {
      map.set(key, { ...line });
      order.push(key);
    }
  }
  return order.map((k) => map.get(k)!);
}

/** 묶음 총 수량 표시 — 사무문구는 견적 제품 수량 합 */
function formatBatchQuantityLabel(batch: ArchiveBatch): string {
  const items = batch.items || [];
  if (items.length === 0) return '0 건';
  const allOffice = items.every((i) => i.category === 'OFFICE_SUPPLIES');
  if (allOffice) {
    let qty = 0;
    let lines = 0;
    for (const item of items) {
      const s = getOfficeQuoteStats(item);
      if (s.lineCount > 0) {
        qty += s.qtySum;
        lines += s.lineCount;
      } else {
        qty += Number(item.quantity) || 1;
        lines += 1;
      }
    }
    return `${qty.toLocaleString('ko-KR')}개 · ${lines}품목`;
  }
  return `${items.length} 건`;
}

/** 명세표 검수에서 따라온 기준 단가 (최종 정산단가와 비교용) */
function resolveInspectMatchedPrice(item: BatchItem): number | null {
  const opts = (item.options || {}) as Record<string, unknown>;
  const stored = Number(opts.inspectMatchedPrice);
  if (Number.isFinite(stored) && stored > 0) return Math.trunc(stored);
  const fromResult = Number(
    (opts.inspectResult as { itemPrice?: Record<string, number> } | undefined)?.itemPrice?.[
      item.id
    ]
  );
  if (Number.isFinite(fromResult) && fromResult > 0) return Math.trunc(fromResult);
  return null;
}

type SettlementLastEdit = {
  date: string;
  userName: string;
  deptName: string;
};

/** 명세표 대조 최종 수정 메타 (options.settlementLastEdit) */
function resolveSettlementLastEdit(batch: ArchiveBatch | null): SettlementLastEdit | null {
  if (!batch?.items?.length) return null;
  for (const item of batch.items) {
    const raw = (item.options || {}).settlementLastEdit;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const date = String(rec.date || '').trim();
    const userName = String(rec.userName || '').trim();
    const deptName = String(rec.deptName || '').trim();
    if (!date && !userName) continue;
    return { date, userName, deptName };
  }
  return null;
}

function formatSettlementLastEditLabel(edit: SettlementLastEdit): string {
  // 예: 최종 수정: 2026-09-10 000센터 이름
  return `최종 수정: ${[edit.date, edit.deptName, edit.userName].filter(Boolean).join(' ')}`;
}

/** 대조 취소(리셋) 여부 — 0원 확정과 구분 */
function isItemStatementCleared(item: BatchItem): boolean {
  const opts = (item.options || {}) as Record<string, unknown>;
  return (
    opts.statementCompareCleared === true ||
    opts.statementCompareCleared === 1 ||
    opts.statementCompareCleared === 'true'
  );
}

/**
 * 건별 대조 확정 여부.
 * - 취소(리셋)된 건은 미확정 (단가 0이어도 확정 아님)
 * - 단가 0은 statementCompareConfirmed / 검수 match / settlementLastEdit 있을 때만 확정
 * - 레거시: 양수 정산단가·검수매칭가만으로 확정 간주
 */
function isItemStatementSettled(item: BatchItem): boolean {
  if (isItemStatementCleared(item)) return false;
  if (item.category === 'OFFICE_SUPPLIES') {
    const lines = getOfficeQuoteStats(item).lines;
    if (lines.length > 0) {
      const priced = officeConfirmedLinePrices(
        item.id,
        (item.options || {}) as Record<string, unknown>
      );
      return lines.every((line) => priced.has(line.lineNo));
    }
  }
  const opts = (item.options || {}) as Record<string, unknown>;
  // 현판·제본·기타: 사무용품과 같이 확정 메타/검수 match 있을 때만 수기 대조 채움
  // (양수 finalPrice만으로는 전체 칸을 채우지 않음)
  if (opts.statementCompareConfirmed === true) return true;
  if (String(opts.inspectStatus || '') === 'match') return true;
  if (opts.settlementLastEdit && typeof opts.settlementLastEdit === 'object') {
    const final = Number(item.finalPrice);
    return Number.isFinite(final) && final >= 0;
  }
  return false;
}

/** 묶음 전원 대조 확정 — 한 건이라도 취소·미확정이면 미완료 → 수기 대조 버튼 */
function batchAllItemsSettled(batch: ArchiveBatch): boolean {
  const items = batch.items || [];
  if (items.length === 0) return false;
  if (items.some((item) => isItemStatementCleared(item))) return false;
  return items.every((item) => isItemStatementSettled(item));
}

/** 명세표 대조에서 단가를 수정·저장한 묶음인지 (수기확정) */
function isBatchHandConfirmed(batch: ArchiveBatch): boolean {
  if (!batchAllItemsSettled(batch)) return false;
  if (!resolveSettlementLastEdit(batch)) return false;
  return (batch.items || []).some((item) => {
    if (!isItemStatementSettled(item)) return false;
    const final = Number(item.finalPrice);
    if (!Number.isFinite(final) || final < 0) return false;
    const matched = resolveInspectMatchedPrice(item);
    if (matched == null) return Math.trunc(final) === 0 ? false : true;
    return Math.trunc(final) !== matched;
  });
}

/** 명세표 대조 저장으로 확정된 묶음 (수기 변경 없이도 대조확정) */
function isBatchCompareConfirmed(batch: ArchiveBatch): boolean {
  if (!batchAllItemsSettled(batch)) return false;
  return (batch.items || []).some((item) => {
    const opts = (item.options || {}) as Record<string, unknown>;
    return (
      opts.statementCompareConfirmed === true ||
      (opts.settlementLastEdit && typeof opts.settlementLastEdit === 'object')
    );
  });
}

/** 파일 검수 전원일치 또는 수기/대조 저장 → 대조 완료 (취소·미확정 건 없을 때만) */
function isBatchStatementConfirmed(batch: ArchiveBatch): boolean {
  if (!batchAllItemsSettled(batch)) return false;
  if (getBatchInspectStatus(batch) === 'match') return true;
  if (isBatchHandConfirmed(batch)) return true;
  if (isBatchCompareConfirmed(batch)) return true;
  return false;
}

/** 마스터 보관함 이동 가능: 검수 일치 또는 명세표 대조 수기확정/대조확정 */
function canMoveBatchToMasterArchive(batch: ArchiveBatch): boolean {
  return isBatchStatementConfirmed(batch);
}

function getBatchFinalAmount(batch: ArchiveBatch): number {
  return (batch.items || []).reduce((sum, item) => {
    const price = Number(item.finalPrice);
    return sum + (Number.isFinite(price) && price > 0 ? Math.trunc(price) : 0);
  }, 0);
}

type PersonLabel = { deptName: string; userName: string };

function resolvePersonFromOptions(
  batch: ArchiveBatch,
  key: 'masterSettledArchivedBy' | 'settlementMovedBy' | 'vendorDispatchedBy'
): PersonLabel | null {
  for (const item of batch.items || []) {
    const raw = (item.options || {})[key];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const deptName = String(rec.deptName || '').trim();
    const userName = String(rec.userName || '').trim();
    if (deptName || userName) return { deptName, userName };
  }
  return null;
}

function personKey(p: PersonLabel | null): string {
  if (!p) return '';
  return `${p.deptName}\0${p.userName}`;
}

/** 보관함 이관 처리자 */
function getBatchProcessor(batch: ArchiveBatch): PersonLabel | null {
  return resolvePersonFromOptions(batch, 'masterSettledArchivedBy');
}

/** 발주담당자 = 발주확정 처리자 (없으면 레거시: 명세대조 이동자) */
function getBatchOrderManager(batch: ArchiveBatch): PersonLabel | null {
  return (
    resolvePersonFromOptions(batch, 'vendorDispatchedBy') ||
    resolvePersonFromOptions(batch, 'settlementMovedBy')
  );
}

/** 명세이동(명세대조 이동)자 — 발주확정자와 다를 때만 보조 표기 */
function getBatchReceiveInspectorIfDifferent(batch: ArchiveBatch): PersonLabel | null {
  const dispatched = resolvePersonFromOptions(batch, 'vendorDispatchedBy');
  const moved = resolvePersonFromOptions(batch, 'settlementMovedBy');
  if (!dispatched || !moved) return null;
  if (personKey(dispatched) === personKey(moved)) return null;
  return moved;
}

function renderPersonTwoLine(
  person: PersonLabel | null,
  receiveNote?: PersonLabel | null
) {
  if (!person) {
    return <span className="text-[10px] font-medium text-slate-300">—</span>;
  }
  const receiveLabel = receiveNote?.userName || receiveNote?.deptName || '';
  const title = [
    [person.deptName, person.userName].filter(Boolean).join(' '),
    receiveLabel ? `명세이동: ${receiveLabel}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span
      className="inline-flex flex-col items-start gap-0.5 leading-tight min-w-0"
      title={title}
    >
      <span className="text-[10px] font-medium text-slate-500 whitespace-nowrap">
        {person.deptName || '—'}
      </span>
      <span className="text-[10px] font-medium text-slate-800 whitespace-nowrap">
        {person.userName || '—'}
        {receiveLabel ? (
          <span className="ml-1 font-medium text-slate-500">
            (명세이동:{receiveLabel})
          </span>
        ) : null}
      </span>
    </span>
  );
}

function getBatchClosingDateLabel(batch: ArchiveBatch): string {
  const items = batch.items || [];
  let latest = 0;
  for (const item of items) {
    const raw = (item.options || {}).masterSettledArchivedAt;
    if (typeof raw === 'string' && raw.trim()) {
      const t = new Date(raw).getTime();
      if (Number.isFinite(t) && t > latest) latest = t;
    }
  }
  if (latest > 0) return getKSTDateString(new Date(latest).toISOString());
  if (batch.archivedAt) return getKSTDateString(batch.archivedAt);
  return '-';
}

type OrgUnitItem = {
  id: string;
  unit_name: string;
  unit_name_en?: string;
  unit_type?: string;
  parent_id: string | null;
  sort_order?: number;
};

function isBoldOrgType(unitType?: string | null) {
  const t = String(unitType || '').trim().toUpperCase();
  return t === 'ORGANIZATION' || t === 'HQ';
}

function flattenUnitsInSortOrder(units: OrgUnitItem[]) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const depthOf = (unit: OrgUnitItem) => {
    let depth = 0;
    let current: OrgUnitItem | undefined = unit;
    const seen = new Set<string>();
    while (current?.parent_id && byId.has(current.parent_id) && !seen.has(current.id)) {
      seen.add(current.id);
      depth += 1;
      current = byId.get(current.parent_id);
    }
    return depth;
  };
  return [...units]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((unit) => ({ ...unit, depth: depthOf(unit) }));
}

function descendantOrgIds(unitId: string, units: OrgUnitItem[]) {
  const ids = new Set<string>();
  if (!unitId || unitId === 'ALL') return ids;
  const selected = units.find((u) => u.id === unitId);
  if (selected?.id) ids.add(selected.id);
  const walk = (parentId: string) => {
    for (const child of units.filter((u) => u.parent_id === parentId)) {
      ids.add(child.id);
      walk(child.id);
    }
  };
  walk(unitId);
  return ids;
}

function descendantOrgNames(unitId: string, units: OrgUnitItem[]) {
  const names = new Set<string>();
  const selected = units.find((u) => u.id === unitId);
  if (selected?.unit_name) names.add(selected.unit_name.trim());
  const walk = (parentId: string) => {
    for (const child of units.filter((u) => u.parent_id === parentId)) {
      if (child.unit_name) names.add(child.unit_name.trim());
      walk(child.id);
    }
  };
  walk(unitId);
  return names;
}

function itemMatchesOrg(
  item: { unitId?: string | null; deptHead?: string | null; deptName?: string | null },
  orgId: string,
  units: OrgUnitItem[]
) {
  if (orgId === 'ALL') return true;
  const unitId = String(item.unitId || '').trim();
  if (unitId) {
    return descendantOrgIds(orgId, units).has(unitId);
  }
  // 레거시(unitId 없음): 신청 시점 명칭 폴백
  const names = descendantOrgNames(orgId, units);
  const head = String(item.deptHead || '').trim();
  const center = String(item.deptName || '').trim();
  return names.has(head) || names.has(center);
}

function batchMatchesOrg(batch: ArchiveBatch, orgId: string, units: OrgUnitItem[]) {
  if (orgId === 'ALL') return true;
  if ((batch.items || []).some((item) => itemMatchesOrg(item, orgId, units))) return true;
  const names = descendantOrgNames(orgId, units);
  if ((batch.depts || []).some((d) => names.has(String(d || '').trim()))) return true;
  if ((batch.deptHeads || []).some((d) => names.has(String(d || '').trim()))) return true;
  return false;
}

/** 미정산(대조 취소·미입력) 표시 — 0원 확정과 구분 */
const PRICE_PENDING_MARK = '-';

function moneyDigitsOnly(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/[^\d]/g, '');
}

function isPricePendingDraft(value: string | null | undefined): boolean {
  const v = String(value ?? '').trim();
  return v === '' || v === '-' || v === '—' || v === PRICE_PENDING_MARK;
}

function formatMoneyDigits(digits: string): string {
  const d = moneyDigitsOnly(digits);
  if (!d) return '';
  return Number(d).toLocaleString('ko-KR');
}

/** 입력칸 표시: 미정산은 '-', 확정 0은 '0' */
function formatPriceDraftDisplay(draft: string): string {
  if (isPricePendingDraft(draft)) return PRICE_PENDING_MARK;
  return formatMoneyDigits(draft);
}

function moneyDigitsToNumber(digits: string): number | null {
  if (isPricePendingDraft(digits)) return null;
  const d = moneyDigitsOnly(digits);
  if (!d) return null;
  const n = Number(d);
  return Number.isFinite(n) ? n : null;
}

function formatBatchNo(id: string) {
  return String(id || '').replace(/^BATCH-/, '');
}

function getBatchLabelKind(
  batch: ArchiveBatch,
  activeCategory: string
): 'sign' | 'jebon' | 'print' | 'office' | 'other' {
  if (activeCategory === 'SIGN') return 'sign';
  if (activeCategory === 'JEBON') return 'jebon';
  if (activeCategory === 'PRINT') return 'print';
  if (activeCategory === 'OFFICE_SUPPLIES') return 'office';
  const items = batch.items || [];
  if (items.length > 0 && items.every((i) => i.category === 'SIGN')) return 'sign';
  if (items.length > 0 && items.every((i) => i.category === 'JEBON')) return 'jebon';
  if (items.length > 0 && items.every((i) => i.category === 'PRINT')) return 'print';
  if (items.length > 0 && items.every((i) => i.category === 'OFFICE_SUPPLIES')) return 'office';
  return 'other';
}

function formatBatchDisplayName(batchId: string, kind: ReturnType<typeof getBatchLabelKind>) {
  const no = formatBatchNo(batchId);
  if (kind === 'sign') return `현판_${no}`;
  if (kind === 'jebon') return `제본_${no}`;
  if (kind === 'print') return `제작물_${no}`;
  if (kind === 'office') return `사무용품_${no}`;
  return no;
}

function sortBatchItemsByAppliedAsc<T extends { createdAt?: string | Date }>(items: T[]): T[] {
  return [...items].sort(
    (a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
  );
}

async function downloadExcelJsFile(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function formatBatchExcelBaseName(
  batchId: string,
  opts?: { sign?: boolean; jebon?: boolean; print?: boolean; office?: boolean }
) {
  const no = formatBatchNo(batchId);
  if (opts?.sign) return `현판_발주서_${no}`;
  if (opts?.jebon) return `제본_발주서_${no}`;
  if (opts?.print) return `기타제작_발주서_${no}`;
  if (opts?.office) return `사무용품_${no}`;
  return `제작물_${no}`;
}

function batchLabelOpts(kind: 'sign' | 'jebon' | 'print' | 'office' | 'other') {
  if (kind === 'sign') return { sign: true as const };
  if (kind === 'jebon') return { jebon: true as const };
  if (kind === 'print') return { print: true as const };
  if (kind === 'office') return { office: true as const };
  return {};
}

function getBatchInspectStatus(batch: ArchiveBatch): 'idle' | 'match' | 'mismatch' {
  const items = batch.items || [];
  // 건별 취소가 있으면 묶음 레벨 inspectStatus(match)를 그대로 쓰지 않음
  const anyCleared = items.some((item) => isItemStatementCleared(item));
  if (!anyCleared && (batch.inspectStatus === 'match' || batch.inspectStatus === 'mismatch')) {
    return batch.inspectStatus;
  }
  if (items.length === 0) return 'idle';
  const statuses = items.map((item) => {
    if (isItemStatementCleared(item)) return 'idle';
    const opts = (item.options || {}) as Record<string, unknown>;
    return (opts.inspectStatus as string) || 'idle';
  });
  if (statuses.every((s) => s === 'idle')) return 'idle';
  if (statuses.every((s) => s === 'match')) return 'match';
  if (statuses.some((s) => s === 'mismatch')) return 'mismatch';
  if (statuses.some((s) => s === 'match')) return 'mismatch';
  return 'idle';
}

/** 명세서 검수 건수 (일치/불일치) */
function getBatchInspectCounts(batch: ArchiveBatch): { matchCount: number; mismatchCount: number } {
  const result = batch.inspectResult || {};
  if (
    typeof result.matchCount === 'number' ||
    typeof result.mismatchCount === 'number'
  ) {
    return {
      matchCount: Number(result.matchCount) || 0,
      mismatchCount: Number(result.mismatchCount) || 0,
    };
  }

  const itemStatus = result.itemStatus as Record<string, string> | undefined;
  if (itemStatus && typeof itemStatus === 'object') {
    let matchCount = 0;
    let mismatchCount = 0;
    for (const s of Object.values(itemStatus)) {
      if (s === 'match') matchCount += 1;
      else if (s === 'mismatch') mismatchCount += 1;
    }
    return { matchCount, mismatchCount };
  }

  let matchCount = 0;
  let mismatchCount = 0;
  for (const item of batch.items || []) {
    const opts = (item.options || {}) as Record<string, unknown>;
    const s = String(opts.inspectStatus || 'idle');
    if (s === 'match') matchCount += 1;
    else if (s === 'mismatch') mismatchCount += 1;
  }
  return { matchCount, mismatchCount };
}

function isBatchMasterSettledArchived(batch: ArchiveBatch): boolean {
  if (batch.masterSettledArchived === true) return true;
  const items = batch.items || [];
  return (
    items.length > 0 &&
    items.every((i) => (i.options || {}).masterSettledArchived === true)
  );
}

export default function DeptArchivePanel(props: DeptArchivePanelProps) {
  return (
    <Suspense
      fallback={
        <div className="p-8">
          <LoadingState />
        </div>
      }
    >
      <DeptArchivePanelContent {...props} />
    </Suspense>
  );
}

function DeptArchivePanelContent({ variant = 'dept' }: DeptArchivePanelProps) {
  const pathname = usePathname();
  const productionLine = resolveProductionLine(pathname);
  const lockedCategory = productionLineLockedCategory(pathname);
  const isMasterDashboard = variant === 'master';
  const isMasterArchive = variant === 'master-archive';
  const isDeptArchive = variant === 'dept-archive';
  const visibleCategories = useMemo(() => {
    if (lockedCategory) {
      return HISTORY_CATEGORIES.filter((c) => c.id === lockedCategory);
    }
    if (isMasterDashboard || isMasterArchive) {
      const byId = new Map(HISTORY_CATEGORIES.map((c) => [c.id, c]));
      return MASTER_HISTORY_CATEGORY_ORDER.map((id) => byId.get(id)).filter(
        (c): c is (typeof HISTORY_CATEGORIES)[number] => Boolean(c)
      );
    }
    return HISTORY_CATEGORIES;
  }, [lockedCategory, isMasterDashboard, isMasterArchive]);
  /** admin/dept 보관함 공통 — admin archive 표 레이아웃 (부서는 API 스코프로 자기 부서만) */
  const isArchiveBoard = isMasterArchive || isDeptArchive;
  const isSettledArchiveView = isArchiveBoard;
  /** 보관함·정산·대시보드 공통 선택 체크 (영구삭제는 마스터만) */
  const showBatchSelect = true;
  /** 구 대장 표 미사용 — 보관함은 admin archive와 동일 레이아웃 */
  const useArchiveLedgerTable = false;
  const isDeptSettlement = variant === 'dept';
  /** 정산·마스터 대시보드·보관함: 발주번호~발주담당 칼럼을 정산과 동일하게 */
  const likeSettlementCols =
    isDeptSettlement || isMasterDashboard || isArchiveBoard;
  /** 정산·마스터 대시보드·보관함: 2단 그룹헤더 + 신청상세(클릭) */
  const showGroupedSettlementTable =
    isDeptSettlement || isMasterDashboard || isArchiveBoard;
  /** 마스터 대시보드·부서 정산: 명세표 수기 대조 칼럼 (보관함은 명세확인금액으로 대체) */
  const showStatementCompareColumn = isDeptSettlement || isMasterDashboard;
  /** 명세서 업로드 검수 칼럼 — 보관함에서는 미표시 */
  const showInspectStatusColumn = isDeptSettlement || isMasterDashboard;
  /** 정산·마스터: 선택은 검수 칸 / 보관함: 맨 앞 칸 */
  const showLeadingSelect = showBatchSelect && !showInspectStatusColumn;
  /** 보관함 공통: 명세 확인 금액 */
  const showArchiveAmountColumn = isArchiveBoard;
  /** 마스터 보관함만: 확인자·완료일자 (명세대조완료) */
  const showArchiveMetaColumns = isMasterArchive;
  /** 부서·마스터 보관함·정산 공통: 발주확정일 옆 발주담당자 */
  const showOrderManagerColumn = true;
  const isMaster = isMasterDashboard || isMasterArchive;
  /** 검수·정산·보관함: 선택 분류 칩 색을 대장 헤더에 반영 */
  const useCategoryBoardBar =
    isDeptSettlement || isMasterDashboard || isArchiveBoard;
  const menuPath = isMasterArchive
    ? '/production/custom/admin/archive'
    : isMasterDashboard
      ? MASTER_MENU_PATH
      : isDeptArchive
        ? productionLinePath(productionLine, 'archive')
        : productionLinePath(productionLine, 'settlement');
  const inspectionPath = productionLinePath(productionLine, 'inspection');
  const apiPath = isMaster
    ? MASTER_API_PATH
    : isDeptArchive
      ? DEPT_ARCHIVE_API_PATH
      : DEPT_SETTLEMENT_API_PATH;
  const apiListUrl = isMasterArchive
    ? `${MASTER_API_PATH}?view=settled-archive`
    : apiPath;

  const { editorNames } = useDeptAssignees(menuPath);
  const router = useRouter();
  const searchParams = useSearchParams();
  const [batches, setBatches] = useState<ArchiveBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [interfaceConfig, setInterfaceConfig] = useState<any>(null);
  const [activeCategory, setActiveCategory] = useState(() => {
    if (lockedCategory) return lockedCategory;
    const cat = String(searchParams?.get('category') || '').trim().toUpperCase();
    if (HISTORY_CATEGORIES.some((c) => c.id === cat)) return cat;
    /** 마스터 대시보드·보관함: 칩 첫 번째(사무용품)로 진입 */
    if (variant === 'master' || variant === 'master-archive') {
      return MASTER_HISTORY_CATEGORY_ORDER[0];
    }
    return 'SIGN';
  });
  /** admin/dept 보관함 사무용품만: 대상자·제목 검색 숨김 (현판·제본·기타제작은 유지) */
  const hideArchivePersonTitleSearch =
    isArchiveBoard && activeCategory === 'OFFICE_SUPPLIES';
  /** sign·bind/archive: 대상자 검색 → 신청자 검색 표기 */
  const useApplicantSearchLabel =
    isDeptArchive &&
    (lockedCategory === 'SIGN' ||
      lockedCategory === 'JEBON' ||
      activeCategory === 'SIGN' ||
      activeCategory === 'JEBON');
  /** 신청 상세 펼침 — 정산·마스터 대시보드는 수기 대조와 중복이라 상세보기 없음 */
  const canExpandBatchDetail =
    !isDeptSettlement &&
    !isMasterDashboard &&
    !(isArchiveBoard && activeCategory === 'OFFICE_SUPPLIES');
  const [selectedYear, setSelectedYear] = useState(() => String(getKSTNowYearMonth().year));
  // 명세대조·마스터 대시보드·보관함: 월 전체
  // (명세 도착월 ≠ 발주완료월인 경우가 많아 접속월 기본이면 누락됨)
  const [selectedMonth, setSelectedMonth] = useState('ALL');
  const [selectedOrg, setSelectedOrg] = useState('ALL');
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const [units, setUnits] = useState<OrgUnitItem[]>([]);
  const orgMenuRef = useRef<HTMLDivElement | null>(null);
  const [selectedVendor, setSelectedVendor] = useState('ALL');
  const [searchUserQuery, setSearchUserQuery] = useState('');
  const [searchTitleQuery, setSearchTitleQuery] = useState('');
  const [expandedBatchIds, setExpandedBatchIds] = useState<Set<string>>(new Set());
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(new Set());
  /** 보관함 상단 합계: 필터 기준(기본) | 표 체크 선택 기준 */
  const [archiveStatsScope, setArchiveStatsScope] = useState<'filter' | 'selected'>(
    'filter'
  );
  const [currentPage, setCurrentPage] = useState(1);
  const [detailItem, setDetailItem] = useState<BatchItem | null>(null);
  const [officeEditRequestId, setOfficeEditRequestId] = useState<string | null>(null);
  const [officeEditDrafts, setOfficeEditDrafts] = useState<OfficeQuoteLine[]>([]);
  const [officeEditSaving, setOfficeEditSaving] = useState(false);
  const [statementBatch, setStatementBatch] = useState<ArchiveBatch | null>(null);
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  /** 모달 오픈 시 따라온 단가(검수 확정값) — 수정 여부 하이라이트용 */
  const [priceBaselines, setPriceBaselines] = useState<Record<string, string>>({});
  const [savingStatement, setSavingStatement] = useState(false);
  /** 명세표 수기 대조 · 건별 대조 취소 확인 */
  const [clearStatementOffer, setClearStatementOffer] = useState<{
    label: string;
    targets: Array<{ requestId: string; lineNos?: number[] }>;
  } | null>(null);
  const [clearStatementBusy, setClearStatementBusy] = useState(false);
  const [clearStatementError, setClearStatementError] = useState<string | null>(null);
  /** 이번 세션에서 대조 취소한 신청 id — 신청 전체 취소만 담는다 */
  const locallyClearedIdsRef = useRef<Set<string>>(new Set());
  /** 사무문구 품목 한 줄 취소. 신청 id를 넣으면 같은 건의 다른 품목까지 '-'가 된다 */
  const locallyClearedLineIdsRef = useRef<Set<string>>(new Set());
  const [isCompareModalOpen, setIsCompareModalOpen] = useState(false);
  const [actionMenu, setActionMenu] = useState<{ id: string; top: number; left: number } | null>(
    null
  );
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const [fileBundleBusyId, setFileBundleBusyId] = useState<string | null>(null);
  /** 관리액션 케밥 · 발주진행 복구 확인 (아니요/네) */
  const [revertInspectionOffer, setRevertInspectionOffer] = useState<ArchiveBatch | null>(null);
  const [revertInspectionBusy, setRevertInspectionBusy] = useState(false);
  /** 복구 성공 후 검수 화면 이동 여부 */
  const [goInspectionOffer, setGoInspectionOffer] = useState(false);
  /** 부서 정산·마스터 대시보드 사용안내 팝오버 (order·inspection과 동일 스타일) */
  const [guideOpen, setGuideOpen] = useState(false);
  const guideRef = useRef<HTMLDivElement | null>(null);
  const showUsageGuide = isDeptSettlement || isMasterDashboard;

  const selectedBatchesForCompare = useMemo(
    () =>
      batches.filter(
        (b) => selectedBatchIds.has(b.id) && !isBatchStatementConfirmed(b)
      ),
    [batches, selectedBatchIds]
  );

  /** 부서 정산: 거래명세표 엑셀에서 우리 부서 탭만 — 부서명 우선(본부는 폴백) */
  const officeDeptSheetHints = useMemo(() => {
    if (!isDeptSettlement) return undefined;
    const deptNames = new Set<string>();
    const deptHeads = new Set<string>();
    const source =
      selectedBatchesForCompare.length > 0 ? selectedBatchesForCompare : batches;
    for (const b of source) {
      for (const d of b.depts || []) {
        const t = String(d || '').trim();
        if (t) deptNames.add(t);
      }
      for (const h of b.deptHeads || []) {
        const t = String(h || '').trim();
        if (t) deptHeads.add(t);
      }
      for (const item of b.items || []) {
        const name = String(item.deptName || '').trim();
        const head = String(item.deptHead || '').trim();
        if (name) deptNames.add(name);
        if (head) deptHeads.add(head);
      }
    }
    const userDept = String(
      currentUser?.deptName || currentUser?.department || currentUser?.dept || ''
    ).trim();
    if (userDept) deptNames.add(userDept);
    // 본부명만 넣으면 여러 탭에 약하게 걸려 타부서까지 잡힘 → 부서명 우선
    if (deptNames.size > 0) return Array.from(deptNames);
    if (deptHeads.size > 0) return Array.from(deptHeads);
    return undefined;
  }, [isDeptSettlement, selectedBatchesForCompare, batches, currentUser]);

  const openCompareModal = () => {
    if (isDeptSettlement && !statementPublished) {
      return alert('마스터가 명세표를 게시한 뒤에 명세서 검수를 사용할 수 있습니다.');
    }
    if (selectedBatchIds.size === 0) {
      return alert('비교할 발주 묶음을 먼저 체크박스로 선택해 주세요.');
    }
    setIsCompareModalOpen(true);
  };

  const handlePurgeSelectedArchivedBatches = async () => {
    if (!isMasterArchive) return;
    if (!canPurgeLv1) {
      return alert('영구삭제는 LV_1만 가능합니다.');
    }
    const ids = Array.from(selectedBatchIds);
    if (ids.length === 0) {
      return alert('삭제할 묶음을 체크박스로 선택해 주세요.');
    }
    if (
      !confirm(
        `선택한 ${ids.length}묶음을 정산완료 아카이브에서 영구삭제할까요?\n복구할 수 없습니다. (테스트 데이터 정리용)`
      )
    ) {
      return;
    }
    if (
      !confirm(
        `정말 영구삭제할까요?\n묶음 ${ids.length}개에 속한 신청 건이 DB에서 삭제됩니다.`
      )
    ) {
      return;
    }
    setPurgingBatches(true);
    try {
      const res = await fetch(MASTER_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'purge-archived-batches',
          batchIds: ids,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '영구삭제에 실패했습니다.');
        return;
      }
      alert(data.message || '영구삭제되었습니다.');
      setSelectedBatchIds(new Set());
      await fetchData();
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setPurgingBatches(false);
    }
  };

  /**
   * apply/history/archive = Access.
   * order/inspection/settlement(부서 정산)·마스터 대시보드 처리 = Edit.
   * 보관함은 조회·엑셀 등 Access (영구삭제는 canPurgeLv1).
   */
  const canEdit = useMemo(() => {
    if (isArchiveBoard) return true;
    return resolveInterfaceEditState(currentUser, interfaceConfig).isEditor;
  }, [currentUser, interfaceConfig, isArchiveBoard]);
  /** 정산완료 아카이브 영구삭제 — 시스템 LV_1만 (메뉴 Master 제외) */
  const canPurgeLv1 = useMemo(() => isSystemLv1User(currentUser), [currentUser]);
  const [purgingBatches, setPurgingBatches] = useState(false);

  // 이달의 외주 명세표 카테고리/외주업체별 파일 목록 상태
  const [statementFiles, setStatementFiles] = useState<StatementFileRecord[]>([]);
  const [vendorList, setVendorList] = useState<
    Array<{ id: string; label: string; priorityCategory: string }>
  >([]);

  // 명세표 업로드 모달 상태
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [uploadCategory, setUploadCategory] = useState<string>('SIGN');
  const [uploadVendorName, setUploadVendorName] = useState<string>('');
  const [uploadCustomVendor, setUploadCustomVendor] = useState<string>('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [statementUploading, setStatementUploading] = useState(false);
  const uploadFileInputRef = useRef<HTMLInputElement>(null);

  /** 확인 완료 요청일·부서관리자 전달사항 (코너별) */
  type ConfirmRequestInfo = {
    category: string;
    requestedAt: string;
    memo: string;
    updatedAt: string;
    updatedBy: string;
  };
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequestInfo | null>(null);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [confirmRequestedAt, setConfirmRequestedAt] = useState('');
  const [confirmMemo, setConfirmMemo] = useState('');
  const [confirmSaving, setConfirmSaving] = useState(false);
  /** 기존 등록분 조회 잠금 → 수정(Edit) 클릭 시 해제. 신규는 처음부터 편집 */
  const [confirmEditMode, setConfirmEditMode] = useState(false);

  /** 코너별 명세표 부서 게시 여부 — 미조회(undefined)는 숨김 취급(탭 전환 깜빡임 방지) */
  const [publishByCategory, setPublishByCategory] = useState<Record<string, boolean>>({});
  const [publishBusy, setPublishBusy] = useState(false);
  const statementPublished = publishByCategory[activeCategory] === true;

  /** 부서 정산: 게시된 코너만 명세표 노출·검수/대조 활성 */
  const settlementActionsEnabled = isMasterDashboard || statementPublished;

  const fetchStatementFiles = useCallback(async () => {
    try {
      const res = await fetch('/api/production/custom/admin/statement-file', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setStatementFiles(Array.isArray(data.files) ? data.files : []);
      }
    } catch {
      setStatementFiles([]);
    }
  }, []);

  const fetchConfirmRequest = useCallback(async (category: string) => {
    try {
      const res = await fetch(
        `/api/production/custom/admin/confirm-request?category=${encodeURIComponent(category)}&t=${Date.now()}`,
        { cache: 'no-store' }
      );
      if (!res.ok) {
        setConfirmRequest(null);
        return;
      }
      const data = await res.json();
      setConfirmRequest(data.item || null);
    } catch {
      setConfirmRequest(null);
    }
  }, []);

  const fetchStatementPublish = useCallback(async (category: string) => {
    try {
      const res = await fetch(
        `/api/production/custom/admin/statement-publish?category=${encodeURIComponent(category)}&t=${Date.now()}`,
        { cache: 'no-store' }
      );
      if (!res.ok) {
        setPublishByCategory((prev) => ({ ...prev, [category]: false }));
        return;
      }
      const data = await res.json();
      setPublishByCategory((prev) => ({ ...prev, [category]: data.published === true }));
    } catch {
      setPublishByCategory((prev) => ({ ...prev, [category]: false }));
    }
  }, []);

  const handleSetStatementPublish = async (published: boolean) => {
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    if (published === statementPublished) return;
    const label = CATEGORY_LABEL[activeCategory] || activeCategory;
    if (
      !confirm(
        published
          ? `[${label}] 코너 명세표를 부서 정산 화면에 게시할까요?\n게시 후 부서에서 명세표 조회·검수·대조가 가능합니다.`
          : `[${label}] 코너 명세표를 부서 정산 화면에서 숨길까요?\n숨기면 부서에서 명세표·검수·대조가 비활성됩니다.`
      )
    ) {
      return;
    }
    setPublishBusy(true);
    try {
      const res = await fetch('/api/production/custom/admin/statement-publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: activeCategory, published }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '게시 상태 변경에 실패했습니다.');
        return;
      }
      setPublishByCategory((prev) => ({ ...prev, [activeCategory]: published }));
      alert(data.message || (published ? '게시했습니다.' : '숨겼습니다.'));
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setPublishBusy(false);
    }
  };

  const fetchVendors = useCallback(async () => {
    try {
      const res = await fetch('/api/production/custom/admin/vendors', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setVendorList(Array.isArray(data) ? data : []);
      }
    } catch {
      setVendorList([]);
    }
  }, []);

  const toDatetimeLocalValue = (isoOrLocal?: string | null) => {
    if (isoOrLocal && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(isoOrLocal)) {
      return isoOrLocal.slice(0, 16);
    }
    try {
      const parts = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date());
      const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
      return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
    } catch {
      const now = getKSTNowYearMonth();
      return `${now.year}-${String(now.month).padStart(2, '0')}-01T09:00`;
    }
  };

  const formatConfirmRequestLabel = (requestedAt: string) => {
    if (!requestedAt) return '—';
    const [datePart, timePart] = requestedAt.split('T');
    if (!datePart) return requestedAt;
    const base = timePart ? `${datePart} ${timePart.slice(0, 5)}` : datePart;
    return `${base}까지`;
  };

  const handleOpenConfirmModal = () => {
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    const hasExisting = Boolean(confirmRequest);
    setConfirmRequestedAt(toDatetimeLocalValue(confirmRequest?.requestedAt));
    setConfirmMemo(confirmRequest?.memo || '');
    // 기존 등록이 있으면 조회 잠금, 없으면 바로 작성
    setConfirmEditMode(!hasExisting);
    setIsConfirmModalOpen(true);
  };

  const handleStartConfirmEdit = () => {
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    if (!confirmRequest) return;
    setConfirmRequestedAt(toDatetimeLocalValue(confirmRequest.requestedAt));
    setConfirmMemo(confirmRequest.memo || '');
    setConfirmEditMode(true);
  };

  const handleSaveConfirmRequest = async () => {
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    if (!confirmEditMode) return alert('수정(Edit)을 누른 뒤 내용을 변경해 주세요.');
    if (!confirmRequestedAt.trim()) return alert('확인 완료 기한(날짜·시간)을 선택해 주세요.');
    setConfirmSaving(true);
    try {
      const res = await fetch('/api/production/custom/admin/confirm-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: activeCategory,
          requestedAt: confirmRequestedAt.trim().slice(0, 16),
          memo: confirmMemo.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '확인 완료 요청 등록에 실패했습니다.');
        return;
      }
      setConfirmRequest(data.item || null);
      setConfirmEditMode(false);
      setIsConfirmModalOpen(false);
      alert(data.message || '확인 완료 기한이 등록되었습니다.');
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setConfirmSaving(false);
    }
  };

  const handleClearConfirmRequest = async () => {
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    if (!confirmRequest) return;
    if (!confirm('이 코너의 확인 완료 기한 공지를 내릴까요?')) return;
    setConfirmSaving(true);
    try {
      const res = await fetch(
        `/api/production/custom/admin/confirm-request?category=${encodeURIComponent(activeCategory)}`,
        { method: 'DELETE' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '공지 내리기에 실패했습니다.');
        return;
      }
      setConfirmRequest(null);
      setConfirmEditMode(false);
      setIsConfirmModalOpen(false);
      alert(data.message || '공지를 내렸습니다.');
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setConfirmSaving(false);
    }
  };

  // 현재 활성 카테고리에 해당하는 명세표 목록 (하단 탭 클릭 시 자동 연동)
  const currentCategoryStatementFiles = useMemo(() => {
    return statementFiles.filter((f) => f.category === activeCategory);
  }, [statementFiles, activeCategory]);

  const handleOpenUploadModal = () => {
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    setUploadCategory(activeCategory);
    setUploadVendorName('');
    setUploadCustomVendor('');
    setUploadFile(null);
    setIsUploadModalOpen(true);
  };

  const handleUploadStatementSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    if (!uploadFile) return alert('업로드할 명세표 파일(PDF 또는 Excel)을 선택해 주세요.');

    const finalVendor = (
      uploadVendorName === '__CUSTOM__' ? uploadCustomVendor : uploadVendorName
    ).trim();
    if (!finalVendor) return alert('외주업체명을 선택하거나 직접 입력해 주세요.');

    setStatementUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', uploadFile);
      formData.append('category', uploadCategory);
      formData.append('vendorName', finalVendor);

      const res = await fetch('/api/production/custom/admin/statement-file', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '업로드 실패');

      alert(data.message || '외주 거래명세표가 성공적으로 등록되었습니다.');
      setIsUploadModalOpen(false);
      await fetchStatementFiles();
    } catch (err: any) {
      alert(`업로드 중 오류: ${err.message}`);
    } finally {
      setStatementUploading(false);
    }
  };

  const handleDeleteStatement = async (fileId: string, vendorName: string) => {
    if (!canEdit) return alert('편집 권한(Edit)이 없습니다.');
    if (
      !confirm(
        `[${vendorName}] 거래명세표 파일을 삭제하시겠습니까?\n삭제 시 부서 화면에서도 해당 외주사의 명세표가 노출되지 않습니다.`
      )
    ) {
      return;
    }
    try {
      const res = await fetch(`/api/production/custom/admin/statement-file?id=${fileId}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('파일 삭제 실패');
      alert('해당 외주 거래명세표가 삭제되었습니다.');
      await fetchStatementFiles();
    } catch (err: any) {
      alert(`파일 삭제 중 오류: ${err.message}`);
    }
  };

  const fetchData = useCallback(async (): Promise<ArchiveBatch[]> => {
    setLoading(true);
    try {
      const ts = Date.now();
      const [archiveRes, meRes, ifaceRes, unitsRes] = await Promise.all([
        fetch(`${apiListUrl}${apiListUrl.includes('?') ? '&' : '?'}t=${ts}`, {
          cache: 'no-store',
        }),
        fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }).catch(() => null),
        fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' }).catch(() => null),
        isMaster
          ? fetch(`/api/admin/units?active=true&t=${ts}`, { cache: 'no-store' }).catch(() => null)
          : Promise.resolve(null),
      ]);
      const data = await archiveRes.json().catch(() => ({}));
      let nextRows: ArchiveBatch[] = [];
      if (!archiveRes.ok) {
        alert(data.error || data.message || '보관함 내역을 불러오지 못했습니다.');
        setBatches([]);
      } else {
        const rows = Array.isArray(data.batches) ? data.batches : [];
        nextRows = lockedCategory
          ? rows.filter((b: ArchiveBatch) =>
              (b.items || []).some((i) => i.category === lockedCategory)
            )
          : rows;
        setBatches(nextRows);
      }
      if (meRes?.ok) setCurrentUser(await meRes.json());
      if (ifaceRes?.ok) {
        const menus = await ifaceRes.json();
        const row = Array.isArray(menus)
          ? menus.find((m: any) => m.path === menuPath)
          : null;
        setInterfaceConfig(row || null);
      }
      if (unitsRes?.ok) {
        const list = await unitsRes.json();
        setUnits(Array.isArray(list) ? list : []);
      }
      return nextRows;
    } catch {
      alert('서버와 통신할 수 없습니다.');
      setBatches([]);
      return [];
    } finally {
      setLoading(false);
    }
  }, [apiListUrl, menuPath, isMaster, lockedCategory]);

  useEffect(() => {
    fetchData();
    if (!isSettledArchiveView) {
      fetchStatementFiles();
      fetchVendors();
    }
  }, [fetchData, fetchStatementFiles, fetchVendors, isSettledArchiveView]);

  useEffect(() => {
    if (isSettledArchiveView) return;
    fetchConfirmRequest(activeCategory);
    fetchStatementPublish(activeCategory);
  }, [activeCategory, fetchConfirmRequest, fetchStatementPublish, isSettledArchiveView]);

  /** 검수→명세대조 이동 시 ?category= 로 해당 분류 탭 오픈 (라인 고정 분류 우선) */
  useEffect(() => {
    if (lockedCategory) {
      setActiveCategory(lockedCategory);
      return;
    }
    if (!isDeptSettlement) return;
    const cat = String(searchParams?.get('category') || '').trim().toUpperCase();
    if (HISTORY_CATEGORIES.some((c) => c.id === cat) && cat !== activeCategory) {
      setActiveCategory(cat);
    }
  }, [searchParams, isDeptSettlement, lockedCategory]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setCurrentPage(1);
    setSelectedBatchIds(new Set());
    setArchiveStatsScope('filter');
    setActionMenu(null);
  }, [
    activeCategory,
    selectedYear,
    selectedMonth,
    selectedOrg,
    selectedVendor,
    searchUserQuery,
    searchTitleQuery,
  ]);

  /** 보관함 사무용품: 숨긴 검색어가 목록에 남지 않도록 초기화 */
  useEffect(() => {
    if (!hideArchivePersonTitleSearch) return;
    setSearchUserQuery('');
    setSearchTitleQuery('');
  }, [hideArchivePersonTitleSearch]);

  useEffect(() => {
    if (!guideOpen) return;
    const onPointerDown = (e: MouseEvent | PointerEvent) => {
      const t = e.target as Node | null;
      if (guideRef.current?.contains(t)) return;
      setGuideOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGuideOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [guideOpen]);

  useEffect(() => {
    if (!actionMenu) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (actionMenuRef.current?.contains(t)) return;
      if ((e.target as HTMLElement | null)?.closest?.('[data-action-kebab]')) return;
      setActionMenu(null);
    };
    const onWin = () => setActionMenu(null);
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('scroll', onWin, true);
    window.addEventListener('resize', onWin);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('scroll', onWin, true);
      window.removeEventListener('resize', onWin);
    };
  }, [actionMenu]);

  const openActionMenu = (e: React.MouseEvent<HTMLButtonElement>, id: string) => {
    const width = 248;
    const r = e.currentTarget.getBoundingClientRect();
    setActionMenu((prev) =>
      prev?.id === id
        ? null
        : {
            id,
            top: r.bottom + 4,
            left: Math.min(Math.max(12, r.right - width), window.innerWidth - width - 12),
          }
    );
  };

  const orgOptions = useMemo(() => flattenUnitsInSortOrder(units), [units]);
  const organizationUnit = useMemo(
    () =>
      orgOptions.find((u) => String(u.unit_type || '').trim().toUpperCase() === 'ORGANIZATION') ||
      null,
    [orgOptions]
  );
  const selectedOrgUnit =
    orgOptions.find((u) => u.id === selectedOrg) ||
    (selectedOrg === 'ALL' ? organizationUnit : null) ||
    null;

  useEffect(() => {
    if (!isMaster || selectedOrg !== 'ALL' || !organizationUnit) return;
    /** 대조완료 보관함: 전체 부서 조회를 기본으로 유지 */
    if (isMasterArchive) return;
    setSelectedOrg(organizationUnit.id);
  }, [isMaster, isMasterArchive, selectedOrg, organizationUnit]);

  useEffect(() => {
    if (!orgMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (orgMenuRef.current && !orgMenuRef.current.contains(e.target as Node)) {
        setOrgMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOrgMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [orgMenuOpen]);

  const availableYears = useMemo(() => {
    const years = batches
      .map((b) => getKSTYearMonthParts(b.dispatchedAt || b.archivedAt || b.orderedAt)?.year)
      .filter((y): y is string => Boolean(y));
    const unique = Array.from(new Set(years)).sort((a, b) => b.localeCompare(a));
    const kstYear = String(getKSTNowYearMonth().year);
    if (!unique.includes(kstYear)) unique.unshift(kstYear);
    return unique;
  }, [batches]);

  const availableMonths = useMemo(() => {
    if (selectedYear === 'ALL') return [];
    const months = batches
      .filter(
        (b) =>
          getKSTYearMonthParts(b.dispatchedAt || b.archivedAt || b.orderedAt)?.year ===
          selectedYear
      )
      .map((b) => getKSTYearMonthParts(b.dispatchedAt || b.archivedAt || b.orderedAt)?.month)
      .filter((m): m is string => Boolean(m));
    const unique = Array.from(new Set(months));
    const now = getKSTNowYearMonth();
    const nowMonth = String(now.month).padStart(2, '0');
    // 선택 중인 월·접속월이 데이터에 없어도 셀렉트에 표시
    if (selectedMonth !== 'ALL') unique.push(selectedMonth);
    if (selectedYear === String(now.year)) unique.push(nowMonth);
    return Array.from(new Set(unique)).sort((a, b) => a.localeCompare(b));
  }, [batches, selectedYear, selectedMonth]);

  const availableVendors = useMemo(() => {
    const names = new Set<string>();
    for (const b of batches) {
      (b.vendors || []).forEach((v) => {
        if (v) names.add(v);
      });
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'ko'));
  }, [batches]);

  const filteredBatches = useMemo(() => {
    const qUser = searchUserQuery.trim().toLowerCase();
    const qTitle = searchTitleQuery.trim().toLowerCase();
    const filtered = batches.filter((batch) => {
      const items = batch.items || [];
      if (activeCategory !== 'ALL' && !items.some((i) => i.category === activeCategory)) {
        return false;
      }
      if (isMaster && !batchMatchesOrg(batch, selectedOrg, units)) return false;
      if (selectedVendor !== 'ALL') {
        if (!(batch.vendors || []).includes(selectedVendor)) return false;
      }
      const ym = getKSTYearMonthParts(batch.dispatchedAt || batch.archivedAt || batch.orderedAt);
      if (selectedYear !== 'ALL' && ym?.year !== selectedYear) return false;
      if (selectedMonth !== 'ALL' && ym?.month !== selectedMonth) return false;
      const matchUser =
        !qUser || items.some((i) => String(i.userName || '').toLowerCase().includes(qUser));
      const matchTitle =
        !qTitle || items.some((i) => String(i.title || '').toLowerCase().includes(qTitle));
      return matchUser && matchTitle;
    });
    // 정산·마스터 대시보드: 분류 탭과 무관하게 발주확정일 최신이 위. 보관함은 API 마감일 순서 유지.
    if (isDeptSettlement || isMasterDashboard) {
      return [...filtered].sort(compareProductionSettlementBatches);
    }
    return filtered;
  }, [
    batches,
    activeCategory,
    selectedYear,
    selectedMonth,
    selectedOrg,
    selectedVendor,
    searchUserQuery,
    searchTitleQuery,
    isMaster,
    isDeptSettlement,
    isMasterDashboard,
    units,
  ]);

  /** 분류 탭 배지 — 연/월·조직·검색 반영, 해당 분류 건이 있는 묶음 수 (부서 order/검수와 동일 표기) */
  const categoryTabCounts = useMemo(() => {
    const qUser = searchUserQuery.trim().toLowerCase();
    const qTitle = searchTitleQuery.trim().toLowerCase();
    const counts: Record<string, number> = {
      SIGN: 0,
      JEBON: 0,
      PRINT: 0,
      OFFICE_SUPPLIES: 0,
    };
    for (const catId of Object.keys(counts)) {
      for (const batch of batches) {
        const items = (batch.items || []).filter((i) => i.category === catId);
        if (items.length === 0) continue;
        if (isMaster && !batchMatchesOrg(batch, selectedOrg, units)) continue;
        if (selectedVendor !== 'ALL' && !(batch.vendors || []).includes(selectedVendor)) {
          continue;
        }
        const ym = getKSTYearMonthParts(
          batch.dispatchedAt || batch.archivedAt || batch.orderedAt
        );
        if (selectedYear !== 'ALL' && ym?.year !== selectedYear) continue;
        if (selectedMonth !== 'ALL' && ym?.month !== selectedMonth) continue;
        if (
          qUser &&
          !items.some((i) => String(i.userName || '').toLowerCase().includes(qUser))
        ) {
          continue;
        }
        if (
          qTitle &&
          !items.some((i) => String(i.title || '').toLowerCase().includes(qTitle))
        ) {
          continue;
        }
        counts[catId] += 1;
      }
    }
    return counts;
  }, [
    batches,
    selectedYear,
    selectedMonth,
    selectedOrg,
    selectedVendor,
    searchUserQuery,
    searchTitleQuery,
    isMaster,
    units,
  ]);

  /** 보관함 상단 통계 — 기본은 연/월·부서·외주업체·검색, 선택 조회는 표 체크 묶음 */
  const archiveCategoryAmountStats = useMemo(() => {
    const useSelected = archiveStatsScope === 'selected';
    const qUser = searchUserQuery.trim().toLowerCase();
    const qTitle = searchTitleQuery.trim().toLowerCase();
    const totals: Record<string, { amount: number; count: number; quantity: number }> = {
      SIGN: { amount: 0, count: 0, quantity: 0 },
      JEBON: { amount: 0, count: 0, quantity: 0 },
      PRINT: { amount: 0, count: 0, quantity: 0 },
      OFFICE_SUPPLIES: { amount: 0, count: 0, quantity: 0 },
    };
    for (const batch of batches) {
      if (useSelected) {
        if (!selectedBatchIds.has(batch.id)) continue;
      } else {
        const ym = getKSTYearMonthParts(
          batch.dispatchedAt || batch.archivedAt || batch.orderedAt
        );
        if (selectedYear !== 'ALL' && ym?.year !== selectedYear) continue;
        if (selectedMonth !== 'ALL' && ym?.month !== selectedMonth) continue;
        if (
          selectedVendor !== 'ALL' &&
          !(batch.vendors || []).includes(selectedVendor)
        ) {
          continue;
        }
      }
      for (const item of batch.items || []) {
        if (!totals[item.category]) continue;
        if (!useSelected) {
          if (isMaster && !itemMatchesOrg(item, selectedOrg, units)) continue;
          if (selectedVendor !== 'ALL') {
            const itemVendor = String(
              (item.options as { vendor?: unknown } | null | undefined)?.vendor || ''
            ).trim();
            if (itemVendor && itemVendor !== selectedVendor) continue;
          }
          if (qUser && !String(item.userName || '').toLowerCase().includes(qUser)) {
            continue;
          }
          if (qTitle && !String(item.title || '').toLowerCase().includes(qTitle)) {
            continue;
          }
        }
        const price = Number(item.finalPrice);
        totals[item.category].amount += Number.isFinite(price) && price > 0 ? price : 0;
        totals[item.category].count += 1;
        totals[item.category].quantity += Number(item.quantity) || 0;
      }
    }
    return totals;
  }, [
    batches,
    archiveStatsScope,
    selectedBatchIds,
    selectedYear,
    selectedMonth,
    selectedOrg,
    selectedVendor,
    searchUserQuery,
    searchTitleQuery,
    isMaster,
    units,
  ]);

  const archiveStatsGrandTotal = useMemo(
    () =>
      Object.values(archiveCategoryAmountStats).reduce((s, row) => s + row.amount, 0),
    [archiveCategoryAmountStats]
  );

  const totalPages = Math.max(1, Math.ceil(filteredBatches.length / BATCH_PAGE_SIZE));
  const pageBatches = useMemo(() => {
    const start = (currentPage - 1) * BATCH_PAGE_SIZE;
    return filteredBatches.slice(start, start + BATCH_PAGE_SIZE);
  }, [filteredBatches, currentPage]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  /** 대상자·제목 검색 시 매칭 묶음 하위 상세(아코디언) 자동 펼침 */
  useEffect(() => {
    const qUser = searchUserQuery.trim();
    const qTitle = searchTitleQuery.trim();
    if (!qUser && !qTitle) {
      setExpandedBatchIds(new Set());
      return;
    }
    const start = (currentPage - 1) * BATCH_PAGE_SIZE;
    const pageIds = filteredBatches
      .slice(start, start + BATCH_PAGE_SIZE)
      .map((b) => b.id);
    setExpandedBatchIds(new Set(pageIds));
  }, [searchUserQuery, searchTitleQuery, currentPage, filteredBatches]);

  const toggleBatchExpand = (batchId: string) => {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  };
  const selectablePageBatches = showInspectStatusColumn
    ? pageBatches.filter((b) => !isBatchStatementConfirmed(b))
    : pageBatches;
  const allPageBatchesSelected =
    selectablePageBatches.length > 0 &&
    selectablePageBatches.every((b) => selectedBatchIds.has(b.id));

  const handleSelectAllBatches = () => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (allPageBatchesSelected) {
        selectablePageBatches.forEach((b) => next.delete(b.id));
      } else {
        selectablePageBatches.forEach((b) => next.add(b.id));
      }
      return next;
    });
  };

  const handleSelectBatchRow = (batchId: string) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  };

  const handleOfficeQuoteDownload = async (batch: ArchiveBatch) => {
    const items = sortBatchItemsByAppliedAsc(
      activeCategory === 'ALL'
        ? batch.items || []
        : (batch.items || []).filter((i) => i.category === activeCategory)
    );
    const baseName = formatBatchExcelBaseName(batch.id, { office: true });
    setFileBundleBusyId(batch.id);
    try {
      await downloadOfficeOrderFileBundle(items, `${baseName}_발주파일`);
    } catch (err: any) {
      alert(err?.message || '발주파일 다운로드에 실패했습니다.');
    } finally {
      setFileBundleBusyId(null);
    }
  };

  const handleBatchExcel = async (batch: ArchiveBatch) => {
    const exportItems = sortBatchItemsByAppliedAsc(
      activeCategory === 'ALL'
        ? batch.items
        : batch.items.filter((i) => i.category === activeCategory)
    );

    if (exportItems.length === 0) {
      return alert('다운로드할 데이터가 없습니다.');
    }

    const allSign = exportItems.every((i) => i.category === 'SIGN');
    const allJebon = exportItems.every((i) => i.category === 'JEBON');
    const labelKind = getBatchLabelKind(batch, activeCategory);
    const downloadName = (kind: 'sign' | 'jebon' | 'print' | 'office' | 'other') =>
      `${formatBatchExcelBaseName(batch.id, batchLabelOpts(kind))}.xlsx`;

    if (allSign || activeCategory === 'SIGN') {
      const signItems = exportItems
        .filter((r) => r.category === 'SIGN')
        .map((r) => ({ ...r, batchId: batch.id }));
      if (signItems.length === 0) {
        return alert('다운로드할 현판(SIGN) 데이터가 없습니다.');
      }
      try {
        await downloadExcelJsFile(await writeSignOrderExcelBuffer(signItems), downloadName('sign'));
      } catch (err) {
        console.error(err);
        alert('현판 발주서 다운로드에 실패했습니다.');
      }
      return;
    }

    if (allJebon || activeCategory === 'JEBON') {
      const jebonItems = exportItems
        .filter((r) => r.category === 'JEBON')
        .map((r) => ({ ...r, batchId: batch.id }));
      if (jebonItems.length === 0) {
        return alert('다운로드할 제본(JEBON) 데이터가 없습니다.');
      }
      try {
        await downloadExcelJsFile(
          await writeJebonOrderExcelBuffer(jebonItems),
          downloadName('jebon')
        );
      } catch (err) {
        console.error(err);
        alert('제본 발주서 다운로드에 실패했습니다.');
      }
      return;
    }

    const allPrint = exportItems.every((i) => i.category === 'PRINT');
    if (allPrint || activeCategory === 'PRINT') {
      const printItems = exportItems
        .filter((r) => r.category === 'PRINT')
        .map((r) => ({ ...r, batchId: batch.id }));
      if (printItems.length === 0) {
        return alert('다운로드할 기타 제작물(PRINT) 데이터가 없습니다.');
      }
      try {
        await downloadExcelJsFile(
          await writePrintOrderExcelBuffer(printItems),
          downloadName('print')
        );
      } catch (err) {
        console.error(err);
        alert('기타 제작물 발주서 다운로드에 실패했습니다.');
      }
      return;
    }

    const allOffice = exportItems.every((i) => i.category === 'OFFICE_SUPPLIES');
    if (allOffice || activeCategory === 'OFFICE_SUPPLIES') {
      const officeRows = buildOfficeSuppliesOrderExcelRows(
        exportItems.map((r) => ({ ...r, batchId: batch.id }))
      );
      if (officeRows.length === 0) {
        return alert('다운로드할 사무용품 데이터가 없습니다.');
      }
      const ws = XLSX.utils.json_to_sheet(officeRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '사무문구발주');
      XLSX.writeFile(wb, `${formatBatchExcelBaseName(batch.id, { office: true })}.xlsx`);
      return;
    }

    const rows = exportItems.map((r, rowIdx) => ({
      NO: rowIdx + 1,
      관리번호: r.postNumber,
      신청일: getKSTDateString(r.createdAt),
      본부: r.deptHead || '',
      소속부서: r.deptName,
      신청자: r.userName,
      분류: CATEGORY_LABEL[r.category] || r.category,
      관리용제목: r.title,
      수량: `${r.quantity}${formatQuantityUnit(r)}`,
      외주업체: (r.options as any)?.vendor || '',
      상태: productionStatusLabel(
        r.status,
        r.options as Record<string, unknown> | null,
        'ops',
        r.category
      ),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '제작발주');
    XLSX.writeFile(
      wb,
      `${formatBatchExcelBaseName(batch.id, batchLabelOpts(labelKind))}.xlsx`
    );
  };

  const handleSelectedArchiveExcel = async () => {
    if (!isArchiveBoard) return;
    if (selectedBatchIds.size === 0) {
      return alert('엑셀로 받을 묶음을 하단 표에서 체크해 주세요.');
    }
    const selected = batches.filter((b) => selectedBatchIds.has(b.id));
    if (selected.length === 0) {
      return alert('선택한 묶음을 찾을 수 없습니다.');
    }

    const dash = (v: unknown) => {
      const s = String(v ?? '').trim();
      return s || '-';
    };

    const rows: Array<Record<ArchiveSelectedListHeader, string | number>> = [];
    let no = 1;
    /**
     * 보관함 선택 엑셀. 사무용품: 발주번호(묶음)당 금액 1행.
     * 현판: 수량·제목·인증상세. 제본: 관리용제목·제본상세·수량.
     * 기타제작: 제목·물품명·수량. admin 현판·사무·제본: 확인자·완료일자.
     */
    const officeBatchListExcel =
      isArchiveBoard && activeCategory === 'OFFICE_SUPPLIES';
    const isSignArchiveExcel =
      isArchiveBoard &&
      (lockedCategory === 'SIGN' || activeCategory === 'SIGN');
    const isJebonArchiveExcel =
      isArchiveBoard &&
      (lockedCategory === 'JEBON' || activeCategory === 'JEBON');
    const isPrintArchiveExcel =
      isArchiveBoard &&
      (lockedCategory === 'PRINT' || activeCategory === 'PRINT');
    /** admin 보관함 사무·현판·제본·기타제작: 명세확인금액 옆 확인자·완료일자 */
    const includeArchiveCloser =
      isMasterArchive &&
      (activeCategory === 'OFFICE_SUPPLIES' ||
        activeCategory === 'SIGN' ||
        activeCategory === 'JEBON' ||
        activeCategory === 'PRINT');
    for (const batch of selected) {
      const kind = getBatchLabelKind(batch, activeCategory);
      const batchName = formatBatchDisplayName(batch.id, kind);
      const dispatched = batch.dispatchedAt ? getKSTDateString(batch.dispatchedAt) : '';
      const manager = getBatchOrderManager(batch);
      const managerLabel = manager
        ? [manager.deptName, manager.userName].filter(Boolean).join(' ')
        : '';
      const processor = getBatchProcessor(batch);
      const processorLabel = processor
        ? [processor.deptName, processor.userName].filter(Boolean).join(' ')
        : '';
      const closingDate = getBatchClosingDateLabel(batch);
      const items = (batch.items || []).filter(
        (i) => activeCategory === 'ALL' || i.category === activeCategory
      );

      if (officeBatchListExcel) {
        const depts = Array.from(
          new Set(
            [
              ...(batch.depts || []),
              ...items.map((i) => i.deptName).filter(Boolean),
            ].map((d) => String(d).trim()).filter(Boolean)
          )
        );
        const titles = items
          .map((i) => String(i.title || '').trim())
          .filter(Boolean);
        const titleLabel =
          titles.length === 0
            ? '-'
            : titles.length === 1
              ? titles[0]
              : `${titles[0]} 외 ${titles.length - 1}건`;
        rows.push({
          NO: no++,
          발주번호: dash(batchName),
          분류: dash(CATEGORY_LABEL.OFFICE_SUPPLIES),
          관리번호: '',
          제목: '',
          물품명: '',
          '인증의 종류': '',
          '현판의 품목': '',
          프로젝트명: '',
          관리용제목: dash(titleLabel),
          제본종류: '',
          '인증의 단계': '',
          원고명: '',
          소속부서: dash(depts.join(', ') || (batch.depts || []).join(', ')),
          신청자: '',
          외주업체: dash((batch.vendors || []).join(', ')),
          발주확정일: dash(dispatched),
          발주담당자: dash(managerLabel),
          수량: '',
          명세확인금액: getBatchFinalAmount(batch),
          확인자: includeArchiveCloser ? dash(processorLabel) : '',
          완료일자: includeArchiveCloser ? dash(closingDate) : '',
        });
        continue;
      }

      for (const item of items) {
        const itemVendor = String(
          (item.options as { vendor?: unknown } | null | undefined)?.vendor || ''
        ).trim();
        const vendors = itemVendor || (batch.vendors || []).join(', ');
        const itemAmount = Number(item.finalPrice);
        const amountVal =
          Number.isFinite(itemAmount) && itemAmount > 0 ? Math.trunc(itemAmount) : 0;
        const officeLines =
          item.category === 'OFFICE_SUPPLIES' ? getOfficeQuoteStats(item).lines : [];
        const opts = (item.options || {}) as Record<string, unknown>;
        const signDetail = signArchiveDetailFields(opts);
        const jebonDetail = jebonArchiveDetailFields(opts);
        const base = {
          발주번호: dash(batchName),
          분류: dash(CATEGORY_LABEL[item.category] || item.category),
          관리번호: dash(item.postNumber),
          제목: dash(item.title),
          물품명: dash(printSelectedItemName(opts)),
          ...signDetail,
          관리용제목: dash(item.title),
          ...jebonDetail,
          소속부서: dash(item.deptName),
          신청자: dash(item.userName),
          외주업체: dash(vendors),
          발주확정일: dash(dispatched),
          발주담당자: dash(managerLabel),
          확인자: includeArchiveCloser ? dash(processorLabel) : '',
          완료일자: includeArchiveCloser ? dash(closingDate) : '',
        };
        if (officeLines.length > 0) {
          for (const line of officeLines) {
            const priced = officeConfirmedLinePrices(
              item.id,
              (item.options || {}) as Record<string, unknown>
            );
            const lineAmt = priced.get(line.lineNo);
            const amt = lineAmt != null && lineAmt > 0 ? lineAmt : 0;
            rows.push({
              NO: no++,
              ...base,
              수량: line.qty || 0,
              명세확인금액: amt,
            });
          }
        } else {
          rows.push({
            NO: no++,
            ...base,
            수량: Number(item.quantity) || 0,
            명세확인금액: amountVal,
          });
        }
      }
    }

    if (rows.length === 0) {
      return alert('다운로드할 데이터가 없습니다.');
    }

    try {
      const buffer = await writeArchiveSelectedExcelBuffer(rows, {
        includeOrderManager: true,
        includeManageNoAndApplicant: !officeBatchListExcel,
        // 현판·제본·기타제작은 「제목」. 관리용제목은 그 외(미사용)만.
        includeManageTitle:
          !(
            isDeptArchive ||
            isSignArchiveExcel ||
            isJebonArchiveExcel ||
            isPrintArchiveExcel ||
            (isMasterArchive &&
              (activeCategory === 'OFFICE_SUPPLIES' ||
                activeCategory === 'SIGN' ||
                activeCategory === 'JEBON' ||
                activeCategory === 'PRINT'))
          ),
        includeArchiveCloser,
        includeQuantity:
          isSignArchiveExcel || isJebonArchiveExcel || isPrintArchiveExcel,
        includeItemTitle:
          isSignArchiveExcel || isJebonArchiveExcel || isPrintArchiveExcel,
        includePrintItemName: isPrintArchiveExcel,
        includeSignDetailFields: isSignArchiveExcel,
        includeJebonDetailFields: isJebonArchiveExcel,
      });
      const catLabel = CATEGORY_LABEL[activeCategory] || '보관함';
      await downloadExcelJsFile(
        buffer,
        `대조완료보관함_${catLabel}_${getKSTDateString()}_선택${selected.length}묶음.xlsx`
      );
    } catch (err) {
      console.error(err);
      alert('엑셀 다운로드에 실패했습니다.');
    }
  };

  const beginOfficeForceEdit = (item: BatchItem) => {
    if (!isMasterDashboard) return;
    if (!canEdit) return alert('편집 권한(Edit)이 필요합니다.');
    if ((item.options || {}).masterSettledArchived === true) {
      return alert('정산완료 보관함으로 이동된 건은 수정할 수 없습니다.');
    }
    const lines = getOfficeQuoteLinesFromOptions(
      (item.options || {}) as Record<string, unknown>
    );
    setOfficeEditRequestId(item.id);
    setOfficeEditDrafts(
      lines.length > 0
        ? lines.map((l) => ({ ...l }))
        : [
            {
              lineNo: 1,
              code: '',
              productName: '',
              unitPrice: 0,
              qty: 1,
              supplyPrice: 0,
            },
          ]
    );
  };

  const cancelOfficeForceEdit = () => {
    setOfficeEditRequestId(null);
    setOfficeEditDrafts([]);
    setOfficeEditSaving(false);
  };

  const saveOfficeForceEdit = async (item: BatchItem) => {
    if (!isMasterDashboard) return;
    if (!canEdit) return alert('편집 권한(Edit)이 필요합니다.');
    const lines = normalizeOfficeQuoteLines(officeEditDrafts);
    if (lines.length === 0) {
      return alert('제품명이 있는 항목이 최소 1개 필요합니다.');
    }
    if (!confirm(`견적 리스트 ${lines.length}품목을 저장할까요?`)) return;
    setOfficeEditSaving(true);
    try {
      const res = await fetch(MASTER_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save-office-quote-lines',
          requestId: item.id,
          lines,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '저장에 실패했습니다.');
        return;
      }
      cancelOfficeForceEdit();
      alert(data.message || '저장되었습니다.');
      await fetchData();
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setOfficeEditSaving(false);
    }
  };

  const buildStatementDraftState = (batch: ArchiveBatch) => {
    const drafts: Record<string, string> = {};
    const baselines: Record<string, string> = {};
    (batch.items || []).forEach((item) => {
      const matched = resolveInspectMatchedPrice(item);
      const current =
        item.finalPrice != null && Number.isFinite(Number(item.finalPrice))
          ? Math.trunc(Number(item.finalPrice))
          : null;
      const opts = (item.options || {}) as Record<string, unknown>;
      const quoteStats = getOfficeQuoteStats(item);

      if (item.category === 'OFFICE_SUPPLIES' && quoteStats.lines.length > 0) {
        const requestCleared =
          isItemStatementCleared(item) || locallyClearedIdsRef.current.has(item.id);
        const priced = officeConfirmedLinePrices(item.id, opts);
        let confirmedSum = 0;
        let anyConfirmed = false;
        for (const line of quoteStats.lines) {
          const lineId = makeOfficeQuoteLineId(item.id, line.lineNo);
          const lineCleared =
            requestCleared || locallyClearedLineIdsRef.current.has(lineId);
          if (lineCleared || !priced.has(line.lineNo)) {
            drafts[lineId] = PRICE_PENDING_MARK;
            baselines[lineId] = '';
            continue;
          }
          const price = priced.get(line.lineNo) ?? 0;
          drafts[lineId] = String(price);
          baselines[lineId] = String(price);
          confirmedSum += price;
          anyConfirmed = true;
        }
        if (requestCleared || !anyConfirmed) {
          drafts[item.id] = PRICE_PENDING_MARK;
          baselines[item.id] = '';
        } else {
          drafts[item.id] = String(confirmedSum);
          baselines[item.id] = String(confirmedSum);
        }
      } else {
        if (isItemStatementCleared(item) || !isItemStatementSettled(item)) {
          // 미정산: '-' (취소 후 0으로 보이지 않음)
          drafts[item.id] = PRICE_PENDING_MARK;
          baselines[item.id] = '';
        } else if (current != null && current >= 0) {
          // 확정 메타 있는 0원은 '0'으로 표시
          drafts[item.id] = String(current);
          const baseline = matched ?? current;
          baselines[item.id] =
            baseline != null && Number.isFinite(baseline) && baseline >= 0
              ? String(baseline)
              : '';
        } else {
          drafts[item.id] = PRICE_PENDING_MARK;
          baselines[item.id] = '';
        }
      }
    });
    return { drafts, baselines };
  };

  const openStatementModal = (batch: ArchiveBatch) => {
    if (isDeptSettlement && !statementPublished) {
      return alert('마스터가 명세표를 게시한 뒤에 명세표 대조를 사용할 수 있습니다.');
    }
    const { drafts, baselines } = buildStatementDraftState(batch);
    setPriceDrafts(drafts);
    setPriceBaselines(baselines);
    setStatementBatch(batch);
    setClearStatementError(null);
  };

  /** 대조 취소 가능: 확정·숫자 있는 건. 이미 '-' 미정산이면 비활성 */
  const itemHasStatementCompare = (item: BatchItem) => {
    if (locallyClearedIdsRef.current.has(item.id) || isItemStatementCleared(item)) {
      return false;
    }
    if (isItemStatementSettled(item)) return true;
    if (moneyDigitsOnly(priceDrafts[item.id] || '') !== '') return true;
    const p = Number(item.finalPrice);
    return Number.isFinite(p) && p > 0;
  };

  const patchBatchItemCleared = (
    batch: ArchiveBatch,
    requestIds: string[]
  ): ArchiveBatch => {
    const idSet = new Set(requestIds.filter((id) => String(id || '').trim()));
    if (idSet.size === 0) return batch;
    const items = (batch.items || []).map((item) => {
      if (!idSet.has(item.id)) return item;
      // 공유 참조 오염 방지 — options 딥카피
      let opts: Record<string, unknown> = {};
      try {
        opts = JSON.parse(JSON.stringify(item.options || {})) as Record<string, unknown>;
      } catch {
        opts = { ...((item.options || {}) as Record<string, unknown>) };
      }
      delete opts.inspectMatchedPrice;
      delete opts.settlementLastEdit;
      delete opts.statementCompareConfirmed;
      delete opts.suppliesLineSettlements;
      opts.statementCompareCleared = true;
      opts.inspectStatus = 'idle';
      const ir = opts.inspectResult;
      if (ir && typeof ir === 'object' && !Array.isArray(ir)) {
        const nextIr = { ...(ir as Record<string, unknown>) };
        const itemStatus = {
          ...((nextIr.itemStatus as Record<string, unknown>) || {}),
          [item.id]: 'idle',
        };
        const itemPrice = {
          ...((nextIr.itemPrice as Record<string, unknown>) || {}),
        };
        delete itemPrice[item.id];
        nextIr.itemStatus = itemStatus;
        nextIr.itemPrice = itemPrice;
        opts.inspectResult = nextIr;
      }
      return { ...item, finalPrice: 0, options: opts };
    });
    const statuses = items.map((item) => {
      if (isItemStatementCleared(item)) return 'idle';
      const opts = (item.options || {}) as Record<string, unknown>;
      return String(opts.inspectStatus || 'idle');
    });
    let inspectStatus: ArchiveBatch['inspectStatus'] = 'idle';
    if (statuses.length > 0 && statuses.every((s) => s === 'match')) inspectStatus = 'match';
    else if (statuses.some((s) => s === 'match' || s === 'mismatch')) inspectStatus = 'mismatch';
    return {
      ...batch,
      items,
      inspectStatus,
    };
  };

  /** 취소한 requestId(및 지정 lineNos)만 '-' 로 변경. 다른 건은 절대 건드리지 않음. */
  const markOnlyClearedDrafts = (
    clearedIds: string[],
    lineTargets?: Array<{ requestId: string; lineNos?: number[] }>
  ) => {
    const ids = clearedIds.map((id) => String(id || '').trim()).filter(Boolean);
    if (ids.length === 0) return;
    for (const id of ids) locallyClearedIdsRef.current.add(id);

    setPriceDrafts((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        next[id] = PRICE_PENDING_MARK;
      }
      if (lineTargets?.length) {
        for (const t of lineTargets) {
          const rid = String(t.requestId || '').trim();
          if (!rid || !t.lineNos?.length) continue;
          for (const lineNo of t.lineNos) {
            next[makeOfficeQuoteLineId(rid, lineNo)] = PRICE_PENDING_MARK;
          }
        }
      }
      return next;
    });
    setPriceBaselines((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        delete next[id];
      }
      return next;
    });
  };

  /**
   * 행 표시: 드래프트 숫자를 최우선.
   * 취소(cleared) 후에도 다시 치면 숫자가 보여야 함 — cleared만 보고 '-'로 고정하면
   * 현판·제본·기타에서 입력이 튕긴다 (사무용품 줄 입력과 동일 취지).
   */
  const resolveItemPriceDisplay = (item: BatchItem) => {
    const draft = priceDrafts[item.id];
    if (draft != null && moneyDigitsOnly(draft) !== '') {
      return { text: formatMoneyDigits(draft), pending: false };
    }
    if (
      draft === PRICE_PENDING_MARK ||
      draft === '-' ||
      draft === '—' ||
      locallyClearedIdsRef.current.has(item.id) ||
      isItemStatementCleared(item)
    ) {
      return { text: PRICE_PENDING_MARK, pending: true };
    }
    const p = Number(item.finalPrice);
    if (Number.isFinite(p) && p > 0) {
      return { text: formatMoneyDigits(String(Math.trunc(p))), pending: false };
    }
    if (isItemStatementSettled(item) && Number.isFinite(p) && p === 0) {
      return { text: '0', pending: false };
    }
    return { text: PRICE_PENDING_MARK, pending: true };
  };

  const confirmClearStatementOffer = async () => {
    const offer = clearStatementOffer;
    const batch = statementBatch;
    if (!offer || !batch || clearStatementBusy) return;
    if (!canEdit) {
      setClearStatementError('편집 권한(Edit)이 필요합니다.');
      setClearStatementOffer(null);
      return;
    }

    const requestIds = offer.targets
      .map((t) => String(t.requestId || '').trim())
      .filter(Boolean);
    if (requestIds.length === 0) {
      setClearStatementOffer(null);
      setClearStatementError('취소할 신청 건을 찾을 수 없습니다.');
      return;
    }
    const clearPath = isMasterDashboard ? MASTER_API_PATH : apiPath;
    const snapshot = batch;
    const snapshotDrafts = priceDrafts;
    const snapshotBaselines = priceBaselines;
    const targets = offer.targets.filter((t) => String(t.requestId || '').trim());
    const fullIds = targets
      .filter((t) => !t.lineNos || t.lineNos.length === 0)
      .map((t) => String(t.requestId || '').trim())
      .filter(Boolean);
    const lineIds: string[] = [];
    for (const target of targets) {
      if (!target.lineNos || target.lineNos.length === 0) continue;
      for (const lineNo of target.lineNos) {
        lineIds.push(makeOfficeQuoteLineId(target.requestId, lineNo));
      }
    }

    const rollbackClear = () => {
      for (const id of fullIds) locallyClearedIdsRef.current.delete(id);
      for (const id of lineIds) locallyClearedLineIdsRef.current.delete(id);
      setStatementBatch(snapshot);
      setBatches((prev) => prev.map((b) => (b.id === snapshot.id ? snapshot : b)));
      setPriceDrafts(snapshotDrafts);
      setPriceBaselines(snapshotBaselines);
    };

    // 품목 줄 취소는 그 줄만. 신청 id로 지우면 같은 건의 다른 품목까지 취소된다.
    if (fullIds.length > 0) {
      const optimistic = patchBatchItemCleared(batch, fullIds);
      setStatementBatch(optimistic);
      setBatches((prev) =>
        prev.map((b) => (b.id === batch.id ? patchBatchItemCleared(b, fullIds) : b))
      );
      markOnlyClearedDrafts(fullIds);
    }
    if (lineIds.length > 0) {
      for (const id of lineIds) locallyClearedLineIdsRef.current.add(id);
      setPriceDrafts((prev) => {
        const next = { ...prev };
        for (const id of lineIds) next[id] = PRICE_PENDING_MARK;
        return next;
      });
    }
    setClearStatementOffer(null);
    setClearStatementError(null);

    setClearStatementBusy(true);
    try {
      for (const target of targets) {
        const res = await fetch(clearPath, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'clear-statement-item',
            batchId: batch.id,
            requestId: target.requestId,
            ...(target.lineNos && target.lineNos.length > 0
              ? { lineNos: target.lineNos }
              : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.cleared !== true) {
          setClearStatementError(
            String(
              data.message ||
                data.error ||
                `대조 취소에 실패했습니다. (${res.status})`
            )
          );
          rollbackClear();
          return;
        }
      }
      const ts = Date.now();
      const listRes = await fetch(
        `${apiListUrl}${apiListUrl.includes('?') ? '&' : '?'}t=${ts}`,
        { cache: 'no-store' }
      );
      const listData = await listRes.json().catch(() => ({}));
      if (listRes.ok) {
        const rows: ArchiveBatch[] = Array.isArray(listData.batches)
          ? listData.batches
          : [];
        const nextRows = lockedCategory
          ? rows.filter((b) =>
              (b.items || []).some((i) => i.category === lockedCategory)
            )
          : rows;
        const listed =
          fullIds.length > 0
            ? nextRows.map((b) =>
                b.id === batch.id ? patchBatchItemCleared(b, fullIds) : b
              )
            : nextRows;
        setBatches(listed);
        const refreshed = listed.find((b) => b.id === batch.id);
        for (const id of lineIds) locallyClearedLineIdsRef.current.delete(id);
        if (refreshed) {
          setStatementBatch(refreshed);
          const nextDraft = buildStatementDraftState(refreshed);
          setPriceDrafts(nextDraft.drafts);
          setPriceBaselines(nextDraft.baselines);
        }
      }
    } catch {
      setClearStatementError('서버와 통신할 수 없습니다.');
      rollbackClear();
    } finally {
      setClearStatementBusy(false);
    }
  };

  /** 마스터 보관함 이동 이후(또는 마스터 아카이브): 조회만 (닫기) */
  const isStatementModalReadOnly = useMemo(() => {
    if (!statementBatch) return false;
    if (isSettledArchiveView) return true;
    if (isMasterDashboard) return false;
    // 부서 정산: 마스터에서 →보관함 이동 처리된 뒤에만 조회전용
    return isBatchMasterSettledArchived(statementBatch);
  }, [statementBatch, isSettledArchiveView, isMasterDashboard]);

  const handleMasterArchiveBatch = async (batch: ArchiveBatch) => {
    if (!isMasterDashboard) return;
    if (!canEdit) return alert('편집 권한이 필요합니다.');
    if (!canMoveBatchToMasterArchive(batch)) {
      return alert(
        '명세서 검수가 일치하거나, 명세표 대조가 확정(수기확정/대조확정)된 묶음만 아카이브로 이동할 수 있습니다.'
      );
    }
    if (
      !confirm(
        `[${formatBatchNo(batch.id)}] 정산완료 아카이브(보관함)로 이동할까요?`
      )
    ) {
      return;
    }
    try {
      const res = await fetch(MASTER_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'master-archive-batch',
          batchId: batch.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '보관함 이동에 실패했습니다.');
        return;
      }
      alert(data.message || '정산완료 아카이브로 이동했습니다.');
      await fetchData();
      if (confirm('정산완료 아카이브 화면으로 이동할까요?')) {
        router.push('/production/custom/admin/archive');
      }
    } catch {
      alert('서버와 통신할 수 없습니다.');
    }
  };

  /** 부서 정산 → 수령검수 되돌리기 (inspection archive-batch 반대) */
  const openRevertInspectionOffer = (batch: ArchiveBatch) => {
    if (!isDeptSettlement) return;
    if (!canEdit) return alert('편집 권한(Edit)이 필요합니다.');
    if (isBatchStatementConfirmed(batch)) {
      return alert('대조 확정된 묶음은 이전 단계로 되돌릴 수 없습니다.');
    }
    if (isBatchMasterSettledArchived(batch)) {
      return alert('정산완료 보관함으로 이동된 묶음은 검수로 되돌릴 수 없습니다.');
    }
    setRevertInspectionOffer(batch);
  };

  const dismissRevertInspectionOffer = () => {
    if (revertInspectionBusy) return;
    setRevertInspectionOffer(null);
  };

  const confirmRevertInspectionOffer = async () => {
    const batch = revertInspectionOffer;
    if (!batch || revertInspectionBusy) return;
    setRevertInspectionBusy(true);
    try {
      const res = await fetch(DEPT_SETTLEMENT_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'revert-to-inspection',
          batchId: batch.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '발주진행으로 되돌리기에 실패했습니다.');
        return;
      }
      setRevertInspectionOffer(null);
      await fetchData();
      setGoInspectionOffer(true);
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setRevertInspectionBusy(false);
    }
  };

  const handleSaveStatementMatch = async () => {
    if (!canEdit) return alert('편집 권한이 필요합니다.');
    if (!statementBatch) return;
    if (isStatementModalReadOnly) return;

    const prices: Array<{
      requestId: string;
      finalPrice: number;
      baselinePrice?: number;
      suppliesLineSettlements?: Array<{
        lineNo: number;
        code: string;
        productName: string;
        qty: number;
        finalPrice: number;
      }>;
    }> = [];

    for (const item of statementBatch.items || []) {
      const quoteStats = getOfficeQuoteStats(item);
      if (item.category === 'OFFICE_SUPPLIES' && quoteStats.lines.length > 0) {
        const lineSettlements = quoteStats.lines.flatMap((line) => {
          const lineId = makeOfficeQuoteLineId(item.id, line.lineNo);
          if (isPricePendingDraft(priceDrafts[lineId])) return [];
          const digits = moneyDigitsOnly(priceDrafts[lineId] || '');
          if (digits === '') return [];
          const finalPrice = Number(digits);
          if (!Number.isFinite(finalPrice) || finalPrice < 0) return [];
          return [
            {
              lineNo: line.lineNo,
              code: line.code,
              productName: line.productName,
              qty: line.qty,
              finalPrice,
            },
          ];
        });
        if (lineSettlements.length === 0) continue;
        const sum = lineSettlements.reduce((s, l) => s + l.finalPrice, 0);
        const baseline = Number(moneyDigitsOnly(priceBaselines[item.id] || '') || 'NaN');
        prices.push({
          requestId: item.id,
          finalPrice: sum,
          ...(Number.isFinite(baseline) && baseline >= 0 ? { baselinePrice: baseline } : {}),
          suppliesLineSettlements: lineSettlements,
        });
      } else {
        if (isPricePendingDraft(priceDrafts[item.id])) continue; // '-' 미정산 스킵
        const digits = moneyDigitsOnly(priceDrafts[item.id] || '');
        if (digits === '') continue;
        const finalPrice = Number(digits);
        if (!Number.isFinite(finalPrice) || finalPrice < 0) continue;
        const baselinePrice = Number(moneyDigitsOnly(priceBaselines[item.id] || '') || 'NaN');
        prices.push({
          requestId: item.id,
          finalPrice,
          ...(Number.isFinite(baselinePrice) && baselinePrice >= 0
            ? { baselinePrice }
            : {}),
        });
      }
    }

    const items = statementBatch.items || [];
    const isItemDraftPending = (item: BatchItem) => {
      const quoteStats = getOfficeQuoteStats(item);
      if (item.category === 'OFFICE_SUPPLIES' && quoteStats.lines.length > 0) {
        return quoteStats.lines.every((line) =>
          isPricePendingDraft(
            priceDrafts[makeOfficeQuoteLineId(item.id, line.lineNo)]
          )
        );
      }
      return isPricePendingDraft(priceDrafts[item.id]);
    };

    if (prices.length === 0) {
      const allPending =
        items.length > 0 && items.every((item) => isItemDraftPending(item));
      if (!allPending) {
        return alert('저장할 단가를 입력해 주세요.');
      }

      // 전부 '-' 미정산: 취소 상태로 저장 (단가 재입력 요구하지 않음)
      setSavingStatement(true);
      try {
        const clearPath = isMasterDashboard ? MASTER_API_PATH : apiPath;
        for (const item of items) {
          if (isItemStatementCleared(item)) continue;
          const quoteStats = getOfficeQuoteStats(item);
          const lineNos =
            item.category === 'OFFICE_SUPPLIES' && quoteStats.lines.length > 0
              ? quoteStats.lines.map((line) => line.lineNo)
              : undefined;
          const res = await fetch(clearPath, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'clear-statement-item',
              batchId: statementBatch.id,
              requestId: item.id,
              ...(lineNos && lineNos.length > 0 ? { lineNos } : {}),
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || data.cleared !== true) {
            alert(
              String(
                data.message ||
                  data.error ||
                  `대조 취소 저장에 실패했습니다. (${res.status})`
              )
            );
            return;
          }
        }
        alert('미정산(-) 상태로 저장되었습니다.');
        setStatementBatch(null);
        setPriceBaselines({});
        locallyClearedIdsRef.current.clear();
        locallyClearedLineIdsRef.current.clear();
        await fetchData();
      } catch {
        alert('서버와 통신할 수 없습니다.');
      } finally {
        setSavingStatement(false);
      }
      return;
    }

    setSavingStatement(true);
    try {
      const res = await fetch(apiPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'statement-match',
          batchId: statementBatch.id,
          prices,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '명세표 대조 저장에 실패했습니다.');
        return;
      }
      alert(data.message || '저장되었습니다.');
      setStatementBatch(null);
      setPriceBaselines({});
      await fetchData();
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setSavingStatement(false);
    }
  };

  const actionMenuBatch = actionMenu
    ? batches.find((b) => b.id === actionMenu.id)
    : undefined;
  const revertLocked =
    !canEdit ||
    (actionMenuBatch ? isBatchStatementConfirmed(actionMenuBatch) : false);

  return (
    <>
      <div className="w-full space-y-3">
        {showUsageGuide && (
          <div className="flex justify-end relative z-[60]" ref={guideRef}>
            <button
              type="button"
              aria-expanded={guideOpen}
              aria-haspopup="dialog"
              onClick={() => setGuideOpen((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border shadow-sm transition-colors whitespace-nowrap ${
                guideOpen
                  ? 'bg-amber-100 border-amber-300 text-amber-900'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-amber-50 hover:border-amber-200 hover:text-amber-900'
              }`}
            >
              <span aria-hidden>💡</span>
              사용안내
            </button>
            {guideOpen ? (
              isMasterDashboard ? (
                <div
                  role="dialog"
                  aria-label="마스터 대시보드 사용안내"
                  className="absolute right-0 top-full mt-1.5 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-900 leading-relaxed shadow-lg"
                >
                  <p className="text-[10px] font-black text-amber-800 mb-1.5 tracking-tight">
                    마스터 대시보드 · 사용방법
                  </p>
                  <p className="text-[11px] font-medium text-amber-900/95 mb-2.5">
                    경영기획센터에서 분류별 명세표를 게시·관리합니다.
                  </p>
                  <div className="space-y-3 text-amber-900/95">
                    <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                      <p className="font-black text-amber-900">[알람]</p>
                      <ul className="space-y-1.5 pl-0 list-none">
                        <li>
                          분류별{' '}
                          <span className="font-black">명세 게시</span> 또는{' '}
                          <span className="font-black">관리자 메모</span>를 올리면, 해당
                          라인(사무용품·현판·제본·기타제작물){' '}
                          <span className="font-black">명세대조(settlement) Special</span>{' '}
                          담당자에게 홈 알람이 갑니다.
                        </li>
                        <li>
                          일반 Edit 권한만 있는 사용자에게는 알람이 가지 않습니다.
                        </li>
                      </ul>
                    </div>
                    <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                      <p className="text-[10px] font-black text-amber-800 tracking-tight">
                        *참고
                      </p>
                      <ul className="space-y-1 pl-0 list-none">
                        <li>
                          <span className="font-black">게시 전</span>: 부서 명세대조에서
                          검수·수기 대조가 비활성입니다.
                        </li>
                        <li>
                          <span className="font-black">게시 후</span>: 부서 담당자가 명세
                          대조를 진행할 수 있습니다.
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  role="dialog"
                  aria-label="명세대조 사용안내"
                  className="absolute right-0 top-full mt-1.5 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-900 leading-relaxed shadow-lg"
                >
                  <p className="text-[10px] font-black text-amber-800 mb-1.5 tracking-tight">
                    명세대조 · 사용방법
                  </p>
                  <p className="text-[11px] font-medium text-amber-900/95 mb-2.5">
                    각 부서의 발주 담당자가 진행합니다.
                    <br />
                    경영기획센터가 명세표를 게시한 뒤 이용할 수 있습니다.
                  </p>
                  <div className="space-y-3 text-amber-900/95">
                    <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                      <p className="font-black text-amber-900">[명세 대조]</p>
                      <ol className="list-decimal pl-3.5 space-y-1.5">
                        <li>
                          하단 표 묶음 체크 후{' '}
                          <span className="font-black">[선택건 파일로 검수]</span>로 게시된
                          명세서와 대조할수 있습니다.
                        </li>
                        <li>
                          <span className="font-black">[명세표 수기대조]</span> 게시된
                          거래서를 다운받아{' '}
                          <span className="font-black">[명세표 수기 대조]</span>로 단가를
                          입력·저장합니다.
                        </li>
                        <li>
                          <span className="font-black">[명세표 수기대조]</span> 건별{' '}
                          <span className="font-black">[취소]</span>로 대조
                          해제가능합니다.
                        </li>
                        <li>
                          명세 대조·검수에 반영되는 내용은 경영기획센터 보드와 내용이
                          즉시 연동됩니다.
                        </li>
                        <li>
                          <span className="font-black">[5.명세대조 완료보관함]</span>
                          경영기획센터에서 대조확인 완료시 이관합니다.
                        </li>
                      </ol>
                    </div>
                    <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                      <p className="text-[10px] font-black text-amber-800 tracking-tight">
                        *참고
                      </p>
                      <ul className="space-y-1 pl-0 list-none">
                        <li>
                          <span className="font-black">명세표 미게시</span>: 마스터 게시 전
                          — 검수·수기 대조가 비활성입니다.
                        </li>
                        <li>
                          <span className="font-black">발주담당자</span>: 발주진행보드에서
                          발주확정 및 명세대조 이동한 담당자입니다.
                        </li>
                        <li>
                          <span className="font-black">대조 확정됨</span>: 파일 검수 일치
                          또는 수기 대조 저장이 완료된 상태입니다.
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              )
            ) : null}
          </div>
        )}
        {/* 거래명세표 등록·목록 — 정산 화면만 (정산완료 보관함/아카이브 제외) */}
        {!isSettledArchiveView && (
        <div className="rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-50/80 via-white to-indigo-50/50 p-4 shadow-sm flex gap-3 items-stretch">
          <div className="flex-1 min-w-0 flex flex-col gap-3">
          {/* 헤더: 제목 · 기한/전달(인라인) · 게시상태 — 카드형 플로팅 제거 */}
          <div
            className={`grid grid-cols-1 gap-3 items-center ${
              isMasterDashboard || confirmRequest
                ? 'lg:grid-cols-[minmax(0,1fr)_minmax(14rem,20rem)_auto]'
                : 'lg:grid-cols-[minmax(0,1fr)_auto]'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="text-xl shrink-0">📑</span>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm font-bold text-slate-800 tracking-tight">
                    {isMasterDashboard
                      ? '이달의 외주 거래명세표'
                      : '경영기획센터 등록 외주사 거래명세표'}
                  </h2>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-medium border ${getProductionCategoryBadgeClass(activeCategory)}`}
                  >
                    {CATEGORY_LABEL[activeCategory] || activeCategory}
                  </span>
                </div>
                {isMasterDashboard && (
                  <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                    [{CATEGORY_LABEL[activeCategory] || activeCategory}] 명세표(PDF/Excel)를
                    등록하면 각 부서 보드와 연동됩니다.
                  </p>
                )}
              </div>
            </div>

            {(isMasterDashboard || confirmRequest) && (
              <div className="w-full min-w-0 border-l-2 border-amber-400 pl-3 py-0.5 font-sans">
                {confirmRequest ? (
                  <>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-[10px] font-medium text-slate-500">
                        확인 완료 기한
                      </span>
                      <span className="text-xs font-medium text-slate-800 tabular-nums">
                        {formatConfirmRequestLabel(confirmRequest.requestedAt)}
                      </span>
                      {confirmRequest.updatedBy ? (
                        <span className="text-[10px] font-medium text-slate-500 truncate max-w-[8rem]">
                          · {confirmRequest.updatedBy}
                        </span>
                      ) : null}
                    </div>
                    {confirmRequest.memo ? (
                      <p
                        className="mt-0.5 text-[11px] font-medium text-slate-600 whitespace-pre-wrap break-words leading-snug line-clamp-2"
                        title={confirmRequest.memo}
                      >
                        {confirmRequest.memo}
                      </p>
                    ) : (
                      <p className="mt-0.5 text-[10px] font-medium text-slate-400">
                        전달사항 없음
                      </p>
                    )}
                  </>
                ) : (
                  <div>
                    <span className="text-[10px] font-medium text-slate-400">
                      확인 완료 기한
                    </span>
                    <p className="mt-0.5 text-[11px] font-medium text-slate-400">
                      이 분류에 등록된 기한·메모 없음
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end lg:justify-self-end self-center">
              {isMasterDashboard && (
                <div className="flex flex-col items-stretch gap-1.5">
                  <div className="flex items-center gap-2 flex-wrap justify-end">
                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={handleOpenConfirmModal}
                    title={!canEdit ? '편집 권한(Edit)이 필요합니다.' : undefined}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5 ${
                      canEdit
                        ? 'bg-amber-500 hover:bg-amber-600 text-white'
                        : DISABLED_ACTION_BTN
                    }`}
                  >
                    <span className="inline-flex items-baseline gap-1">
                      <span>기간공지 등록</span>
                      <span className="text-[10px] font-bold opacity-80">(Edit)</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={handleOpenUploadModal}
                    title={!canEdit ? '편집 권한(Edit)이 필요합니다.' : undefined}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-medium shadow-sm transition-colors flex items-center gap-1.5 ${
                      canEdit
                        ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                        : DISABLED_ACTION_BTN
                    }`}
                  >
                    <span className="inline-flex items-baseline gap-1">
                      <span>
                        ➕ {CATEGORY_LABEL[activeCategory] || activeCategory} 명세표 등록
                      </span>
                      <span className="text-[10px] font-bold opacity-80">(Edit)</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={statementPublished}
                    disabled={!canEdit || publishBusy}
                    onClick={() => handleSetStatementPublish(!statementPublished)}
                    title={
                      !canEdit
                        ? '편집 권한(Edit)이 필요합니다.'
                        : statementPublished
                          ? '클릭하면 부서 화면에서 명세표 공유를 내립니다'
                          : '클릭하면 부서 화면에 명세표를 게시합니다'
                    }
                    className={`inline-flex items-center gap-2 pl-2.5 pr-3 py-1.5 rounded-xl text-xs font-medium shadow-sm border transition-colors ${
                      !canEdit || publishBusy
                        ? DISABLED_ACTION_BTN
                        : statementPublished
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                          : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200/80'
                    }`}
                  >
                    <span
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                        statementPublished ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                      aria-hidden
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                          statementPublished ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                    <span className="inline-flex items-baseline gap-1">
                      <span>
                        {publishBusy
                          ? '처리 중…'
                          : statementPublished
                            ? '명세표 게시중'
                            : '명세표 숨김'}
                      </span>
                      {!publishBusy ? (
                        <span className="text-[10px] font-bold opacity-70">(Edit)</span>
                      ) : null}
                    </span>
                  </button>
                  </div>
                  <div
                    className="flex w-full items-center"
                    title="기간공지 → 명세표 등록 → 게시 → 부서 공유"
                    aria-hidden
                  >
                    <div className="h-2.5 flex-1 rounded-l-full bg-amber-500/80" />
                    <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-amber-500/80" />
                  </div>
                </div>
              )}
              {isDeptSettlement && (
                <div
                  className={`shrink-0 px-2.5 py-1 rounded-lg text-[10px] font-medium border ${
                    statementPublished
                      ? 'bg-blue-50/80 text-blue-700 border-blue-400'
                      : 'bg-slate-100 text-slate-500 border-slate-200'
                  }`}
                >
                  {statementPublished ? '명세표 게시중' : '명세표 미게시 (마스터 대기)'}
                </div>
              )}
            </div>
          </div>

          {/* 현재 코너에 등록된 외주사별 명세표 카드 리스트 — 최소 높이 고정 */}
          <div className="min-h-[5.5rem]">
          {isDeptSettlement && !statementPublished ? (
            <div className="py-2.5 px-3 bg-slate-50/70 rounded-xl border border-dashed border-slate-200 text-center">
              <span className="text-[11px] font-bold text-slate-400">
                마스터가 이 코너 명세표를 게시하면 파일 목록과 명세서 검수·대조가 활성화됩니다.
              </span>
            </div>
          ) : currentCategoryStatementFiles.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1">
              {currentCategoryStatementFiles.map((file) => (
                <div
                  key={file.id}
                  className="p-3 bg-white/95 border border-indigo-100 rounded-xl shadow-xs flex items-center justify-between gap-3 text-xs font-sans hover:border-indigo-200 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 truncate max-w-[140px]">
                        🏢 {file.vendorName}
                      </span>
                      <span className="text-[10px] text-slate-400 font-medium">
                        ({(file.fileSize / 1024).toFixed(1)} KB)
                      </span>
                    </div>
                    <p
                      className="text-slate-800 text-[11px] font-medium truncate mt-1"
                      title={file.fileName}
                    >
                      {file.fileName}
                    </p>
                    <p className="text-[10px] text-slate-400 font-medium mt-0.5 tabular-nums">
                      {getKSTDateString(file.uploadedAt)} · {file.uploadedBy}
                    </p>
                  </div>

                  <div className="flex flex-col gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        window.open(
                          `/api/production/custom/admin/statement-file?download=1&id=${file.id}`,
                          '_blank'
                        )
                      }
                      className="px-2 py-1 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg text-[10px] font-medium text-slate-700 transition-colors flex items-center justify-center gap-0.5"
                      title="명세표 다운로드"
                    >
                      <span>📥 다운</span>
                    </button>
                    {isMasterDashboard && (
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => handleDeleteStatement(file.id, file.vendorName)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-medium transition-colors border ${
                          canEdit
                            ? 'bg-rose-50 hover:bg-rose-100 text-rose-600 border-rose-200'
                            : DISABLED_ACTION_BTN
                        }`}
                        title={!canEdit ? '편집 권한(Edit)이 필요합니다.' : '명세표 삭제(Edit)'}
                      >
                        🗑 삭제(Edit)
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-2.5 px-3 bg-slate-50/70 rounded-xl border border-dashed border-slate-200 text-center">
              <span className="text-[11px] font-bold text-slate-400">
                현재 [{CATEGORY_LABEL[activeCategory] || activeCategory}] 코너에 등록된 외주 거래명세표가 없습니다.
                {isMasterDashboard &&
                  ' 우측의 [➕ 명세표 등록] 버튼을 눌러 외주사별 명세표를 등록하세요.'}
              </span>
            </div>
          )}
          </div>
          </div>

          {isDeptSettlement && (
            <div
              className="hidden sm:flex flex-col items-center self-stretch shrink-0 w-4"
              title="명세표 확인 후 아래에서 대조"
              aria-hidden
            >
              <div className="w-2.5 flex-1 min-h-[2.5rem] rounded-t-full bg-amber-500/80" />
              <div className="h-0 w-0 border-x-[9px] border-x-transparent border-t-[12px] border-t-amber-500/80" />
            </div>
          )}
        </div>
        )}

        {/* 보관함: 분류별 금액 합계 통계 */}
        {isSettledArchiveView && (
          <div className="rounded-2xl border border-slate-200 bg-gradient-to-r from-slate-50 via-white to-indigo-50/40 p-4 shadow-sm flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="text-xl shrink-0">📊</span>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-slate-800 tracking-tight">
                      분류별 금액 합계
                    </span>
                    <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-indigo-100 text-indigo-800 border border-indigo-200">
                      {archiveStatsScope === 'selected'
                        ? `선택 ${selectedBatchIds.size}묶음`
                        : [
                            selectedYear === 'ALL' ? '전체 연도' : `${selectedYear}년`,
                            selectedMonth === 'ALL'
                              ? '월 전체'
                              : `${parseInt(selectedMonth, 10)}월`,
                            selectedVendor !== 'ALL' ? selectedVendor : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                    </span>
                  </div>
                  <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                    {archiveStatsScope === 'selected'
                      ? selectedBatchIds.size > 0
                        ? '하단 표에서 체크한 묶음만 합산합니다.'
                        : '하단 표 체크박스로 묶음을 선택해 주세요.'
                      : '연·월·부서·외주업체·검색 필터가 반영됩니다.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <div
                  className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5"
                  role="group"
                  aria-label="금액 합계 조회 기준"
                >
                  <button
                    type="button"
                    onClick={() => setArchiveStatsScope('filter')}
                    className={`h-7 px-2.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors ${
                      archiveStatsScope === 'filter'
                        ? 'bg-white text-slate-800 shadow-sm'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    필터 조회
                  </button>
                  <button
                    type="button"
                    onClick={() => setArchiveStatsScope('selected')}
                    title="하단 표에서 체크한 묶음만 합산합니다"
                    className={`h-7 px-2.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors ${
                      archiveStatsScope === 'selected'
                        ? 'bg-white text-indigo-700 shadow-sm'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    선택 조회
                    {selectedBatchIds.size > 0 ? ` (${selectedBatchIds.size})` : ''}
                  </button>
                </div>
                <div
                  className={`text-right px-3 py-1.5 rounded-xl border shadow-sm ${
                    archiveStatsScope === 'selected'
                      ? 'bg-indigo-50 border-indigo-200'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <p className="text-[10px] font-medium text-slate-400">합계</p>
                  <p className="text-sm font-medium text-indigo-700 tabular-nums">
                    ₩{archiveStatsGrandTotal.toLocaleString('ko-KR')}
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
              {visibleCategories.map((cat) => {
                const row = archiveCategoryAmountStats[cat.id] || {
                  amount: 0,
                  count: 0,
                  quantity: 0,
                };
                return (
                  <div
                    key={cat.id}
                    className="p-3 bg-white/95 border border-slate-200 rounded-xl shadow-xs flex flex-col gap-2 min-h-[88px]"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-base leading-none shrink-0">{cat.icon}</span>
                      <span className="text-[11px] font-medium text-slate-700 truncate">
                        {cat.label}
                      </span>
                    </div>
                    <p className="text-lg font-medium text-slate-900 tabular-nums tracking-tight">
                      ₩{row.amount.toLocaleString('ko-KR')}
                    </p>
                    <p className="text-[10px] font-medium text-slate-400">
                      {row.count.toLocaleString('ko-KR')}건
                      {row.quantity > 0
                        ? ` · 수량 ${row.quantity.toLocaleString('ko-KR')}`
                        : ''}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <div className="flex flex-wrap items-end justify-between gap-2 border-b border-slate-200">
          <div
            className="flex flex-wrap items-end gap-1"
            role="tablist"
            aria-label="제작 분류 필터"
          >
          {visibleCategories.map((cat) => {
            const active = activeCategory === cat.id;
            const badgeCount = categoryTabCounts[cat.id] ?? 0;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveCategory(cat.id)}
                title={badgeCount > 0 ? `묶음 ${badgeCount}건` : undefined}
                className={`relative flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium tracking-tight transition-colors rounded-t-lg border ${getProductionCategoryFolderTabClasses(cat.id, active)}`}
              >
                <span className="text-sm leading-none">{cat.icon}</span>
                <span className="flex items-center gap-1">
                  <span>{cat.label}</span>
                  {badgeCount > 0 ? (
                    <span
                      className={`tabular-nums ${
                        active ? 'opacity-95' : 'text-indigo-600'
                      }`}
                    >
                      ({badgeCount})
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
          </div>
          {isArchiveBoard && (
            <button
              type="button"
              onClick={handleSelectedArchiveExcel}
              title={
                selectedBatchIds.size === 0
                  ? '하단 표에서 묶음을 체크한 뒤 엑셀로 받습니다'
                  : `선택한 ${selectedBatchIds.size}묶음을 엑셀로 받습니다`
              }
              className="mb-1 mr-1 h-8 px-3 rounded-lg text-[10px] font-medium whitespace-nowrap shadow-sm transition-all bg-emerald-600 text-white hover:bg-emerald-700 border border-emerald-600"
            >
              {selectedBatchIds.size > 0
                ? `📥 선택 EXCEL 다운로드(${selectedBatchIds.size})`
                : '📥 선택 EXCEL 다운로드'}
            </button>
          )}
        </div>

        <div
          className={`bg-white border border-t-0 border-slate-200 rounded-b-sm rounded-tr-sm shadow-sm animate-in fade-in duration-300 ${
            orgMenuOpen ? 'overflow-visible' : 'overflow-hidden'
          }`}
        >
          <div
            className={`p-4 px-6 border-b flex flex-wrap items-center justify-between gap-4 relative ${
              useCategoryBoardBar
                ? getProductionCategoryBoardBarClass(activeCategory)
                : 'bg-slate-200/70 border-slate-300'
            } ${orgMenuOpen ? 'z-[80] overflow-visible' : ''}`}
          >
            <div className="flex items-start gap-2">
              <div
                className={`w-2.5 h-2.5 rounded-full mt-1.5 shrink-0 ${
                  useCategoryBoardBar ? 'bg-white' : 'bg-slate-700'
                }`}
              />
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2
                    className={`text-sm font-medium tracking-tight ${
                      useCategoryBoardBar ? 'text-white' : 'text-slate-800'
                    }`}
                  >
                    {isArchiveBoard
                      ? '대조완료 보관함'
                      : isMaster
                        ? '전사 수령완료 묶음 대장 (명세 대조)'
                        : '우리 부서 발주내역과 명세 대조·검수'}
                  </h2>
                  <DeptAssigneeLine
                    editorNames={editorNames}
                    onColor={useCategoryBoardBar}
                  />
                </div>
                {!isDeptSettlement && (
                  <p
                    className={`text-[11px] font-medium mt-1 ${
                      useCategoryBoardBar ? 'text-white/80' : 'text-slate-500'
                    }`}
                  >
                    {isMasterArchive
                      ? '마스터에서 명세 대조 확정 후 보관함으로 이관된 묶음'
                      : isDeptArchive
                        ? '우리 부서 이관 건만 조회'
                        : '각 부서에서 수령 완료 후 이관된 외주 발주 묶음 · 명세 대조'}
                  </p>
                )}
              </div>
            </div>

            <div
              className={`flex items-center gap-2 flex-wrap ml-auto ${
                orgMenuOpen ? 'relative z-[90] overflow-visible' : ''
              }`}
            >
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                  useCategoryBoardBar
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-300/80 text-slate-700'
                }`}
              >
                {filteredBatches.length}묶음
              </span>
              {isMasterArchive && (
                <button
                  type="button"
                  onClick={handlePurgeSelectedArchivedBatches}
                  disabled={purgingBatches || selectedBatchIds.size === 0 || !canPurgeLv1}
                  title={
                    !canPurgeLv1
                      ? '영구삭제는 LV_1만 가능합니다'
                      : selectedBatchIds.size === 0
                        ? '삭제할 묶음을 체크박스로 선택해 주세요'
                        : '선택한 정산완료 아카이브 묶음을 DB에서 영구삭제합니다 (테스트용)'
                  }
                  className={
                    !canPurgeLv1
                      ? `h-7 px-2.5 rounded-lg text-[10px] font-black whitespace-nowrap ${DISABLED_ACTION_BTN}`
                      : 'h-7 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-black shadow-sm disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap'
                  }
                >
                  {purgingBatches
                    ? '삭제 중…'
                    : `선택 삭제(LV_1) ${selectedBatchIds.size}묶음`}
                </button>
              )}
              <div
                className={`relative group/filter flex items-center gap-1.5 bg-white px-2.5 rounded-lg border border-slate-200 shadow-sm h-7 box-border ${
                  orgMenuOpen ? 'relative z-[90]' : ''
                }`}
              >
                <span
                  role="tooltip"
                  className={`pointer-events-none absolute left-0 top-full mt-1.5 z-50 hidden whitespace-nowrap rounded-lg bg-slate-800 px-2.5 py-1.5 text-[10px] font-medium text-white shadow-lg ${
                    orgMenuOpen ? '' : 'group-hover/filter:block'
                  }`}
                >
                  연도 → 월 · 연계필터{isMaster ? ' / 부서는 마스터 정렬' : ''}
                </span>
                <span className="text-[10px] font-medium text-slate-400 uppercase leading-none">
                  연도
                </span>
                <select
                  value={selectedYear}
                  onChange={(e) => {
                    setSelectedYear(e.target.value);
                    setSelectedMonth('ALL');
                  }}
                  className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-4 leading-none py-0"
                >
                  <option value="ALL">전체</option>
                  {availableYears.map((year) => (
                    <option key={year} value={year}>
                      {year}년
                    </option>
                  ))}
                </select>
                <div className="w-px h-3 bg-slate-300 shrink-0" />
                <span className="text-[10px] font-medium text-slate-400 uppercase leading-none">
                  월별
                </span>
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-4 leading-none py-0"
                >
                  <option value="ALL">전체</option>
                  {availableMonths.map((month) => (
                    <option key={month} value={month}>
                      {parseInt(month, 10)}월
                    </option>
                  ))}
                </select>
              </div>
              {isMaster && (
                <div
                  className={`relative flex items-center gap-1.5 bg-white px-2.5 rounded-lg border border-slate-200 shadow-sm h-7 box-border ${
                    orgMenuOpen ? 'z-[90]' : ''
                  }`}
                  ref={orgMenuRef}
                >
                  <span className="text-[10px] font-medium text-slate-400 uppercase leading-none whitespace-nowrap">
                    부서
                  </span>
                  <button
                    type="button"
                    onClick={() => setOrgMenuOpen((open) => !open)}
                    className={`max-w-[200px] truncate text-left text-[11px] leading-none py-0 px-0 m-0 h-4 inline-flex items-center border-0 appearance-none outline-none cursor-pointer bg-transparent ${
                      selectedOrg === 'ALL'
                        ? 'font-medium text-slate-800'
                        : selectedOrgUnit && isBoldOrgType(selectedOrgUnit.unit_type)
                          ? 'font-medium text-slate-900'
                          : 'font-medium text-slate-800'
                    }`}
                  >
                    {selectedOrg === 'ALL'
                      ? '전체 부서'
                      : selectedOrgUnit
                        ? selectedOrgUnit.unit_name
                        : organizationUnit?.unit_name || '부서 선택'}
                  </button>
                  {orgMenuOpen && (
                    <div className="absolute right-0 top-full mt-1.5 z-[100] min-w-[240px] max-h-72 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-xl py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedOrg('ALL');
                          setOrgMenuOpen(false);
                        }}
                        className={`w-full text-left px-3 py-1.5 text-[11px] font-medium text-slate-800 ${
                          selectedOrg === 'ALL' ? 'bg-indigo-50' : 'hover:bg-slate-50'
                        }`}
                      >
                        전체 부서
                      </button>
                      {orgOptions.map((dept) => {
                        const bold = isBoldOrgType(dept.unit_type);
                        return (
                          <button
                            key={dept.id}
                            type="button"
                            onClick={() => {
                              setSelectedOrg(dept.id);
                              setOrgMenuOpen(false);
                            }}
                            className={`w-full text-left pr-3 py-1.5 text-[11px] ${
                              bold ? 'font-medium text-slate-900' : 'font-medium text-slate-600'
                            } ${selectedOrg === dept.id ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
                            style={{ paddingLeft: `${12 + dept.depth * 12}px` }}
                          >
                            {dept.unit_name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <div className="relative flex items-center gap-1.5 bg-white px-2.5 rounded-lg border border-slate-200 shadow-sm h-7 box-border">
                <span className="text-[10px] font-medium text-slate-400 uppercase leading-none whitespace-nowrap">
                  외주업체
                </span>
                <select
                  value={selectedVendor}
                  onChange={(e) => setSelectedVendor(e.target.value)}
                  className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-4 leading-none py-0 max-w-[140px]"
                >
                  <option value="ALL">전체</option>
                  {availableVendors.map((vendor) => (
                    <option key={vendor} value={vendor}>
                      {vendor}
                    </option>
                  ))}
                </select>
              </div>
              {!hideArchivePersonTitleSearch && (
                <>
                  <div className="relative w-32 h-7">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[10px] leading-none pointer-events-none">
                      👤
                    </span>
                    <input
                      type="text"
                      placeholder={
                        useApplicantSearchLabel ? '신청자 검색...' : '대상자 검색...'
                      }
                      value={searchUserQuery}
                      onChange={(e) => setSearchUserQuery(e.target.value)}
                      className="w-full h-7 box-border pl-7 pr-3 py-0 bg-white border border-indigo-200 rounded-lg text-[11px] font-medium outline-none focus:border-indigo-500 shadow-sm transition-colors"
                    />
                  </div>
                  <div className="relative w-36 h-7">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[10px] leading-none pointer-events-none">
                      📝
                    </span>
                    <input
                      type="text"
                      placeholder="제목 검색..."
                      value={searchTitleQuery}
                      onChange={(e) => setSearchTitleQuery(e.target.value)}
                      className="w-full h-7 box-border pl-7 pr-3 py-0 bg-white border border-indigo-200 rounded-lg text-[11px] font-medium outline-none focus:border-indigo-500 shadow-sm transition-colors"
                    />
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="overflow-x-auto min-h-[360px]">
            {loading ? (
              <LoadingState />
            ) : (
              <table
                className={`w-full border-collapse ${
                  useArchiveLedgerTable || showGroupedSettlementTable
                    ? 'table-fixed'
                    : 'text-left'
                }`}
              >
                {useArchiveLedgerTable && (
                  <colgroup>
                    {showBatchSelect && <col className="w-10" />}
                    <col className="w-12" />
                    <col className="w-64" />
                    {/* 발주확정일 ~ 처리자: 남은 폭 균등 분배 */}
                    <col />
                    <col />
                    <col />
                    <col />
                    <col />
                    <col />
                    <col />
                    <col className="w-28" />
                  </colgroup>
                )}
                {(isDeptSettlement || isMasterDashboard) && (
                  <colgroup>
                    {isDeptSettlement ? (
                      <>
                        {/* NO · 발주번호 · 발주서 · 외주사 · 확정일 · 담당 · 검수 · 수기 · 관리 */}
                        <col className="w-[4%]" />
                        <col className="w-[16%]" />
                        <col className="w-[14%]" />
                        <col className="w-[12%]" />
                        <col className="w-[9%]" />
                        <col className="w-[9%]" />
                        <col className="w-[16%]" />
                        <col className="w-[16%]" />
                        <col className="w-[4%]" />
                      </>
                    ) : canExpandBatchDetail ? (
                      <>
                        {/* 마스터(현판·제본·제작): 신청상세 펼침 유지 + 관리 액션 폭 */}
                        <col className="w-[3%]" />
                        <col className="w-[12%]" />
                        <col className="w-[12%]" />
                        <col className="w-[11%]" />
                        <col className="w-[10%]" />
                        <col className="w-[7%]" />
                        <col className="w-[7%]" />
                        <col className="w-[13%]" />
                        <col className="w-[13%]" />
                        <col className="w-[12%]" />
                      </>
                    ) : (
                      <>
                        {/* 마스터: 신청상세 없음 · 외주사 포함 */}
                        <col className="w-[4%]" />
                        <col className="w-[14%]" />
                        <col className="w-[12%]" />
                        <col className="w-[12%]" />
                        <col className="w-[8%]" />
                        <col className="w-[8%]" />
                        <col className="w-[15%]" />
                        <col className="w-[15%]" />
                        <col className="w-[12%]" />
                      </>
                    )}
                  </colgroup>
                )}
                {isArchiveBoard && (
                  <colgroup>
                    {/* 선택·NO 고정 · 신청상세(제목) 넓게 · 발주서 좁게 · 확정일=신청일 정렬 */}
                    {showLeadingSelect && <col className="w-[3%]" />}
                    <col className="w-[4%]" />
                    {canExpandBatchDetail ? (
                      <>
                        <col className="w-[16%]" />
                        <col className="w-[22%]" />
                        <col className="w-[9%]" />
                        <col className="w-[11%]" />
                        <col className="w-[11%]" />
                        {showOrderManagerColumn && <col className="w-[10%]" />}
                      </>
                    ) : (
                      <>
                        <col />
                        <col />
                        <col />
                        <col />
                        {showOrderManagerColumn && <col />}
                      </>
                    )}
                    {showArchiveMetaColumns ? (
                      <>
                        <col className="w-[10%]" />
                        <col className="w-[8%]" />
                        <col className="w-[8%]" />
                      </>
                    ) : (
                      <col className="w-[14%]" />
                    )}
                  </colgroup>
                )}
                <thead className="text-indigo-900 text-[12px] font-medium border-b border-indigo-200">
                  {showGroupedSettlementTable && (
                    <tr>
                      <th
                        colSpan={
                          (showLeadingSelect ? 1 : 0) +
                          1 + // NO
                          1 + // 발주번호
                          (canExpandBatchDetail ? 1 : 0) +
                          1 + // 발주서
                          1 + // 외주사
                          1 + // 발주확정일
                          (showOrderManagerColumn ? 1 : 0)
                        }
                        className="bg-slate-100 text-slate-700 border-b border-r border-slate-300 font-medium text-center text-[12px] py-1.5 normal-case tracking-normal"
                      >
                        발주정보
                      </th>
                      {!isArchiveBoard && (
                        <th
                          colSpan={2}
                          className="bg-amber-50 text-amber-800 border-b border-r border-slate-300 font-medium text-center text-[12px] py-1.5 normal-case tracking-normal"
                        >
                          <div className="flex flex-col items-center gap-1 px-2">
                            <span>
                              명세 대조·검수
                              {isMasterDashboard ? (
                                <span className="text-indigo-600 font-medium">
                                  (각 부서보드와 연동) (Edit)
                                </span>
                              ) : isDeptSettlement ? (
                                <span className="text-indigo-600 font-medium">
                                  (경영기획센터 보드 연동) (Edit)
                                </span>
                              ) : null}
                            </span>
                            <div
                              className="flex w-full max-w-full items-center gap-1.5"
                              title="파일 검수 또는 수기 대조 중 하나로 확정"
                            >
                              <div className="h-2.5 flex-1 rounded-l-full bg-amber-500/80" />
                              <span className="shrink-0 text-[12px] font-medium text-amber-800 whitespace-nowrap">
                                또는
                              </span>
                              <div className="h-2.5 flex-1 bg-amber-500/80" />
                              <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-amber-500/80" />
                            </div>
                          </div>
                        </th>
                      )}
                      {isArchiveBoard ? (
                        <th
                          colSpan={showArchiveMetaColumns ? 3 : 1}
                          className="bg-indigo-50 text-indigo-700 border-b border-indigo-200 font-medium text-center text-[12px] py-1.5 normal-case tracking-normal"
                        >
                          명세 대조 완료
                        </th>
                      ) : (
                        <th className="bg-slate-100 text-slate-700 border-b border-slate-300 font-medium text-center text-[12px] py-1.5 normal-case tracking-normal whitespace-nowrap">
                          관리 액션
                        </th>
                      )}
                    </tr>
                  )}
                  <tr className="bg-indigo-100">
                    {showLeadingSelect && (
                    <th
                      className={`h-12 text-center ${
                        isArchiveBoard
                          ? 'px-0'
                          : useArchiveLedgerTable || showGroupedSettlementTable
                            ? 'w-10 px-0'
                            : 'w-[72px] px-2'
                      }`}
                    >
                      <input
                        type="checkbox"
                        onChange={handleSelectAllBatches}
                        checked={allPageBatchesSelected}
                        className="w-3 h-3 accent-indigo-600 cursor-pointer"
                        title="현재 페이지 전체 선택"
                      />
                    </th>
                    )}
                    <th
                      className={`h-12 text-center ${
                        isArchiveBoard
                          ? 'px-0'
                          : useArchiveLedgerTable || showGroupedSettlementTable
                            ? 'w-12 px-0'
                            : 'w-[48px] px-2'
                      }`}
                    >
                      NO
                    </th>
                    <th
                      className={`h-12 whitespace-nowrap ${
                        likeSettlementCols
                          ? 'px-3 text-left'
                          : useArchiveLedgerTable || showGroupedSettlementTable
                            ? 'w-64 px-3 text-left'
                            : 'min-w-[280px] px-2 text-left'
                      }`}
                    >
                      발주번호
                    </th>
                    {!showGroupedSettlementTable && (
                    <th
                      className={`h-12 whitespace-nowrap ${
                        useArchiveLedgerTable
                          ? 'px-1 text-center'
                          : 'w-[120px] px-4 text-center'
                      }`}
                    >
                      발주확정일
                    </th>
                    )}
                    {useArchiveLedgerTable && (
                      <>
                        <th className="h-12 px-1 text-left">외주업체</th>
                        <th className="h-12 px-1 text-center">총 수량</th>
                      </>
                    )}
                    {canExpandBatchDetail && (
                      <th
                        className={`h-12 text-center ${
                          likeSettlementCols
                            ? 'px-2'
                            : showGroupedSettlementTable
                              ? 'px-2 w-[180px]'
                              : 'px-4 min-w-[120px]'
                        }`}
                      >
                        신청 상세
                      </th>
                    )}
                    <th
                      className={`h-12 text-center ${
                        useArchiveLedgerTable || showGroupedSettlementTable
                          ? 'px-1'
                          : 'w-[120px] px-2'
                      }`}
                    >
                      <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                        <span className="whitespace-nowrap">발주서</span>
                      </div>
                    </th>
                    {showGroupedSettlementTable && (
                      <th className="h-12 px-1 text-center whitespace-nowrap min-w-[5.5rem]">
                        외주사
                      </th>
                    )}
                    {showGroupedSettlementTable && (
                      <th
                        className={`h-12 px-1 text-center whitespace-nowrap ${
                          !showOrderManagerColumn ? 'border-r border-slate-300' : ''
                        }`}
                      >
                        발주확정일
                      </th>
                    )}
                    {showOrderManagerColumn &&
                      (showGroupedSettlementTable || useArchiveLedgerTable) && (
                      <th
                        className={`h-12 text-left px-1 ${
                          showGroupedSettlementTable && !useArchiveLedgerTable
                            ? 'border-r border-slate-300'
                            : ''
                        }`}
                      >
                        발주담당자
                      </th>
                    )}
                    {useArchiveLedgerTable && (
                      <>
                        <th className="h-12 px-1 text-center">
                          <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                            <span className="whitespace-nowrap">명세 확인 금액</span>
                            <span className="text-[9px] font-medium text-indigo-700/80 normal-case tracking-normal whitespace-nowrap">
                              (클릭·상세)
                            </span>
                          </div>
                        </th>
                        <th className="h-12 px-1 text-left">확인자</th>
                        <th className="h-12 w-28 px-1 text-center">완료일자</th>
                      </>
                    )}
                    {showInspectStatusColumn && (
                      <th className="h-12 px-0.5 text-center w-[148px] min-w-[148px] max-w-[148px]">
                        <div className="flex flex-col items-center justify-center gap-1 px-0.5 py-1">
                          <span className="inline-flex items-center justify-center gap-0.5 whitespace-nowrap">
                            명세서 업로드 검수
                          </span>
                          <button
                            type="button"
                            onClick={openCompareModal}
                            disabled={!canEdit || !settlementActionsEnabled}
                            title={
                              !settlementActionsEnabled
                                ? '마스터 명세표 게시 후 이용 가능'
                                : !canEdit
                                  ? '편집 권한 필요'
                                  : selectedBatchIds.size === 0
                                    ? '비교할 발주 묶음을 체크박스로 선택해 주세요'
                                    : `상단 등록 명세표와 선택 ${selectedBatchIds.size}건을 대조 검수합니다`
                            }
                            className={`h-7 box-border inline-flex items-center justify-center px-2.5 text-[12px] font-medium rounded-lg whitespace-nowrap transition-colors ${
                              canEdit && settlementActionsEnabled
                                ? 'bg-amber-500 hover:bg-amber-600 text-white'
                                : DISABLED_ACTION_BTN
                            }`}
                          >
                            선택건 파일로 검수({selectedBatchIds.size}건)
                          </button>
                          <input
                            type="checkbox"
                            onChange={handleSelectAllBatches}
                            checked={allPageBatchesSelected}
                            disabled={selectablePageBatches.length === 0}
                            className={`w-3 h-3 accent-amber-500 ${
                              selectablePageBatches.length === 0
                                ? 'cursor-not-allowed opacity-40'
                                : 'cursor-pointer'
                            }`}
                            title={
                              selectablePageBatches.length === 0
                                ? '선택할 미확정 묶음이 없습니다'
                                : '현재 페이지 전체 선택'
                            }
                          />
                        </div>
                      </th>
                    )}
                    {showStatementCompareColumn && (
                      <th className="h-12 w-[132px] min-w-[132px] px-1 text-center border-r border-slate-300">
                        <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                          <span className="whitespace-nowrap">명세표 수기 대조</span>
                        </div>
                      </th>
                    )}
                    {showArchiveAmountColumn && (
                      <th className="h-12 px-1 text-center">
                        <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                          <span className="whitespace-nowrap">명세 확인 금액</span>
                          <span className="text-[9px] font-medium text-indigo-700/80 normal-case tracking-normal whitespace-nowrap">
                            (클릭·상세)
                          </span>
                        </div>
                      </th>
                    )}
                    {showArchiveMetaColumns && (
                      <>
                        <th className="h-12 px-1 text-left">확인자</th>
                        <th className="h-12 px-1 text-center">완료일자</th>
                      </>
                    )}
                    {isDeptSettlement && (
                      <th className="h-12 w-[64px] min-w-[64px] px-0.5 text-center" title="보조 관리 액션">
                        <span className="sr-only">관리 메뉴</span>
                      </th>
                    )}
                    {isMasterDashboard && (
                      <th className="h-12 px-1.5 text-center min-w-[10.5rem]">
                        <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                          <span className="whitespace-nowrap">명세대조 완료 보관함 이동 처리</span>
                          <span className="text-[10px] font-medium text-indigo-700/80 normal-case tracking-normal whitespace-nowrap">
                            (Edit)
                          </span>
                        </div>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-slate-100 text-[12px] font-medium text-slate-700">
                  {filteredBatches.length === 0 ? (
                    <tr>
                      <td
                        colSpan={
                          isArchiveBoard
                            ? (showBatchSelect ? 1 : 0) +
                              2 + // NO · 발주번호
                              (canExpandBatchDetail ? 1 : 0) +
                              3 + // 발주서 · 외주사 · 발주확정일
                              (showOrderManagerColumn ? 1 : 0) +
                              (showArchiveAmountColumn ? 1 : 0) +
                              (showArchiveMetaColumns ? 2 : 0)
                            : canExpandBatchDetail
                              ? 11
                              : 9
                        }
                        className="p-16 text-center text-slate-400 text-[11px] font-medium"
                      >
                        {isArchiveBoard
                          ? '대조완료 보관함에 이동된 묶음이 없습니다.'
                          : '정산 대상 묶음이 없습니다. 검수 탭에서 수령완료 후 정산 이동해 주세요.'}
                      </td>
                    </tr>
                  ) : (
                    pageBatches.map((batch, idx) => {
                      const kind = getBatchLabelKind(batch, activeCategory);
                      const expanded = expandedBatchIds.has(batch.id);
                      const rowNo =
                        filteredBatches.length -
                        ((currentPage - 1) * BATCH_PAGE_SIZE + idx);
                      const ledgerCell =
                        useArchiveLedgerTable || showGroupedSettlementTable;
                      const leadingSelectPad = (className: string) =>
                        showLeadingSelect ? (
                          <td className={className} aria-hidden />
                        ) : null;
                      return (
                        <React.Fragment key={batch.id}>
                          <tr
                            className={`h-16 transition-colors ${
                              selectedBatchIds.has(batch.id)
                                ? 'bg-indigo-50/50'
                                : 'hover:bg-indigo-50/40'
                            }`}
                          >
                            {showLeadingSelect && (
                            <td
                              className={`text-center ${
                                isArchiveBoard
                                  ? 'px-0'
                                  : ledgerCell
                                    ? 'w-10 px-0'
                                    : 'px-4'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={selectedBatchIds.has(batch.id)}
                                onChange={() => handleSelectBatchRow(batch.id)}
                                className="w-3 h-3 accent-indigo-600 cursor-pointer"
                              />
                            </td>
                            )}
                            <td
                              className={`text-center font-mono text-slate-500 tabular-nums ${
                                isArchiveBoard
                                  ? 'px-0'
                                  : ledgerCell
                                    ? 'w-12 px-0'
                                    : 'px-2'
                              }`}
                            >
                              {rowNo}
                            </td>
                            <td
                              className={`text-slate-800 whitespace-nowrap truncate ${
                                likeSettlementCols
                                  ? 'px-2 text-left'
                                  : ledgerCell
                                    ? 'w-64 px-3 text-left'
                                    : 'px-2 text-left'
                              } ${canExpandBatchDetail ? 'cursor-pointer' : ''}`}
                              onClick={
                                canExpandBatchDetail
                                  ? () => toggleBatchExpand(batch.id)
                                  : undefined
                              }
                              title={formatBatchDisplayName(batch.id, kind)}
                            >
                              {formatBatchDisplayName(batch.id, kind)}
                            </td>
                            {!showGroupedSettlementTable && (
                            <td
                              className={`text-slate-800 whitespace-nowrap ${
                                ledgerCell
                                  ? 'px-1 text-center'
                                  : 'px-4 text-center'
                              }`}
                            >
                              {batch.dispatchedAt
                                ? getKSTDateString(batch.dispatchedAt)
                                : '-'}
                            </td>
                            )}
                            {useArchiveLedgerTable && (
                              <>
                                <td
                                  className="px-1 text-left text-slate-700 truncate"
                                  title={(batch.vendors || []).join(', ') || ''}
                                >
                                  {(batch.vendors || []).join(', ') || '-'}
                                </td>
                                <td className="px-1 text-center text-indigo-700 tabular-nums">
                                  {formatBatchQuantityLabel(batch)}
                                </td>
                              </>
                            )}
                            {canExpandBatchDetail && (
                              <td
                                className={`text-center cursor-pointer min-w-0 ${
                                  showGroupedSettlementTable ? 'px-2' : 'px-4'
                                }`}
                                onClick={() => toggleBatchExpand(batch.id)}
                                title={[
                                  `${batch.items?.length || 0}건`,
                                  formatBatchQuantityLabel(batch),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              >
                                <span className="text-slate-700 underline underline-offset-2 whitespace-nowrap">
                                  상세보기({batch.items?.length || 0}건)
                                </span>
                              </td>
                            )}
                            <td
                              className={`text-center ${
                                ledgerCell ? 'px-1' : 'px-2'
                              }`}
                            >
                              {(() => {
                                const kind = getBatchLabelKind(batch, activeCategory);
                                const items = batch.items || [];
                                const isOffice =
                                  kind === 'office' ||
                                  (items.length > 0 &&
                                    items.every((i) => i.category === 'OFFICE_SUPPLIES'));
                                if (isOffice) {
                                  const busy = fileBundleBusyId === batch.id;
                                  return (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleOfficeQuoteDownload(batch)}
                                      title="묶음 안 PDF는 합본, 엑셀은 취합 발주서 시트 1개만 받습니다."
                                      className="h-7 box-border inline-flex items-center justify-center px-2.5 text-[12px] font-medium rounded-lg whitespace-nowrap transition-colors bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 disabled:opacity-60"
                                    >
                                      📥 발주서 다운
                                    </button>
                                  );
                                }
                                return (
                                  <button
                                    type="button"
                                    onClick={() => void handleBatchExcel(batch)}
                                    title="발주서 엑셀 다운로드"
                                    className="h-7 box-border inline-flex items-center justify-center px-2.5 text-[12px] font-medium rounded-lg whitespace-nowrap transition-colors bg-white hover:bg-slate-50 text-slate-700 border border-slate-200"
                                  >
                                    📥 발주서 다운
                                  </button>
                                );
                              })()}
                            </td>
                            {showGroupedSettlementTable && (
                              <td
                                className="px-1 text-center text-slate-800 whitespace-nowrap truncate max-w-[8rem]"
                                title={(batch.vendors || []).filter(Boolean).join(', ') || ''}
                              >
                                {(batch.vendors || []).filter(Boolean).join(', ') || '-'}
                              </td>
                            )}
                            {showGroupedSettlementTable && (
                              <td
                                className={`px-1 text-center text-slate-800 whitespace-nowrap ${
                                  !showOrderManagerColumn
                                    ? 'border-r border-slate-300'
                                    : ''
                                }`}
                              >
                                {batch.dispatchedAt
                                  ? getKSTDateString(batch.dispatchedAt)
                                  : '-'}
                              </td>
                            )}
                            {showOrderManagerColumn &&
                              (showGroupedSettlementTable || useArchiveLedgerTable) && (
                              <td
                                className={`text-left px-1 ${
                                  showGroupedSettlementTable && !useArchiveLedgerTable
                                    ? 'border-r border-slate-300'
                                    : ''
                                }`}
                              >
                                {renderPersonTwoLine(
                                  getBatchOrderManager(batch),
                                  getBatchReceiveInspectorIfDifferent(batch)
                                )}
                              </td>
                            )}
                            {useArchiveLedgerTable && (
                              <>
                                <td className="px-1 text-center">
                                  {(() => {
                                    const amount = getBatchFinalAmount(batch);
                                    if (amount <= 0) {
                                      return (
                                        <span className="text-[10px] font-bold text-slate-300">—</span>
                                      );
                                    }
                                    return (
                                      <button
                                        type="button"
                                        title="건별 정산금액 표 보기"
                                        onClick={() => openStatementModal(batch)}
                                        className="text-[11px] font-medium text-indigo-700 tabular-nums underline underline-offset-2 hover:text-indigo-900"
                                      >
                                        ₩{amount.toLocaleString('ko-KR')}
                                      </button>
                                    );
                                  })()}
                                </td>
                                <td className="px-1 text-left">
                                  {renderPersonTwoLine(getBatchProcessor(batch))}
                                </td>
                                <td className="w-28 px-1 text-center text-slate-800 tabular-nums whitespace-nowrap text-[11px] font-medium">
                                  {getBatchClosingDateLabel(batch)}
                                </td>
                              </>
                            )}
                            {showInspectStatusColumn && (
                              <td className="px-1 text-center">
                                {(() => {
                                  const inspect = getBatchInspectStatus(batch);
                                  const confirmed = isBatchStatementConfirmed(batch);
                                  const { matchCount, mismatchCount } =
                                    getBatchInspectCounts(batch);
                                  return (
                                    <div className="flex flex-col items-center justify-center gap-1">
                                      <input
                                        type="checkbox"
                                        checked={
                                          !confirmed && selectedBatchIds.has(batch.id)
                                        }
                                        disabled={confirmed}
                                        onChange={() => handleSelectBatchRow(batch.id)}
                                        className={`w-3 h-3 accent-amber-500 ${
                                          confirmed
                                            ? 'cursor-not-allowed opacity-40'
                                            : 'cursor-pointer'
                                        }`}
                                        title={
                                          confirmed
                                            ? '대조 확정된 묶음은 선택할 수 없습니다'
                                            : '명세 대조 검수 대상 선택'
                                        }
                                      />
                                      {inspect === 'match' ? (
                                        <span className="font-medium text-emerald-600 whitespace-nowrap">
                                          일치{matchCount > 0 ? ` ${matchCount}건` : ''}
                                        </span>
                                      ) : inspect === 'mismatch' ? (
                                        <span
                                          className="font-medium text-rose-600 whitespace-nowrap"
                                          title={`일치 ${matchCount}건 / 불일치 ${mismatchCount}건`}
                                        >
                                          불일치 {mismatchCount}건 / 일치 {matchCount}건
                                        </span>
                                      ) : (
                                        <span className="font-medium text-slate-400 whitespace-nowrap">
                                          미검수
                                        </span>
                                      )}
                                    </div>
                                  );
                                })()}
                              </td>
                            )}
                            {showStatementCompareColumn && (
                              <td className="px-1 text-center border-r border-slate-300">
                                {(() => {
                                  const allSettled = batchAllItemsSettled(batch);
                                  const handConfirmed =
                                    allSettled && isBatchHandConfirmed(batch);
                                  const compareConfirmed =
                                    allSettled &&
                                    !handConfirmed &&
                                    isBatchCompareConfirmed(batch);
                                  const inspectMatched =
                                    allSettled && getBatchInspectStatus(batch) === 'match';
                                  const label = '명세표 수기 대조';
                                  const locked = !settlementActionsEnabled;
                                  const editBlocked = !canEdit;
                                  /** 4코너·마스터 공통: 한 건이라도 취소·미확정이면 수기 대조 버튼 */
                                  const confirmed =
                                    allSettled &&
                                    (handConfirmed || compareConfirmed || inspectMatched);
                                  if (confirmed) {
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => openStatementModal(batch)}
                                        title={
                                          handConfirmed
                                            ? '수기 단가 확정됨 · 다시 열어 수정 가능'
                                            : inspectMatched
                                              ? '파일 검수 전원 일치 · 다시 열어 확인 가능'
                                              : '명세표 대조 확정됨 · 다시 열어 수정 가능'
                                        }
                                        className="font-medium text-emerald-600 whitespace-nowrap hover:underline underline-offset-2"
                                      >
                                        대조 확정됨
                                      </button>
                                    );
                                  }
                                  return (
                                    <button
                                      type="button"
                                      disabled={locked || editBlocked}
                                      title={
                                        locked
                                          ? '마스터 명세표 게시 후 이용 가능'
                                          : editBlocked
                                            ? '편집 권한 필요'
                                            : '검수 불일치여도 수기 단가로 확정할 수 있습니다'
                                      }
                                      onClick={() => openStatementModal(batch)}
                                      className={`h-7 box-border inline-flex items-center justify-center px-2.5 text-[12px] font-medium rounded-lg whitespace-nowrap transition-colors ${
                                        locked || editBlocked
                                          ? DISABLED_ACTION_BTN
                                          : 'bg-amber-500 hover:bg-amber-600 text-white'
                                      }`}
                                    >
                                      {label}
                                    </button>
                                  );
                                })()}
                              </td>
                            )}
                            {isDeptSettlement && (
                              <td className="px-0.5 text-center whitespace-nowrap">
                                <button
                                  type="button"
                                  data-action-kebab
                                  title={!canEdit ? '편집 권한 필요' : '더보기'}
                                  onClick={(e) => openActionMenu(e, batch.id)}
                                  className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                                    actionMenu?.id === batch.id
                                      ? 'bg-slate-200 text-slate-800'
                                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                                  }`}
                                >
                                  <svg viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor" aria-hidden>
                                    <circle cx="10" cy="4.5" r="1.6" />
                                    <circle cx="10" cy="10" r="1.6" />
                                    <circle cx="10" cy="15.5" r="1.6" />
                                  </svg>
                                </button>
                              </td>
                            )}
                            {isMasterDashboard && (
                              <td className="px-1.5 text-center min-w-[10.5rem]">
                                {canMoveBatchToMasterArchive(batch) ? (
                                  <button
                                    type="button"
                                    disabled={!canEdit}
                                    title={
                                      !canEdit
                                        ? '편집 권한 필요'
                                        : '검수 일치·대조확정 → 명세대조 완료 보관함 이동 처리'
                                    }
                                    onClick={() => handleMasterArchiveBatch(batch)}
                                    className={`h-7 box-border inline-flex items-center justify-center px-2.5 text-[12px] font-medium rounded-lg w-full whitespace-nowrap transition-colors ${
                                      canEdit
                                        ? 'bg-indigo-700 hover:bg-indigo-800 text-white'
                                        : DISABLED_ACTION_BTN
                                    }`}
                                  >
                                    → 명세대조 완료 보관함 이동 처리
                                  </button>
                                ) : (
                                  <span className="font-medium text-slate-300">—</span>
                                )}
                              </td>
                            )}
                            {showArchiveAmountColumn && (
                              <td className="px-1 text-center">
                                {(() => {
                                  const amount = getBatchFinalAmount(batch);
                                  if (amount <= 0) {
                                    return (
                                      <span className="text-[10px] font-medium text-slate-300">
                                        —
                                      </span>
                                    );
                                  }
                                  return (
                                    <button
                                      type="button"
                                      title="건별 정산금액 표 보기"
                                      onClick={() => openStatementModal(batch)}
                                      className="text-[11px] font-medium text-indigo-700 tabular-nums underline underline-offset-2 hover:text-indigo-900"
                                    >
                                      ₩{amount.toLocaleString('ko-KR')}
                                    </button>
                                  );
                                })()}
                              </td>
                            )}
                            {showArchiveMetaColumns && (
                              <>
                                <td className="px-1 text-left">
                                  {renderPersonTwoLine(getBatchProcessor(batch))}
                                </td>
                                <td className="px-1 text-center text-slate-800 tabular-nums whitespace-nowrap text-[11px] font-medium">
                                  {getBatchClosingDateLabel(batch)}
                                </td>
                              </>
                            )}
                          </tr>

                          {canExpandBatchDetail && expanded &&
                            (getBatchLabelKind(batch, activeCategory) === 'office' ? (
                              isDeptSettlement ? (
                              <tr className="bg-slate-200/90 text-slate-700 text-[10px] font-medium border-y border-slate-300">
                                {leadingSelectPad('h-9 px-0 bg-slate-200/90')}
                                <td className="h-9 px-2 text-center border-l-4 border-l-blue-500 bg-slate-200/90">
                                  NO
                                </td>
                                <td className="h-9 px-2 text-left whitespace-nowrap">코드</td>
                                <td
                                  colSpan={3}
                                  className="h-9 px-2 text-left whitespace-nowrap"
                                >
                                  제품명
                                </td>
                                <td className="h-9 px-2 border-r border-slate-300 whitespace-nowrap">
                                  <span className="inline-flex w-full items-center justify-center text-center">
                                    수량
                                  </span>
                                </td>
                                <td className="h-9 px-1 text-center text-slate-400">—</td>
                                <td className="h-9 px-1 text-center text-slate-400 border-r border-slate-300">
                                  —
                                </td>
                                <td className="h-9 px-1 text-center text-slate-400">—</td>
                              </tr>
                              ) : (
                              <tr className="bg-slate-200/90 text-slate-700 text-[10px] font-medium border-y border-slate-300">
                                {leadingSelectPad('h-9 px-0 bg-slate-200/90')}
                                <td className="h-9 px-2 text-center border-l-4 border-l-blue-500 bg-slate-200/90">
                                  NO
                                </td>
                                <td className="h-9 px-2 text-left whitespace-nowrap">관리번호</td>
                                <td className="h-9 px-2 text-left whitespace-nowrap">
                                  {likeSettlementCols ? '신청일' : '관리용 제목 · 원문확인'}
                                </td>
                                <td className="h-9 px-2 text-left border-r border-slate-300">
                                  <div className="flex items-center justify-between gap-2 min-w-0">
                                    {likeSettlementCols ? (
                                      <>
                                        <span className="whitespace-nowrap">관리용 제목</span>
                                        <span className="whitespace-nowrap">신청자</span>
                                      </>
                                    ) : (
                                      <>
                                        <span className="whitespace-nowrap">신청일</span>
                                        <span className="whitespace-nowrap">부서·이름</span>
                                      </>
                                    )}
                                  </div>
                                </td>
                                <td
                                  colSpan={3}
                                  className="h-9 px-2 text-center border-r border-slate-300 whitespace-nowrap"
                                >
                                  견적 품목 (발주서~발주담당)
                                </td>
                                {showGroupedSettlementTable ? (
                                  isArchiveBoard ? (
                                    <>
                                      <td className="h-9 px-1 text-center text-slate-400">—</td>
                                      {showArchiveMetaColumns && (
                                        <>
                                          <td className="h-9 px-1 text-center text-slate-400">—</td>
                                          <td className="h-9 px-1 text-center text-slate-400">—</td>
                                        </>
                                      )}
                                    </>
                                  ) : (
                                    <>
                                      <td className="h-9 px-1 text-center text-slate-400">—</td>
                                      <td className="h-9 px-1 text-center text-slate-400 border-r border-slate-300">
                                        —
                                      </td>
                                      <td className="h-9 px-1 text-center text-slate-400">—</td>
                                    </>
                                  )
                                ) : (
                                  <>
                                    <td className="h-9 px-1 text-center text-slate-400 border-r border-slate-300">
                                      —
                                    </td>
                                    <td className="h-9 px-1 text-center text-slate-400">—</td>
                                  </>
                                )}
                              </tr>
                              )
                            ) : (
                              <tr className="bg-slate-200/90 text-slate-700 text-[10px] font-medium border-y border-slate-300">
                                {leadingSelectPad('h-9 px-0 bg-slate-200/90')}
                                <td className="h-9 px-2 text-center border-l-4 border-l-blue-500 bg-slate-200/90">
                                  NO
                                </td>
                                <td className="h-9 px-2 text-left whitespace-nowrap">관리번호</td>
                                {likeSettlementCols ? (
                                  <>
                                    {/* 신청상세 | 발주서(빈칸) | 외주사 | 발주확정일=신청일 | (담당=신청자) */}
                                    <td className="h-9 px-2 text-left whitespace-nowrap">
                                      관리용 제목
                                    </td>
                                    <td
                                      className="h-9 px-0"
                                      aria-hidden
                                    />
                                    {showGroupedSettlementTable && (
                                      <td className="h-9 px-1 text-center text-slate-400">
                                        —
                                      </td>
                                    )}
                                    {showGroupedSettlementTable && (
                                      <td
                                        className={`h-9 px-1 text-center whitespace-nowrap ${
                                          !showOrderManagerColumn
                                            ? 'border-r border-slate-300'
                                            : ''
                                        }`}
                                      >
                                        신청일
                                      </td>
                                    )}
                                    {showOrderManagerColumn ? (
                                      <>
                                        <td className="h-9 px-2 text-left whitespace-nowrap border-r border-slate-300">
                                          신청자
                                        </td>
                                        {isArchiveBoard ? (
                                          <>
                                            <td className="h-9 px-1 text-center whitespace-nowrap">
                                              원문확인
                                            </td>
                                            {showArchiveMetaColumns && (
                                              <>
                                                <td className="h-9 px-1 text-center text-slate-400">
                                                  —
                                                </td>
                                                <td className="h-9 px-1 text-center text-slate-400">
                                                  —
                                                </td>
                                              </>
                                            )}
                                          </>
                                        ) : (
                                          <>
                                            <td className="h-9 px-1 text-center text-slate-400">
                                              —
                                            </td>
                                            <td className="h-9 px-1 text-center text-slate-400 border-r border-slate-300">
                                              —
                                            </td>
                                            <td className="h-9 px-1 text-center whitespace-nowrap">
                                              원문확인
                                            </td>
                                          </>
                                        )}
                                      </>
                                    ) : (
                                      <td className="h-9 px-1 text-center whitespace-nowrap">
                                        <div className="flex items-center justify-between gap-2 px-1 min-w-0">
                                          <span className="whitespace-nowrap">신청자</span>
                                          <span className="whitespace-nowrap">원문확인</span>
                                        </div>
                                      </td>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    <td className="h-9 px-2 text-left whitespace-nowrap">
                                      관리용 제목
                                    </td>
                                    <td className="h-9 px-2 text-left border-r border-slate-300">
                                      <div className="flex items-center justify-between gap-2 min-w-0">
                                        <span className="whitespace-nowrap">신청일</span>
                                        <span className="whitespace-nowrap">부서·이름</span>
                                      </div>
                                    </td>
                                    <td className="h-9 px-1 text-center whitespace-nowrap">
                                      원문확인
                                    </td>
                                    <td className="h-9 px-1 text-center text-slate-400 border-r border-slate-300">
                                      —
                                    </td>
                                    <td className="h-9 px-1 text-center text-slate-400">—</td>
                                  </>
                                )}
                              </tr>
                            ))}
                          {canExpandBatchDetail &&
                            expanded &&
                            isDeptSettlement &&
                            getBatchLabelKind(batch, activeCategory) === 'office'
                            ? (() => {
                                const rawLines: OfficeQuoteLine[] = [];
                                for (const item of batch.items || []) {
                                  if (item.category !== 'OFFICE_SUPPLIES') continue;
                                  rawLines.push(...getOfficeQuoteStats(item).lines);
                                }
                                const merged = mergeOfficeQuoteLinesByCode(rawLines);
                                if (merged.length === 0) {
                                  return (
                                    <tr className="h-12 bg-white text-[11px] text-slate-400 border-y border-slate-100">
                                      {leadingSelectPad('px-0 bg-slate-50/50')}
                                      <td
                                        colSpan={9}
                                        className="px-4 py-6 text-center border-l-4 border-l-blue-500"
                                      >
                                        발주서 품목이 없습니다.
                                      </td>
                                    </tr>
                                  );
                                }
                                return merged.map((line, idx) => (
                                  <tr
                                    key={`merged-${String(line.code || '').trim() || 'n'}-${line.unitPrice}-${idx}`}
                                    className="h-12 bg-white hover:bg-slate-50/90 text-[11px] font-medium text-slate-700 border-y border-slate-100"
                                  >
                                    {leadingSelectPad('px-0 bg-slate-50/50')}
                                    <td className="px-2 text-center border-l-4 border-l-blue-500 bg-slate-50/70">
                                      <span className="text-[10px] font-mono text-slate-500 tabular-nums">
                                        {idx + 1}
                                      </span>
                                    </td>
                                    <td
                                      className="px-2 text-left font-mono text-indigo-700 whitespace-nowrap truncate bg-slate-50/50"
                                      title={line.code || ''}
                                    >
                                      {String(line.code || '').trim() || '—'}
                                    </td>
                                    <td
                                      colSpan={3}
                                      className="px-2 text-left bg-slate-50/50"
                                      title={line.productName || ''}
                                    >
                                      <span className="truncate block">
                                        {line.productName || '-'}
                                      </span>
                                    </td>
                                    <td className="px-2 border-r border-slate-300 bg-slate-50/50 tabular-nums">
                                      <span className="inline-flex w-full items-center justify-center text-center">
                                        {line.qty > 0 ? `${line.qty}개` : '—'}
                                      </span>
                                    </td>
                                    <td className="px-1 text-center text-slate-300 bg-slate-50/50">
                                      —
                                    </td>
                                    <td className="px-1 text-center text-slate-300 border-r border-slate-300 bg-slate-50/50">
                                      —
                                    </td>
                                    <td className="px-1 text-center text-slate-300 bg-slate-50/50">
                                      —
                                    </td>
                                  </tr>
                                ));
                              })()
                            : canExpandBatchDetail &&
                            expanded &&
                            (batch.items || []).flatMap((item, itemIdx) => {
                              const officeStats =
                                item.category === 'OFFICE_SUPPLIES'
                                  ? getOfficeQuoteStats(item)
                                  : null;
                              const dashTd = (key: string, borderR?: string) => (
                                <td
                                  key={key}
                                  className={`px-1 text-center text-slate-300 border-y border-slate-200 bg-slate-50/80${
                                    borderR ? ` ${borderR}` : ''
                                  }`}
                                >
                                  —
                                </td>
                              );
                              /** likeSettlementCols: 원문확인 이후 남는 칸만 (신청자·원문확인은 본문에서 배치) */
                              const trailingAfterSource = isArchiveBoard ? (
                                showArchiveMetaColumns ? (
                                  <>
                                    {dashTd('t3')}
                                    {dashTd('t4')}
                                  </>
                                ) : null
                              ) : null;
                              /** 구 레이아웃용 (likeSettlementCols 아님) */
                              const trailingLegacy = (
                                <>
                                  {dashTd('t1', 'border-r border-slate-300')}
                                  {dashTd('t2')}
                                </>
                              );
                              const settleColSpan = isArchiveBoard
                                ? (showBatchSelect ? 1 : 0) +
                                  2 + // NO · 발주번호
                                  (canExpandBatchDetail ? 1 : 0) +
                                  3 + // 발주서 · 외주사 · 발주확정일
                                  (showOrderManagerColumn ? 1 : 0) +
                                  (showArchiveAmountColumn ? 1 : 0) +
                                  (showArchiveMetaColumns ? 2 : 0)
                                : 11;
                              /** 발주서다운 · 외주사 · (발주확정일) · 발주담당자 */
                              const officeQuoteColSpan = showGroupedSettlementTable ? 4 : 3;

                              if (item.category === 'OFFICE_SUPPLIES') {
                                const canForceEdit =
                                  isMasterDashboard &&
                                  canEdit &&
                                  (item.options || {}).masterSettledArchived !== true;
                                const editing =
                                  isMasterDashboard && officeEditRequestId === item.id;
                                const displayLines = editing
                                  ? officeEditDrafts
                                  : officeStats?.lines || [];
                                const lineRows =
                                  displayLines.length > 0
                                    ? displayLines
                                    : [
                                        {
                                          lineNo: 0,
                                          code: '',
                                          productName: '(견적 품목 없음)',
                                          unitPrice: 0,
                                          qty: 0,
                                          supplyPrice: 0,
                                        } as OfficeQuoteLine,
                                      ];

                                const titleRow = (
                                  <tr
                                    key={`${item.id}-office-title`}
                                    className="h-12 bg-slate-50/80 hover:bg-slate-100/80 text-[11px] font-medium text-slate-700 border-y border-slate-200"
                                  >
                                    {leadingSelectPad('px-0 bg-slate-50/80')}
                                    <td className="px-2 text-center border-l-4 border-l-blue-500 bg-slate-100/70">
                                      <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                                        {itemIdx + 1}
                                      </span>
                                    </td>
                                    <td
                                      className="px-2 text-left font-mono text-slate-900 tabular-nums truncate bg-slate-50/80"
                                      title={item.postNumber}
                                    >
                                      {item.postNumber}
                                    </td>
                                    {likeSettlementCols ? (
                                      <>
                                        <td className="px-2 text-left text-slate-800 whitespace-nowrap bg-slate-50/80">
                                          {getKSTDateString(item.createdAt)}
                                        </td>
                                        <td
                                          className="px-2 text-left min-w-0 border-r border-slate-200 bg-slate-50/80"
                                          title={[item.title, item.userName]
                                            .filter(Boolean)
                                            .join(' / ')}
                                        >
                                          <div className="flex items-center justify-between gap-2 min-w-0">
                                            <span className="truncate min-w-0 flex-1 font-medium text-slate-800">
                                              {item.title || '-'}
                                            </span>
                                            <span className="min-w-0 max-w-[4.5rem] text-right truncate text-slate-800">
                                              {item.userName || '-'}
                                            </span>
                                          </div>
                                        </td>
                                      </>
                                    ) : (
                                      <>
                                    <td
                                      className="px-2 text-left bg-slate-50/80"
                                      title={item.title || ''}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="truncate flex-1 font-medium text-slate-800">
                                          {item.title || '-'}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setDetailItem(item)}
                                          className="shrink-0 px-2 py-1 text-[10px] font-medium rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200"
                                        >
                                          원문확인
                                        </button>
                                      </div>
                                    </td>
                                    <td
                                      className="px-2 text-left min-w-0 border-r border-slate-200 bg-slate-50/80"
                                      title={[
                                        getKSTDateString(item.createdAt),
                                        item.deptName,
                                        item.userName,
                                      ]
                                        .filter(Boolean)
                                        .join(' / ')}
                                    >
                                      <div className="flex items-start justify-between gap-2 min-w-0">
                                        <span className="whitespace-nowrap tabular-nums text-slate-800 shrink-0">
                                          {getKSTDateString(item.createdAt)}
                                        </span>
                                        <div className="min-w-0 text-left">
                                          <span className="text-[10px] font-medium text-slate-500 block truncate">
                                            {item.deptName || '-'}
                                          </span>
                                          <span className="text-slate-800 block truncate">
                                            {item.userName || '-'}
                                          </span>
                                        </div>
                                      </div>
                                    </td>
                                      </>
                                    )}
                                    <td
                                      colSpan={officeQuoteColSpan}
                                      className="px-2 text-center text-[10px] font-medium text-slate-400 border-r border-slate-300 bg-slate-50/80"
                                    >
                                      견적 {lineRows.length}품목 ↓
                                    </td>
                                    {isArchiveBoard ? (
                                      <>
                                        {showArchiveAmountColumn && (
                                          <td className="px-1 text-center text-slate-300 bg-slate-50/80">
                                            —
                                          </td>
                                        )}
                                        {showArchiveMetaColumns && (
                                          <>
                                            <td className="px-1 text-center text-slate-300 bg-slate-50/80">
                                              —
                                            </td>
                                            <td className="px-1 text-center text-slate-300 bg-slate-50/80">
                                              —
                                            </td>
                                          </>
                                        )}
                                      </>
                                    ) : (
                                      <>
                                        {showGroupedSettlementTable && (
                                          <td className="px-1 text-center text-slate-300 bg-slate-50/80">
                                            —
                                          </td>
                                        )}
                                        <td className="px-1 text-center text-slate-300 border-r border-slate-300 bg-slate-50/80">
                                          —
                                        </td>
                                        <td className="px-1 text-center text-slate-300 bg-slate-50/80">
                                          —
                                        </td>
                                      </>
                                    )}
                                  </tr>
                                );

                                const mapped = lineRows.map((line, lineIdx) => (
                                  <tr
                                    key={`${item.id}-${editing ? `e${lineIdx}` : line.lineNo}`}
                                    className={`h-12 bg-white hover:bg-slate-50/90 text-[11px] font-medium text-slate-700 border-y border-slate-100 ${
                                      editing ? 'bg-amber-50/40' : ''
                                    }`}
                                  >
                                    {leadingSelectPad(
                                      `px-0 ${editing ? 'bg-amber-50/40' : 'bg-slate-50/50'}`
                                    )}
                                    <td className="px-2 text-center border-l-4 border-l-blue-500 bg-slate-50/70">
                                      <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                                        {itemIdx + 1}-
                                        {editing ? lineIdx + 1 : line.lineNo || lineIdx + 1}
                                      </span>
                                    </td>
                                    <td className="px-2 text-center text-slate-300 bg-slate-50/50">
                                      —
                                    </td>
                                    <td className="px-2 text-center text-slate-300 bg-slate-50/50">
                                      —
                                    </td>
                                    <td className="px-2 text-center text-slate-300 border-r border-slate-200 bg-slate-50/50">
                                      —
                                    </td>
                                    <td
                                      colSpan={officeQuoteColSpan}
                                      className="px-2 text-left border-r border-slate-300 bg-slate-50/50"
                                      title={line.productName || ''}
                                    >
                                      {editing ? (
                                        <div className="flex items-center gap-2 min-w-0">
                                          <input
                                            type="text"
                                            value={line.productName}
                                            onChange={(e) => {
                                              const v = e.target.value;
                                              setOfficeEditDrafts((prev) =>
                                                prev.map((row, i) =>
                                                  i === lineIdx
                                                    ? { ...row, productName: v }
                                                    : row
                                                )
                                              );
                                            }}
                                            className="min-w-0 flex-1 rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] outline-none"
                                            placeholder="제품명"
                                          />
                                          <input
                                            type="number"
                                            min={1}
                                            value={line.qty || 1}
                                            onChange={(e) => {
                                              const qty = Math.max(
                                                1,
                                                parseInt(e.target.value, 10) || 1
                                              );
                                              setOfficeEditDrafts((prev) =>
                                                prev.map((row, i) =>
                                                  i === lineIdx
                                                    ? {
                                                        ...row,
                                                        qty,
                                                        supplyPrice:
                                                          row.unitPrice > 0
                                                            ? row.unitPrice * qty
                                                            : row.supplyPrice,
                                                      }
                                                    : row
                                                )
                                              );
                                            }}
                                            className="w-14 shrink-0 rounded border border-amber-300 bg-white px-1 py-0.5 text-center text-[11px] font-mono"
                                          />
                                          <button
                                            type="button"
                                            disabled={officeEditDrafts.length <= 1}
                                            onClick={() =>
                                              setOfficeEditDrafts((prev) =>
                                                prev.filter((_, i) => i !== lineIdx)
                                              )
                                            }
                                            className="shrink-0 px-2 py-0.5 text-[9px] font-medium rounded text-rose-600 bg-rose-50 border border-rose-200 hover:bg-rose-100 disabled:opacity-40"
                                          >
                                            삭제
                                          </button>
                                        </div>
                                      ) : (
                                        <div className="flex items-center gap-2 min-w-0">
                                          <span className="truncate flex-1">
                                            {line.lineNo > 0 && (
                                              <span className="font-mono text-slate-400 mr-1 text-[10px]">
                                                #{line.lineNo}
                                              </span>
                                            )}
                                            {line.productName || '-'}
                                          </span>
                                          {line.qty > 0 && (
                                            <span className="shrink-0 text-[10px] font-medium text-slate-500 tabular-nums">
                                              {line.qty}개
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </td>
                                    {isArchiveBoard ? (
                                      <>
                                        {showArchiveAmountColumn && (
                                          <td className="px-1 text-center text-slate-300 bg-slate-50/50">
                                            —
                                          </td>
                                        )}
                                        {showArchiveMetaColumns && (
                                          <>
                                            <td className="px-1 text-center text-slate-300 bg-slate-50/50">
                                              —
                                            </td>
                                            <td className="px-1 text-center text-slate-300 bg-slate-50/50">
                                              —
                                            </td>
                                          </>
                                        )}
                                      </>
                                    ) : (
                                      <>
                                        {showGroupedSettlementTable && (
                                          <td className="px-1 text-center text-slate-300 bg-slate-50/50">
                                            —
                                          </td>
                                        )}
                                        <td className="px-1 text-center text-slate-300 border-r border-slate-300 bg-slate-50/50">
                                          —
                                        </td>
                                        <td className="px-1 text-center text-slate-300 bg-slate-50/50">
                                          —
                                        </td>
                                      </>
                                    )}
                                  </tr>
                                ));

                                const footer: React.ReactElement[] = [];
                                if (isMasterDashboard) {
                                  if (editing) {
                                    footer.push(
                                      <tr
                                        key={`${item.id}-office-edit`}
                                        className="bg-amber-50/70 border-y border-slate-200"
                                      >
                                        <td
                                          colSpan={settleColSpan}
                                          className="px-3 py-2 border-l-4 border-l-blue-500"
                                        >
                                          <div className="flex flex-wrap items-center justify-end gap-2">
                                            <button
                                              type="button"
                                              disabled={officeEditSaving}
                                              onClick={() =>
                                                setOfficeEditDrafts((prev) => [
                                                  ...prev,
                                                  {
                                                    lineNo: prev.length + 1,
                                                    code: '',
                                                    productName: '',
                                                    unitPrice: 0,
                                                    qty: 1,
                                                    supplyPrice: 0,
                                                  },
                                                ])
                                              }
                                              className="px-2.5 py-1 text-[10px] font-medium rounded-lg bg-white border border-amber-300 text-amber-900"
                                            >
                                              + 항목 추가
                                            </button>
                                            <button
                                              type="button"
                                              disabled={officeEditSaving}
                                              onClick={cancelOfficeForceEdit}
                                              className="px-2.5 py-1 text-[10px] font-medium rounded-lg bg-slate-100 text-slate-600"
                                            >
                                              취소
                                            </button>
                                            <button
                                              type="button"
                                              disabled={officeEditSaving || !canEdit}
                                              onClick={() => saveOfficeForceEdit(item)}
                                              className="px-2.5 py-1 text-[10px] font-medium rounded-lg bg-indigo-600 text-white disabled:opacity-50"
                                            >
                                              {officeEditSaving ? '저장 중…' : '저장'}
                                            </button>
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  } else if (canForceEdit) {
                                    footer.push(
                                      <tr
                                        key={`${item.id}-office-force`}
                                        className="bg-slate-50/80 border-y border-slate-200"
                                      >
                                        <td
                                          colSpan={settleColSpan}
                                          className="px-3 py-2 text-right border-l-4 border-l-blue-500"
                                        >
                                          <button
                                            type="button"
                                            onClick={() => beginOfficeForceEdit(item)}
                                            className="px-2.5 py-1 text-[10px] font-medium rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100"
                                          >
                                            강제수정모드
                                          </button>
                                        </td>
                                      </tr>
                                    );
                                  }
                                }

                                return [titleRow, ...mapped, ...footer];
                              }

                              return [
                                <tr
                                  key={item.id}
                                  className="h-12 bg-slate-50/80 hover:bg-slate-100/80 text-[11px] font-medium text-slate-700 border-y border-slate-200"
                                >
                                  {leadingSelectPad('px-0 bg-slate-50/80')}
                                  <td className="px-2 text-center border-l-4 border-l-blue-500 bg-slate-100/70">
                                    <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                                      {itemIdx + 1}
                                    </span>
                                  </td>
                                  <td
                                    className="px-2 text-left font-mono text-slate-900 tabular-nums truncate bg-slate-50/80"
                                    title={item.postNumber}
                                  >
                                    {item.postNumber}
                                  </td>
                                  {likeSettlementCols ? (
                                    <>
                                      <td
                                        className="px-2 text-left min-w-0 bg-slate-50/80"
                                        title={item.title || ''}
                                      >
                                        <span className="font-medium text-slate-800 break-words whitespace-normal">
                                          {item.title || '-'}
                                        </span>
                                      </td>
                                      <td
                                        className="px-0 bg-slate-50/80"
                                        aria-hidden
                                      />
                                      {showGroupedSettlementTable && (
                                        <td className="px-1 text-center text-slate-300 bg-slate-50/80">
                                          —
                                        </td>
                                      )}
                                      {showGroupedSettlementTable && (
                                        <td
                                          className={`px-1 text-center text-slate-800 whitespace-nowrap tabular-nums bg-slate-50/80 ${
                                            !showOrderManagerColumn
                                              ? 'border-r border-slate-300'
                                              : ''
                                          }`}
                                        >
                                          {getKSTDateString(item.createdAt)}
                                        </td>
                                      )}
                                      {showOrderManagerColumn ? (
                                        <>
                                          <td
                                            className="px-2 text-left truncate bg-slate-50/80 border-r border-slate-300"
                                            title={item.userName || ''}
                                          >
                                            {item.userName || '-'}
                                          </td>
                                          {isArchiveBoard ? (
                                            <>
                                              <td className="px-1 text-center bg-slate-50/80">
                                                <button
                                                  type="button"
                                                  onClick={() => setDetailItem(item)}
                                                  className="px-2.5 py-1 text-[10px] font-medium rounded-lg transition-colors bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300"
                                                >
                                                  원문확인
                                                </button>
                                              </td>
                                              {trailingAfterSource}
                                            </>
                                          ) : (
                                            <>
                                              {dashTd('inspectDash')}
                                              {dashTd(
                                                'compareDash',
                                                'border-r border-slate-300'
                                              )}
                                              <td className="px-1 text-center bg-slate-50/80">
                                                <button
                                                  type="button"
                                                  onClick={() => setDetailItem(item)}
                                                  className="px-2.5 py-1 text-[10px] font-medium rounded-lg transition-colors bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300"
                                                >
                                                  원문확인
                                                </button>
                                              </td>
                                            </>
                                          )}
                                        </>
                                      ) : (
                                        <td className="px-1 bg-slate-50/80">
                                          <div className="flex items-center justify-between gap-2 min-w-0 px-0.5">
                                            <span
                                              className="truncate text-left text-slate-800"
                                              title={item.userName || ''}
                                            >
                                              {item.userName || '-'}
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() => setDetailItem(item)}
                                              className="shrink-0 px-2.5 py-1 text-[10px] font-medium rounded-lg transition-colors bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300"
                                            >
                                              원문확인
                                            </button>
                                          </div>
                                        </td>
                                      )}
                                    </>
                                  ) : (
                                    <>
                                      <td
                                        className="px-2 text-left truncate bg-slate-50/80"
                                        title={item.title || ''}
                                      >
                                        {item.title || '-'}
                                      </td>
                                      <td
                                        className="px-2 text-left min-w-0 border-r border-slate-200 bg-slate-50/80"
                                        title={[
                                          getKSTDateString(item.createdAt),
                                          item.deptName,
                                          item.userName,
                                        ]
                                          .filter(Boolean)
                                          .join(' / ')}
                                      >
                                        <div className="flex items-start justify-between gap-2 min-w-0">
                                          <span className="whitespace-nowrap tabular-nums text-slate-800 shrink-0">
                                            {getKSTDateString(item.createdAt)}
                                          </span>
                                          <div className="min-w-0 text-left">
                                            <span className="text-[10px] font-medium text-slate-500 block truncate">
                                              {item.deptName || '-'}
                                            </span>
                                            <span className="text-slate-800 block truncate">
                                              {item.userName || '-'}
                                            </span>
                                            <span className="text-[10px] text-slate-500 block mt-0.5">
                                              <span className="font-mono tabular-nums">
                                                {item.quantity}
                                              </span>
                                              <span className="ml-0.5">
                                                {formatQuantityUnit(item)}
                                              </span>
                                            </span>
                                          </div>
                                        </div>
                                      </td>
                                      <td className="px-1 text-center bg-slate-50/80">
                                        <button
                                          type="button"
                                          onClick={() => setDetailItem(item)}
                                          className="px-2.5 py-1 text-[10px] font-medium rounded-lg transition-colors bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300"
                                        >
                                          원문확인
                                        </button>
                                      </td>
                                      {trailingLegacy}
                                    </>
                                  )}
                                </tr>,
                              ];
                            })}

                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>

          {!loading && filteredBatches.length > 0 && (
            <WindowedPagination
              currentPage={currentPage}
              totalPages={totalPages}
              onPageChange={setCurrentPage}
            />
          )}
        </div>
      </div>
    </div>

      {statementBatch && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm">
          <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto border border-slate-200">
          {clearStatementOffer && (
            <div className="absolute inset-0 z-[50] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px] rounded-2xl">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="clear-statement-offer-title"
                className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-6 pt-6 pb-4 space-y-2">
                  <h3
                    id="clear-statement-offer-title"
                    className="text-base font-black text-slate-900 leading-snug"
                  >
                    이 건의 명세 대조를 취소하시겠습니까?
                  </h3>
                  <p className="text-sm font-semibold text-slate-600 leading-relaxed">
                    <span className="font-black text-slate-800">
                      {clearStatementOffer.label}
                    </span>{' '}
                    단가가 <strong>-</strong> 로 바뀌며 미정산 처리됩니다.
                  </p>
                </div>
                <div className="px-6 pb-6 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={clearStatementBusy}
                    onClick={() => {
                      if (clearStatementBusy) return;
                      setClearStatementOffer(null);
                    }}
                    className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors disabled:opacity-50"
                  >
                    아니요
                  </button>
                  <button
                    type="button"
                    disabled={clearStatementBusy}
                    onClick={() => void confirmClearStatementOffer()}
                    className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-emerald-600 text-white hover:bg-emerald-700 transition-colors disabled:opacity-50"
                  >
                    {clearStatementBusy ? '처리 중…' : '네'}
                  </button>
                </div>
              </div>
            </div>
          )}
            <div className="p-6 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-900">명세표 대조</h3>
              <p className="text-xs text-slate-500 mt-1.5 font-semibold">
                {formatBatchDisplayName(
                  statementBatch.id,
                  getBatchLabelKind(statementBatch, activeCategory)
                )}{' '}
                ·{' '}
                {isStatementModalReadOnly
                  ? '외주 명세 단가 확인 (조회 전용)'
                  : '외주 명세 단가를 건별로 입력합니다.'}
              </p>
              {!isStatementModalReadOnly && (
              <p className="text-[10px] font-bold text-slate-500 mt-1.5">
                ※ 건별 <strong className="text-slate-700">대조 취소</strong> 시 단가는{' '}
                <strong className="text-slate-700">-</strong> 로 바뀌며 미정산입니다. (숫자{' '}
                <strong className="text-slate-700">0</strong> 은 정상 확정값입니다.)
              </p>
              )}
              {clearStatementError && (
                <p className="text-[11px] font-bold text-rose-600 mt-2">
                  {clearStatementError}
                </p>
              )}
            </div>
            <div className="p-6 overflow-x-auto space-y-3">
              {(() => {
                const items = statementBatch.items || [];
                type OfficeMergeMember = {
                  lineId: string;
                  qty: number;
                };
                type OfficeMergeRow = {
                  key: string;
                  code: string;
                  productName: string;
                  qty: number;
                  members: OfficeMergeMember[];
                };
                const mergeMap = new Map<string, OfficeMergeRow>();
                const mergeOrder: string[] = [];
                for (const item of items) {
                  if (item.category !== 'OFFICE_SUPPLIES') continue;
                  for (const line of getOfficeQuoteStats(item).lines) {
                    const code = String(line.code || '').replace(/\s+/g, '').trim();
                    const name = String(line.productName || '').replace(/\s+/g, '').trim();
                    const price = Number(line.unitPrice) || 0;
                    const mergeKey = code
                      ? `${code}|${price}`
                      : `n:${name}|${price}`;
                    const lineId = makeOfficeQuoteLineId(item.id, line.lineNo);
                    const prev = mergeMap.get(mergeKey);
                    if (prev) {
                      prev.qty += Number(line.qty) || 0;
                      prev.members.push({
                        lineId,
                        qty: Number(line.qty) || 0,
                      });
                    } else {
                      mergeMap.set(mergeKey, {
                        key: mergeKey,
                        code: String(line.code || '').trim(),
                        productName: line.productName || '-',
                        qty: Number(line.qty) || 0,
                        members: [{ lineId, qty: Number(line.qty) || 0 }],
                      });
                      mergeOrder.push(mergeKey);
                    }
                  }
                }
                const officeRows = mergeOrder.map((k) => mergeMap.get(k)!);
                const useOfficeLines = officeRows.length > 0;
                const totalQty = useOfficeLines
                  ? officeRows.reduce((s, r) => s + (r.qty || 0), 0)
                  : items.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
                const totalPrice = useOfficeLines
                  ? officeRows.reduce((s, r) => {
                      const rowSum = r.members.reduce((ms, m) => {
                        const n = moneyDigitsToNumber(priceDrafts[m.lineId] || '');
                        return ms + (n ?? 0);
                      }, 0);
                      return s + rowSum;
                    }, 0)
                  : items.reduce((s, i) => {
                      const n = moneyDigitsToNumber(priceDrafts[i.id] || '');
                      return s + (n ?? 0);
                    }, 0);
                const qtyUnit = useOfficeLines
                  ? '개'
                  : items[0]
                    ? formatQuantityUnit(items[0])
                    : '';
                /** 현판·제본·기타제작: 관리번호 대신 NO (정산 수기 대조 동일 형식) */
                const hideManageNumberCat = String(
                  activeCategory || lockedCategory || ''
                ).toUpperCase();
                const hideManageNumber =
                  hideManageNumberCat === 'SIGN' ||
                  hideManageNumberCat === 'JEBON' ||
                  hideManageNumberCat === 'PRINT' ||
                  (items.length > 0 &&
                    items.every(
                      (i) =>
                        i.category === 'SIGN' ||
                        i.category === 'JEBON' ||
                        i.category === 'PRINT'
                    ));
                const distributeMergedAmount = (
                  members: OfficeMergeMember[],
                  totalDigits: string
                ) => {
                  const total = moneyDigitsToNumber(totalDigits) ?? 0;
                  const qtySum = members.reduce((s, m) => s + (m.qty || 0), 0);
                  const next: Record<string, string> = {};
                  if (qtySum <= 0 || members.length === 0) {
                    members.forEach((m, i) => {
                      next[m.lineId] = i === 0 && total > 0 ? String(total) : '';
                    });
                    return next;
                  }
                  let allocated = 0;
                  members.forEach((m, i) => {
                    if (i === members.length - 1) {
                      next[m.lineId] = String(Math.max(0, total - allocated));
                    } else {
                      const share = Math.floor((total * (m.qty || 0)) / qtySum);
                      allocated += share;
                      next[m.lineId] = String(share);
                    }
                  });
                  return next;
                };
                return (
                  <>
                  <div className="flex items-center justify-end gap-4 px-1">
                    <div className="text-right">
                      <p className="text-[10px] font-bold text-slate-400">
                        {useOfficeLines ? '수량 합계 · 품목' : '수량 합계'}
                      </p>
                      <p className="text-sm font-black text-slate-800 font-mono">
                        {totalQty.toLocaleString()}
                        {qtyUnit}
                        {useOfficeLines ? ` · ${officeRows.length}품목` : ''}
                      </p>
                    </div>
                    <div className="text-right min-w-[140px]">
                      <p className="text-[10px] font-bold text-slate-400">최종 정산단가(원) 합계</p>
                      <p className="text-base font-black text-indigo-600 font-mono">
                        ₩{totalPrice.toLocaleString()}
                      </p>
                    </div>
                  </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 font-black border-b border-slate-200 text-[10px]">
                  <tr>
                    {useOfficeLines ? (
                      <>
                        <th className="h-10 px-2 text-center w-12">NO</th>
                        <th className="h-10 px-2 text-left">코드</th>
                        <th className="h-10 px-2 text-left">제품명</th>
                        <th className="h-10 px-2 text-center">수량</th>
                        <th className="h-10 px-2 text-right w-[140px]">정산금액(원)</th>
                        {!isStatementModalReadOnly && (
                          <th className="h-10 px-2 text-center w-[72px]">대조</th>
                        )}
                      </>
                    ) : (
                      <>
                        <th className="h-10 px-2 text-center w-12">
                          {hideManageNumber ? 'NO' : '관리번호'}
                        </th>
                        <th className="h-10 px-2 text-left">대상자</th>
                        <th className="h-10 px-2 text-left">제목</th>
                        <th className="h-10 px-2 text-center">수량</th>
                        <th className="h-10 px-2 text-right w-[140px]">정산단가(원)</th>
                        {!isStatementModalReadOnly && (
                          <th className="h-10 px-2 text-center w-[72px]">대조</th>
                        )}
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-bold text-slate-700">
                  {useOfficeLines
                    ? officeRows.map((row, idx) => {
                        const memberPending = (m: { lineId: string }) => {
                          const draft = priceDrafts[m.lineId];
                          if (draft != null && moneyDigitsOnly(draft) !== '') return false;
                          if (locallyClearedLineIdsRef.current.has(m.lineId)) return true;
                          const parsed = parseOfficeQuoteLineId(m.lineId);
                          if (
                            parsed &&
                            (locallyClearedIdsRef.current.has(parsed.requestId) ||
                              (statementBatch.items || []).some(
                                (it) =>
                                  it.id === parsed.requestId &&
                                  isItemStatementCleared(it)
                              ))
                          ) {
                            return true;
                          }
                          return isPricePendingDraft(draft);
                        };
                        const rowPending = row.members.every((m) => memberPending(m));
                        const rowSum = row.members.reduce((s, m) => {
                          if (memberPending(m)) return s;
                          const n = moneyDigitsToNumber(priceDrafts[m.lineId] || '');
                          return s + (n ?? 0);
                        }, 0);
                        const canClearRow =
                          !isStatementModalReadOnly &&
                          !rowPending &&
                          row.members.some((m) => !memberPending(m));
                        return (
                        <tr key={row.key} className="h-12">
                          <td className="px-2 text-center text-[11px] font-mono text-slate-500 tabular-nums">
                            {idx + 1}
                          </td>
                          <td
                            className="px-2 text-left font-mono text-[11px] text-indigo-700 whitespace-nowrap truncate max-w-[120px]"
                            title={row.code || ''}
                          >
                            {row.code || '—'}
                          </td>
                          <td className="px-2 text-left text-[11px] truncate max-w-[280px]" title={row.productName}>
                            {row.productName}
                          </td>
                          <td className="px-2 text-center text-[11px] tabular-nums">
                            {row.qty > 0 ? `${row.qty}개` : '—'}
                          </td>
                          <td className="px-2 text-right">
                            <input
                              type="text"
                              inputMode={rowPending ? 'text' : 'numeric'}
                              readOnly={isStatementModalReadOnly}
                              value={
                                rowPending
                                  ? PRICE_PENDING_MARK
                                  : formatMoneyDigits(String(rowSum))
                              }
                              title={
                                isStatementModalReadOnly
                                  ? '조회 전용'
                                  : rowPending
                                    ? '미정산 (-)'
                                    : '정산금액 입력'
                              }
                              onChange={(e) => {
                                if (isStatementModalReadOnly) return;
                                const raw = e.target.value.trim();
                                if (
                                  raw === '' ||
                                  raw === '-' ||
                                  raw === '—' ||
                                  raw === PRICE_PENDING_MARK
                                ) {
                                  for (const m of row.members) {
                                    locallyClearedLineIdsRef.current.add(m.lineId);
                                  }
                                  setPriceDrafts((prev) => {
                                    const next = { ...prev };
                                    for (const m of row.members) {
                                      next[m.lineId] = PRICE_PENDING_MARK;
                                    }
                                    return next;
                                  });
                                  return;
                                }
                                for (const m of row.members) {
                                  locallyClearedLineIdsRef.current.delete(m.lineId);
                                }
                                const distributed = distributeMergedAmount(
                                  row.members,
                                  moneyDigitsOnly(raw)
                                );
                                setPriceDrafts((prev) => ({
                                  ...prev,
                                  ...distributed,
                                }));
                              }}
                              className={`w-full rounded-lg px-2 py-1.5 text-right text-[11px] font-mono outline-none transition-colors ${
                                isStatementModalReadOnly
                                  ? 'bg-slate-50 border border-slate-200 text-slate-600 cursor-default'
                                  : rowPending
                                    ? 'bg-amber-50/80 border border-dashed border-amber-300 text-slate-500 font-black focus:border-indigo-400 focus:text-slate-800'
                                    : 'bg-slate-50 border border-slate-200 text-slate-800 focus:border-indigo-400'
                              }`}
                              placeholder="-"
                            />
                          </td>
                          {!isStatementModalReadOnly && (
                            <td className="px-2 text-center">
                              <button
                                type="button"
                                disabled={!canEdit || !canClearRow || clearStatementBusy}
                                title={
                                  !canEdit
                                    ? '편집 권한 필요'
                                    : canClearRow
                                      ? '이 품목의 대조·검수 반영을 취소합니다'
                                      : '취소할 대조 금액이 없습니다'
                                }
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const byReq = new Map<string, number[]>();
                                  for (const m of row.members) {
                                    const parsed = parseOfficeQuoteLineId(m.lineId);
                                    if (!parsed) continue;
                                    const list = byReq.get(parsed.requestId) || [];
                                    list.push(parsed.lineNo);
                                    byReq.set(parsed.requestId, list);
                                  }
                                  const targets = [...byReq.entries()].map(
                                    ([requestId, lineNos]) => ({ requestId, lineNos })
                                  );
                                  if (targets.length === 0) return;
                                  setClearStatementOffer({
                                    label: row.productName || row.code || `NO ${idx + 1}`,
                                    targets,
                                  });
                                }}
                                className="px-2 py-1 rounded-lg text-[10px] font-black text-rose-600 bg-rose-50 border border-rose-200 hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                              >
                                취소
                              </button>
                            </td>
                          )}
                        </tr>
                        );
                      })
                    : (statementBatch.items || []).map((item, idx) => (
                    <tr key={item.id} className="h-12">
                      <td className="px-2 text-center font-mono text-[11px] tabular-nums text-slate-500">
                        {hideManageNumber ? idx + 1 : item.postNumber}
                      </td>
                      <td className="px-2 text-left text-[11px]">{item.userName}</td>
                      <td className="px-2 text-left text-[11px] truncate max-w-[200px]" title={item.title}>
                        {item.title || '-'}
                      </td>
                      <td className="px-2 text-center text-[11px] tabular-nums">
                        {item.quantity}
                        {formatQuantityUnit(item)}
                      </td>
                      <td className="px-2 text-right">
                        {(() => {
                          const { text, pending } = resolveItemPriceDisplay(item);
                          return (
                            <input
                              type="text"
                              inputMode={pending ? 'text' : 'numeric'}
                              readOnly={isStatementModalReadOnly}
                              value={text}
                              title={
                                isStatementModalReadOnly
                                  ? '조회 전용'
                                  : pending
                                    ? '미정산 (-)'
                                    : '정산단가 입력'
                              }
                              onChange={(e) => {
                                if (isStatementModalReadOnly) return;
                                const raw = e.target.value.trim();
                                if (
                                  raw === '' ||
                                  raw === '-' ||
                                  raw === '—' ||
                                  raw === PRICE_PENDING_MARK
                                ) {
                                  locallyClearedIdsRef.current.add(item.id);
                                  setPriceDrafts((prev) => ({
                                    ...prev,
                                    [item.id]: PRICE_PENDING_MARK,
                                  }));
                                  return;
                                }
                                locallyClearedIdsRef.current.delete(item.id);
                                const digits = moneyDigitsOnly(raw);
                                setPriceDrafts((prev) => ({
                                  ...prev,
                                  [item.id]:
                                    digits === '' ? PRICE_PENDING_MARK : digits,
                                }));
                                // 재입력 시 서버 취소 플래그 잔상 제거 (저장 시에도 확정 가능)
                                if (isItemStatementCleared(item)) {
                                  setStatementBatch((prev) => {
                                    if (!prev) return prev;
                                    return {
                                      ...prev,
                                      items: (prev.items || []).map((it) => {
                                        if (it.id !== item.id) return it;
                                        const opts = {
                                          ...((it.options || {}) as Record<string, unknown>),
                                        };
                                        delete opts.statementCompareCleared;
                                        return { ...it, options: opts };
                                      }),
                                    };
                                  });
                                }
                              }}
                              className={`w-full rounded-lg px-2 py-1.5 text-right text-[11px] font-mono outline-none transition-colors ${
                                isStatementModalReadOnly
                                  ? 'bg-slate-50 border border-slate-200 text-slate-600 cursor-default'
                                  : pending
                                    ? 'bg-amber-50/80 border border-dashed border-amber-300 text-slate-500 font-black focus:border-indigo-400 focus:text-slate-800'
                                    : 'bg-slate-50 border border-slate-200 text-slate-800 focus:border-indigo-400'
                              }`}
                              placeholder="-"
                            />
                          );
                        })()}
                      </td>
                      {!isStatementModalReadOnly && (
                        <td className="px-2 text-center">
                          <button
                            type="button"
                            disabled={
                              !canEdit ||
                              !itemHasStatementCompare(item) ||
                              clearStatementBusy
                            }
                            title={
                              !canEdit
                                ? '편집 권한 필요'
                                : itemHasStatementCompare(item)
                                  ? '이 건의 대조·검수 반영을 취소합니다'
                                  : '취소할 대조 금액이 없습니다'
                            }
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setClearStatementOffer({
                                label:
                                  String(item.postNumber || '').trim() ||
                                  item.title ||
                                  item.userName ||
                                  '신청 건',
                                targets: [{ requestId: item.id }],
                              });
                            }}
                            className="px-2 py-1 rounded-lg text-[10px] font-black text-rose-600 bg-rose-50 border border-rose-200 hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                          >
                            취소
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
                  </>
                );
              })()}
            </div>
            <div className="p-6 border-t border-slate-100 flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-[11px] font-semibold text-slate-500">
                {(() => {
                  const edit = resolveSettlementLastEdit(statementBatch);
                  return edit ? formatSettlementLastEditLabel(edit) : '';
                })()}
              </p>
              <div className="flex shrink-0 gap-2">
                {isStatementModalReadOnly ? (
                  <button
                    type="button"
                    onClick={() => {
                      setStatementBatch(null);
                      setPriceBaselines({});
                    }}
                    className="px-4 py-2.5 rounded-xl text-[11px] font-black text-slate-600 bg-slate-100 hover:bg-slate-200"
                  >
                    닫기
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={savingStatement}
                      onClick={() => {
                        setStatementBatch(null);
                        setPriceBaselines({});
                      }}
                      className="px-4 py-2.5 rounded-xl text-[11px] font-black text-slate-500 bg-slate-100 hover:bg-slate-200"
                    >
                      취소
                    </button>
                    <button
                      type="button"
                      disabled={savingStatement || !canEdit}
                      onClick={handleSaveStatementMatch}
                      title={!canEdit ? '편집 권한 필요' : '명세표 대조 저장'}
                      className="px-4 py-2.5 rounded-xl text-[11px] font-black text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {savingStatement
                        ? '저장 중…'
                        : isDeptSettlement
                          ? '대조 저장'
                          : '대조 저장(Edit)'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 확인 완료 요청일 등록 모달 */}
      {isMasterDashboard && isConfirmModalOpen && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 animate-fade-in">
          <div className="w-full max-w-lg rounded-3xl bg-white p-7 shadow-2xl border border-slate-200 space-y-5">
            <div className="border-b border-slate-100 pb-3 flex justify-between items-start">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <span>📅 확인 완료 기한 등록</span>
                </h3>
                <p className="mt-1 text-xs text-slate-500 font-bold leading-relaxed">
                  [{CATEGORY_LABEL[activeCategory] || activeCategory}] 코너 부서관리자에게{' '}
                  <strong className="text-amber-700">이 시각까지</strong> 확인 완료해 달라는 기한과
                  전달사항을 남깁니다. 정산(명세 대조) 화면 명세표 영역에 표시됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsConfirmModalOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 font-black flex items-center justify-center transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-black text-slate-700">
                  확인 완료 기한 <span className="text-amber-600 font-bold">(이 시각까지)</span>
                </label>
                <input
                  type="datetime-local"
                  value={confirmRequestedAt}
                  onChange={(e) => setConfirmRequestedAt(e.target.value)}
                  disabled={!canEdit || !confirmEditMode}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-bold text-slate-800 outline-none focus:border-amber-500 bg-white disabled:opacity-50 disabled:bg-slate-50"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-black text-slate-700">
                  부서관리자 전달사항 (메모)
                </label>
                <textarea
                  value={confirmMemo}
                  onChange={(e) => setConfirmMemo(e.target.value)}
                  rows={5}
                  disabled={!canEdit || !confirmEditMode}
                  placeholder="예) 기한까지 명세 대조·확인 완료 부탁드립니다."
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-bold text-slate-800 outline-none focus:border-amber-500 bg-white resize-y min-h-[120px] disabled:opacity-50 disabled:bg-slate-50"
                />
              </div>
              {confirmRequest && !confirmEditMode ? (
                <p className="text-[11px] font-bold text-slate-400">
                  공지된 내용입니다. 바꾸려면 <span className="text-amber-700">수정(Edit)</span>을
                  누른 뒤 공지 올리기(Edit)로 저장하세요.
                </p>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={confirmSaving || !confirmRequest || !canEdit}
                onClick={handleClearConfirmRequest}
                title={!canEdit ? '편집 권한(Edit)이 필요합니다.' : undefined}
                className="px-3 py-2 rounded-xl text-xs font-black text-rose-600 bg-rose-50 hover:bg-rose-100 border border-rose-200 disabled:opacity-40"
              >
                공지 내리기(Edit)
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={
                    confirmSaving ||
                    !canEdit ||
                    !confirmRequest ||
                    confirmEditMode
                  }
                  onClick={handleStartConfirmEdit}
                  title={
                    !canEdit
                      ? '편집 권한(Edit)이 필요합니다.'
                      : !confirmRequest
                        ? '먼저 공지 올리기로 등록해 주세요.'
                        : confirmEditMode
                          ? '이미 수정 모드입니다. 변경 후 공지 올리기(Edit)로 저장하세요.'
                          : undefined
                  }
                  className="px-4 py-2 rounded-xl text-xs font-black text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40"
                >
                  수정(Edit)
                </button>
                <button
                  type="button"
                  disabled={
                    confirmSaving || !confirmRequestedAt || !canEdit || !confirmEditMode
                  }
                  onClick={handleSaveConfirmRequest}
                  title={
                    !canEdit
                      ? '편집 권한(Edit)이 필요합니다.'
                      : !confirmEditMode
                        ? '수정(Edit)을 누른 뒤 공지 올리기 할 수 있습니다.'
                        : undefined
                  }
                  className="px-4 py-2 rounded-xl text-xs font-black text-white bg-amber-500 hover:bg-amber-600 disabled:opacity-40 shadow-sm"
                >
                  {confirmSaving ? '저장 중…' : '공지 올리기(Edit)'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 마스터 외주 거래명세표 등록 모달 */}
      {isMasterDashboard && isUploadModalOpen && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 animate-fade-in">
          <form
            onSubmit={handleUploadStatementSubmit}
            className="w-full max-w-lg rounded-3xl bg-white p-7 shadow-2xl border border-slate-200 space-y-5"
          >
            <div className="border-b border-slate-100 pb-3 flex justify-between items-start">
              <div>
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <span>📑 외주 거래명세표 등록</span>
                </h3>
                <p className="mt-1 text-xs text-slate-500 font-bold leading-relaxed">
                  코너와 외주업체를 지정하여 이달의 거래명세표(PDF/Excel)를 등록합니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsUploadModalOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 font-black flex items-center justify-center transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4">
              {/* 코너(카테고리) 선택 */}
              <div className="space-y-1.5">
                <label className="text-xs font-black text-slate-700">제작 코너 (분류)</label>
                <div className="grid grid-cols-2 gap-2">
                  {visibleCategories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => {
                        setUploadCategory(cat.id);
                        setUploadVendorName('');
                        setUploadCustomVendor('');
                      }}
                      className={`px-3 py-2 rounded-xl text-xs font-black border transition-all flex items-center gap-1.5 ${
                        uploadCategory === cat.id
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <span>{cat.icon}</span>
                      <span>{cat.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* 외주업체명 선택/입력 */}
              <div className="space-y-1.5">
                <label className="text-xs font-black text-slate-700">외주 업체명</label>
                <select
                  value={uploadVendorName}
                  onChange={(e) => setUploadVendorName(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 bg-white"
                >
                  <option value="">선택</option>
                  {vendorList.map((v) => (
                    <option key={v.id} value={v.label}>
                      {v.label} {v.priorityCategory ? `(${CATEGORY_LABEL[v.priorityCategory] || v.priorityCategory} 우선)` : ''}
                    </option>
                  ))}
                  <option value="__CUSTOM__">✏️ 직접 입력</option>
                </select>

                {uploadVendorName === '__CUSTOM__' && (
                  <input
                    type="text"
                    value={uploadCustomVendor}
                    onChange={(e) => setUploadCustomVendor(e.target.value)}
                    placeholder="외주업체명을 직접 입력하세요"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-800 outline-none focus:border-indigo-500 mt-1"
                    autoFocus
                  />
                )}
                <p className="text-[11px] text-slate-400 font-bold">
                  * 업체별/차수별로 여러 개의 명세표 파일을 자유롭게 등록할 수 있습니다. (동일한 파일명인 경우에만 최신 파일로 교체)
                </p>
              </div>

              {/* 파일 선택 */}
              <div className="space-y-1.5">
                <label className="text-xs font-black text-slate-700">명세표 파일 (PDF 또는 Excel)</label>
                <div
                  onClick={() => uploadFileInputRef.current?.click()}
                  className="border-2 border-dashed border-indigo-200 rounded-2xl p-5 text-center cursor-pointer hover:bg-indigo-50/30 transition-colors"
                >
                  <input
                    ref={uploadFileInputRef}
                    type="file"
                    className="hidden"
                    accept=".pdf,.xlsx,.xls"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) setUploadFile(f);
                    }}
                  />
                  {uploadFile ? (
                    <div className="space-y-1">
                      <span className="text-2xl">📄</span>
                      <p className="text-xs font-black text-indigo-700 font-mono truncate">
                        {uploadFile.name}
                      </p>
                      <p className="text-[10px] text-slate-400">
                        ({(uploadFile.size / 1024).toFixed(1)} KB) - 클릭하여 변경
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <span className="text-2xl text-slate-400">📁</span>
                      <p className="text-xs font-black text-slate-700">
                        클릭하여 명세표 파일 선택
                      </p>
                      <p className="text-[10px] text-slate-400 font-bold">
                        PDF (.pdf) 또는 엑셀 (.xlsx, .xls)
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                disabled={statementUploading}
                onClick={() => setIsUploadModalOpen(false)}
                className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-black text-slate-600 hover:bg-slate-200 transition-colors"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={statementUploading || !uploadFile || !canEdit}
                title={!canEdit ? '편집 권한(Edit)이 필요합니다.' : undefined}
                className="rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 px-5 py-2.5 text-xs font-black text-white shadow-sm transition-colors flex items-center gap-1.5"
              >
                {statementUploading ? '업로드 중...' : '명세표 등록 완료(Edit)'}
              </button>
            </div>
          </form>
        </div>
      )}

      {isDeptSettlement &&
        actionMenu &&
        createPortal(
          <div
            ref={actionMenuRef}
            style={{ top: actionMenu.top, left: actionMenu.left }}
            className="fixed z-[500] w-[248px] rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-left"
          >
            <button
              type="button"
              disabled={revertLocked}
              title={
                !canEdit
                  ? '편집 권한 필요'
                  : revertLocked
                    ? '대조 확정된 묶음은 이전 단계로 되돌릴 수 없습니다'
                    : '발주진행(검수) 화면으로 되돌립니다'
              }
              className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 disabled:text-slate-400 disabled:cursor-not-allowed disabled:hover:bg-white whitespace-nowrap"
              onClick={() => {
                const batch = actionMenuBatch;
                setActionMenu(null);
                if (!batch) return;
                openRevertInspectionOffer(batch);
              }}
            >
              ↺ 명세대조 전 발주진행 단계로 복구
            </button>
          </div>,
          document.body
        )}

      {revertInspectionOffer && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="revert-inspection-offer-title"
            className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
          >
            <div className="px-6 pt-6 pb-4 space-y-2">
              <h3
                id="revert-inspection-offer-title"
                className="text-base font-black text-slate-900 leading-snug"
              >
                발주진행(검수)으로 되돌리시겠습니까?
              </h3>
              <p className="text-sm font-semibold text-slate-600 leading-relaxed">
                명세표 대조·검수 기록은 유지되며, 검수 탭에서 다시 볼 수 있습니다.
              </p>
            </div>
            <div className="px-6 pb-6 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={revertInspectionBusy}
                onClick={dismissRevertInspectionOffer}
                className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors disabled:opacity-50"
              >
                아니요
              </button>
              <button
                type="button"
                disabled={revertInspectionBusy}
                onClick={() => void confirmRevertInspectionOffer()}
                className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-emerald-600 text-white hover:bg-emerald-700 transition-colors disabled:opacity-50"
              >
                {revertInspectionBusy ? '처리 중…' : '네'}
              </button>
            </div>
          </div>
        </div>
      )}

      {goInspectionOffer && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="go-inspection-offer-title"
            className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
          >
            <div className="px-6 pt-6 pb-4 space-y-2">
              <h3
                id="go-inspection-offer-title"
                className="text-base font-black text-slate-900 leading-snug"
              >
                발주진행(검수) 화면으로 이동하시겠습니까?
              </h3>
              <p className="text-sm font-semibold text-slate-600 leading-relaxed">
                아니요를 누르면 현재 명세대조 화면에 머무릅니다.
              </p>
            </div>
            <div className="px-6 pb-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setGoInspectionOffer(false)}
                className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
              >
                아니요
              </button>
              <button
                type="button"
                onClick={() => {
                  setGoInspectionOffer(false);
                  router.push(inspectionPath);
                }}
                className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
              >
                네
              </button>
            </div>
          </div>
        </div>
      )}

      {detailItem && (
        <ProductionRequestDetailModal
          item={detailItem as any}
          onClose={() => setDetailItem(null)}
        />
      )}

      <ProductionStatementCompareModal
        open={isCompareModalOpen}
        onClose={() => setIsCompareModalOpen(false)}
        selectedBatches={selectedBatchesForCompare}
        canEdit={canEdit}
        canEditRules={isMasterDashboard}
        apiPath={apiPath}
        categoryKey={activeCategory}
        categoryStatementFiles={currentCategoryStatementFiles}
        categoryName={CATEGORY_LABEL[activeCategory] || activeCategory}
        onSaved={fetchData}
        deptSheetHints={
          activeCategory === 'OFFICE_SUPPLIES' ? officeDeptSheetHints : undefined
        }
      />
    </>
  );
}
