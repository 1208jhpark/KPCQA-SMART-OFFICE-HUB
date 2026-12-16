'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { getKSTDateString, getKSTNowYearMonth, getKSTYearMonthParts } from '@/utils/dateUtils';
import LoadingState from '@/components/common/LoadingState';
import WindowedPagination from '@/components/common/WindowedPagination';
import ProductionRequestDetailModal from '@/components/production/ProductionRequestDetailModal';
import { getProductionCategoryFolderTabClasses } from '@/lib/production-category-theme';
import {
  PRODUCTION_STATUS,
  productionStatusLabel,
  productionStatusTextClass,
} from '@/lib/production-status';
import { isCustomerDirectShip, isVendorDispatched } from '@/lib/production-shipping';
import {
  jebonArchiveDetailFields,
  printSelectedItemName,
  signArchiveDetailFields,
  writeDeptHistoryListExcelBuffer,
  writeJebonOrderExcelBuffer,
  writePrintOrderExcelBuffer,
  writeSignOrderExcelBuffer,
} from '@/lib/production-sign-excel';
import { downloadOfficeOrderFileBundle } from '@/lib/production-office-order-bundle';
import {
  extractOfficeProductSpec,
  getOfficeQuoteLinesFromOptions,
  type OfficeQuoteLine,
} from '@/lib/production-office-statement-match';
import { productionLineLockedCategory } from '@/lib/production-line';

const HISTORY_API = '/api/production/custom/dept-master/history';
const ITEMS_PER_PAGE = 10;

type HistStatusFilter =
  | 'ALL'
  | 'PENDING'
  | 'ACCEPTED'
  | 'WAIT_ORDER'
  | 'RECEIVE_WAIT'
  | 'STATEMENT_WAIT'
  | 'DONE'
  /** 현판·제본·기타 등 (비사무용품 라인) */
  | 'APPLY'
  | 'DISPATCH';

const HIST_STATUS_CHIP_STYLE = {
  all: {
    idle: 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50',
    active: 'bg-slate-800 text-white border-slate-800',
  },
  pending: {
    idle: 'bg-orange-50 text-orange-600 border-orange-100 hover:bg-orange-100',
    active: 'bg-orange-500 text-white border-orange-500',
  },
  accepted: {
    idle: 'bg-amber-50 text-amber-700 border-amber-100 hover:bg-amber-100',
    active: 'bg-amber-600 text-white border-amber-600',
  },
  waitOrder: {
    idle: 'bg-blue-50 text-blue-600 border-blue-100 hover:bg-blue-100',
    active: 'bg-blue-600 text-white border-blue-600',
  },
  receiveWait: {
    idle: 'bg-emerald-50 text-emerald-700 border-emerald-100 hover:bg-emerald-100',
    active: 'bg-emerald-700 text-white border-emerald-700',
  },
  statementWait: {
    idle: 'bg-indigo-50 text-indigo-700 border-indigo-100 hover:bg-indigo-100',
    active: 'bg-indigo-700 text-white border-indigo-700',
  },
  done: {
    idle: 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200',
    active: 'bg-slate-600 text-white border-slate-600',
  },
} as const;

/** 부서 이력 공통 — 실제 공정상태 단계 (사무용품과 동일) */
const PROCESS_HIST_STATUS_CHIPS: {
  id: HistStatusFilter;
  label: string;
  hint: string;
  idle: string;
  active: string;
}[] = [
  {
    id: 'ALL',
    label: '전체보기',
    hint: '반려를 제외한 전체 공정',
    ...HIST_STATUS_CHIP_STYLE.all,
  },
  {
    id: 'PENDING',
    label: '신청대기',
    hint: '신규 신청 접수 직후',
    ...HIST_STATUS_CHIP_STYLE.pending,
  },
  {
    id: 'ACCEPTED',
    label: '묶음신청대기',
    hint: '접수 완료 · 묶음발주 대기',
    ...HIST_STATUS_CHIP_STYLE.accepted,
  },
  {
    id: 'WAIT_ORDER',
    label: '발주대기',
    hint: '묶음발주 후 · 발주메일 송부완료 전',
    ...HIST_STATUS_CHIP_STYLE.waitOrder,
  },
  {
    id: 'RECEIVE_WAIT',
    label: '물품수령대기',
    hint: '발주메일 송부 후 인증원 물품 수령 검수 단계  ~ 명세대조 이관 전',
    ...HIST_STATUS_CHIP_STYLE.receiveWait,
  },
  {
    id: 'STATEMENT_WAIT',
    label: '명세대조대기',
    hint: '경영기획센터에서 공유한 거래명세서와 명세내역을 대조',
    ...HIST_STATUS_CHIP_STYLE.statementWait,
  },
  {
    id: 'DONE',
    label: '완료',
    hint: '명세내역 확인되어 경영기획센터 관리자가 완료처리한 상태(완료보관함)',
    ...HIST_STATUS_CHIP_STYLE.done,
  },
];

function isListedHistoryRow(r: { status?: string }) {
  return (
    r.status !== PRODUCTION_STATUS.CANCELLED && r.status !== PRODUCTION_STATUS.REJECTED
  );
}

function isMasterSettledArchived(options?: Record<string, unknown> | null): boolean {
  return (
    Boolean(options) &&
    (options as { masterSettledArchived?: unknown }).masterSettledArchived === true
  );
}

