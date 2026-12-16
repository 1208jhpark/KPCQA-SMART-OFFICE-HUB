'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import { getKSTDateString, getKSTNowYearMonth, getKSTYearMonthParts } from '@/utils/dateUtils';
import LoadingState from '@/components/common/LoadingState';
import WindowedPagination from '@/components/common/WindowedPagination';
import ProductionRequestDetailModal from '@/components/production/ProductionRequestDetailModal';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';
import { getProductionCategoryFolderTabClasses } from '@/lib/production-category-theme';
import {
  PRODUCTION_STATUS,
  productionActionHint,
  productionStatusLabel,
  productionStatusTextClass,
} from '@/lib/production-status';
import {
  buildProductionShippingAddress,
  isItemShippingEntered,
  isItemShippingUnentered,
  isVendorDispatched,
  itemDeferredBatchShipping,
  itemNeedsBatchShipping,
  resolveDeliveryMode,
} from '@/lib/production-shipping';
import type { BatchShippingApplyScope, BatchShippingInput } from '@/lib/production-shipping';
import ProductionBatchShippingModal, {
  type BatchShippingSubmitPayload,
} from '@/components/production/ProductionBatchShippingModal';
import {
  displaySignValidPeriod,
  formatJebonCertPhaseForDisplay,
  formatPrintItemInfoSpec,
} from '@/lib/production-sign-excel';
import {
  productionLineLockedCategory,
  productionLinePath,
  resolveProductionLine,
} from '@/lib/production-line';
import { resolveInterfaceEditState } from '@/lib/permission-utils';

const ITEMS_PER_PAGE = 10;
const DISABLED_ACTION_BTN =
  'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed';

/** 분류 라벨용 (사무문구 포함) */
const DEPT_HISTORY_CATEGORIES = [
  { id: 'SIGN', label: '현판/명판/상패', icon: '📛' },
  { id: 'JEBON', label: '제본', icon: '📚' },
  { id: 'PRINT', label: '기타 제작물', icon: '📜' },
  { id: 'OFFICE_SUPPLIES', label: '사무용품', icon: '📎' },
];

/** 묶음발주대기 서류철 — 분류별 후보 보드 */
const BATCH_FOLDER_CATEGORIES = DEPT_HISTORY_CATEGORIES;

const BATCH_CATEGORY_IDS = BATCH_FOLDER_CATEGORIES.map((c) => c.id);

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
  options?: Record<string, unknown>;
};

type SingleOrderReviewState = {
  row: ProductionRequestRow;
  shipping?: BatchShippingInput;
  scope?: BatchShippingApplyScope;
};