function matchHistStatusFilter(
  item: {
    status?: string;
    category?: string;
    options?: Record<string, unknown> | null;
    isArchived?: boolean | null;
  },
  filter: HistStatusFilter
): boolean {
  if (filter === 'ALL') return true;
  const status = String(item.status || '');
  const opts = (item.options || {}) as Record<string, unknown>;
  const archived = Boolean(item.isArchived);
  const masterSettled = isMasterSettledArchived(opts);
  const directShip = isCustomerDirectShip({
    category: item.category,
    options: opts,
  });
  const dispatched = isVendorDispatched(opts);

  if (filter === 'PENDING') return status === PRODUCTION_STATUS.PENDING;
  if (filter === 'ACCEPTED') return status === PRODUCTION_STATUS.ACCEPTED;
  if (filter === 'APPLY') {
    return status === PRODUCTION_STATUS.PENDING || status === PRODUCTION_STATUS.ACCEPTED;
  }
  if (filter === 'WAIT_ORDER') {
    return status === PRODUCTION_STATUS.ORDERED && !dispatched;
  }
  if (filter === 'RECEIVE_WAIT') {
    /** 인증원 수령만 — 고객사 직발송은 수령 대기 없음 */
    if (directShip || masterSettled) return false;
    if (status === PRODUCTION_STATUS.ORDERED && dispatched) return true;
    if (status === PRODUCTION_STATUS.VERIFIED && !archived) return true;
    return false;
  }
  if (filter === 'STATEMENT_WAIT') {
    if (masterSettled) return false;
    /** 고객사 직발송: 발주확정(또는 자동 수령완료) 후 바로 명세대조대기 */
    if (directShip) {
      if (status === PRODUCTION_STATUS.VERIFIED) return true;
      if (status === PRODUCTION_STATUS.ORDERED && dispatched) return true;
      return false;
    }
    /** 인증원 수령: 명세대조로 보낸 뒤 */
    return status === PRODUCTION_STATUS.VERIFIED && archived;
  }
  if (filter === 'DISPATCH') {
    return status === PRODUCTION_STATUS.ORDERED && dispatched;
  }
  if (filter === 'DONE') {
    return status === PRODUCTION_STATUS.VERIFIED && masterSettled;
  }
  return true;
}

const DEPT_HISTORY_CATEGORIES = [
  { id: 'SIGN', label: '현판/명판/상패', icon: '📛' },
  { id: 'JEBON', label: '제본', icon: '📚' },
  { id: 'PRINT', label: '기타 제작물', icon: '📜' },
  { id: 'OFFICE_SUPPLIES', label: '사무용품', icon: '📎' },
];

const DEPT_HISTORY_ALL_TAB = { id: 'ALL', label: '전체 조회', icon: '📋' };

/** apply/history 공정상태와 동일 표기 */
function getApplyHistoryStatusDisplay(item: {
  status?: string;
  category?: string;
  options?: Record<string, unknown> | null;
  isArchived?: boolean | null;
}) {
  const opts = (item.options || {}) as Record<string, unknown>;
  const status = String(item.status || '');
  return {
    label: productionStatusLabel(
      status,
      opts,
      'applicant',
      item.category,
      Boolean(item.isArchived)
    ),
    className: productionStatusTextClass(status, opts, item.category),
  };
}

type ProductionRequestRow = {
  id: string;
  postNumber: string;
  category: string;
  title: string;
  quantity: number;
  status: string;
  statusChangedAt?: string | Date | null;
  userName: string;
  userEmail: string;
  unitId?: string | null;
  deptName: string;
  deptHead: string;
  batchId?: string | null;
  createdAt: string;
  estimatedPrice?: number;
  isArchived?: boolean | null;
  finalPrice?: number | null;
  options?: Record<string, unknown>;
};

/** 목록 표시용 — 사무용품은 batchId 있으면 발주 1행으로 합산 */
type HistoryDisplayRow = {
  key: string;
  kind: 'item' | 'office-batch';
  item: ProductionRequestRow;
  displayNumber: string;
  members: ProductionRequestRow[];
  itemCount: number;
};

function getCategoryLabel(catId: string) {
  if (catId === DEPT_HISTORY_ALL_TAB.id) return DEPT_HISTORY_ALL_TAB.label;
  return DEPT_HISTORY_CATEGORIES.find((c) => c.id === catId)?.label || catId;
}

function formatQuantityUnit(item: {
  category?: string;
  options?: { printItemMasterInfo?: { unitLabel?: string } };
}) {
  if (item.category === 'JEBON') return '부';
  if (item.category === 'OFFICE_SUPPLIES') return '건';
  if (item.category === 'PRINT') {
    const label = item.options?.printItemMasterInfo?.unitLabel;
    if (label) return String(label);
  }
  return 'EA';
}

function isApplyWaitStage(status: string) {
  return status === PRODUCTION_STATUS.PENDING || status === PRODUCTION_STATUS.ACCEPTED;
}

function isInspectionOrLater(status: string) {
  return status === PRODUCTION_STATUS.ORDERED || status === PRODUCTION_STATUS.VERIFIED;
}

function formatHistoryBatchNo(batchId: string) {
  return String(batchId || '').replace(/^BATCH-/, '') || '발주';
}

function historyStatementDone(row: HistoryDisplayRow): boolean {
  return (
    row.members.length > 0 &&
    row.members.every((member) => matchHistStatusFilter(member, 'DONE'))
  );
}

/** 보관함 명세 확인 금액과 같이 finalPrice 합. 완료(보관 이관) 건만, 그 외는 '-' */
function historyStatementAmount(row: HistoryDisplayRow): number | string {
  if (!historyStatementDone(row)) return '-';

  let amount = 0;
  for (const member of row.members) {
    const finalPrice = Number(member.finalPrice);
    if (Number.isFinite(finalPrice) && finalPrice > 0) amount += Math.trunc(finalPrice);
  }
  return amount;
}

/** sign/archive와 같이 신청 수량 합. 완료 건만, 그 외는 '-' */
function historyStatementQty(row: HistoryDisplayRow): number | string {
  if (!historyStatementDone(row)) return '-';
  let qty = 0;
  for (const member of row.members) {
    qty += Number(member.quantity) || 0;
  }
  return qty;
}

/** 명세대조·발주서와 동일: 코드(+단가) 같으면 수량·공급가 합산 */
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

function collectMergedOfficeLines(members: ProductionRequestRow[]): OfficeQuoteLine[] {
  const raw: OfficeQuoteLine[] = [];
  for (const m of members) {
    if (m.category !== 'OFFICE_SUPPLIES') continue;
    raw.push(
      ...getOfficeQuoteLinesFromOptions((m.options || {}) as Record<string, unknown>)
    );
  }
  return mergeOfficeQuoteLinesByCode(raw);
}

function formatHistoryBatchExcelBaseName(batchId: string, category: string) {
  const no = formatHistoryBatchNo(batchId);
  if (category === 'SIGN') return `현판_발주서_${no}`;
  if (category === 'JEBON') return `제본_발주서_${no}`;
  if (category === 'PRINT') return `기타제작_발주서_${no}`;
  if (category === 'OFFICE_SUPPLIES') return `사무문구류_${no}`;
  return `제작물_${no}`;
}

function pickOfficeBatchStatusRep(members: ProductionRequestRow[]): ProductionRequestRow {
  const allVerified = members.every((m) => m.status === PRODUCTION_STATUS.VERIFIED);
  if (allVerified) return members[0];
  const ordered = members.filter((m) => m.status === PRODUCTION_STATUS.ORDERED);
  const dispatched = ordered.find((m) =>
    isVendorDispatched((m.options || {}) as Record<string, unknown>)
  );
  if (dispatched) return dispatched;
  if (ordered.length > 0) return ordered[0];
  return members[0];
}

function buildOfficeBatchDisplayRow(batchId: string, members: ProductionRequestRow[]): HistoryDisplayRow {
  const sorted = [...members].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  const rep = pickOfficeBatchStatusRep(sorted);
  const first = sorted[0];
  const lastChanged = sorted.reduce<string | Date | null>((acc, m) => {
    if (!m.statusChangedAt) return acc;
    if (!acc) return m.statusChangedAt;
    return new Date(m.statusChangedAt).getTime() > new Date(acc).getTime()
      ? m.statusChangedAt
      : acc;
  }, null);
  const vendor =
    sorted
      .map((m) => String((m.options as { vendor?: string } | undefined)?.vendor || '').trim())
      .find(Boolean) || '';

  const allArchived = sorted.every((m) => Boolean(m.isArchived));
  const allMasterSettled = sorted.every(
    (m) =>
      (m.options as { masterSettledArchived?: unknown } | undefined)
        ?.masterSettledArchived === true
  );
  const item: ProductionRequestRow = {
    ...rep,
    id: `batch:${batchId}`,
    postNumber: formatHistoryBatchNo(batchId),
    batchId,
    category: 'OFFICE_SUPPLIES',
    title: `사무용품 묶음발주 (${sorted.length}건)`,
    quantity: sorted.length,
    createdAt: first.createdAt,
    statusChangedAt: lastChanged,
    deptName: '-',
    userName: '-',
    userEmail: '',
    isArchived: allArchived,
    options: {
      ...((rep.options || {}) as Record<string, unknown>),
      ...(vendor ? { vendor } : {}),
      ...(allMasterSettled ? { masterSettledArchived: true } : {}),
    },
  };

  return {
    key: `batch:${batchId}`,
    kind: 'office-batch',
    item,
    displayNumber: formatHistoryBatchNo(batchId),
    members: sorted,
    itemCount: sorted.length,
  };
}

function toHistoryItemRow(row: ProductionRequestRow): HistoryDisplayRow {
  return {
    key: row.id,
    kind: 'item',
    item: row,
    displayNumber: row.postNumber,
    members: [row],
    itemCount: 1,
  };
}

/** 사무용품 + batchId → 발주번호 1행 합산 (현판·제본·기타는 건별 유지) */
function collapseOfficeHistoryRows(rows: ProductionRequestRow[]): HistoryDisplayRow[] {
  const batchMap = new Map<string, ProductionRequestRow[]>();
  const singles: ProductionRequestRow[] = [];

  for (const row of rows) {
    const batchId = String(row.batchId || '').trim();
    if (row.category === 'OFFICE_SUPPLIES' && batchId) {
      const list = batchMap.get(batchId) || [];
      list.push(row);
      batchMap.set(batchId, list);
    } else {
      singles.push(row);
    }
  }

  const collapsed: HistoryDisplayRow[] = [];
  for (const [batchId, members] of batchMap) {
    collapsed.push(buildOfficeBatchDisplayRow(batchId, members));
  }
  for (const row of singles) {
    collapsed.push(toHistoryItemRow(row));
  }

  return collapsed.sort(
    (a, b) => new Date(b.item.createdAt).getTime() - new Date(a.item.createdAt).getTime()
  );
}

const ORDER_EXCEL_CATEGORIES = ['SIGN', 'JEBON', 'PRINT'] as const;