function getCategoryLabel(catId: string) {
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

export default function DeptOrderPanel() {
  const router = useRouter();
  const pathname = usePathname();
  const productionLine = resolveProductionLine(pathname);
  const lockedCategory = productionLineLockedCategory(pathname);
  const MENU_PATH = productionLinePath(productionLine, 'order');
  const INSPECTION_PATH = productionLinePath(productionLine, 'inspection');
  const folderCategories = useMemo(
    () =>
      lockedCategory
        ? BATCH_FOLDER_CATEGORIES.filter((c) => c.id === lockedCategory)
        : BATCH_FOLDER_CATEGORIES,
    [lockedCategory]
  );

  const inspectionPathForCategory = useCallback(
    (category: string) => {
      const cat = String(category || '').trim().toUpperCase();
      if (BATCH_CATEGORY_IDS.includes(cat)) {
        return `${INSPECTION_PATH}?category=${encodeURIComponent(cat)}`;
      }
      return INSPECTION_PATH;
    },
    [INSPECTION_PATH]
  );

  const [requests, setRequests] = useState<ProductionRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [interfaceConfig, setInterfaceConfig] = useState<any>(null);
  const [scopeUnits, setScopeUnits] = useState<{ id: string; unit_name: string }[]>([]);

  /** ALL = 신청검토 단계 / SIGN 등 = 묶음발주대기 분류 (라인 고정 시에도 ALL 단계 유지) */
  const [activeCategory, setActiveCategory] = useState('ALL');
  const [selectedYear, setSelectedYear] = useState(() => String(getKSTNowYearMonth().year));
  const [selectedMonth, setSelectedMonth] = useState('ALL');
  const [searchUserQuery, setSearchUserQuery] = useState('');
  const [searchTitleQuery, setSearchTitleQuery] = useState('');
  const [selectedUnitId, setSelectedUnitId] = useState('ALL');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [currentPage, setCurrentPage] = useState(1);
  const [detailItem, setDetailItem] = useState<ProductionRequestRow | null>(null);
  const [ordering, setOrdering] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  const [rejectTarget, setRejectTarget] = useState<ProductionRequestRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [savingReject, setSavingReject] = useState(false);
  const [actionMenu, setActionMenu] = useState<{ id: string; top: number; left: number } | null>(
    null
  );
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  /** 관리액션 케밥 확인 팝업 (아니요/네) */
  const [manageActionOffer, setManageActionOffer] = useState<{
    kind: 'cancel' | 'revert';
    row: ProductionRequestRow;
  } | null>(null);
  const [manageActionBusy, setManageActionBusy] = useState(false);
  /** 사용안내 팝오버 (businesscard/my-page 동일 스타일) */
  const [guideOpen, setGuideOpen] = useState(false);
  const guideRef = useRef<HTMLDivElement | null>(null);
  /** 묶음발주 이동 시 서류철 탭·목록으로 화면 스크롤 */
  const boardTabsRef = useRef<HTMLDivElement | null>(null);
  const [batchShippingOpen, setBatchShippingOpen] = useState(false);
  const [pendingOrderIds, setPendingOrderIds] = useState<string[]>([]);
  /** 개별발주→배송지 모달만: 닫으면 ACCEPTED를 신청검수(PENDING)로 되돌림 */
  const [shippingCancelRevertIds, setShippingCancelRevertIds] = useState<string[]>([]);
  /** 단일발주: 세부명세·배송지 재확인 후 발주 */
  const [singleOrderReview, setSingleOrderReview] = useState<SingleOrderReviewState | null>(null);

  /** 발주서 생성·대기열 이동 등: Interface Edit */
  const canAct = useMemo(() => {
    if (!currentUser || !interfaceConfig) return false;
    return resolveInterfaceEditState(currentUser, interfaceConfig).isEditor;
  }, [currentUser, interfaceConfig]);
  /** 관리액션(케밥: 신청취소/반려·묶음발주 취소): Access(페이지 진입) 허용 */
  const canManageAction = useMemo(() => {
    if (!currentUser || !interfaceConfig) return false;
    return true;
  }, [currentUser, interfaceConfig]);
  const { editorNames } = useDeptAssignees(MENU_PATH);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const ts = Date.now();
      const [userRes, reqRes, ifRes] = await Promise.all([
        fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/production/custom/dept-master/order?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' }).catch(() => null),
      ]);

      if (userRes.ok) setCurrentUser(await userRes.json());

      if (ifRes?.ok) {
        const interfaces = await ifRes.json();
        const menu = Array.isArray(interfaces)
          ? interfaces.find((m: any) => m.path === MENU_PATH)
          : null;
        setInterfaceConfig(menu || null);
      }

      if (reqRes.ok) {
        const data = await reqRes.json();
        const rows = Array.isArray(data.requests) ? data.requests : [];
        setRequests(
          lockedCategory ? rows.filter((r: ProductionRequestRow) => r.category === lockedCategory) : rows
        );
        setScopeUnits(Array.isArray(data.scopeUnits) ? data.scopeUnits : []);
      } else {
        const err = await reqRes.json().catch(() => ({}));
        alert(err.error || err.message || '부서 신청 내역을 불러오지 못했습니다.');
        setRequests([]);
      }
    } catch {
      alert('서버와 통신할 수 없습니다.');
      setRequests([]);
    } finally {
      setLoading(false);
    }
  }, [MENU_PATH, lockedCategory]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const kstYear = String(getKSTNowYearMonth().year);

  const availableYears = useMemo(() => {
    const years = requests
      .map((r) => getKSTYearMonthParts(r.createdAt)?.year)
      .filter((y): y is string => Boolean(y));
    const unique = Array.from(new Set(years)).sort((a, b) => b.localeCompare(a));
    if (!unique.includes(kstYear)) unique.unshift(kstYear);
    return unique;
  }, [requests, kstYear]);

  const afterYearList = useMemo(() => {
    if (selectedYear === 'ALL') return requests;
    return requests.filter((r) => getKSTYearMonthParts(r.createdAt)?.year === selectedYear);
  }, [requests, selectedYear]);

  const availableMonths = useMemo(() => {
    const months = afterYearList
      .map((r) => getKSTYearMonthParts(r.createdAt)?.month)
      .filter((m): m is string => Boolean(m));
    return Array.from(new Set(months)).sort((a, b) => a.localeCompare(b));
  }, [afterYearList]);

  const deptOptions = useMemo(() => {
    return [...scopeUnits].sort((a, b) => a.unit_name.localeCompare(b.unit_name, 'ko'));
  }, [scopeUnits]);

  const matchSelectedUnit = useCallback(
    (r: ProductionRequestRow) => {
      if (selectedUnitId === 'ALL') return true;
      const uid = String(r.unitId || '').trim();
      if (uid) return uid === selectedUnitId;
      const selected = scopeUnits.find((u) => u.id === selectedUnitId);
      return Boolean(selected?.unit_name && r.deptName === selected.unit_name);
    },
    [selectedUnitId, scopeUnits]
  );

  const pendingScopeBase = useMemo(() => {
    const titleQ = searchTitleQuery.trim().toLowerCase();
    return afterYearList.filter((r) => {
      if (r.status !== PRODUCTION_STATUS.PENDING) return false;
      const ym = getKSTYearMonthParts(r.createdAt);
      const matchYear = selectedYear === 'ALL' || ym?.year === selectedYear;
      const matchMonth = selectedMonth === 'ALL' || ym?.month === selectedMonth;
      const matchUnit = matchSelectedUnit(r);
      const matchUser =
        !searchUserQuery ||
        (r.userName || '').toLowerCase().includes(searchUserQuery.toLowerCase());
      const matchTitle = !titleQ || (r.title || '').toLowerCase().includes(titleQ);
      return matchYear && matchMonth && matchUnit && matchUser && matchTitle;
    });
  }, [afterYearList, selectedYear, selectedMonth, matchSelectedUnit, searchUserQuery, searchTitleQuery]);

  const pendingTabCounts = useMemo(
    () => ({
      ALL: pendingScopeBase.length,
    }),
    [pendingScopeBase]
  );

  /** 묶음발주대기 대상 */
  const acceptedScopeBase = useMemo(() => {
    const titleQ = searchTitleQuery.trim().toLowerCase();
    return afterYearList.filter((r) => {
      if (r.status !== PRODUCTION_STATUS.ACCEPTED) return false;
      const ym = getKSTYearMonthParts(r.createdAt);
      const matchYear = selectedYear === 'ALL' || ym?.year === selectedYear;
      const matchMonth = selectedMonth === 'ALL' || ym?.month === selectedMonth;
      const matchUnit = matchSelectedUnit(r);
      const matchUser =
        !searchUserQuery ||
        (r.userName || '').toLowerCase().includes(searchUserQuery.toLowerCase());
      const matchTitle = !titleQ || (r.title || '').toLowerCase().includes(titleQ);
      return matchYear && matchMonth && matchUnit && matchUser && matchTitle;
    });
  }, [afterYearList, selectedYear, selectedMonth, matchSelectedUnit, searchUserQuery, searchTitleQuery]);

  const acceptedTabCounts = useMemo(
    () => ({
      SIGN: acceptedScopeBase.filter((r) => r.category === 'SIGN').length,
      JEBON: acceptedScopeBase.filter((r) => r.category === 'JEBON').length,
      PRINT: acceptedScopeBase.filter((r) => r.category === 'PRINT').length,
      OFFICE_SUPPLIES: acceptedScopeBase.filter((r) => r.category === 'OFFICE_SUPPLIES').length,
    }),
    [acceptedScopeBase]
  );

  const filteredRequests = useMemo(() => {
    const titleQ = searchTitleQuery.trim().toLowerCase();
    return afterYearList
      .filter((r) => {
        if (r.status === PRODUCTION_STATUS.CANCELLED || r.status === PRODUCTION_STATUS.REJECTED) {
          return false;
        }
        const ym = getKSTYearMonthParts(r.createdAt);
        const matchCategory = activeCategory === 'ALL' || r.category === activeCategory;
        const matchYear = selectedYear === 'ALL' || ym?.year === selectedYear;
        const matchMonth = selectedMonth === 'ALL' || ym?.month === selectedMonth;
        const matchUnit = matchSelectedUnit(r);
        const matchUser =
          !searchUserQuery ||
          (r.userName || '').toLowerCase().includes(searchUserQuery.toLowerCase());
        const matchTitle = !titleQ || (r.title || '').toLowerCase().includes(titleQ);

        if (activeCategory === 'ALL') {
          if (r.status !== PRODUCTION_STATUS.PENDING) return false;
        } else if (r.status !== PRODUCTION_STATUS.ACCEPTED) {
          return false;
        }

        return matchCategory && matchYear && matchMonth && matchUnit && matchUser && matchTitle;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [
    afterYearList,
    activeCategory,
    selectedYear,
    selectedMonth,
    matchSelectedUnit,
    searchUserQuery,
    searchTitleQuery,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredRequests.length / ITEMS_PER_PAGE));
  const paginatedRequests = filteredRequests.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  useEffect(() => {
    setCurrentPage(1);
    setSelectedIds(new Set());
    setActionMenu(null);
  }, [activeCategory, selectedYear, selectedMonth, selectedUnitId, searchUserQuery, searchTitleQuery]);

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

  useEffect(() => {
    if (!guideOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (guideRef.current?.contains(t)) return;
      setGuideOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGuideOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [guideOpen]);

  useEffect(() => {
    setActionMenu(null);
  }, [currentPage]);

  /** 취합발주대기판 헤더 체크 — 페이지네이션 전체(필터된 ACCEPTED) 선택/해제 */
  const toggleSelectAll = () => {
    const allIds = filteredRequests
      .filter((r) => r.status === PRODUCTION_STATUS.ACCEPTED)
      .map((r) => r.id);
    const allSelected = allIds.length > 0 && allIds.every((id) => selectedIds.has(id));
    if (allSelected) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set(allIds));
  };

  const toggleSelectOne = (id: string, status: string) => {
    if (status !== PRODUCTION_STATUS.ACCEPTED) return;
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  /** 접수대기 → 묶음발주대기(ACCEPTED) 후 취합발주대기판 화면으로 이동 */
  const handleApprove = async (row: ProductionRequestRow) => {
    const batchCategory =
      lockedCategory ||
      (BATCH_CATEGORY_IDS.includes(row.category) ? row.category : 'OFFICE_SUPPLIES');
      const goBatchLabel =
        productionLine === 'dept-master'
          ? '사무용품 취합발주대기판'
          : batchCategory === 'SIGN' ||
              batchCategory === 'JEBON' ||
              batchCategory === 'PRINT'
            ? `${getCategoryLabel(batchCategory)} 취합발주대기판`
            : `${getCategoryLabel(batchCategory)} 묶음발주대기`;
    if (
      !confirm(
        `[${row.postNumber}] 묶음발주대기로 보낼까요?\n확인 시 ${goBatchLabel} 화면으로 이동합니다.`
      )
    ) {
      return;
    }
    setActionBusyId(row.id);
    try {
      const res = await fetch('/api/production/custom/dept-master/order', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, action: 'approve' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '묶음발주대기 이동에 실패했습니다.');
        return;
      }
      setRequests((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, status: PRODUCTION_STATUS.ACCEPTED } : r))
      );
      setCurrentPage(1);
      setActiveCategory(batchCategory);
      requestAnimationFrame(() => {
        boardTabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setActionBusyId(null);
    }
  };

  /** dept-master·sign: 사유 없이 신청취소 / 그 외 라인: 신청반려+사유 */
  const useSimpleCancel =
    productionLine === 'dept-master' || productionLine === 'sign';
  /** dept-master·sign·bind·print: 관리번호 열 숨김 · 신청자만 표기 (원문검토/신청내역은 유지) */
  const hideManageNumber =
    productionLine === 'dept-master' ||
    productionLine === 'sign' ||
    productionLine === 'bind' ||
    productionLine === 'print';
  const hideSourceReview = false;

  const openCancelOffer = (row: ProductionRequestRow) => {
    setManageActionOffer({ kind: 'cancel', row });
  };

  const executeCancelRequest = async (row: ProductionRequestRow) => {
    setActionBusyId(row.id);
    try {
      const res = await fetch('/api/production/custom/dept-master/order', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, action: 'cancel' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '신청취소 처리에 실패했습니다.');
        return false;
      }
      setRequests((prev) => prev.filter((r) => r.id !== row.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
      return true;
    } catch {
      alert('서버와 통신할 수 없습니다.');
      return false;
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRejectSubmit = async () => {
    if (!rejectTarget) return;
    const reason = rejectReason.trim();
    if (!reason) return alert('반려 사유를 입력해 주세요.');
    setSavingReject(true);
    try {
      const res = await fetch('/api/production/custom/dept-master/order', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: rejectTarget.id,
          action: 'reject',
          rejectReason: reason,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '신청반려 처리에 실패했습니다.');
        return;
      }
      alert(`[${rejectTarget.postNumber}] 신청반려 처리했습니다.`);
      setRequests((prev) => prev.filter((r) => r.id !== rejectTarget.id));
      setRejectTarget(null);
      setRejectReason('');
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setSavingReject(false);
    }
  };

  const selectedRequests = useMemo(
    () => requests.filter((r) => selectedIds.has(r.id)),
    [requests, selectedIds]
  );

  /** 묶음/개별 발주 직전 배송지 모달 — pendingOrderIds 우선 (개별 발주는 체크 없이 열림) */
  const pendingOrderRequests = useMemo(() => {
    const ids = pendingOrderIds.length > 0 ? pendingOrderIds : Array.from(selectedIds);
    if (ids.length === 0) return [];
    const idSet = new Set(ids);
    return requests.filter((r) => idSet.has(r.id));
  }, [requests, pendingOrderIds, selectedIds]);

  const batchShippingUnenteredCount = useMemo(
    () => pendingOrderRequests.filter((r) => isItemShippingUnentered(r)).length,
    [pendingOrderRequests]
  );
  const batchShippingEnteredCount = useMemo(
    () => pendingOrderRequests.filter((r) => isItemShippingEntered(r)).length,
    [pendingOrderRequests]
  );
  /** 최근 배송지 저장 분류 — 현판/제본/기타/사무문구 분리 */
  const batchShippingCategoryScope = useMemo(() => {
    const cats = pendingOrderRequests.map((r) => String(r.category || '').trim()).filter(Boolean);
    if (cats.length === 0) {
      return activeCategory !== 'ALL' ? activeCategory : 'OTHER';
    }
    const unique = Array.from(new Set(cats));
    if (unique.length === 1) return unique[0];
    if (unique.includes(activeCategory)) return activeCategory;
    return unique[0];
  }, [pendingOrderRequests, activeCategory]);

  /** 개별발주 중 취소·실패 시 묶음발주대기(ACCEPTED) → 신청검수(PENDING) */
  const revertAcceptedToPending = async (ids: string[]) => {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (unique.length === 0) return;
    const okIds: string[] = [];
    for (const id of unique) {
      try {
        const res = await fetch('/api/production/custom/dept-master/order', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, action: 'revert' }),
        });
        if (res.ok) okIds.push(id);
      } catch {
        /* 개별 실패는 아래에서 남은 건만 반영 */
      }
    }
    if (okIds.length === 0) return;
    setRequests((prev) =>
      prev.map((r) =>
        okIds.includes(r.id) ? { ...r, status: PRODUCTION_STATUS.PENDING } : r
      )
    );
    setSelectedIds((prev) => {
      const next = new Set(prev);
      okIds.forEach((id) => next.delete(id));
      return next;
    });
  };

  const closeBatchShippingModal = async () => {
    if (ordering) return;
    const revertIds = shippingCancelRevertIds;
    setBatchShippingOpen(false);
    setPendingOrderIds([]);
    setShippingCancelRevertIds([]);
    if (revertIds.length > 0) {
      await revertAcceptedToPending(revertIds);
    }
  };

  const executeBatchOrder = async (
    orderIds: string[],
    batchShipping?: BatchShippingInput,
    batchShippingScope?: BatchShippingApplyScope
  ): Promise<boolean> => {
    const ids = orderIds.filter(Boolean);
    if (ids.length === 0) {
      alert('발주할 항목을 선택해주세요.');
      return false;
    }
    setOrdering(true);
    try {
      const res = await fetch('/api/production/custom/dept-master/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestIds: ids,
          ...(batchShipping
            ? { batchShipping, batchShippingScope: batchShippingScope || 'deferred' }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '발주 처리에 실패했습니다.');
        return false;
      }
      alert(data.message || '묶음 발주가 완료되었습니다.');
      setSelectedIds(new Set());
      setPendingOrderIds([]);
      setShippingCancelRevertIds([]);
      setBatchShippingOpen(false);
      const apiRedirect = String(data.redirectTo || '').trim();
      if (apiRedirect.startsWith('/production/custom/')) {
        router.push(apiRedirect);
        return true;
      }
      const orderedCats = Array.from(
        new Set(
          ids
            .map((id) => requests.find((r) => r.id === id)?.category)
            .map((c) => String(c || '').trim().toUpperCase())
            .filter((c) => BATCH_CATEGORY_IDS.includes(c))
        )
      );
      const category =
        orderedCats.length === 1
          ? orderedCats[0]
          : activeCategory !== 'ALL' && orderedCats.includes(activeCategory)
            ? activeCategory
            : orderedCats[0] || (activeCategory !== 'ALL' ? activeCategory : '');
      router.push(inspectionPathForCategory(category));
      return true;
    } catch {
      alert('서버와 통신할 수 없습니다.');
      return false;
    } finally {
      setOrdering(false);
    }
  };

  const handleBatchOrder = async () => {
    const ids = Array.from(selectedIds).filter((id) => {
      const row = requests.find((r) => r.id === id);
      return Boolean(row);
    });
    if (ids.length === 0) return alert('발주대기(접수완료) 건을 선택해 주세요.');

    /** 브라우저 confirm 없이 세부명세·배송지 모달만 연다 (발주는 모달에서 확정) */
    setShippingCancelRevertIds([]);
    setPendingOrderIds(ids);
    setBatchShippingOpen(true);
  };

  /** 접수대기 → 접수(ACCEPTED) 후 배송지 모달(또는 기입력 시 확인 모달) */
  const handleDirectSingleOrder = async (row: ProductionRequestRow) => {
    if (row.status !== PRODUCTION_STATUS.PENDING) return;
    setActionBusyId(row.id);
    let approved = false;
    try {
      const approveRes = await fetch('/api/production/custom/dept-master/order', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, action: 'approve' }),
      });
      const approveData = await approveRes.json().catch(() => ({}));
      if (!approveRes.ok) {
        alert(approveData.message || '접수 처리에 실패했습니다.');
        return;
      }
      approved = true;
      setRequests((prev) =>
        prev.map((r) => (r.id === row.id ? { ...r, status: PRODUCTION_STATUS.ACCEPTED } : r))
      );

      setShippingCancelRevertIds([row.id]);
      setPendingOrderIds([row.id]);
      if (itemNeedsBatchShipping(row)) {
        setBatchShippingOpen(true);
        return;
      }
      /** 실배송지 기입력: 세부명세·배송지 재확인 후 발주 */
      setSingleOrderReview({
        row: { ...row, status: PRODUCTION_STATUS.ACCEPTED },
      });
    } catch {
      alert('서버와 통신할 수 없습니다.');
      if (approved) await revertAcceptedToPending([row.id]);
    } finally {
      setActionBusyId(null);
    }
  };

  const closeSingleOrderReview = async () => {
    const revertIds = shippingCancelRevertIds;
    setSingleOrderReview(null);
    setPendingOrderIds([]);
    setShippingCancelRevertIds([]);
    if (revertIds.length > 0) {
      await revertAcceptedToPending(revertIds);
    }
  };

  const confirmSingleOrderReview = async () => {
    if (!singleOrderReview) return;
    const { row, shipping, scope } = singleOrderReview;
    const revertIds = shippingCancelRevertIds;
    setSingleOrderReview(null);
    const ordered = await executeBatchOrder(
      [row.id],
      shipping,
      shipping ? scope || 'all' : undefined
    );
    if (!ordered && revertIds.length > 0) {
      await revertAcceptedToPending(revertIds);
      setShippingCancelRevertIds([]);
    }
  };

  const openRevertOffer = (item: ProductionRequestRow) => {
    if (item.status !== PRODUCTION_STATUS.ACCEPTED) return;
    setManageActionOffer({ kind: 'revert', row: item });
  };

  const executeRevertAccept = async (item: ProductionRequestRow) => {
    if (item.status !== PRODUCTION_STATUS.ACCEPTED) return false;
    setActionBusyId(item.id);
    try {
      const res = await fetch('/api/production/custom/dept-master/order', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, action: 'revert' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '신청검토 복귀에 실패했습니다.');
        return false;
      }
      setRequests((prev) =>
        prev.map((r) => (r.id === item.id ? { ...r, status: PRODUCTION_STATUS.PENDING } : r))
      );
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      return true;
    } catch {
      alert('서버와 통신할 수 없습니다.');
      return false;
    } finally {
      setActionBusyId(null);
    }
  };

  const dismissManageActionOffer = () => {
    if (manageActionBusy) return;
    setManageActionOffer(null);
  };

  const confirmManageActionOffer = async () => {
    const offer = manageActionOffer;
    if (!offer || manageActionBusy) return;
    setManageActionBusy(true);
    try {
      const ok =
        offer.kind === 'cancel'
          ? await executeCancelRequest(offer.row)
          : await executeRevertAccept(offer.row);
      if (ok) setManageActionOffer(null);
    } finally {
      setManageActionBusy(false);
    }
  };

  const openActionMenu = (e: React.MouseEvent<HTMLButtonElement>, id: string) => {
    if (!canManageAction) return;
    const width = 220;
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

  const handleBatchShippingBeforeOrder = async ({ shipping, scope }: BatchShippingSubmitPayload) => {
    const ids = pendingOrderRequests.map((r) => r.id);
    if (ids.length === 0) {
      alert('발주 대상 건을 확인할 수 없습니다. 다시 선택해 주세요.');
      return;
    }

    const revertIds = shippingCancelRevertIds;

    /** 전부 실배송지 입력건 — 기존 배송지 유지하고 발주 */
    if (batchShippingUnenteredCount === 0) {
      /** 단일: 모달에 이미 명세·배송지 확인됨 → 재확인 창 없이 바로 발주 */
      if (ids.length === 1) {
        const ordered = await executeBatchOrder(ids);
        if (!ordered && revertIds.length > 0) {
          await revertAcceptedToPending(revertIds);
          setShippingCancelRevertIds([]);
        }
        return;
      }
      if (
        !confirm(
          `선택한 ${ids.length}건 세부명세를 확인했습니다.\n기존 실배송지 입력건으로 묶음 발주할까요?`
        )
      ) {
        return;
      }
      const ordered = await executeBatchOrder(ids);
      if (!ordered && revertIds.length > 0) {
        await revertAcceptedToPending(revertIds);
        setShippingCancelRevertIds([]);
      }
      return;
    }

    const applyCount =
      scope === 'all' ? pendingOrderRequests.length : batchShippingUnenteredCount;
    if (applyCount <= 0) {
      alert('선택한 적용 범위에 해당하는 건이 없습니다.');
      return;
    }

    /** 단일: 「배송지 적용 후 발주」한 번으로 바로 발주 */
    if (ids.length === 1) {
      const ordered = await executeBatchOrder(ids, shipping, scope);
      if (!ordered && revertIds.length > 0) {
        await revertAcceptedToPending(revertIds);
        setShippingCancelRevertIds([]);
      }
      return;
    }

    const scopeLabel =
      scope === 'all'
        ? `총 대상 ${applyCount}건 (기존 입력건 포함)`
        : `인증원 수령 선택 ${applyCount}건`;
    const addrPreview = buildProductionShippingAddress(shipping) || '-';
    if (
      !confirm(
        [
          `선택한 ${ids.length}건을 묶음 발주합니다.\n${scopeLabel}에 입력한 배송지를 일괄 적용합니다.`,
          '',
          `수령인: ${String(shipping.receiverName || '').trim() || '-'}`,
          `연락처: ${String(shipping.receiverPhone || '').trim() || '-'}`,
          `주소: ${addrPreview}`,
          '',
          '위 주소가 맞으면 확인을 눌러 진행하세요.',
        ].join('\n')
      )
    ) {
      return;
    }
    const ordered = await executeBatchOrder(ids, shipping, scope);
    if (!ordered && revertIds.length > 0) {
      await revertAcceptedToPending(revertIds);
      setShippingCancelRevertIds([]);
    }
  };

  const acceptedSelectableAll = filteredRequests.filter(
    (r) => r.status === PRODUCTION_STATUS.ACCEPTED
  );
  const allAcceptedSelected =
    acceptedSelectableAll.length > 0 &&
    acceptedSelectableAll.every((r) => selectedIds.has(r.id));

  const isReviewStage = activeCategory === 'ALL';
  /** 신청검토: 액션2+케밥 / 묶음대기: 액션1+케밥 */
  const tableColSpan =
    (isReviewStage ? 12 : 11) -
    (hideManageNumber ? 1 : 0) -
    (hideSourceReview ? 1 : 0);
  const isOfficeLine = productionLine === 'dept-master';
  const tableTitle = isReviewStage
    ? isOfficeLine
      ? '사무용품 신청대기판'
      : '신청대기판'
    : isOfficeLine
      ? '사무용품 취합발주대기판'
      : activeCategory === 'SIGN' ||
          activeCategory === 'JEBON' ||
          activeCategory === 'PRINT'
        ? `${getCategoryLabel(activeCategory)} 취합발주대기판`
        : `${getCategoryLabel(activeCategory)} · 묶음발주대기`;

  return (
    <>
      {/* 단계 전환 + 분류 서류철 — 배너는 dept-master/layout ProductionDeptShell */}
      <div className="w-full space-y-3">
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
            <div
              role="dialog"
              aria-label="발주 대장 사용안내"
              className="absolute right-0 top-full mt-1.5 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-900 leading-relaxed shadow-lg"
            >
              <p className="text-[10px] font-black text-amber-800 mb-1.5 tracking-tight">
                발주 대장 · 사용방법
              </p>
              <p className="text-[11px] font-medium text-amber-900/95 mb-2.5">
                각 부서의 발주 담당자가 진행합니다.
              </p>
              <div className="space-y-3 text-amber-900/95">
                <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                  <p className="font-black text-amber-900">
                    [{isOfficeLine ? '사무용품 신청대기판' : '신청대기판'}] 탭
                  </p>
                  <ol className="list-decimal pl-3.5 space-y-1.5">
                    <li>
                      <span className="font-black">[원문검토]</span> 클릭하여 제출 원문을
                      검토합니다.
                    </li>
                    <li>
                      <span className="font-black">[개별발주]</span> 처리 시 발주진행 보드로 이관됩니다.
                    </li>
                    <li>
                      <span className="font-black">[묶음취합]</span>으로 보내면 묶음발주대기로
                      이관·대기됩니다.
                    </li>
                  </ol>
                </div>
                <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                  <p className="font-black text-amber-900">
                    [{isOfficeLine ? '사무용품 취합발주대기판' : '묶음 발주 대기'}] 탭
                  </p>
                  <ol className="list-decimal pl-3.5 space-y-1.5">
                    <li>
                      <span className="font-black">[원문검토]</span> 클릭하여 제출 원문을
                      검토합니다.
                    </li>
                    <li>
                      목록 체크박스 선택하여{' '}
                      <span className="font-black">[묶음발주서 생성]</span> 클릭합니다.
                    </li>
                    <li>
                      <span className="font-black">[묶음발주서 생성]</span> 시 하나의 발주서로
                      발주진행 보드로 이관됩니다.
                    </li>
                  </ol>
                </div>
                <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                  <p className="text-[10px] font-black text-amber-800 tracking-tight">*공정상태</p>
                  <ul className="space-y-1 pl-0 list-none">
                    <li>
                      <span className="font-black">신청대기</span>: 나의 신청에서 등록된 목록 / 원문
                      검수 중 상태
                    </li>
                    <li>
                      <span className="font-black">취합신청대기</span>: 취합발주 대기 상태
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        {/* 서류철 탭이 아래 표에 붙음 · 신청검수 | 묶음발주대기(분류) */}
        <div ref={boardTabsRef}>
          <div
            className="flex flex-wrap items-end gap-1 border-b border-slate-300"
            role="tablist"
            aria-label={
              isOfficeLine
                ? '사무용품 신청대기판 · 사무용품 취합발주대기판'
                : '신청대기판 · 묶음발주대기'
            }
          >
            <button
              type="button"
              role="tab"
              aria-selected={isReviewStage}
              onClick={() => setActiveCategory('ALL')}
              className={`relative flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium tracking-tight transition-colors rounded-t-lg border ${getProductionCategoryFolderTabClasses('ALL', isReviewStage)}`}
            >
              <span className="text-sm leading-none">{isOfficeLine ? '📎' : '⏳'}</span>
              <span className="flex items-center gap-1">
                <span>{isOfficeLine ? '사무용품 신청대기판' : '신청대기판'}</span>
                {pendingTabCounts.ALL > 0 ? (
                  <span
                    className={`tabular-nums ${isReviewStage ? 'opacity-95' : 'text-indigo-600'}`}
                  >
                    ({pendingTabCounts.ALL})
                  </span>
                ) : null}
              </span>
            </button>

            {!isOfficeLine ? (
              <div className="w-px h-8 bg-slate-300 mx-1.5 mb-0 shrink-0" aria-hidden />
            ) : null}
            {folderCategories.map((cat) => {
              const active = activeCategory === cat.id;
              const badgeCount = acceptedTabCounts[cat.id as keyof typeof acceptedTabCounts] ?? 0;
              const tabLabel =
                isOfficeLine && cat.id === 'OFFICE_SUPPLIES'
                  ? '사무용품 취합발주대기판'
                  : cat.id === 'SIGN' || cat.id === 'JEBON' || cat.id === 'PRINT'
                    ? `${cat.label} 취합발주대기판`
                    : cat.label;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveCategory(cat.id)}
                  title={badgeCount > 0 ? `묶음발주대기 ${badgeCount}건` : undefined}
                  className={`relative flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium tracking-tight transition-colors rounded-t-lg border ${getProductionCategoryFolderTabClasses(cat.id, active)}`}
                >
                  <span className="text-sm leading-none">{cat.icon}</span>
                  <span className="flex items-center gap-1">
                    <span>{tabLabel}</span>
                    {badgeCount > 0 ? (
                      <span
                        className={`tabular-nums ${active ? 'opacity-95' : 'text-indigo-600'}`}
                      >
                        ({badgeCount})
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>

        <div className="bg-white border border-t-0 border-slate-200 rounded-b-sm rounded-tr-sm shadow-sm overflow-hidden">
        <div className="p-4 px-6 bg-slate-200/70 border-b border-slate-300 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="w-2.5 h-2.5 rounded-full bg-blue-600" />
            <h2 className="text-sm font-medium text-slate-800 tracking-tight">{tableTitle}</h2>
            <span className="text-[11px] font-medium bg-slate-300/80 text-slate-700 px-2 py-0.5 rounded-md">
              {filteredRequests.length}건
            </span>
            <DeptAssigneeLine editorNames={editorNames} />
            {selectedIds.size > 0 && (
              <span className="text-[10px] font-medium text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200">
                {selectedIds.size}개 선택
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="text"
              placeholder="제목 검색"
              value={searchTitleQuery}
              onChange={(e) => setSearchTitleQuery(e.target.value)}
              className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-medium outline-none focus:ring-2 focus:ring-indigo-300 w-36"
            />
            <input
              type="text"
              placeholder="신청자 검색"
              value={searchUserQuery}
              onChange={(e) => setSearchUserQuery(e.target.value)}
              className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-medium outline-none focus:ring-2 focus:ring-indigo-300 w-32"
            />
            <select
              value={selectedUnitId}
              onChange={(e) => setSelectedUnitId(e.target.value)}
              className="px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-[11px] font-medium text-slate-800 outline-none"
            >
              <option value="ALL">전체 조직</option>
              {deptOptions.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.unit_name}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5 bg-white px-2.5 rounded-lg border border-slate-200 shadow-sm h-8">
              <span className="text-[10px] font-medium text-slate-400 uppercase">연도</span>
              <select
                value={selectedYear}
                onChange={(e) => {
                  setSelectedYear(e.target.value);
                  setSelectedMonth('ALL');
                }}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent"
              >
                <option value="ALL">전체</option>
                {availableYears.map((year) => (
                  <option key={year} value={year}>
                    {year}년
                  </option>
                ))}
              </select>
              <div className="w-px h-3 bg-slate-300" />
              <span className="text-[10px] font-medium text-slate-400 uppercase">월</span>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent"
              >
                <option value="ALL">전체</option>
                {availableMonths.map((month) => (
                  <option key={month} value={month}>
                    {month}월
                  </option>
                ))}
              </select>
            </div>
            {activeCategory !== 'ALL' && (
              <button
                type="button"
                onClick={handleBatchOrder}
                disabled={!canAct || ordering || selectedIds.size === 0}
                title={undefined}
                className={`inline-flex items-center gap-2 text-[12px] font-medium rounded-lg px-4 py-1.5 transition-colors shadow-sm whitespace-nowrap ${
                  canAct
                    ? 'bg-indigo-600 text-white border border-indigo-600 hover:bg-indigo-700 disabled:opacity-50'
                    : DISABLED_ACTION_BTN
                }`}
              >
                <span>
                  {ordering
                    ? '발주 처리 중…'
                    : `선택된 ${selectedIds.size}건 묶음발주서 생성`}
                </span>
                {!ordering && (
                  <span
                    className="flex w-10 shrink-0 items-center"
                    title="묶음발주서 생성"
                    aria-hidden
                  >
                    <span className="h-2 flex-1 rounded-l-full bg-amber-300" />
                    <span className="h-0 w-0 shrink-0 border-y-[7px] border-y-transparent border-l-[11px] border-l-amber-300" />
                  </span>
                )}
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto min-h-[400px]">
          {loading ? (
            <LoadingState />
          ) : (
            <table className="w-full table-fixed text-left border-collapse">
              <colgroup>
                <col style={{ width: '2.5rem' }} />
                {!hideManageNumber ? <col style={{ width: '7%' }} /> : null}
                <col style={{ width: '5.5%' }} />
                <col style={{ width: hideManageNumber ? '7%' : '6%' }} />
                {/* 관리용 제목 — 수량·외주·공정 축소분 확보 */}
                <col style={{ width: hideManageNumber ? '28%' : '26%' }} />
                <col style={{ width: '3rem' }} />
                <col style={{ width: '5rem' }} />
                <col style={{ width: '5rem' }} />
                {!hideSourceReview ? <col style={{ width: '9.5rem' }} /> : null}
                {isReviewStage ? (
                  <>
                    <col style={{ width: '6.25rem' }} />
                    <col style={{ width: '9.25rem' }} />
                  </>
                ) : (
                  <col style={{ width: '15.5rem' }} />
                )}
                <col style={{ width: '2.5rem' }} />
              </colgroup>
              <thead className="bg-slate-100 text-slate-700 text-[12px] font-medium border-b border-slate-200">
                <tr>
                  <th className="h-12 px-2 text-center">No</th>
                  {!hideManageNumber ? (
                    <th className="h-12 px-2 text-center whitespace-nowrap">관리번호</th>
                  ) : null}
                  <th className="h-12 px-2 text-center whitespace-nowrap">신청일</th>
                  <th className="h-12 px-2 text-left whitespace-nowrap">
                    {hideManageNumber ? '신청자' : '부서 / 신청자'}
                  </th>
                  <th className="h-12 px-2 text-left">관리용 제목</th>
                  <th className="h-12 px-2 text-center whitespace-nowrap">
                    {activeCategory === 'OFFICE_SUPPLIES' ? '건' : '수량'}
                  </th>
                  <th className="h-12 px-2 text-left whitespace-nowrap">외주업체</th>
                  <th className="h-12 px-2 text-center whitespace-nowrap">공정상태</th>
                  {!hideSourceReview ? (
                  <th className="h-12 px-2 text-center whitespace-nowrap border-l border-r border-slate-300 bg-amber-50 text-amber-800">
                    <div className="flex flex-col items-center gap-1 px-1">
                      <span>신청내역</span>
                      <div
                        className="flex w-full max-w-[4.5rem] items-center"
                        title="신청내역 확인"
                        aria-hidden
                      >
                        <div className="h-2.5 flex-1 rounded-l-full bg-amber-500/80" />
                        <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-amber-500/80" />
                      </div>
                    </div>
                  </th>
                  ) : null}
                  <th
                    colSpan={isReviewStage ? 2 : 1}
                    className="h-12 px-2 text-center whitespace-nowrap bg-indigo-50 text-indigo-700 border-l border-slate-300"
                  >
                    {isReviewStage ? (
                      <div className="flex flex-col items-center gap-1 px-1">
                        <span>발주서 생성 관리(Edit)</span>
                        <div
                          className="flex w-full max-w-full items-center"
                          title="발주서 생성 관리"
                          aria-hidden
                        >
                          <div className="h-2.5 flex-1 rounded-l-full bg-indigo-500/80" />
                          <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-indigo-500/80" />
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-0.5 px-1">
                        <div
                          className="flex flex-col items-center"
                          title="위쪽 묶음발주서 생성 버튼으로 이동"
                          aria-hidden
                        >
                          <div className="h-0 w-0 border-x-[7px] border-x-transparent border-b-[10px] border-b-indigo-500/80" />
                          <div className="h-2.5 w-2 rounded-b-full bg-indigo-500/80" />
                        </div>
                        <span>발주서 생성 관리(Edit)</span>
                        <input
                          type="checkbox"
                          className="w-3 h-3 accent-indigo-600 rounded cursor-pointer"
                          checked={allAcceptedSelected && acceptedSelectableAll.length > 0}
                          onChange={toggleSelectAll}
                          title={`묶음발주서 생성할 건 전체 선택 (필터된 ${acceptedSelectableAll.length}건 · 전 페이지)`}
                        />
                      </div>
                    )}
                  </th>
                  <th
                    className="h-12 px-1 text-center whitespace-nowrap bg-slate-100 text-slate-500 border-l border-slate-200"
                    title="더보기"
                  >
                    <span className="inline-flex items-center justify-center" aria-hidden>
                      <svg viewBox="0 0 20 20" className="w-3.5 h-3.5" fill="currentColor">
                        <circle cx="10" cy="4.5" r="1.6" />
                        <circle cx="10" cy="10" r="1.6" />
                        <circle cx="10" cy="15.5" r="1.6" />
                      </svg>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100 text-[12px] font-medium text-slate-700">
                {paginatedRequests.length === 0 ? (
                  <tr>
                    <td colSpan={tableColSpan} className="p-16 text-center text-slate-400 text-xs">
                      {isReviewStage
                        ? '신청검토 중인 신규 신청이 없습니다.'
                        : '묶음발주대기 건이 없습니다. 신청검토에서 이동한 뒤 이 분류를 확인해 주세요.'}
                    </td>
                  </tr>
                ) : (
                  paginatedRequests.map((item, idx) => {
                    const isPending = item.status === PRODUCTION_STATUS.PENDING;
                    const rowNo =
                      filteredRequests.length - ((currentPage - 1) * ITEMS_PER_PAGE + idx);
                    return (
                      <tr
                        key={item.id}
                        className={`h-12 transition-colors ${
                          selectedIds.has(item.id) ? 'bg-indigo-50/30' : 'hover:bg-slate-50/50'
                        }`}
                      >
                        <td className="px-2 text-center text-slate-500">
                          {rowNo}
                        </td>
                        {!hideManageNumber ? (
                          <td className="px-2 text-center text-slate-900 truncate max-w-0">
                            {item.postNumber}
                          </td>
                        ) : null}
                        <td className="px-2 text-center whitespace-nowrap tabular-nums text-slate-800">
                          {getKSTDateString(item.createdAt)}
                        </td>
                        <td
                          className="px-2 text-left min-w-0 max-w-0"
                          title={
                            hideManageNumber
                              ? item.userName || ''
                              : [item.deptName, item.userName].filter(Boolean).join(' / ')
                          }
                        >
                          {hideManageNumber ? (
                            <span className="font-normal text-slate-800 block truncate">
                              {item.userName || '-'}
                            </span>
                          ) : (
                            <>
                              <span className="text-[10px] font-normal text-slate-500 block truncate">
                                {item.deptName || '-'}
                              </span>
                              <span className="font-normal text-slate-800 block truncate">
                                {item.userName || '-'}
                              </span>
                            </>
                          )}
                        </td>
                        <td className="px-2 text-left text-slate-800 truncate max-w-0" title={item.title || ''}>
                          {item.title || '-'}
                        </td>
                        <td className="px-2 text-center text-slate-900 whitespace-nowrap">
                          <span>{item.quantity}</span>
                          <span className="ml-0.5 text-[10px] font-medium text-slate-500">
                            {formatQuantityUnit(item)}
                          </span>
                        </td>
                        <td className="px-2 text-left text-slate-800 truncate max-w-0" title={(item.options as any)?.vendor || ''}>
                          {(item.options as any)?.vendor || '-'}
                        </td>
                        <td className="px-2 text-center">
                          <span
                            className={`font-medium whitespace-nowrap ${
                              item.status === PRODUCTION_STATUS.ACCEPTED
                                ? 'text-orange-600'
                                : productionStatusTextClass(
                                    item.status,
                                    item.options as Record<string, unknown> | null,
                                    item.category
                                  )
                            }`}
                          >
                            {productionStatusLabel(
                              item.status,
                              item.options as Record<string, unknown> | null,
                              'deptQueue',
                              item.category
                            )}
                          </span>
                        </td>
                        {!hideSourceReview ? (
                        <td className="px-2 text-center border-l border-r border-slate-300">
                          {isPending || item.status === PRODUCTION_STATUS.ACCEPTED ? (
                            <button
                              type="button"
                              onClick={() => setDetailItem(item)}
                              className="px-2.5 py-1 text-[12px] font-medium rounded-lg shadow-sm transition-colors bg-rose-600 text-white hover:bg-rose-700 whitespace-nowrap"
                            >
                              원문검토
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setDetailItem(item)}
                              className="px-2.5 py-1 text-[12px] font-medium rounded-lg transition-colors bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300"
                            >
                              원문확인
                            </button>
                          )}
                        </td>
                        ) : null}
                        {isPending ? (
                          <>
                            <td className="px-1 text-center align-middle border-l border-slate-300">
                              <button
                                type="button"
                                disabled={!canAct || ordering || actionBusyId === item.id}
                                title="세부명세 확인 후 단일발주 (발주는 확인 화면에서 진행)"
                                onClick={() => handleDirectSingleOrder(item)}
                                className={`inline-flex items-center gap-1 px-2 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                                  canAct
                                    ? 'bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50'
                                    : DISABLED_ACTION_BTN
                                }`}
                              >
                                <span>→</span>
                                <span>
                                  {ordering || actionBusyId === item.id
                                    ? '처리중'
                                    : '단일발주서 생성'}
                                </span>
                              </button>
                            </td>
                            <td className="px-1 text-center align-middle">
                              <button
                                type="button"
                                disabled={!canAct || ordering || actionBusyId === item.id}
                                title={'취합발주서 대기열 이동'}
                                onClick={() => handleApprove(item)}
                                className={`inline-flex items-center gap-1 px-2 py-1 text-[12px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                                  canAct
                                    ? 'bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50'
                                    : DISABLED_ACTION_BTN
                                }`}
                              >
                                <span>→</span>
                                <span>
                                  {actionBusyId === item.id ? '처리중' : '취합발주서 대기열 이동'}
                                </span>
                              </button>
                            </td>
                            <td className="px-0.5 text-center align-middle border-l border-slate-200">
                              <button
                                type="button"
                                data-action-kebab
                                disabled={!canManageAction || ordering || actionBusyId === item.id}
                                title={!canManageAction ? 'Access 권한 필요' : '더보기'}
                                onClick={(e) => openActionMenu(e, item.id)}
                                className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                                  canManageAction
                                    ? actionMenu?.id === item.id
                                      ? 'bg-slate-200 text-slate-800'
                                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                                    : 'text-slate-300 cursor-not-allowed'
                                }`}
                              >
                                <svg viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor" aria-hidden>
                                  <circle cx="10" cy="4.5" r="1.6" />
                                  <circle cx="10" cy="10" r="1.6" />
                                  <circle cx="10" cy="15.5" r="1.6" />
                                </svg>
                              </button>
                            </td>
                          </>
                        ) : item.status === PRODUCTION_STATUS.ACCEPTED &&
                          activeCategory !== 'ALL' ? (
                          <>
                            <td className="px-1 text-center align-middle border-l border-slate-300">
                              <input
                                type="checkbox"
                                className="w-3 h-3 accent-indigo-600 rounded cursor-pointer"
                                checked={selectedIds.has(item.id)}
                                onChange={() => toggleSelectOne(item.id, item.status)}
                                title="묶음발주서 생성 대상"
                              />
                            </td>
                            <td className="px-0.5 text-center align-middle border-l border-slate-200">
                              <button
                                type="button"
                                data-action-kebab
                                disabled={!canManageAction || ordering || actionBusyId === item.id}
                                title={!canManageAction ? 'Access 권한 필요' : '더보기'}
                                onClick={(e) => openActionMenu(e, item.id)}
                                className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                                  canManageAction
                                    ? actionMenu?.id === item.id
                                      ? 'bg-slate-200 text-slate-800'
                                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                                    : 'text-slate-300 cursor-not-allowed'
                                }`}
                              >
                                <svg viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor" aria-hidden>
                                  <circle cx="10" cy="4.5" r="1.6" />
                                  <circle cx="10" cy="10" r="1.6" />
                                  <circle cx="10" cy="15.5" r="1.6" />
                                </svg>
                              </button>
                            </td>
                          </>
                        ) : (
                          <td
                            colSpan={isReviewStage ? 3 : 2}
                            className="px-2 text-center align-middle border-l border-slate-300"
                          >
                            <span className="text-[10px] text-slate-500 font-medium whitespace-nowrap">
                              {productionActionHint(item.status, item.options as Record<string, unknown> | null)}
                            </span>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>

        {!loading && filteredRequests.length > 0 && (
          <WindowedPagination
            currentPage={currentPage}
            totalPages={totalPages}
            onPageChange={setCurrentPage}
          />
        )}
        </div>
        </div>
      </div>

      {actionMenu &&
        createPortal(
          <div
            ref={actionMenuRef}
            style={{ top: actionMenu.top, left: actionMenu.left }}
            className="fixed z-[500] w-[220px] rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-left"
          >
            {requests.find((r) => r.id === actionMenu.id)?.status ===
            PRODUCTION_STATUS.ACCEPTED ? (
              <button
                type="button"
                disabled={!canManageAction || ordering || actionBusyId === actionMenu.id}
                className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 whitespace-nowrap"
                onClick={() => {
                  const row = requests.find((r) => r.id === actionMenu.id);
                  setActionMenu(null);
                  if (!row) return;
                  openRevertOffer(row);
                }}
              >
                {productionLine === 'dept-master' || productionLine === 'sign'
                  ? '↺ 묶음발주 취소'
                  : '↺ 신청검토 복구 · 묶음발주 취소'}
              </button>
            ) : (
              <button
                type="button"
                disabled={!canManageAction || ordering || actionBusyId === actionMenu.id}
                className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                onClick={() => {
                  const row = requests.find((r) => r.id === actionMenu.id);
                  setActionMenu(null);
                  if (!row) return;
                  if (useSimpleCancel) {
                    openCancelOffer(row);
                    return;
                  }
                  setRejectTarget(row);
                  setRejectReason('');
                }}
              >
                {useSimpleCancel ? '신청취소' : '신청반려'}
              </button>
            )}
          </div>,
          document.body
        )}

      {rejectTarget && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex justify-between items-center bg-rose-50">
              <h3 className="text-sm font-black text-rose-800 tracking-tight">신청반려 사유 입력</h3>
              <button
                type="button"
                onClick={() => {
                  setRejectTarget(null);
                  setRejectReason('');
                }}
                className="text-slate-400 hover:text-slate-600 font-black text-sm"
              >
                ✕
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-[11px] font-bold text-slate-500">
                [{rejectTarget.postNumber}] {rejectTarget.userName} 님 신청을 반려합니다. 사유는 신청
                이력에 표시됩니다.
              </p>
              <textarea
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                rows={4}
                placeholder="예: 원문 오기재, 수량·업체 재확인 필요 등"
                className="w-full p-3 text-xs font-bold text-slate-800 border border-rose-200 rounded-xl outline-none focus:border-rose-400 bg-white resize-none"
              />
            </div>
            <div className="p-3 bg-slate-50 border-t border-slate-100 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setRejectTarget(null);
                  setRejectReason('');
                }}
                className="flex-1 py-2.5 bg-slate-200 text-slate-700 text-xs font-black rounded-lg hover:bg-slate-300"
              >
                취소
              </button>
              <button
                type="button"
                disabled={!canManageAction || savingReject}
                onClick={handleRejectSubmit}
                className={`flex-1 py-2.5 text-xs font-black rounded-lg ${
                  canManageAction
                    ? 'bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50'
                    : DISABLED_ACTION_BTN
                }`}
              >
                {savingReject ? '전송중' : '신청반려 전송'}
              </button>
            </div>
          </div>
        </div>
      )}

      {batchShippingOpen && (
        <ProductionBatchShippingModal
          open
          showApplyScope={
            productionLine !== 'dept-master' && pendingOrderRequests.length > 1
          }
          categoryScope={batchShippingCategoryScope}
          addressLoadMode="companySelect"
          defaultReceiverName={String(currentUser?.name || '').trim()}
          defaultReceiverPhone={String(currentUser?.extension || '').trim()}
          defaultDetailExtra={[
            '한국생산성본부인증원',
            String(currentUser?.unit?.unit_name || '').trim(),
          ]
            .filter(Boolean)
            .join(' ')}
          totalCount={pendingOrderRequests.length}
          unenteredCount={batchShippingUnenteredCount}
          enteredCount={batchShippingEnteredCount}
          totalJebonCount={pendingOrderRequests.length}
          deferredCount={batchShippingUnenteredCount}
          saving={ordering}
          reviewSnapshot={
            pendingOrderRequests.length === 1 ? pendingOrderRequests[0] : null
          }
          batchReviewItems={
            pendingOrderRequests.length > 1 ? pendingOrderRequests : null
          }
          title={
            pendingOrderRequests.length === 1
              ? '단일발주서 배송지 입력 후 발주'
              : '묶음 배송지 입력 후 발주'
          }
          description={
            productionLine === 'dept-master'
              ? '실배송지를 입력한 뒤 발주합니다. 수령인·내선은 발주 담당자 정보로 자동 입력됩니다.'
              : pendingOrderRequests.length === 1
                ? '세부명세를 확인한 뒤 실배송지를 입력·수정하고 발주합니다.'
                : '묶음 발주할 건의 실배송지를 확인 및 일괄 적용합니다.'
          }
          submitLabel="배송지 적용 후 발주"
          onClose={() => {
            void closeBatchShippingModal();
          }}
          onSubmit={handleBatchShippingBeforeOrder}
        />
      )}

      {singleOrderReview &&
        (() => {
          const { row, shipping } = singleOrderReview;
          const opts = (row.options || {}) as Record<string, any>;
          const plate = opts.plateMasterInfo as
            | { label?: string; size?: string }
            | undefined;
          const projectLabel = String(opts.certType || '').includes('ISO')
            ? opts.isoCompanyName
            : opts.projectName;
          const deliveryMode = resolveDeliveryMode({
            category: row.category,
            options: opts,
          });
          const receiverName = String(
            shipping?.receiverName ?? opts.receiverName ?? ''
          ).trim();
          const receiverPhone = String(
            shipping?.receiverPhone ?? opts.receiverPhone ?? ''
          ).trim();
          const addrPreview =
            (shipping
              ? buildProductionShippingAddress(shipping)
              : buildProductionShippingAddress({
                  shippingZipCode: String(opts.shippingZipCode || ''),
                  shippingAddressRoad: String(opts.shippingAddressRoad || ''),
                  shippingAddressDetail: String(opts.shippingAddressDetail || ''),
                  shippingAddress: String(opts.shippingAddress || ''),
                })) || '-';
          const companyLabel = String(
            shipping?.companyAddressLabel ?? opts.companyAddressLabel ?? ''
          ).trim();
          const dash = (v: unknown) => {
            const s = String(v ?? '').trim();
            return s || '-';
          };
          const plateText = plate
            ? `${plate.label || '-'} (${plate.size || '-'})`
            : '-';
          return (
            <div className="fixed inset-0 z-[125] flex items-center justify-center p-3 bg-slate-900/50 backdrop-blur-sm">
              <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
                <div className="shrink-0 px-5 pt-3 pb-2 space-y-2.5">
                  <div>
                    <h3 className="text-lg font-black text-slate-900">
                      단일발주서 배송지 확인 후 발주
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5 font-semibold leading-snug">
                      [{row.postNumber}] 세부명세·배송지를 확인한 뒤 「이대로 발주 진행」을
                      눌러야 발주·다음 탭 이동이 됩니다. 취소 시 접수 전으로 되돌립니다.
                    </p>
                  </div>

                  {row.category === 'SIGN' ? (
                    <div className="space-y-1.5">
                      <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                        <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                        📛 현판 / 명판 / 상패 제작 및 인증 세부 명세
                      </h4>
                      <div className="overflow-x-auto rounded-lg border border-slate-200">
                        <table className="w-full min-w-[52rem] table-fixed border-collapse text-left">
                          <thead className="bg-slate-100 text-slate-700">
                            <tr className="text-[11px] font-black whitespace-nowrap h-9">
                              <th className="px-2 py-1.5 w-[5rem]">신청자</th>
                              <th className="px-2 py-1.5 w-[7.5rem]">1. 인증종류</th>
                              <th className="px-2 py-1.5 w-[5.5rem]">2. 등급</th>
                              <th className="px-2 py-1.5 w-[8rem]">3. 품목</th>
                              <th className="px-2 py-1.5 w-[12.5rem]">4. 프로젝트명</th>
                              <th className="px-2 py-1.5 w-[7rem]">5. 인증번호</th>
                              <th className="px-2 py-1.5 w-[10rem]">6. 유효기간</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white text-xs font-semibold text-slate-800">
                            <tr className="h-9">
                              <td className="px-2 py-1 whitespace-nowrap truncate" title={dash(row.userName)}>
                                {dash(row.userName)}
                              </td>
                              <td className="px-2 py-1 whitespace-nowrap truncate" title={dash(opts.certType)}>
                                {dash(opts.certType)}
                              </td>
                              <td className="px-2 py-1 whitespace-nowrap truncate" title={dash(opts.certLevel)}>
                                {dash(opts.certLevel)}
                              </td>
                              <td className="px-2 py-1 whitespace-nowrap truncate" title={plateText}>
                                {plateText}
                              </td>
                              <td className="px-2 py-1 whitespace-nowrap truncate" title={dash(projectLabel)}>
                                {dash(projectLabel)}
                              </td>
                              <td className="px-2 py-1 whitespace-nowrap truncate" title={dash(opts.certNumber)}>
                                {dash(opts.certNumber)}
                              </td>
                              <td
                                className="px-2 py-1 whitespace-nowrap truncate"
                                title={dash(displaySignValidPeriod(opts.formattedValidPeriod))}
                              >
                                {dash(displaySignValidPeriod(opts.formattedValidPeriod))}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : row.category === 'JEBON' ? (
                    <div className="space-y-1.5">
                      <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                        <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                        📚 제본 인쇄 도서 제작 명세
                      </h4>
                      <div className="overflow-x-auto rounded-lg border border-slate-200">
                        <table className="w-full min-w-[54rem] table-fixed border-collapse text-left">
                          <thead className="bg-slate-100 text-slate-700">
                            <tr className="text-[11px] font-black whitespace-nowrap h-9">
                              <th className="px-1.5 py-1.5 w-[4rem]">신청자</th>
                              <th className="px-1.5 py-1.5 w-[9.5rem]">1. 제본종류</th>
                              <th className="px-1.5 py-1.5 w-[4.5rem]">2. 인증단계</th>
                              <th className="px-1.5 py-1.5 w-[11rem]">3. 원고명/프로젝트명</th>
                              <th className="px-1.5 py-1.5 w-[5.5rem]">4. 표지일자</th>
                              <th className="px-1.5 py-1.5 w-[6.5rem]">5. 판형사이즈</th>
                              <th className="px-1.5 py-1.5 w-[3rem]">6. 표지</th>
                              <th className="px-1.5 py-1.5 w-[3rem]">7. 본문</th>
                              <th className="px-1.5 py-1.5 w-[3.5rem]">8. 제본방식</th>
                              <th className="px-1.5 py-1.5 w-[3.5rem]">9. 인쇄방식</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white text-xs font-semibold text-slate-800">
                            {(() => {
                              const typeCode = String(opts.jebonSizeType || '').trim();
                              const sizeSpec = String(opts.jebonSize || '').trim();
                              let sizeKind = typeCode;
                              let sizeOnly = sizeSpec;
                              if (!typeCode && sizeSpec) {
                                if (/×|mm|절|\d/.test(sizeSpec) && sizeSpec.length > 3) {
                                  sizeKind = '';
                                  sizeOnly = sizeSpec;
                                } else {
                                  sizeKind = sizeSpec;
                                  sizeOnly = '';
                                }
                              } else if (typeCode && sizeSpec && sizeSpec !== typeCode) {
                                sizeOnly = sizeSpec;
                              } else if (typeCode && (!sizeSpec || sizeSpec === typeCode)) {
                                sizeOnly = '';
                              }
                              const sizeBrief =
                                [sizeKind, sizeOnly].filter(Boolean).join(' · ') || '-';
                              const coverBrief =
                                String(opts.coverColor || '').trim() || '-';
                              const innerBrief =
                                String(opts.innerColor || '').trim() || '-';
                              const project = dash(opts.jebonBuildingName || opts.coverName);
                              return (
                                <tr className="h-9">
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={dash(row.userName)}
                                  >
                                    {dash(row.userName)}
                                  </td>
                                  <td
                                    className="px-1.5 py-1 leading-tight break-keep"
                                    title={dash(opts.certType)}
                                  >
                                    {dash(opts.certType)}
                                  </td>
                                  <td
                                    className="px-1.5 py-1 whitespace-nowrap truncate"
                                    title={formatJebonCertPhaseForDisplay(
                                      opts.certType,
                                      opts.certPhase
                                    )}
                                  >
                                    {formatJebonCertPhaseForDisplay(
                                      opts.certType,
                                      opts.certPhase
                                    )}
                                  </td>
                                  <td
                                    className="px-1.5 py-1 leading-tight break-keep"
                                    title={project}
                                  >
                                    {project}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={dash(opts.formattedCompDate)}
                                  >
                                    {dash(opts.formattedCompDate)}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={sizeBrief}
                                  >
                                    {sizeBrief}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={coverBrief}
                                  >
                                    {coverBrief}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={innerBrief}
                                  >
                                    {innerBrief}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={dash(opts.jebonBindMethod)}
                                  >
                                    {dash(opts.jebonBindMethod)}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={dash(opts.jebonPrintSide)}
                                  >
                                    {dash(opts.jebonPrintSide)}
                                  </td>
                                </tr>
                              );
                            })()}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : row.category === 'PRINT' ? (
                    <div className="space-y-1.5">
                      <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                        <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                        📜 기성서식 및 제작성 소모품 청구 명세
                      </h4>
                      <div className="overflow-x-auto rounded-lg border border-slate-200">
                        <table className="w-full min-w-[48rem] table-fixed border-collapse text-left">
                          <thead className="bg-slate-100 text-slate-700">
                            <tr className="text-[11px] font-black whitespace-nowrap h-9">
                              <th className="px-2 py-1.5 w-[5rem]">신청자</th>
                              <th className="px-2 py-1.5 w-[11rem]">1. 선택물품 정보/규격</th>
                              <th className="px-2 py-1.5 w-[9rem]">2. 인쇄 제작 문구1</th>
                              <th className="px-2 py-1.5 w-[9rem]">3. 인쇄 제작 문구2</th>
                              <th className="px-2 py-1.5 w-[5.5rem]">4. 신청수량</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white text-xs font-semibold text-slate-800">
                            {(() => {
                              const itemSpec = dash(
                                formatPrintItemInfoSpec(
                                  opts as Record<string, unknown>
                                )
                              );
                              const unitRaw = String(
                                (opts.printItemMasterInfo as { unitLabel?: string } | undefined)
                                  ?.unitLabel || ''
                              ).trim();
                              const unit =
                                unitRaw.replace(/\([^)]*\)/g, '').trim() ||
                                unitRaw ||
                                'EA';
                              const qtyLabel =
                                row.quantity != null
                                  ? `${row.quantity}${unit}`
                                  : '-';
                              return (
                                <tr className="h-9">
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={dash(row.userName)}
                                  >
                                    {dash(row.userName)}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={itemSpec}
                                  >
                                    {itemSpec}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={dash(opts.printItemDetails)}
                                  >
                                    {dash(opts.printItemDetails)}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={dash(opts.printDeliveryDetails)}
                                  >
                                    {dash(opts.printDeliveryDetails)}
                                  </td>
                                  <td
                                    className="px-2 py-1 whitespace-nowrap truncate"
                                    title={qtyLabel}
                                  >
                                    {qtyLabel}
                                  </td>
                                </tr>
                              );
                            })()}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                        <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                        신청 요약
                      </h4>
                      <div className="overflow-x-auto rounded-lg border border-slate-200">
                        <table className="w-full table-fixed border-collapse text-left">
                          <thead className="bg-slate-100 text-slate-700">
                            <tr className="text-[11px] font-black whitespace-nowrap h-9">
                              <th className="px-2 py-1.5">관리용 제목</th>
                              <th className="px-2 py-1.5 w-[8rem]">분류</th>
                              <th className="px-2 py-1.5 w-[5rem]">수량</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white text-xs font-semibold text-slate-800">
                            <tr className="h-9">
                              <td className="px-2 py-1 truncate" title={dash(row.title)}>
                                {dash(row.title)}
                              </td>
                              <td className="px-2 py-1 truncate">
                                {dash(getCategoryLabel(row.category))}
                              </td>
                              <td className="px-2 py-1">{dash(row.quantity)}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 text-sm px-0.5">
                    {deliveryMode === 'HQ_RECEIVE' ? (
                      <span className="inline-flex items-center gap-1 font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                        인증원 수령 선택건
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-bold text-sky-800 bg-sky-50 px-2 py-0.5 rounded-md border border-sky-200">
                        실배송지 입력건
                      </span>
                    )}
                    <span className="text-xs font-medium text-slate-500">
                      아래 실배송지를 확인한 뒤 발주하세요.
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                      <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                      🚚 최종 제작 사양 배송 주소지
                    </h4>
                    <div className="overflow-x-auto rounded-lg border border-slate-200">
                      <table className="w-full min-w-[40rem] table-fixed border-collapse text-left">
                        <thead className="bg-slate-100 text-slate-700">
                          <tr className="text-[11px] font-black whitespace-nowrap h-9">
                            <th className="px-2 py-1.5 w-[6rem]">수령인</th>
                            <th className="px-2 py-1.5 w-[7rem]">연락처</th>
                            {companyLabel ? (
                              <th className="px-2 py-1.5 w-[7rem]">전사 공통주소</th>
                            ) : null}
                            <th className="px-2 py-1.5">배송지</th>
                          </tr>
                        </thead>
                        <tbody className="bg-white text-xs font-semibold text-slate-800">
                          <tr className="h-9">
                            <td className="px-2 py-1 whitespace-nowrap truncate" title={dash(receiverName)}>
                              {dash(receiverName)}
                            </td>
                            <td className="px-2 py-1 whitespace-nowrap truncate" title={dash(receiverPhone)}>
                              {dash(receiverPhone)}
                            </td>
                            {companyLabel ? (
                              <td className="px-2 py-1 whitespace-nowrap truncate" title={companyLabel}>
                                {companyLabel}
                              </td>
                            ) : null}
                            <td className="px-2 py-1 whitespace-nowrap truncate" title={addrPreview}>
                              {addrPreview}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                <div className="shrink-0 px-5 py-2.5 border-t border-slate-100 flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={ordering}
                    onClick={() => void closeSingleOrderReview()}
                    className="px-3.5 py-2 rounded-lg text-xs font-black text-slate-500 bg-slate-100 hover:bg-slate-200 disabled:opacity-50"
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={ordering}
                    onClick={() => void confirmSingleOrderReview()}
                    className="px-3.5 py-2 rounded-lg text-xs font-black text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {ordering ? '발주 처리 중…' : '이대로 발주 진행'}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {detailItem && (
        <ProductionRequestDetailModal
          item={detailItem}
          onClose={() => setDetailItem(null)}
          allowEdit={canAct}
          editableStatuses={['PENDING', 'ACCEPTED']}
          editApiPath="/api/production/custom/dept-master/order"
          onSaved={(updated) => {
            setRequests((prev) =>
              prev.map((r) => (r.id === updated.id ? { ...r, ...updated } : r))
            );
            setDetailItem((prev) =>
              prev && prev.id === updated.id ? { ...prev, ...updated } : prev
            );
          }}
        />
      )}

      {manageActionOffer && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="order-manage-action-offer-title"
            className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
          >
            <div className="px-6 pt-6 pb-4 space-y-2">
              <h3
                id="order-manage-action-offer-title"
                className="text-base font-black text-slate-900 leading-snug"
              >
                {manageActionOffer.kind === 'cancel'
                  ? '신청을 취소하시겠습니까?'
                  : '묶음발주 대기를 취소하시겠습니까?'}
              </h3>
              <p className="text-sm font-semibold text-slate-600 leading-relaxed">
                {manageActionOffer.kind === 'cancel'
                  ? '취소 후 신청대기판 목록에서 제거됩니다.'
                  : '신청검토로 되돌립니다.'}
              </p>
            </div>
            <div className="px-6 pb-6 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={manageActionBusy}
                onClick={dismissManageActionOffer}
                className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors disabled:opacity-50"
              >
                아니요
              </button>
              <button
                type="button"
                disabled={manageActionBusy}
                onClick={() => void confirmManageActionOffer()}
                className="min-w-[4.5rem] px-4 py-2.5 rounded-xl text-xs font-black bg-emerald-600 text-white hover:bg-emerald-700 transition-colors disabled:opacity-50"
              >
                {manageActionBusy ? '처리 중…' : '네'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