function selectedOrderExcelFileName(category: string, count: number) {
  if (category === 'SIGN') return `선택목록_현판_발주서_${count}건.xlsx`;
  if (category === 'JEBON') return `선택목록_제본_발주서_${count}건.xlsx`;
  if (category === 'PRINT') return `선택목록_기타제작_발주서_${count}건.xlsx`;
  return `선택목록_발주서_${count}건.xlsx`;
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

export default function DeptHistoryPanel() {
  const pathname = usePathname();
  const lockedCategory = productionLineLockedCategory(pathname);
  const visibleHistoryCategories = useMemo(
    () =>
      lockedCategory
        ? DEPT_HISTORY_CATEGORIES.filter((c) => c.id === lockedCategory)
        : DEPT_HISTORY_CATEGORIES,
    [lockedCategory]
  );
  const isOfficeHistory = lockedCategory === 'OFFICE_SUPPLIES';
  const histStatusChips = PROCESS_HIST_STATUS_CHIPS;

  const [requests, setRequests] = useState<ProductionRequestRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [histCategory, setHistCategory] = useState(lockedCategory || 'ALL');
  const [histYear, setHistYear] = useState(() => String(getKSTNowYearMonth().year));
  const [histMonth, setHistMonth] = useState('ALL');
  const [histPage, setHistPage] = useState(1);
  const [histStatusFilter, setHistStatusFilter] = useState<HistStatusFilter>('ALL');
  /** 현판·제본·기타 — 신청자·제목(관리용 제목) 검색 (사무용품 제외) */
  const [histSearchApplicant, setHistSearchApplicant] = useState('');
  const [histSearchTitle, setHistSearchTitle] = useState('');
  const [detailItem, setDetailItem] = useState<ProductionRequestRow | null>(null);
  const [orderFileBusyId, setOrderFileBusyId] = useState<string | null>(null);
  const [selectedOrderBusy, setSelectedOrderBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [guideOpen, setGuideOpen] = useState(false);
  const guideRef = useRef<HTMLDivElement | null>(null);
  const [itemsViewRow, setItemsViewRow] = useState<HistoryDisplayRow | null>(null);

  useEffect(() => {
    if (lockedCategory) setHistCategory(lockedCategory);
  }, [lockedCategory]);

  useEffect(() => {
    const allowed = new Set(histStatusChips.map((c) => c.id));
    if (!allowed.has(histStatusFilter)) setHistStatusFilter('ALL');
  }, [histStatusChips, histStatusFilter]);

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

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const ts = Date.now();
      const reqRes = await fetch(`${HISTORY_API}?t=${ts}`, { cache: 'no-store' });

      if (reqRes.ok) {
        const data = await reqRes.json();
        const rows = Array.isArray(data.requests) ? data.requests : [];
        setRequests(
          lockedCategory ? rows.filter((r: ProductionRequestRow) => r.category === lockedCategory) : rows
        );
      } else {
        const err = await reqRes.json().catch(() => ({}));
        alert(err.error || err.message || '부서 신청 이력을 불러오지 못했습니다.');
        setRequests([]);
      }
    } catch {
      alert('서버와 통신할 수 없습니다.');
      setRequests([]);
    } finally {
      setLoading(false);
    }
  }, [lockedCategory]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const kstYear = String(getKSTNowYearMonth().year);

  const listedRequests = useMemo(
    () => requests.filter(isListedHistoryRow),
    [requests]
  );

  const histAvailableYears = useMemo(() => {
    const years = listedRequests
      .map((r) => getKSTYearMonthParts(r.createdAt)?.year)
      .filter((y): y is string => Boolean(y));
    const unique = Array.from(new Set(years)).sort((a, b) => b.localeCompare(a));
    if (!unique.includes(kstYear)) unique.unshift(kstYear);
    return unique;
  }, [listedRequests, kstYear]);

  const histAfterYear = useMemo(() => {
    if (histYear === 'ALL') return listedRequests;
    return listedRequests.filter((r) => getKSTYearMonthParts(r.createdAt)?.year === histYear);
  }, [listedRequests, histYear]);

  const histAvailableMonths = useMemo(() => {
    const months = histAfterYear
      .map((r) => getKSTYearMonthParts(r.createdAt)?.month)
      .filter((m): m is string => Boolean(m));
    return Array.from(new Set(months)).sort((a, b) => a.localeCompare(b));
  }, [histAfterYear]);

  const histSearchScoped = useMemo(() => {
    return listedRequests.filter((r) => {
      const ym = getKSTYearMonthParts(r.createdAt);
      const matchYear = histYear === 'ALL' || ym?.year === histYear;
      const matchMonth = histMonth === 'ALL' || ym?.month === histMonth;
      return matchYear && matchMonth;
    });
  }, [listedRequests, histYear, histMonth]);

  /** 사무용품 발주번호 합산 후 표시 행 */
  const histDisplayBase = useMemo(
    () => collapseOfficeHistoryRows(histSearchScoped),
    [histSearchScoped]
  );

  const histStatusCounts = useMemo(() => {
    const counts = {} as Record<HistStatusFilter, number>;
    for (const chip of histStatusChips) {
      counts[chip.id] = 0;
    }
    counts.ALL = histDisplayBase.length;
    for (const row of histDisplayBase) {
      for (const chip of histStatusChips) {
        if (chip.id === 'ALL') continue;
        if (matchHistStatusFilter(row.item, chip.id)) {
          counts[chip.id] = (counts[chip.id] || 0) + 1;
          break;
        }
      }
    }
    return counts;
  }, [histDisplayBase, histStatusChips]);

  const histFiltered = useMemo(() => {
    const nameQ = histSearchApplicant.trim().toLowerCase();
    const titleQ = histSearchTitle.trim().toLowerCase();
    return histDisplayBase.filter((row) => {
      if (histCategory !== 'ALL' && row.item.category !== histCategory) return false;
      if (!matchHistStatusFilter(row.item, histStatusFilter)) return false;
      if (!isOfficeHistory) {
        if (nameQ && !String(row.item.userName || '').toLowerCase().includes(nameQ)) {
          return false;
        }
        if (titleQ && !String(row.item.title || '').toLowerCase().includes(titleQ)) {
          return false;
        }
      }
      return true;
    });
  }, [
    histDisplayBase,
    histCategory,
    histStatusFilter,
    isOfficeHistory,
    histSearchApplicant,
    histSearchTitle,
  ]);

  const histTotalPages = Math.max(1, Math.ceil(histFiltered.length / ITEMS_PER_PAGE));
  const histPaginated = histFiltered.slice(
    (histPage - 1) * ITEMS_PER_PAGE,
    histPage * ITEMS_PER_PAGE
  );

  useEffect(() => {
    setHistPage(1);
    setSelectedIds(new Set());
  }, [
    histCategory,
    histYear,
    histMonth,
    histStatusFilter,
    histSearchApplicant,
    histSearchTitle,
  ]);

  useEffect(() => {
    if (histPage > histTotalPages) setHistPage(histTotalPages);
  }, [histPage, histTotalPages]);

  const pageIds = histPaginated.map((r) => r.key);
  const allPageSelected =
    pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));

  const toggleSelectAllPage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        pageIds.forEach((id) => next.delete(id));
      } else {
        pageIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleHistExcelDownload = async () => {
    const numbered = histFiltered.map((row, idx) => ({
      row,
      no: histFiltered.length - idx,
    }));
    const selected =
      selectedIds.size > 0
        ? numbered.filter(({ row }) => selectedIds.has(row.key))
        : numbered;
    if (selected.length === 0) {
      return alert('다운로드할 목록이 없습니다.');
    }

    const isSignHistory = lockedCategory === 'SIGN';
    const isJebonHistory = lockedCategory === 'JEBON';
    const isPrintHistory = lockedCategory === 'PRINT';
    const rows = selected.map(({ row, no }) => {
      const item = row.item;
      const statusDisp = getApplyHistoryStatusDisplay(item);
      const batchId = String(
        row.kind === 'office-batch' ? row.item.batchId || '' : item.batchId || ''
      ).trim();
      const deptNames = Array.from(
        new Set(
          row.members
            .map((m) => String(m.deptName || '').trim())
            .filter((n) => n && n !== '-')
        )
      );
      const beforeOrder = !isInspectionOrLater(item.status);
      const processed = item.statusChangedAt
        ? getKSTDateString(item.statusChangedAt)
        : '-';
      const opts = (item.options || {}) as Record<string, unknown>;
      const signDetail = signArchiveDetailFields(opts);
      const jebonDetail = jebonArchiveDetailFields(opts);
      const manageOrOrderNo = batchId
        ? formatHistoryBatchNo(batchId)
        : String(item.postNumber || row.displayNumber || '-');
      // bind·sign·print 보관함과 동일: 신청자 항상 표기. 그 외 이력은 발주 전만.
      const applicantName =
        isJebonHistory || isSignHistory || isPrintHistory
          ? item.userName || '-'
          : beforeOrder
            ? item.userName || '-'
            : '-';
      return {
        NO: no,
        '관리/발주번호': manageOrOrderNo,
        발주번호: batchId ? formatHistoryBatchNo(batchId) : '-',
        분류: getCategoryLabel(item.category),
        관리번호: String(item.postNumber || row.displayNumber || '-'),
        제목: item.title || '-',
        물품명: printSelectedItemName(opts) || '-',
        ...signDetail,
        '관리용 제목': item.title || '-',
        ...jebonDetail,
        소속부서: deptNames.join(', ') || '-',
        신청자: applicantName,
        외주업체: (item.options as { vendor?: string } | undefined)?.vendor || '-',
        처리날짜: processed,
        공정상태: statusDisp.label,
        수량:
          isSignHistory || isJebonHistory || isPrintHistory
            ? historyStatementQty(row)
            : '-',
        명세확인금액: historyStatementAmount(row),
      };
    });

    try {
      const buffer = await writeDeptHistoryListExcelBuffer(rows, {
        signLayout: isSignHistory,
        jebonLayout: isJebonHistory,
        printLayout: isPrintHistory,
      });
      await downloadExcelJsFile(buffer, `부서이력_목록.xlsx`);
    } catch (err) {
      console.error(err);
      alert('엑셀 다운로드에 실패했습니다.');
    }
  };

  const selectedOrderItems = useMemo(
    () =>
      histFiltered
        .filter(
          (row) =>
            selectedIds.has(row.key) &&
            row.kind === 'item' &&
            (ORDER_EXCEL_CATEGORIES as readonly string[]).includes(row.item.category)
        )
        .map((row) => row.item),
    [histFiltered, selectedIds]
  );

  const handleSelectedOrderDownload = async () => {
    if (selectedOrderItems.length === 0) {
      return alert('현판·제본·기타제작물 건을 체크해 주세요.');
    }
    setSelectedOrderBusy(true);
    try {
      const groups: Array<{ category: string; items: ProductionRequestRow[] }> = [
        { category: 'SIGN', items: selectedOrderItems.filter((r) => r.category === 'SIGN') },
        { category: 'JEBON', items: selectedOrderItems.filter((r) => r.category === 'JEBON') },
        { category: 'PRINT', items: selectedOrderItems.filter((r) => r.category === 'PRINT') },
      ];
      let started = false;
      for (const group of groups) {
        if (group.items.length === 0) continue;
        if (started) {
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        started = true;
        const exportItems = group.items.map((r) => ({ ...r, batchId: r.batchId || null }));
        const fileName = selectedOrderExcelFileName(group.category, exportItems.length);
        if (group.category === 'SIGN') {
          await downloadExcelJsFile(await writeSignOrderExcelBuffer(exportItems), fileName);
        } else if (group.category === 'JEBON') {
          await downloadExcelJsFile(await writeJebonOrderExcelBuffer(exportItems), fileName);
        } else {
          await downloadExcelJsFile(await writePrintOrderExcelBuffer(exportItems), fileName);
        }
      }
    } catch (err: any) {
      console.error(err);
      alert(err?.message || '선택 건 발주서 다운로드에 실패했습니다.');
    } finally {
      setSelectedOrderBusy(false);
    }
  };

  const handleRowOrderDownload = async (row: HistoryDisplayRow) => {
    const item = row.item;
    const exportItems = row.members.map((m) => ({ ...m, batchId: m.batchId || null }));
    const fileBase = formatHistoryBatchExcelBaseName(
      String(row.kind === 'office-batch' ? row.displayNumber : item.postNumber || item.id),
      item.category
    );
    setOrderFileBusyId(row.key);
    try {
      if (item.category === 'OFFICE_SUPPLIES') {
        await downloadOfficeOrderFileBundle(exportItems, `${fileBase}_견적서`);
        return;
      }
      if (item.category === 'SIGN') {
        await downloadExcelJsFile(await writeSignOrderExcelBuffer(exportItems), `${fileBase}.xlsx`);
        return;
      }
      if (item.category === 'JEBON') {
        await downloadExcelJsFile(await writeJebonOrderExcelBuffer(exportItems), `${fileBase}.xlsx`);
        return;
      }
      if (item.category === 'PRINT') {
        await downloadExcelJsFile(await writePrintOrderExcelBuffer(exportItems), `${fileBase}.xlsx`);
        return;
      }
      alert('이 분류는 발주서 다운로드를 지원하지 않습니다.');
    } catch (err: any) {
      console.error(err);
      alert(err?.message || '다운로드에 실패했습니다.');
    } finally {
      setOrderFileBusyId(null);
    }
  };

  return (
    <>
      <div className="w-full space-y-3">
        <div className="w-full bg-white border border-slate-200 rounded-2xl shadow-sm px-6 py-5">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="min-w-[13rem] shrink-0 pt-0.5">
              <h3 className="text-base font-medium text-slate-800 flex items-center gap-2">
                📂 부서 진행 대시보드
              </h3>
              <p className="text-[11px] text-slate-500 font-medium mt-1 leading-relaxed max-w-xs">
                {lockedCategory === 'OFFICE_SUPPLIES'
                  ? '신청·접수는 관리번호, 묶음발주 이후는 발주번호로 합산해 봅니다.'
                  : lockedCategory
                    ? '신청대기부터 완료까지 실제 공정상태별로 조회합니다.'
                    : '4개 분류철을 통합 검색하고, 실제 공정상태별로 조회합니다.'}
              </p>
            </div>

            <div className="flex flex-col items-end gap-3 min-w-0 flex-1">
              <div className="relative z-[60]" ref={guideRef}>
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
                  <div
                    role="dialog"
                    aria-label="부서 이력 공정상태 안내"
                    className="absolute right-0 top-full mt-1.5 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-900 leading-relaxed shadow-lg"
                  >
                    <p className="text-[10px] font-black text-amber-800 mb-2.5 tracking-tight">
                      *공정상태
                    </p>
                    <ul className="space-y-2 list-none pl-0 text-amber-900/95">
                      {histStatusChips
                        .filter((c) => c.id !== 'ALL')
                        .map((chip) => (
                          <li key={chip.id} className="flex items-center gap-2">
                            <span
                              className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium border leading-tight ${chip.idle}`}
                            >
                              {chip.label}
                            </span>
                            <span className="leading-snug">{chip.hint}</span>
                          </li>
                        ))}
                    </ul>
                  </div>
                ) : null}
              </div>
              <div
                className="flex flex-wrap justify-end gap-2"
                role="tablist"
                aria-label="공정상태 조회"
              >
                {histStatusChips.map((chip) => {
                  const active = histStatusFilter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      title={chip.hint}
                      onClick={() => setHistStatusFilter(chip.id)}
                      className={`px-3.5 py-2 rounded-lg text-xs font-medium border transition-colors min-h-10 ${
                        active ? chip.active : chip.idle
                      }`}
                    >
                      {chip.label}
                      <span className="ml-1.5 tabular-nums">{histStatusCounts[chip.id] ?? 0}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-end gap-2 flex-wrap">
                {!isOfficeHistory ? (
                  <>
                    <label className="flex items-center gap-2 h-10 bg-white px-3 rounded-lg border border-slate-200 shadow-sm min-w-[10rem]">
                      <span className="text-xs font-medium text-slate-400 whitespace-nowrap">
                        신청자
                      </span>
                      <input
                        type="search"
                        value={histSearchApplicant}
                        onChange={(e) => setHistSearchApplicant(e.target.value)}
                        placeholder="이름 검색"
                        className="w-28 sm:w-36 text-sm font-medium text-slate-800 outline-none bg-transparent"
                      />
                    </label>
                    <label className="flex items-center gap-2 h-10 bg-white px-3 rounded-lg border border-slate-200 shadow-sm min-w-[12rem]">
                      <span className="text-xs font-medium text-slate-400 whitespace-nowrap">
                        제목
                      </span>
                      <input
                        type="search"
                        value={histSearchTitle}
                        onChange={(e) => setHistSearchTitle(e.target.value)}
                        placeholder="관리용 제목 검색"
                        className="w-32 sm:w-44 text-sm font-medium text-slate-800 outline-none bg-transparent"
                      />
                    </label>
                  </>
                ) : null}
                <div className="flex items-center gap-2.5 h-10 bg-white px-3.5 rounded-lg border border-slate-200 shadow-sm">
                  <span className="text-xs font-medium text-slate-400 whitespace-nowrap">연도</span>
                  <select
                    value={histYear}
                    onChange={(e) => {
                      setHistYear(e.target.value);
                      setHistMonth('ALL');
                    }}
                    className="text-sm font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-full"
                  >
                    <option value="ALL">전체</option>
                    {histAvailableYears.map((year) => (
                      <option key={year} value={year}>
                        {year}년
                      </option>
                    ))}
                  </select>
                  <div className="w-px h-5 bg-slate-300" />
                  <span className="text-xs font-medium text-slate-400 whitespace-nowrap">월별</span>
                  <select
                    value={histMonth}
                    onChange={(e) => setHistMonth(e.target.value)}
                    className="text-sm font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-full"
                  >
                    <option value="ALL">전체</option>
                    {histAvailableMonths.map((month) => (
                      <option key={month} value={month}>
                        {month}월
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="w-full">
          <div
            className="flex flex-wrap items-end gap-1 border-b border-slate-200"
            role="tablist"
            aria-label="부서 이력 분류 필터"
          >
            {visibleHistoryCategories.map((cat) => {
              const active = histCategory === cat.id;
              const count = histDisplayBase.filter(
                (row) =>
                  row.item.category === cat.id &&
                  matchHistStatusFilter(row.item, histStatusFilter)
              ).length;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setHistCategory(cat.id)}
                  className={`relative flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium tracking-tight transition-colors rounded-t-lg border ${getProductionCategoryFolderTabClasses(cat.id, active)}`}
                >
                  <span className="text-sm leading-none">{cat.icon}</span>
                  <span>{cat.label}</span>
                  {count > 0 && (
                    <span className="ml-0.5 min-w-[1.25rem] px-1.5 py-0.5 rounded-full text-[9px] font-medium bg-slate-800/10 text-slate-700">
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
            {!lockedCategory && (() => {
              const active = histCategory === 'ALL';
              const count = histDisplayBase.filter((row) =>
                matchHistStatusFilter(row.item, histStatusFilter)
              ).length;
              return (
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title="위 검색·공정상태 조건을 4개 분류철에서 모아 봅니다"
                  onClick={() => setHistCategory('ALL')}
                  className={`ml-auto relative flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium tracking-tight transition-colors rounded-t-lg border ${getProductionCategoryFolderTabClasses('ALL', active)}`}
                >
                  <span className="text-sm leading-none">{DEPT_HISTORY_ALL_TAB.icon}</span>
                  <span>{DEPT_HISTORY_ALL_TAB.label}</span>
                  {count > 0 && (
                    <span
                      className={`ml-0.5 min-w-[1.25rem] px-1.5 py-0.5 rounded-full text-[9px] font-medium tabular-nums ${
                        active ? 'bg-white/20 text-white' : 'bg-slate-800/10 text-slate-700'
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })()}
          </div>

          <div
            className={`bg-white border border-t-0 border-slate-200 rounded-b-sm shadow-sm overflow-hidden ${
              histCategory === 'ALL' ? 'rounded-tl-sm' : 'rounded-tr-sm'
            }`}
          >
            <div className="p-4 px-6 bg-slate-200/70 border-b border-slate-300 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <div className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
                <h2 className="text-sm font-medium text-slate-800 tracking-tight">
                  {histCategory === 'ALL'
                    ? DEPT_HISTORY_ALL_TAB.label
                    : `${getCategoryLabel(histCategory)} 이력`}
                </h2>
                <span className="text-[11px] font-medium bg-slate-300/80 text-slate-700 px-2 py-0.5 rounded-md">
                  {histFiltered.length}건
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap justify-end">
                {(histCategory === 'SIGN' ||
                  histCategory === 'JEBON' ||
                  histCategory === 'PRINT') && (
                  <button
                    type="button"
                    onClick={() => void handleSelectedOrderDownload()}
                    disabled={selectedOrderBusy || selectedOrderItems.length === 0}
                    title="체크한 현판·제본·기타제작물 건의 발주서를 받습니다"
                    className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-[10px] font-medium shadow-sm hover:bg-indigo-700 transition-all whitespace-nowrap disabled:opacity-50"
                  >
                    {selectedOrderBusy
                      ? '발주서 준비 중…'
                      : `선택 건 발주서 다운로드${
                          selectedOrderItems.length > 0
                            ? `(${selectedOrderItems.length})`
                            : ''
                        }`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleHistExcelDownload()}
                  disabled={histFiltered.length === 0}
                  title={
                    selectedIds.size > 0
                      ? `선택한 ${selectedIds.size}건 다운로드`
                      : '체크가 없으면 현재 필터의 전체 페이지를 받습니다'
                  }
                  className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-[10px] font-medium shadow-sm hover:bg-emerald-700 transition-all whitespace-nowrap disabled:opacity-50"
                >
                  목록 EXCEL 다운로드
                  {selectedIds.size > 0 ? `(${selectedIds.size})` : ''}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto min-h-[280px]">
              {loading ? (
                <LoadingState />
              ) : (
                <table className="w-full text-left border-collapse table-fixed">
                  <colgroup>
                    <col className="w-[3%]" />
                    <col className="w-[4%]" />
                    <col className="w-[14%]" />
                    <col className="w-[10%]" />
                    <col />
                    <col style={{ width: '13.5rem' }} />
                    <col className="w-[6%]" />
                    <col className="w-[10%]" />
                    <col className="w-[8%]" />
                    <col className="w-[10%]" />
                  </colgroup>
                  <thead className="bg-slate-100 text-slate-700 text-[10px] font-black uppercase tracking-widest border-b border-slate-200">
                    <tr>
                      <th className="h-12 px-1 text-center">
                        <input
                          type="checkbox"
                          className="w-3.5 h-3.5 accent-indigo-600 rounded cursor-pointer"
                          checked={allPageSelected}
                          onChange={toggleSelectAllPage}
                          title="현재 페이지 전체 선택"
                        />
                      </th>
                      <th className="h-12 px-2 text-center">No</th>
                      <th className="h-12 px-2 text-center whitespace-nowrap">
                        {histCategory === 'OFFICE_SUPPLIES' || lockedCategory === 'OFFICE_SUPPLIES'
                          ? '관리·발주번호'
                          : '관리번호'}
                      </th>
                      <th className="h-12 px-2 text-left whitespace-nowrap">신청자</th>
                      <th className="h-12 px-2 text-left">관리용 제목</th>
                      <th className="h-12 px-2 text-center whitespace-nowrap">신청내역</th>
                      <th className="h-12 px-2 text-center whitespace-nowrap">
                        {histCategory === 'OFFICE_SUPPLIES' ? '건' : '수량'}
                      </th>
                      <th className="h-12 px-2 text-left whitespace-nowrap">외주업체</th>
                      <th className="h-12 px-2 text-center whitespace-nowrap">처리날짜</th>
                      <th className="h-12 px-2 text-center whitespace-nowrap">공정상태</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-slate-100 text-[11px] font-medium text-slate-700">
                    {histPaginated.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="p-16 text-center text-slate-400 text-xs">
                          해당 조건의 부서 신청 이력이 없습니다.
                        </td>
                      </tr>
                    ) : (
                      histPaginated.map((row, idx) => {
                        const item = row.item;
                        const rowNo =
                          histFiltered.length - ((histPage - 1) * ITEMS_PER_PAGE + idx);
                        const statusDisp = getApplyHistoryStatusDisplay(item);
                        const processedLabel = item.statusChangedAt
                          ? getKSTDateString(item.statusChangedAt)
                          : '';
                        const isBatch = row.kind === 'office-batch';
                        return (
                          <tr
                            key={row.key}
                            className={`h-12 transition-colors ${
                              selectedIds.has(row.key)
                                ? 'bg-indigo-50/40'
                                : 'hover:bg-slate-50/50'
                            }`}
                          >
                            <td className="px-1 text-center">
                              <input
                                type="checkbox"
                                className="w-3.5 h-3.5 accent-indigo-600 rounded cursor-pointer"
                                checked={selectedIds.has(row.key)}
                                onChange={() => toggleSelectRow(row.key)}
                              />
                            </td>
                            <td className="px-2 text-center font-mono text-slate-500 tabular-nums">
                              {rowNo}
                            </td>
                            <td
                              className="px-2 text-center font-mono text-slate-900 tabular-nums truncate"
                              title={
                                isBatch
                                  ? `발주번호 · 신청 ${row.itemCount}건 합산`
                                  : item.postNumber
                              }
                            >
                              {row.displayNumber}
                            </td>
                            <td
                              className="px-2 text-left min-w-0 truncate"
                              title={item.userName || ''}
                            >
                              {item.userName || '-'}
                            </td>
                            <td
                              className="px-2 text-left text-slate-800 truncate min-w-0"
                              title={item.title || ''}
                            >
                              {item.title || '-'}
                            </td>
                            <td className="px-2 text-center">
                              {isApplyWaitStage(item.status) ? (
                                <button
                                  type="button"
                                  onClick={() => setDetailItem(item)}
                                  title="원문 보기 (이력에서는 수정 불가)"
                                  className="px-2.5 py-1 text-[10px] font-medium rounded-lg shadow-sm transition-colors bg-rose-600 text-white hover:bg-rose-700 whitespace-nowrap"
                                >
                                  원문보기
                                </button>
                              ) : isInspectionOrLater(item.status) ? (
                                <div className="inline-flex items-center justify-center gap-1 flex-wrap">
                                  <button
                                    type="button"
                                    disabled={orderFileBusyId === row.key}
                                    onClick={() => void handleRowOrderDownload(row)}
                                    title={
                                      item.category === 'OFFICE_SUPPLIES'
                                        ? isBatch
                                          ? `묶음 ${row.itemCount}건 발주서 다운로드`
                                          : '발주서 다운로드'
                                        : '발주서 다운로드'
                                    }
                                    className="h-7 box-border inline-flex items-center justify-center px-2.5 text-[11px] font-medium rounded-lg whitespace-nowrap transition-colors bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 disabled:opacity-60"
                                  >
                                    {orderFileBusyId === row.key
                                      ? '준비 중…'
                                      : '📥 발주서 다운'}
                                  </button>
                                  {item.category === 'OFFICE_SUPPLIES' && (
                                    <button
                                      type="button"
                                      onClick={() => setItemsViewRow(row)}
                                      title="발주 품목 목록 (동일코드 합산)"
                                      className="h-7 box-border inline-flex items-center justify-center px-2.5 text-[11px] font-medium rounded-lg whitespace-nowrap transition-colors bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200"
                                    >
                                      품목보기
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setDetailItem(item)}
                                  className="px-2.5 py-1 text-[10px] font-medium rounded-lg shadow-sm transition-colors whitespace-nowrap bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300"
                                >
                                  원문확인
                                </button>
                              )}
                            </td>
                            <td className="px-2 text-center tabular-nums text-slate-900">
                              <span className="font-mono">{item.quantity}</span>
                              <span className="ml-0.5 text-[10px] font-medium text-slate-500">
                                {formatQuantityUnit(item)}
                              </span>
                            </td>
                            <td className="px-2 text-left text-slate-800 truncate">
                              {(item.options as { vendor?: string } | undefined)?.vendor || '-'}
                            </td>
                            <td className="px-2 text-center whitespace-nowrap tabular-nums text-slate-800">
                              {processedLabel || <span className="text-slate-300">-</span>}
                            </td>
                            <td className="px-2 text-center">
                              <span
                                className={`font-medium whitespace-nowrap ${statusDisp.className}`}
                              >
                                {statusDisp.label}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              )}
            </div>

            {!loading && histFiltered.length > 0 && (
              <WindowedPagination
                currentPage={histPage}
                totalPages={histTotalPages}
                onPageChange={setHistPage}
              />
            )}
          </div>
        </div>
      </div>

      {detailItem && (
        <ProductionRequestDetailModal
          item={detailItem}
          onClose={() => setDetailItem(null)}
          allowEdit={false}
        />
      )}

      {itemsViewRow &&
        (() => {
          const lines = collectMergedOfficeLines(itemsViewRow.members);
          const qtySum = lines.reduce((s, l) => s + (Number(l.qty) || 0), 0);
          return (
            <div
              className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/40 p-4"
              onClick={() => setItemsViewRow(null)}
            >
              <div
                role="dialog"
                aria-label="발주 품목 목록"
                className="w-full max-w-3xl max-h-[min(85vh,40rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl flex flex-col"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-medium text-slate-800 tracking-tight">
                      품목보기
                    </h3>
                    <p className="text-[11px] text-slate-500 font-medium mt-0.5 truncate">
                      {itemsViewRow.displayNumber}
                      {itemsViewRow.kind === 'office-batch'
                        ? ` · 신청 ${itemsViewRow.itemCount}건 합산`
                        : ''}
                      {lines.length > 0
                        ? ` · ${qtySum.toLocaleString('ko-KR')}개 · ${lines.length}품목`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setItemsViewRow(null)}
                    className="shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                  >
                    닫기
                  </button>
                </div>
                <div className="overflow-auto flex-1 p-4">
                  {lines.length === 0 ? (
                    <p className="py-12 text-center text-xs text-slate-400 font-medium">
                      발주서 품목이 없습니다.
                    </p>
                  ) : (
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-50 text-slate-600 font-medium border-b border-slate-200 text-[10px]">
                        <tr>
                          <th className="h-10 px-2 text-center w-12">NO</th>
                          <th className="h-10 px-2 text-left w-[7rem]">코드</th>
                          <th className="h-10 px-2 text-left">제품명</th>
                          <th className="h-10 px-2 text-left w-[8rem]">규격</th>
                          <th className="h-10 px-2 text-center w-[5.5rem]">수량</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                        {lines.map((line, idx) => {
                          const spec = extractOfficeProductSpec(line.productName || '');
                          return (
                            <tr
                              key={`${String(line.code || '').trim() || 'n'}-${line.unitPrice}-${idx}`}
                              className="h-11 hover:bg-slate-50/80"
                            >
                              <td className="px-2 text-center font-mono text-slate-500 tabular-nums">
                                {idx + 1}
                              </td>
                              <td
                                className="px-2 text-left font-mono text-indigo-700 whitespace-nowrap truncate"
                                title={line.code || ''}
                              >
                                {String(line.code || '').trim() || '—'}
                              </td>
                              <td
                                className="px-2 text-left truncate"
                                title={line.productName || ''}
                              >
                                {line.productName || '-'}
                              </td>
                              <td
                                className="px-2 text-left text-slate-500 truncate"
                                title={spec || ''}
                              >
                                {spec || '—'}
                              </td>
                              <td className="px-2 text-center tabular-nums">
                                {line.qty > 0 ? `${line.qty}개` : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
    </>
  );
}
