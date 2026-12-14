'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useSearchParams } from 'next/navigation';
import * as XLSX from 'xlsx';
import { getKSTDateString, getKSTNowYearMonth, getKSTYearMonthParts } from '@/utils/dateUtils';
import LoadingState from '@/components/common/LoadingState';
import WindowedPagination from '@/components/common/WindowedPagination';
import { isSystemLv1User, resolveInterfaceEditState } from '@/lib/permission-utils';
import { isSeedVendor } from '@/lib/production-seed-vendors';
import ProductionRequestDetailModal from '@/components/production/ProductionRequestDetailModal';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';
import {
  getProductionCategoryBoardBarClass,
  getProductionCategoryFolderTabClasses,
} from '@/lib/production-category-theme';
import { PRODUCTION_STATUS, productionStatusLabel, productionStatusTextClass } from '@/lib/production-status';
import {
  buildOfficeSuppliesOrderExcelRows,
  writeJebonOrderExcelBuffer,
  writePrintOrderExcelBuffer,
  writeSignOrderExcelBuffer,
} from '@/lib/production-sign-excel';
import {
  appendShippingAddressIfNeeded,
  applyProdMailTemplate,
  DEFAULT_PROD_MAIL_BODY,
  DEFAULT_PROD_MAIL_SHORTCUT_URL,
  DEFAULT_PROD_MAIL_SUBJECT,
  PROD_MAIL_PLACEHOLDERS,
  prodMailCategoryLabel,
  resolveProdMailBodyTemplate,
  resolveProdMailShortcutUrl,
  resolveProdMailSubjectTemplate,
} from '@/lib/production-mail-template';
import {
  buildGroupwareMailOpenUrl,
  sanitizeGroupwareMailShortcutUrl,
} from '@/lib/groupware-mail-shortcut';
import {
  buildProductionShippingAddress,
  isCustomerDirectShip,
  isVendorDispatched,
} from '@/lib/production-shipping';
import {
  getOfficeQuoteLinesFromOptions,
  normalizeOfficeQuoteLines,
  type OfficeQuoteLine,
} from '@/lib/production-office-statement-match';
import { downloadOfficeOrderFileBundle } from '@/lib/production-office-order-bundle';
import {
  DEFAULT_PROD_GROUPWARE_APPROVAL_URL,
  resolveProdGroupwareApprovalUrl,
} from '@/lib/production-groupware-approval';
import {
  productionLineLockedCategory,
  productionLinePath,
  resolveProductionLine,
} from '@/lib/production-line';

const BATCH_PAGE_SIZE = 10;
const DISABLED_ACTION_BTN =
  'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-70 shadow-none';

const HISTORY_CATEGORIES = [
  { id: 'SIGN', label: '현판/명판/상패', icon: '📛' },
  { id: 'JEBON', label: '제본', icon: '📚' },
  { id: 'PRINT', label: '기타 제작물', icon: '📜' },
  { id: 'OFFICE_SUPPLIES', label: '사무용품', icon: '📎' },
];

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
  deptName: string;
  deptHead?: string;
  createdAt: string;
  finalPrice?: number;
  options?: Record<string, unknown>;
};

type OrderBatch = {
  id: string;
  status: string;
  totalCount: number;
  totalQuantity: number;
  vendors: string[];
  orderedAt: string | null;
  dispatchedAt?: string | null;
  items: BatchItem[];
};

type ProductionVendor = {
  id: string;
  label: string;
  managerName?: string;
  email?: string;
  items?: string;
  contact?: string;
};

type MailSettingsState = {
  mailShortcutUrl: string;
  subjectTemplate: string;
  bodyTemplate: string;
};

const EMPTY_VENDOR_FORM: {
  id?: string;
  label: string;
  managerName: string;
  email: string;
  items: string;
} = { label: '', managerName: '', email: '', items: '' };

function formatQuantityUnit(item: BatchItem) {
  if (item.category === 'JEBON') return '부';
  if (item.category === 'OFFICE_SUPPLIES') return '개';
  if (item.category === 'PRINT') {
    const label = (item.options as any)?.printItemMasterInfo?.unitLabel;
    if (label) {
      const short = String(label)
        .replace(/\([^)]*\)/g, '')
        .trim();
      return short || String(label);
    }
  }
  return 'EA';
}

function getOfficeReceivedLineNos(options: Record<string, unknown> | null | undefined): number[] {
  const raw = options?.suppliesReceivedLineNos;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function isOfficeQuoteLineReceived(
  item: BatchItem,
  lineNo: number
): boolean {
  if (item.status === PRODUCTION_STATUS.VERIFIED) return true;
  return getOfficeReceivedLineNos(item.options || {}).includes(lineNo);
}

function getOfficeQuoteReceiveStats(item: BatchItem): {
  lines: OfficeQuoteLine[];
  receivedCount: number;
  allReceived: boolean;
} {
  const lines = getOfficeQuoteLinesFromOptions(
    (item.options || {}) as Record<string, unknown>
  );
  if (lines.length === 0) {
    return { lines: [], receivedCount: 0, allReceived: item.status === PRODUCTION_STATUS.VERIFIED };
  }
  const receivedCount = lines.filter((l) => isOfficeQuoteLineReceived(item, l.lineNo)).length;
  return {
    lines,
    receivedCount,
    allReceived: receivedCount >= lines.length,
  };
}

function formatBatchNo(id: string) {
  return id.replace(/^BATCH-/, '');
}

function sortBatchItemsByAppliedAsc<T extends { createdAt?: string | Date }>(items: T[]): T[] {
  return [...items].sort(
    (a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
  );
}

function getBatchLabelKind(
  batch: OrderBatch,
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

/** 발주 엑셀 파일명(확장자 제외) — 분류별 접두어 */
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

/** 발주번호 칼럼 UI — 「발주서」문구 없이 표시 */
function formatBatchListLabel(
  batchId: string,
  opts?: { sign?: boolean; jebon?: boolean; print?: boolean; office?: boolean }
) {
  const no = formatBatchNo(batchId);
  if (opts?.sign) return `현판_${no}`;
  if (opts?.jebon) return `제본_${no}`;
  if (opts?.print) return `기타제작_${no}`;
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

/** 메일 본문용 — 묶음 내 첫 유효 실배송지(수령인·연락처·주소) */
function formatBatchShippingForMail(batch: OrderBatch): string {
  for (const item of batch.items || []) {
    const opts = (item.options || {}) as Record<string, unknown>;
    const addr = buildProductionShippingAddress({
      shippingZipCode: String(opts.shippingZipCode || ''),
      shippingAddressRoad: String(opts.shippingAddressRoad || ''),
      shippingAddressDetail: String(opts.shippingAddressDetail || ''),
      shippingAddress: String(opts.shippingAddress || ''),
    });
    const name = String(opts.receiverName || '').trim();
    const phone = String(opts.receiverPhone || '').trim();
    if (!addr && !name && !phone) continue;
    return [name && `수령인 ${name}`, phone && `연락처 ${phone}`, addr]
      .filter(Boolean)
      .join(' · ');
  }
  return '';
}

export default function DeptInspectionPanel() {
  const pathname = usePathname();
  const productionLine = resolveProductionLine(pathname);
  const lockedCategory = productionLineLockedCategory(pathname);
  const MENU_PATH = productionLinePath(productionLine, 'inspection');
  const SETTLEMENT_PATH = productionLinePath(productionLine, 'settlement');
  const visibleCategories = useMemo(
    () =>
      lockedCategory
        ? HISTORY_CATEGORIES.filter((c) => c.id === lockedCategory)
        : HISTORY_CATEGORIES,
    [lockedCategory]
  );

  const [batches, setBatches] = useState<OrderBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [interfaceConfig, setInterfaceConfig] = useState<any>(null);
  const [batchPage, setBatchPage] = useState(1);
  const [expandedBatchIds, setExpandedBatchIds] = useState<Set<string>>(new Set());
  const [detailItem, setDetailItem] = useState<BatchItem | null>(null);
  const [emailBatch, setEmailBatch] = useState<OrderBatch | null>(null);
  const [vendors, setVendors] = useState<ProductionVendor[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [mailSettings, setMailSettings] = useState<MailSettingsState>({
    mailShortcutUrl: DEFAULT_PROD_MAIL_SHORTCUT_URL,
    subjectTemplate: DEFAULT_PROD_MAIL_SUBJECT,
    bodyTemplate: DEFAULT_PROD_MAIL_BODY,
  });
  const [mailShortcutEditor, setMailShortcutEditor] = useState<string | null>(null);
  const [groupwareApprovalUrl, setGroupwareApprovalUrl] = useState(
    DEFAULT_PROD_GROUPWARE_APPROVAL_URL
  );
  const [groupwareApprovalEditor, setGroupwareApprovalEditor] = useState<string | null>(null);
  const [mailTemplateEditor, setMailTemplateEditor] = useState<{
    subjectTemplate: string;
    bodyTemplate: string;
  } | null>(null);
  const [isVendorModalOpen, setIsVendorModalOpen] = useState(false);
  const [vendorForm, setVendorForm] = useState(EMPTY_VENDOR_FORM);

  const [dispatchModalBatch, setDispatchModalBatch] = useState<OrderBatch | null>(null);
  const [dispatchDateInput, setDispatchDateInput] = useState<string>('');
  const [dispatchSubmitting, setDispatchSubmitting] = useState(false);

  /** 사무문구 견적 강제수정모드 */
  const [officeEditRequestId, setOfficeEditRequestId] = useState<string | null>(null);
  const [officeEditDrafts, setOfficeEditDrafts] = useState<OfficeQuoteLine[]>([]);
  const [officeEditSaving, setOfficeEditSaving] = useState(false);

  const [selectedYear, setSelectedYear] = useState(() => String(getKSTNowYearMonth().year));
  const [selectedMonth, setSelectedMonth] = useState('ALL');
  const [searchUserQuery, setSearchUserQuery] = useState('');
  const [searchTitleQuery, setSearchTitleQuery] = useState('');
  const searchParams = useSearchParams();
  const [activeCategory, setActiveCategory] = useState(() => {
    if (lockedCategory) return lockedCategory;
    const cat = String(searchParams?.get('category') || '').trim().toUpperCase();
    if (HISTORY_CATEGORIES.some((c) => c.id === cat)) return cat;
    return 'SIGN';
  });
  const [actionMenu, setActionMenu] = useState<{ id: string; top: number; left: number } | null>(
    null
  );
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  /** 사용안내 팝오버 (dept-master/order · businesscard/my-page 동일 스타일) */
  const [guideOpen, setGuideOpen] = useState(false);
  const guideRef = useRef<HTMLDivElement | null>(null);
  const [fileBundleBusyId, setFileBundleBusyId] = useState<string | null>(null);
  /** 그룹웨어 메일 바로가기: 본문 복사 + 발주파일 다운로드 */
  const [mailOpenBusy, setMailOpenBusy] = useState(false);

  /** 원문검수 공정 액션: Interface Edit 있을 때만 (없으면 버튼 회색) */
  const canAct = useMemo(() => {
    if (!currentUser || !interfaceConfig) return false;
    return resolveInterfaceEditState(currentUser, interfaceConfig).isEditor;
  }, [currentUser, interfaceConfig]);
  const { editorNames } = useDeptAssignees(MENU_PATH);
  const canDeleteLv1 = useMemo(() => isSystemLv1User(currentUser), [currentUser]);

  const fetchMailSettings = useCallback(async () => {
    try {
      const res = await fetch(`/api/production/custom/dept-master/mail-settings?t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      setMailSettings({
        mailShortcutUrl: resolveProdMailShortcutUrl(data.mailShortcutUrl),
        subjectTemplate: resolveProdMailSubjectTemplate(data.subjectTemplate),
        bodyTemplate: resolveProdMailBodyTemplate(data.bodyTemplate),
      });
      setGroupwareApprovalUrl(resolveProdGroupwareApprovalUrl(data.groupwareApprovalUrl));
    } catch {
      /* ignore */
    }
  }, []);

  const fetchVendors = useCallback(async () => {
    try {
      const cat = lockedCategory ? `category=${encodeURIComponent(lockedCategory)}&` : '';
      const res = await fetch(`/api/production/custom/admin/vendors?${cat}t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      const rows = Array.isArray(data)
        ? data.map((v: any) => ({
            id: String(v.id),
            label: String(v.label || ''),
            managerName: String(v.managerName || ''),
            email: String(v.email || ''),
            items: String(v.items || ''),
            contact: String(v.contact || ''),
          }))
        : [];
      setVendors(rows);
    } catch {
      /* ignore */
    }
  }, [lockedCategory]);

  const fetchData = useCallback(async (): Promise<OrderBatch[]> => {
    setLoading(true);
    try {
      const ts = Date.now();
      const [userRes, batchRes, ifRes] = await Promise.all([
        fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/production/custom/dept-master/inspection?t=${ts}`, { cache: 'no-store' }),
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

      if (batchRes.ok) {
        const data = await batchRes.json();
        const rows = Array.isArray(data.batches) ? (data.batches as OrderBatch[]) : [];
        const next = lockedCategory
          ? rows.filter((b) => (b.items || []).some((i) => i.category === lockedCategory))
          : rows;
        setBatches(next);
        return next;
      }
      const err = await batchRes.json().catch(() => ({}));
      alert(err.error || err.message || '발주 묶음을 불러오지 못했습니다.');
      setBatches([]);
      return [];
    } catch {
      alert('서버와 통신할 수 없습니다.');
      setBatches([]);
      return [];
    } finally {
      setLoading(false);
    }
  }, [MENU_PATH, lockedCategory]);

  useEffect(() => {
    fetchData();
    fetchVendors();
    fetchMailSettings();
  }, [fetchData, fetchVendors, fetchMailSettings]);

  /** 발주 화면에서 ?category= 로 넘어오면 해당 분류 칩을 연다 */
  useEffect(() => {
    if (lockedCategory) {
      setActiveCategory(lockedCategory);
      return;
    }
    const cat = String(searchParams?.get('category') || '').trim().toUpperCase();
    if (HISTORY_CATEGORIES.some((c) => c.id === cat) && cat !== activeCategory) {
      setActiveCategory(cat);
    }
  }, [searchParams, lockedCategory]); // eslint-disable-line react-hooks/exhaustive-deps

  const availableYears = useMemo(() => {
    const years = batches
      .map((b) => getKSTYearMonthParts(b.orderedAt)?.year)
      .filter((y): y is string => Boolean(y));
    const unique = Array.from(new Set(years)).sort((a, b) => b.localeCompare(a));
    const kstYear = String(getKSTNowYearMonth().year);
    if (!unique.includes(kstYear)) unique.unshift(kstYear);
    return unique;
  }, [batches]);

  const availableMonths = useMemo(() => {
    const base =
      selectedYear === 'ALL'
        ? batches
        : batches.filter((b) => getKSTYearMonthParts(b.orderedAt)?.year === selectedYear);
    const months = base
      .map((b) => getKSTYearMonthParts(b.orderedAt)?.month)
      .filter((m): m is string => Boolean(m));
    return Array.from(new Set(months)).sort((a, b) => a.localeCompare(b));
  }, [batches, selectedYear]);

  const filteredBatches = useMemo(() => {
    const qUser = searchUserQuery.trim().toLowerCase();
    const qTitle = searchTitleQuery.trim().toLowerCase();
    return batches
      .map((b) => {
        const items =
          activeCategory === 'ALL'
            ? b.items || []
            : (b.items || []).filter((i) => i.category === activeCategory);
        return { ...b, items, totalCount: items.length };
      })
      .filter((b) => {
        if (b.items.length === 0) return false;
        const ym = getKSTYearMonthParts(b.orderedAt);
        const matchYear = selectedYear === 'ALL' || ym?.year === selectedYear;
        const matchMonth = selectedMonth === 'ALL' || ym?.month === selectedMonth;
        const matchUser =
          !qUser || (b.items || []).some((i) => (i.userName || '').toLowerCase().includes(qUser));
        const matchTitle =
          !qTitle || (b.items || []).some((i) => (i.title || '').toLowerCase().includes(qTitle));
        return matchYear && matchMonth && matchUser && matchTitle;
      });
  }, [batches, selectedYear, selectedMonth, searchUserQuery, searchTitleQuery, activeCategory]);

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
      for (const b of batches) {
        const items = (b.items || []).filter((i) => i.category === catId);
        if (items.length === 0) continue;
        const ym = getKSTYearMonthParts(b.orderedAt);
        if (selectedYear !== 'ALL' && ym?.year !== selectedYear) continue;
        if (selectedMonth !== 'ALL' && ym?.month !== selectedMonth) continue;
        if (qUser && !items.some((i) => (i.userName || '').toLowerCase().includes(qUser))) {
          continue;
        }
        if (qTitle && !items.some((i) => (i.title || '').toLowerCase().includes(qTitle))) {
          continue;
        }
        counts[catId] += 1;
      }
    }
    return counts;
  }, [batches, selectedYear, selectedMonth, searchUserQuery, searchTitleQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredBatches.length / BATCH_PAGE_SIZE));
  const paginatedBatches = filteredBatches.slice(
    (batchPage - 1) * BATCH_PAGE_SIZE,
    batchPage * BATCH_PAGE_SIZE
  );

  useEffect(() => {
    setBatchPage(1);
    setActionMenu(null);
  }, [selectedYear, selectedMonth, searchUserQuery, searchTitleQuery, activeCategory]);

  useEffect(() => {
    if (!actionMenu) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (actionMenuRef.current?.contains(t)) return;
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
  }, [batchPage]);

  /** 대상자·제목 검색 시 매칭 묶음 하위 상세(아코디언) 자동 펼침 */
  useEffect(() => {
    const qUser = searchUserQuery.trim();
    const qTitle = searchTitleQuery.trim();
    if (!qUser && !qTitle) {
      setExpandedBatchIds(new Set());
      return;
    }
    const start = (batchPage - 1) * BATCH_PAGE_SIZE;
    const pageIds = filteredBatches
      .slice(start, start + BATCH_PAGE_SIZE)
      .map((b) => b.id);
    setExpandedBatchIds(new Set(pageIds));
  }, [searchUserQuery, searchTitleQuery, batchPage, filteredBatches]);

  const toggleBatchExpand = (batchId: string) => {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(batchId)) next.delete(batchId);
      else next.add(batchId);
      return next;
    });
  };

  const handleOfficeQuoteDownload = async (batch: OrderBatch) => {
    const items = sortBatchItemsByAppliedAsc(
      activeCategory === 'ALL'
        ? batch.items || []
        : (batch.items || []).filter((i) => i.category === activeCategory)
    );
    const baseName = formatBatchExcelBaseName(batch.id, { office: true });
    setFileBundleBusyId(batch.id);
    try {
      const result = await downloadOfficeOrderFileBundle(items, `${baseName}_발주파일`);
      const bits: string[] = [];
      if (result.pdfCount > 0) {
        bits.push(`PDF ${result.pdfCount}건 → 합본`);
      }
      if (result.excelCount > 0) {
        bits.push(
          result.aggregated
            ? `엑셀 ${result.excelCount}건 → 취합 발주서 1탭`
            : `엑셀 ${result.excelCount}건 → 취합 실패(견적서 형식 확인)`
        );
      }
      const warn = result.warnings.length ? `\n${result.warnings.join('\n')}` : '';
      alert(`${bits.join('\n') || '발주파일을 내려받았습니다.'}${warn}`);
    } catch (err: any) {
      alert(err?.message || '발주파일 다운로드에 실패했습니다.');
    } finally {
      setFileBundleBusyId(null);
    }
  };

  const handleBatchExcel = async (
    batch: OrderBatch,
    opts?: { silent?: boolean }
  ): Promise<boolean> => {
    const exportItems = sortBatchItemsByAppliedAsc(
      activeCategory === 'ALL'
        ? batch.items
        : batch.items.filter((i) => i.category === activeCategory)
    );

    const fail = (msg: string) => {
      if (!opts?.silent) alert(msg);
      return false;
    };

    if (exportItems.length === 0) {
      return fail('다운로드할 데이터가 없습니다.');
    }

    const allSign = exportItems.every((i) => i.category === 'SIGN');
    const allJebon = exportItems.every((i) => i.category === 'JEBON');
    const labelKind = getBatchLabelKind(batch, activeCategory);
    const downloadName = (kind: 'sign' | 'jebon' | 'print' | 'office' | 'other') =>
      `${formatBatchExcelBaseName(batch.id, batchLabelOpts(kind))}.xlsx`;

    if (allSign || activeCategory === 'SIGN') {
      const signItems = exportItems
        .filter((r) => r.category === 'SIGN')
        .map((r) => ({
          ...r,
          batchId: batch.id,
        }));
      if (signItems.length === 0) {
        return fail('다운로드할 현판(SIGN) 데이터가 없습니다.');
      }
      try {
        const buffer = await writeSignOrderExcelBuffer(signItems);
        const blob = new Blob([buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = downloadName('sign');
        a.click();
        URL.revokeObjectURL(url);
        return true;
      } catch (err) {
        console.error(err);
        return fail('현판 발주서 다운로드에 실패했습니다.');
      }
    }

    if (allJebon || activeCategory === 'JEBON') {
      const jebonItems = exportItems
        .filter((r) => r.category === 'JEBON')
        .map((r) => ({ ...r, batchId: batch.id }));
      if (jebonItems.length === 0) {
        return fail('다운로드할 제본(JEBON) 데이터가 없습니다.');
      }
      try {
        const buffer = await writeJebonOrderExcelBuffer(jebonItems);
        const blob = new Blob([buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = downloadName('jebon');
        a.click();
        URL.revokeObjectURL(url);
        return true;
      } catch (err) {
        console.error(err);
        return fail('제본 발주서 다운로드에 실패했습니다.');
      }
    }

    const allPrint = exportItems.every((i) => i.category === 'PRINT');
    if (allPrint || activeCategory === 'PRINT') {
      const printItems = exportItems
        .filter((r) => r.category === 'PRINT')
        .map((r) => ({ ...r, batchId: batch.id }));
      if (printItems.length === 0) {
        return fail('다운로드할 기타 제작물(PRINT) 데이터가 없습니다.');
      }
      try {
        const buffer = await writePrintOrderExcelBuffer(printItems);
        const blob = new Blob([buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = downloadName('print');
        a.click();
        URL.revokeObjectURL(url);
        return true;
      } catch (err) {
        console.error(err);
        return fail('기타 제작물 발주서 다운로드에 실패했습니다.');
      }
    }

    const allOffice = exportItems.every((i) => i.category === 'OFFICE_SUPPLIES');
    if (allOffice || activeCategory === 'OFFICE_SUPPLIES') {
      const officeRows = buildOfficeSuppliesOrderExcelRows(
        exportItems.map((r) => ({ ...r, batchId: batch.id }))
      );
      if (officeRows.length === 0) {
        return fail('다운로드할 사무문구류 데이터가 없습니다.');
      }
      const ws = XLSX.utils.json_to_sheet(officeRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '사무문구발주');
      XLSX.writeFile(wb, downloadName('office'));
      return true;
    }

    const rows = exportItems.map((r, idx) => ({
      NO: idx + 1,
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
    XLSX.writeFile(wb, downloadName(labelKind));
    return true;
  };

  const handleCancelBatch = async (batch: OrderBatch) => {
    if (batch.status === PRODUCTION_STATUS.VERIFIED) {
      return alert('수령완료된 묶음은 신청대기판으로 되돌릴 수 없습니다. (보관함 이동 대상)');
    }
    const { allDispatched } = getBatchDispatchState(batch);
    if (allDispatched) {
      return alert(
        '발주메일 송부완료(발주확정) 상태에서는 신청대기판으로 되돌릴 수 없습니다.\n날짜 옆 케밥으로 송부완료를 먼저 취소해 주세요.'
      );
    }
    if (
      !confirm(
        `[${formatBatchNo(batch.id)}] 묶음을 해제하고 소속 건을 신청대기판으로 되돌릴까요?`
      )
    ) {
      return;
    }
    try {
      const res = await fetch('/api/production/custom/dept-master/inspection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel-batch', batchId: batch.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '신청대기판 복구에 실패했습니다.');
        return;
      }
      alert(data.message || '신청대기판으로 되돌렸습니다.');
      await fetchData();
    } catch {
      alert('서버와 통신할 수 없습니다.');
    }
  };

  const openDispatchModal = (batch: OrderBatch) => {
    setDispatchModalBatch(batch);
    setDispatchDateInput(getKSTDateString());
  };

  const confirmDispatchBatch = async (
    batchId: string,
    dispatchedDate: string,
    opts?: { silent?: boolean }
  ): Promise<boolean> => {
    const dateVal = String(dispatchedDate || '').trim();
    if (!dateVal) {
      if (!opts?.silent) alert('발주완료일을 선택해주세요.');
      return false;
    }
    try {
      const res = await fetch('/api/production/custom/dept-master/inspection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm-dispatch',
          batchId,
          dispatchedDate: dateVal,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (!opts?.silent) alert(data.message || '발주메일 송부완료 처리에 실패했습니다.');
        return false;
      }
      if (!opts?.silent) alert(data.message || '발주메일 송부완료 처리되었습니다.');
      return true;
    } catch {
      if (!opts?.silent) alert('서버와 통신할 수 없습니다.');
      return false;
    }
  };

  const handleConfirmDispatch = async () => {
    if (!dispatchModalBatch) return;
    setDispatchSubmitting(true);
    try {
      const ok = await confirmDispatchBatch(
        dispatchModalBatch.id,
        dispatchDateInput.trim()
      );
      if (ok) {
        setDispatchModalBatch(null);
        await fetchData();
      }
    } finally {
      setDispatchSubmitting(false);
    }
  };

  const handleCancelDispatch = async (batch: OrderBatch) => {
    if (!canAct) return;
    if (!confirm('발주메일 송부완료를 취소하시겠습니까?\n송부완료 버튼이 다시 활성화됩니다.')) {
      return;
    }
    try {
      const res = await fetch('/api/production/custom/dept-master/inspection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel-dispatch',
          batchId: batch.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '송부완료 취소에 실패했습니다.');
        return;
      }
      await fetchData();
    } catch {
      alert('서버와 통신할 수 없습니다.');
    }
  };

  const handleArchiveBatch = async (
    batch: OrderBatch,
    opts?: { skipConfirm?: boolean }
  ) => {
    if (batch.status !== PRODUCTION_STATUS.VERIFIED) {
      return alert('수령완료된 묶음만 명세대조로 넘길 수 있습니다.');
    }
    if (
      !opts?.skipConfirm &&
      !confirm(
        `[${formatBatchNo(batch.id)}] 명세대조로 넘길까요?\n완료 후 명세대조 화면으로 이동합니다.`
      )
    ) {
      return;
    }
    try {
      const res = await fetch('/api/production/custom/dept-master/inspection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'archive-batch', batchId: batch.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '명세대조 이동에 실패했습니다.');
        return;
      }
      const cat =
        activeCategory !== 'ALL'
          ? activeCategory
          : String(batch.items?.[0]?.category || '').trim() || 'SIGN';
      window.location.assign(
        `${SETTLEMENT_PATH}?category=${encodeURIComponent(cat)}`
      );
    } catch {
      alert('서버와 통신할 수 없습니다.');
    }
  };

  /** 수령 전부 묶음이 VERIFIED면 확인 후 명세대조 이관 */
  const offerSettlementAfterReceive = async (
    batchId: string,
    rows: OrderBatch[]
  ) => {
    if (!canAct || !batchId) return;
    const batch = rows.find((b) => b.id === batchId);
    if (!batch || batch.status !== PRODUCTION_STATUS.VERIFIED) return;
    if (
      !confirm(
        '물건수령이 완료되었습니다.\n명세대조로 이관합니다.'
      )
    ) {
      return;
    }
    await handleArchiveBatch(batch, { skipConfirm: true });
  };

  const findBatchIdForItem = (itemId: string, fallback?: OrderBatch | null) => {
    if (fallback?.items?.some((i) => i.id === itemId)) return fallback.id;
    const hit = batches.find((b) => (b.items || []).some((i) => i.id === itemId));
    return hit?.id || '';
  };

  const handleConfirmReceive = async (item: BatchItem, batchHint?: OrderBatch) => {
    if (officeEditRequestId) return alert('강제수정모드를 종료한 뒤 수령확정해 주세요.');
    if (
      !confirm(`[${item.postNumber}] 수령확정 처리할까요?`)
    ) {
      return;
    }
    const batchId = findBatchIdForItem(item.id, batchHint);
    try {
      const res = await fetch('/api/production/custom/dept-master/inspection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'confirm-receive', requestId: item.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '수령확정 처리에 실패했습니다.');
        return;
      }
      const rows = await fetchData();
      await offerSettlementAfterReceive(batchId, rows);
    } catch {
      alert('서버와 통신할 수 없습니다.');
    }
  };

  /** 현판·제본·기타제작 — 묶음 내 수령대기 건 일괄 수령확정 (사무문구 전체 수령확정과 동일 UX) */
  const getBatchReceivableNonOfficeItems = (batch: OrderBatch) =>
    (batch.items || []).filter(
      (item) =>
        item.category !== 'OFFICE_SUPPLIES' &&
        !isCustomerDirectShip(item) &&
        item.status === PRODUCTION_STATUS.ORDERED &&
        isVendorDispatched(item.options || {})
    );

  const getBatchReceivableOfficeItems = (batch: OrderBatch) =>
    (batch.items || []).filter((item) => {
      if (item.category !== 'OFFICE_SUPPLIES') return false;
      if (isCustomerDirectShip(item)) return false;
      if (item.status === PRODUCTION_STATUS.VERIFIED) return false;
      if (!isVendorDispatched(item.options || {})) return false;
      return !getOfficeQuoteReceiveStats(item).allReceived;
    });

  const handleConfirmReceiveAllOffice = async (batch: OrderBatch) => {
    if (officeEditRequestId) return alert('강제수정모드를 종료한 뒤 수령확정해 주세요.');
    const targets = getBatchReceivableOfficeItems(batch);
    if (targets.length === 0) {
      return alert('수령확정할 사무문구 품목이 없습니다.');
    }
    if (
      !confirm(
        `[${formatBatchNo(batch.id)}] 묶음 내 미수령 ${targets.length}건을 총 물품 수령 확정할까요?`
      )
    ) {
      return;
    }
    try {
      let ok = 0;
      for (const item of targets) {
        const res = await fetch('/api/production/custom/dept-master/inspection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'confirm-receive', requestId: item.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(
            data.message ||
              `[${item.postNumber}] 수령확정 실패 (${ok}/${targets.length}건만 처리됨)`
          );
          await fetchData();
          return;
        }
        ok += 1;
      }
      const rows = await fetchData();
      await offerSettlementAfterReceive(batch.id, rows);
    } catch {
      alert('서버와 통신할 수 없습니다.');
      await fetchData();
    }
  };

  const handleConfirmReceiveAllNonOffice = async (batch: OrderBatch) => {
    if (officeEditRequestId) return alert('강제수정모드를 종료한 뒤 수령확정해 주세요.');
    const targets = getBatchReceivableNonOfficeItems(batch);
    if (targets.length === 0) {
      return alert('수령확정할 현판·제본·기타제작 건이 없습니다.');
    }
    if (
      !confirm(
        `[${formatBatchNo(batch.id)}] 수령대기 ${targets.length}건을 전체 수령확정할까요?`
      )
    ) {
      return;
    }
    try {
      let ok = 0;
      for (const item of targets) {
        const res = await fetch('/api/production/custom/dept-master/inspection', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'confirm-receive', requestId: item.id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(
            data.message ||
              `[${item.postNumber}] 수령확정 실패 (${ok}/${targets.length}건만 처리됨)`
          );
          await fetchData();
          return;
        }
        ok += 1;
      }
      const rows = await fetchData();
      await offerSettlementAfterReceive(batch.id, rows);
    } catch {
      alert('서버와 통신할 수 없습니다.');
      await fetchData();
    }
  };

  /** 사무문구 견적 줄 단위 수령 체크 */
  const handleConfirmReceiveLine = async (
    item: BatchItem,
    line: OfficeQuoteLine,
    received: boolean,
    batchHint?: OrderBatch
  ) => {
    if (officeEditRequestId) return alert('강제수정모드를 종료한 뒤 수령 체크해 주세요.');
    const batchId = findBatchIdForItem(item.id, batchHint);
    try {
      const res = await fetch('/api/production/custom/dept-master/inspection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm-receive-line',
          requestId: item.id,
          lineNo: line.lineNo,
          received,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '줄 수령 처리에 실패했습니다.');
        return;
      }
      const rows = await fetchData();
      if (received) await offerSettlementAfterReceive(batchId, rows);
    } catch {
      alert('서버와 통신할 수 없습니다.');
    }
  };

  const beginOfficeForceEdit = (item: BatchItem) => {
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
    const lines = normalizeOfficeQuoteLines(officeEditDrafts);
    if (lines.length === 0) {
      return alert('제품명이 있는 항목이 최소 1개 필요합니다.');
    }
    if (!confirm(`견적 리스트 ${lines.length}품목을 저장할까요?`)) return;
    setOfficeEditSaving(true);
    try {
      const res = await fetch('/api/production/custom/dept-master/inspection', {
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

  const getBatchDispatchState = (batch: OrderBatch) => {
    const items = batch.items || [];
    if (items.length === 0) return { allDispatched: false, anyDispatched: false };
    const flags = items.map((i) => isVendorDispatched(i.options || {}));
    return {
      allDispatched: flags.every(Boolean),
      anyDispatched: flags.some(Boolean),
    };
  };

  const getBatchReceiveSummary = (batch: OrderBatch) => {
    const items = batch.items || [];
    const directItems = items.filter((i) => isCustomerDirectShip(i));
    const normalItems = items.filter((i) => !isCustomerDirectShip(i));

    const directTotal = directItems.length;
    const directCompleted = directItems.filter(
      (i) => i.status === PRODUCTION_STATUS.VERIFIED
    ).length;

    // 사무문구: 견적 줄 단위로 수령 집계
    const officeNormal = normalItems.filter((i) => i.category === 'OFFICE_SUPPLIES');
    const otherNormal = normalItems.filter((i) => i.category !== 'OFFICE_SUPPLIES');

    let officeTotal = 0;
    let officeReceived = 0;
    let officePending = 0;
    for (const item of officeNormal) {
      const stats = getOfficeQuoteReceiveStats(item);
      if (stats.lines.length > 0) {
        officeTotal += stats.lines.length;
        officeReceived += stats.receivedCount;
        if (
          item.status === PRODUCTION_STATUS.ORDERED &&
          isVendorDispatched(item.options || {}) &&
          stats.receivedCount < stats.lines.length
        ) {
          officePending += stats.lines.length - stats.receivedCount;
        }
      } else {
        officeTotal += 1;
        if (item.status === PRODUCTION_STATUS.VERIFIED) officeReceived += 1;
        else if (
          item.status === PRODUCTION_STATUS.ORDERED &&
          isVendorDispatched(item.options || {})
        ) {
          officePending += 1;
        }
      }
    }

    const otherTotal = otherNormal.length;
    const otherReceived = otherNormal.filter(
      (i) => i.status === PRODUCTION_STATUS.VERIFIED
    ).length;
    const otherPending = otherNormal.filter(
      (i) =>
        i.status === PRODUCTION_STATUS.ORDERED &&
        isVendorDispatched(i.options || {})
    ).length;

    const normalTotal = officeTotal + otherTotal;
    const normalReceived = officeReceived + otherReceived;
    const normalPending = officePending + otherPending;

    return {
      directTotal,
      directCompleted,
      normalTotal,
      normalReceived,
      normalPending,
      total: items.length,
    };
  };

  const openEmailModal = (batch: OrderBatch) => {
    setEmailBatch(batch);
    const batchVendorNames = (batch.vendors || []).map((v) => String(v || '').trim()).filter(Boolean);
    const matched =
      vendors.find((v) => batchVendorNames.includes(v.label)) ||
      vendors.find((v) =>
        batchVendorNames.some((name) => name.includes(v.label) || v.label.includes(name))
      ) ||
      vendors[0];
    setSelectedVendorId(matched?.id || '');
  };

  const activeVendor = useMemo(
    () => vendors.find((v) => v.id === selectedVendorId) || vendors[0] || null,
    [vendors, selectedVendorId]
  );

  const emailBatchKind = emailBatch
    ? getBatchLabelKind(emailBatch, activeCategory)
    : 'other';
  /** 메일 제목·본문 첨부파일명 — UI 발주번호와 같이 「발주서」 제외 */
  const emailBatchLabel = emailBatch
    ? formatBatchListLabel(emailBatch.id, batchLabelOpts(emailBatchKind))
    : '';

  const emailBatchShipping = emailBatch ? formatBatchShippingForMail(emailBatch) : '';
  const emailBatchIsOffice = emailBatchKind === 'office';
  const emailTemplateVars = {
    batchNo: emailBatchLabel,
    count: emailBatch?.totalCount ?? '',
    vendorName: activeVendor?.label,
    vendorManager: activeVendor?.managerName,
    shippingAddress:
      emailBatchShipping || (emailBatchIsOffice ? '(배송지 미입력)' : ''),
    deptName: String(currentUser?.unit?.unit_name || currentUser?.dept_name || '').trim(),
    senderName: String(currentUser?.name || '').trim(),
    category: prodMailCategoryLabel(emailBatchKind),
  };

  const emailBodyTemplate = resolveProdMailBodyTemplate(
    mailSettings.bodyTemplate,
    emailBatchIsOffice ? 'OFFICE_SUPPLIES' : undefined
  );

  const emailSubject = emailBatch
    ? applyProdMailTemplate(mailSettings.subjectTemplate, emailTemplateVars)
        .replace(/\r\n|\r|\n/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

  const emailBody = emailBatch
    ? appendShippingAddressIfNeeded(
        applyProdMailTemplate(emailBodyTemplate, emailTemplateVars),
        {
          shippingAddress: emailBatchShipping,
          forceAppend: false,
          templateHasPlaceholder: emailBodyTemplate.includes(
            PROD_MAIL_PLACEHOLDERS.SHIPPING_ADDRESS
          ),
        }
      )
    : '';

  const handleOpenMailShortcut = async () => {
    if (!emailBatch || mailOpenBusy) return;
    setMailOpenBusy(true);
    const notes: string[] = [];
    const batchForMail = emailBatch;
    try {
      const vendorEmail = activeVendor?.email?.trim() || '';
      try {
        await navigator.clipboard.writeText(
          [
            vendorEmail ? `수신 메일: ${vendorEmail}` : '수신 메일: (업체 이메일 없음)',
            `제목: ${emailSubject}`,
            '',
            emailBody,
          ].join('\n')
        );
        notes.push('수신·제목·본문이 클립보드에 복사되었습니다. 그룹웨어 메일에서 Ctrl+V로 붙여넣으세요.');
      } catch {
        notes.push('클립보드 복사에 실패했습니다. 미리보기에서 직접 복사해 주세요.');
      }

      // 그룹웨어는 외부 화면이라 본문·첨부를 URL로 주입할 수 없음 → 발주파일은 로컬 다운로드 후 첨부
      if (emailBatchIsOffice) {
        try {
          const items = sortBatchItemsByAppliedAsc(
            activeCategory === 'ALL'
              ? batchForMail.items || []
              : (batchForMail.items || []).filter((i) => i.category === activeCategory)
          );
          const baseName = formatBatchExcelBaseName(batchForMail.id, { office: true });
          await downloadOfficeOrderFileBundle(items, `${baseName}_발주파일`);
          notes.push('발주파일이 다운로드되었습니다. 메일 작성창에 첨부해 주세요.');
        } catch (err: any) {
          notes.push(
            `발주파일 준비 실패: ${err?.message || '다시 발주서 다운 버튼을 이용해 주세요.'}`
          );
        }
      } else {
        const ok = await handleBatchExcel(batchForMail, { silent: true });
        if (ok) {
          notes.push('발주파일이 다운로드되었습니다. 메일 작성창에 첨부해 주세요.');
        } else {
          notes.push('발주파일 준비 실패: 다시 발주서 다운 버튼을 이용해 주세요.');
        }
      }

      const url = buildGroupwareMailOpenUrl(
        mailSettings.mailShortcutUrl,
        currentUser?.email || currentUser?.userEmail || ''
      );
      window.open(url, '_blank', 'noopener,noreferrer');

      // 메일 바로가기와 함께 발주메일 송부완료(오늘) 처리
      const { allDispatched: alreadySent } = getBatchDispatchState(batchForMail);
      if (!alreadySent && canAct) {
        const ok = await confirmDispatchBatch(
          batchForMail.id,
          getKSTDateString(),
          { silent: true }
        );
        if (ok) {
          notes.push('발주메일 송부완료로 기록했습니다. (오늘 날짜)');
          await fetchData();
        } else {
          notes.push(
            '발주메일 송부완료 자동 기록에 실패했습니다. 「→발주메일 송부완료」로 다시 처리해 주세요.'
          );
        }
      }

      alert(notes.join('\n\n'));
    } finally {
      setMailOpenBusy(false);
    }
  };

  const handleSaveGroupwareApproval = async () => {
    if (groupwareApprovalEditor == null) return;
    const next = resolveProdGroupwareApprovalUrl(
      groupwareApprovalEditor.trim() || DEFAULT_PROD_GROUPWARE_APPROVAL_URL
    );
    try {
      const res = await fetch('/api/production/custom/dept-master/mail-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupwareApprovalUrl: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || '저장 실패');
      setGroupwareApprovalUrl(
        resolveProdGroupwareApprovalUrl(data.groupwareApprovalUrl || next)
      );
      setGroupwareApprovalEditor(null);
      alert('개인 그룹웨어 결재 바로가기 주소가 저장되었습니다.');
    } catch (error: any) {
      alert(`서버 저장에 실패했습니다.\n${error.message || ''}`);
    }
  };

  const handleSaveMailShortcut = async () => {
    if (mailShortcutEditor == null) return;
    const next = sanitizeGroupwareMailShortcutUrl(
      mailShortcutEditor.trim() || DEFAULT_PROD_MAIL_SHORTCUT_URL
    );
    try {
      const res = await fetch('/api/production/custom/dept-master/mail-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mailShortcutUrl: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || '저장 실패');
      setMailSettings((prev) => ({
        ...prev,
        mailShortcutUrl: resolveProdMailShortcutUrl(data.mailShortcutUrl || next),
        subjectTemplate: resolveProdMailSubjectTemplate(data.subjectTemplate || prev.subjectTemplate),
        bodyTemplate: resolveProdMailBodyTemplate(data.bodyTemplate || prev.bodyTemplate),
      }));
      setMailShortcutEditor(null);
      alert('그룹웨어 경로가 저장되었습니다.');
    } catch (error: any) {
      alert(`서버 저장에 실패했습니다.\n${error.message || ''}`);
    }
  };

  const handleSaveMailTemplates = async () => {
    if (!mailTemplateEditor) return;
    try {
      const res = await fetch('/api/production/custom/dept-master/mail-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subjectTemplate: mailTemplateEditor.subjectTemplate,
          bodyTemplate: mailTemplateEditor.bodyTemplate,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || '저장 실패');
      setMailSettings((prev) => ({
        ...prev,
        mailShortcutUrl: String(data.mailShortcutUrl ?? prev.mailShortcutUrl).trim(),
        subjectTemplate: resolveProdMailSubjectTemplate(data.subjectTemplate),
        bodyTemplate: resolveProdMailBodyTemplate(data.bodyTemplate),
      }));
      setMailTemplateEditor(null);
      alert('개인 메일 제목·본문 양식이 저장되었습니다.');
    } catch (error: any) {
      alert(`서버 저장에 실패했습니다.\n${error.message || ''}`);
    }
  };

  const handleCreateVendor = async () => {
    if (!vendorForm.label.trim()) return alert('업체명을 입력하세요.');
    if (!lockedCategory) {
      return alert('라인 정보가 없습니다. 페이지를 새로고침해 주세요.');
    }
    try {
      const res = await fetch('/api/production/custom/admin/vendors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: vendorForm.label.trim(),
          managerName: vendorForm.managerName.trim(),
          email: vendorForm.email.trim(),
          items: vendorForm.items.trim(),
          category: lockedCategory,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.message || '등록 실패');
      const saved = payload.data || payload;
      const next: ProductionVendor = {
        id: String(saved.id),
        label: String(saved.label || vendorForm.label),
        managerName: String(saved.managerName || ''),
        email: String(saved.email || ''),
        items: String(saved.items || ''),
        contact: String(saved.contact || ''),
      };
      setVendors((prev) =>
        [...prev, next].sort((a, b) => a.label.localeCompare(b.label, 'ko'))
      );
      setSelectedVendorId(next.id);
      setVendorForm(EMPTY_VENDOR_FORM);
    } catch (error: any) {
      alert(error.message || '등록 실패');
    }
  };

  const handleUpdateVendor = async () => {
    if (!vendorForm.id) return;
    if (!vendorForm.label.trim()) return alert('업체명을 입력하세요.');
    try {
      const res = await fetch('/api/production/custom/admin/vendors', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: vendorForm.id,
          label: vendorForm.label.trim(),
          managerName: vendorForm.managerName.trim(),
          email: vendorForm.email.trim(),
          items: vendorForm.items.trim(),
          category: lockedCategory || undefined,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.message || '수정 실패');
      const saved = payload.data || payload;
      setVendors((prev) =>
        prev
          .map((v) =>
            v.id === vendorForm.id
              ? {
                  ...v,
                  label: String(saved.label || vendorForm.label),
                  managerName: String(saved.managerName || ''),
                  email: String(saved.email || ''),
                  items: String(saved.items || ''),
                }
              : v
          )
          .sort((a, b) => a.label.localeCompare(b.label, 'ko'))
      );
      setVendorForm(EMPTY_VENDOR_FORM);
      alert('업체 정보가 성공적으로 수정되었습니다.');
    } catch (error: any) {
      alert(error.message || '수정 실패');
    }
  };

  const handleDeleteVendor = async (vendor: ProductionVendor) => {
    if (isSeedVendor(vendor)) {
      if (!canDeleteLv1) return alert('시드 업체 삭제는 LV_1만 가능합니다.');
    }
    if (
      !confirm(
        `[${vendor.label}] 업체를 삭제할까요?\n발주 이력은 그대로 남습니다.`
      )
    ) {
      return;
    }
    try {
      const res = await fetch(
        `/api/production/custom/admin/vendors?id=${encodeURIComponent(vendor.id)}`,
        { method: 'DELETE' }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.message || '삭제 실패');
      const remain = vendors.filter((item) => item.id !== vendor.id);
      setVendors(remain);
      if (selectedVendorId === vendor.id) {
        setSelectedVendorId(remain[0]?.id || '');
      }
      if (vendorForm.id === vendor.id) setVendorForm(EMPTY_VENDOR_FORM);
    } catch (error: any) {
      alert(error.message || '삭제 실패');
    }
  };

  const showGroupwareStep = activeCategory === 'OFFICE_SUPPLIES';
  const quotePrepColSpan = showGroupwareStep ? 2 : 1;
  const orderDispatchColSpan = 2;
  const orderProgressColSpan = quotePrepColSpan + orderDispatchColSpan;
  const tableColCount = 4 + orderProgressColSpan + 2 + 1;

  return (
    <>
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
              aria-label="발주/수령검수 사용안내"
              className="absolute right-0 top-full mt-1.5 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-900 leading-relaxed shadow-lg"
            >
              <p className="text-[10px] font-black text-amber-800 mb-1.5 tracking-tight">
                발주/수령검수 · 사용방법
              </p>
              <p className="text-[11px] font-medium text-amber-900/95 mb-2.5">
                각 부서의 발주 담당자가 진행합니다.
              </p>
              <div className="space-y-3 text-amber-900/95">
                <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                  <p className="font-black text-amber-900">[발주 중]</p>
                  <ol className="list-decimal pl-3.5 space-y-1.5">
                    <li>
                      <span className="font-black">발주서</span>(+제본 PDF 별첨)를 다운로드합니다.
                    </li>
                    <li>그룹웨어 메일을 전송합니다.</li>
                    <li>
                      <span className="font-black">[발주확정]</span>을 클릭합니다.
                    </li>
                    <li>
                      <span className="font-black">[물품수령검수]</span>를 클릭합니다.
                    </li>
                    <li>
                      <span className="font-black">[명세대조 이동]</span> 처리합니다. (이동 시
                      관리자와 정보 공유됨)
                    </li>
                  </ol>
                </div>
                <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                  <p className="text-[10px] font-black text-amber-800 tracking-tight">*공정상태</p>
                  <ul className="space-y-1 pl-0 list-none">
                    <li>
                      <span className="font-black">발주대기</span>: 묶음 편성 후 발주확정 전 상태
                    </li>
                    <li>
                      <span className="font-black">발주완료</span>: 발주확정 후 수령 전 상태
                    </li>
                    <li>
                      <span className="font-black">물품수령완료</span>: 수령검수 완료 · 명세대조 이동
                      가능
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          ) : null}
        </div>
        <div>
        <div
          className="flex flex-wrap items-end gap-1 border-b border-slate-300"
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

      <div className="bg-white border border-t-0 border-slate-200 rounded-b-sm rounded-tr-sm shadow-sm overflow-hidden">
        <div className={`p-4 px-6 border-b flex flex-wrap items-center justify-between gap-4 ${getProductionCategoryBoardBarClass(activeCategory)}`}>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="w-2.5 h-2.5 rounded-full bg-white shrink-0" />
            <h2 className="text-sm font-medium text-white tracking-tight">
              외주 발주 묶음 관리 대장
            </h2>
            <DeptAssigneeLine editorNames={editorNames} onColor />
          </div>

          <div className="flex items-center gap-2 flex-wrap ml-auto">
            <div className="relative group/filter flex items-center gap-1.5 bg-white px-2.5 rounded-lg border border-slate-200 shadow-sm h-7 box-border">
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
            <div className="relative w-32 h-7">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[10px] leading-none pointer-events-none">
                👤
              </span>
              <input
                type="text"
                placeholder="대상자 검색..."
                value={searchUserQuery}
                onChange={(e) => setSearchUserQuery(e.target.value)}
                className="w-full h-7 box-border pl-7 pr-3 py-0 bg-white border border-slate-200 rounded-lg text-[11px] font-medium outline-none focus:border-slate-400 shadow-sm transition-colors"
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
                className="w-full h-7 box-border pl-7 pr-3 py-0 bg-white border border-slate-200 rounded-lg text-[11px] font-medium outline-none focus:border-slate-400 shadow-sm transition-colors"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto min-h-[360px]">
          {loading ? (
            <LoadingState />
          ) : (
            <table className="w-full table-fixed text-left border-collapse">
              <colgroup>
                {/* 신청/기본: 세로정렬 유지 · 생성일·신청상세 축소 → 발주확인·결재·진행 확보 */}
                <col className="w-[3%]" />
                <col className="w-[13.5%]" />
                <col className="w-[4.5%]" />
                <col className="w-[15.5%]" />
                {showGroupwareStep ? (
                  <>
                    <col className="w-[10.5%]" />
                    <col className="w-[9.5%]" />
                    <col className="w-[9.5%]" />
                    <col className="w-[10%]" />
                    <col className="w-[9%]" />
                    <col className="w-[9%]" />
                    <col className="w-[3.5%]" />
                  </>
                ) : (
                  <>
                    <col className="w-[12%]" />
                    <col className="w-[11%]" />
                    <col className="w-[11.5%]" />
                    <col className="w-[11.5%]" />
                    <col className="w-[11%]" />
                    <col className="w-[3.5%]" />
                  </>
                )}
              </colgroup>
              <thead className="text-indigo-900 text-[12px] font-medium border-b border-indigo-200">
                <tr>
                  <th
                    colSpan={4}
                    className="bg-slate-100 text-slate-700 border-b border-r border-slate-300 font-medium text-center text-xs py-1.5 normal-case tracking-normal"
                  >
                    신청/기본정보
                  </th>
                  <th
                    colSpan={orderProgressColSpan}
                    className="bg-blue-50 text-blue-700 border-b border-r border-blue-200 font-medium text-center text-xs py-1.5 normal-case tracking-normal"
                  >
                    <div className="flex flex-col items-center gap-1 px-2">
                      <span>
                        {showGroupwareStep
                          ? '발주서 확인 · 결재 · 발주 진행'
                          : '발주서 확인 · 발주 진행'}
                      </span>
                      <div
                        className="flex w-full max-w-full items-center"
                        title="발주서 확인·발주 진행 방향"
                        aria-hidden
                      >
                        <div className="h-2.5 flex-1 rounded-l-full bg-blue-500/80" />
                        <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-blue-500/80" />
                      </div>
                    </div>
                  </th>
                  <th
                    colSpan={2}
                    className="bg-emerald-50 text-emerald-800 border-b border-r border-emerald-200 font-medium text-center text-xs py-1.5 normal-case tracking-normal"
                  >
                    <div className="flex flex-col items-center gap-1 px-2">
                      <span>수령 및 이관</span>
                      <div
                        className="flex w-full max-w-full items-center"
                        title="수령·명세대조 진행 방향"
                        aria-hidden
                      >
                        <div className="h-2.5 flex-1 rounded-l-full bg-emerald-500/80" />
                        <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-emerald-500/80" />
                      </div>
                    </div>
                  </th>
                  <th
                    colSpan={1}
                    className="bg-indigo-50 text-indigo-700 border-b border-indigo-200 font-medium text-center text-xs py-1.5 normal-case tracking-normal"
                  >
                    관리 액션
                  </th>
                </tr>
                <tr className="bg-indigo-100">
                  <th className="h-12 px-1 text-center w-[40px]">NO</th>
                  <th className="h-12 px-2 text-left whitespace-nowrap">발주번호</th>
                  <th className="h-12 px-1 text-left whitespace-nowrap" title="발주 생성일(날짜)">
                    발주 생성일
                  </th>
                  <th className="h-12 px-2 text-left whitespace-nowrap border-r border-slate-300">
                    신청 상세
                  </th>
                  <th
                    className={`h-12 px-1 text-center whitespace-nowrap${
                      showGroupwareStep ? '' : ' border-r border-slate-300'
                    }`}
                  >
                    <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                      <span className="whitespace-nowrap">발주서</span>
                    </div>
                  </th>
                  {showGroupwareStep ? (
                    <th className="h-12 px-1 text-center border-r border-slate-300">
                      <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                        <span className="inline-flex items-center justify-center gap-0.5 whitespace-nowrap">
                          결재
                          <button
                            type="button"
                            title="로그인 계정별 결재 바로가기 경로"
                            onClick={() =>
                              setGroupwareApprovalEditor(
                                resolveProdGroupwareApprovalUrl(groupwareApprovalUrl)
                              )
                            }
                            className="inline-flex h-5 min-w-[18px] items-center justify-center rounded-md text-sm font-medium text-black hover:bg-slate-200/80"
                          >
                            ⚙
                          </button>
                        </span>
                      </div>
                    </th>
                  ) : null}
                  <th className="h-12 px-1 text-center">
                    <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                      <span className="whitespace-nowrap">메일 바로가기</span>
                      <span className="text-[10px] font-medium text-indigo-700/80 normal-case tracking-normal whitespace-nowrap">
                        (그룹웨어 메일 활용)
                      </span>
                    </div>
                  </th>
                  <th className="h-12 px-1 text-center border-r border-slate-300">
                    <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                      <span className="whitespace-nowrap">발주확정일</span>
                      <span className="text-[10px] font-medium text-indigo-700/80 normal-case tracking-normal whitespace-nowrap">
                        (메일 송부일)
                      </span>
                    </div>
                  </th>
                  <th className="h-12 px-1 text-center">
                    <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                      <span className="whitespace-nowrap">수령 검수</span>
                      <span className="text-[10px] font-medium text-indigo-700/80 normal-case tracking-normal whitespace-nowrap">
                        (물품 수령 확인)
                      </span>
                    </div>
                  </th>
                  <th className="h-12 px-1 text-center border-r border-slate-300">
                    <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                      <span className="whitespace-nowrap">명세대조 이동</span>
                      <span className="text-[10px] font-medium text-indigo-700/80 normal-case tracking-normal whitespace-nowrap">
                        (수령 완료 후)
                      </span>
                    </div>
                  </th>
                  <th className="h-12 px-1 text-center" title="보조 관리 액션">
                    <span className="sr-only">관리 메뉴</span>
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-slate-100 text-[11px] font-medium text-slate-700">
                {filteredBatches.length === 0 ? (
                  <tr>
                    <td colSpan={tableColCount} className="p-16 text-center text-slate-400 text-[11px] font-medium">
                      발주 묶음이 없습니다. 발주 관리 탭에서 접수 후 묶음 발주해 주세요.
                    </td>
                  </tr>
                ) : (
                  paginatedBatches.map((batch, idx) => {
                    const rowNo =
                      filteredBatches.length - ((batchPage - 1) * BATCH_PAGE_SIZE + idx);
                    const { allDispatched } = getBatchDispatchState(batch);
                    /** 발주완료 후 보조 액션 — 클릭은 유지, 다음 CTA만 돋보이게 */
                    const prepActionBtnClass = allDispatched
                      ? 'bg-slate-100 hover:bg-slate-200/80 text-slate-500 border border-slate-200'
                      : 'bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200';
                    /** 행 액션 버튼 높이·패딩 통일 (발주서/메일/확정/이관/취소) */
                    const rowActionBtnBase =
                      'h-7 box-border inline-flex items-center justify-center px-2.5 text-[11px] font-medium rounded-lg w-full min-w-0 whitespace-nowrap transition-colors';
                    const vendorLabel = (batch.vendors || []).join(', ') || '';
                    const itemCount = batch.items?.length || 0;
                    return (
                    <React.Fragment key={batch.id}>
                      <tr className="h-16 transition-colors hover:bg-indigo-50/40">
                        <td className="px-2 text-center font-mono text-slate-500 tabular-nums">
                          {rowNo}
                        </td>
                        <td
                          className="px-2 text-left text-slate-800 cursor-pointer whitespace-nowrap truncate"
                          title={formatBatchListLabel(
                            batch.id,
                            batchLabelOpts(getBatchLabelKind(batch, activeCategory))
                          )}
                          onClick={() => toggleBatchExpand(batch.id)}
                        >
                          {formatBatchListLabel(
                            batch.id,
                            batchLabelOpts(getBatchLabelKind(batch, activeCategory))
                          )}
                        </td>
                        <td className="px-1 text-left text-slate-800 whitespace-nowrap tabular-nums">
                          {batch.orderedAt ? getKSTDateString(batch.orderedAt) : '-'}
                        </td>
                        <td
                          className="px-2 text-left cursor-pointer border-r border-slate-200 min-w-0"
                          onClick={() => toggleBatchExpand(batch.id)}
                          title={[vendorLabel, `${itemCount}건`].filter(Boolean).join(' · ')}
                        >
                          <span className="text-slate-700 underline underline-offset-2 whitespace-nowrap">
                            상세보기({itemCount}건)
                          </span>
                          {vendorLabel ? (
                            <p className="text-[10px] text-slate-400 mt-0.5 truncate" title={vendorLabel}>
                              {vendorLabel}
                            </p>
                          ) : null}
                        </td>
                        <td
                          className={`px-1.5 text-center whitespace-nowrap${
                            showGroupwareStep ? '' : ' border-r border-slate-300'
                          }`}
                        >
                          {(() => {
                            const kind = getBatchLabelKind(batch, activeCategory);
                            const items = batch.items || [];
                            const isOffice =
                              kind === 'office' ||
                              (items.length > 0 &&
                                items.every((i) => i.category === 'OFFICE_SUPPLIES'));
                            const isJebon =
                              kind === 'jebon' ||
                              (items.length > 0 &&
                                items.every((i) => i.category === 'JEBON'));
                            /** 사무문구: 신청 첨부 PDF 합본 / 엑셀은 취합 발주서 1탭만 */
                            if (isOffice) {
                              const busy = fileBundleBusyId === batch.id;
                              return (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleOfficeQuoteDownload(batch)}
                                  title="묶음 안 PDF는 합본, 엑셀은 취합 발주서 시트 1개만 받습니다."
                                  className={`${rowActionBtnBase} ${prepActionBtnClass}`}
                                >
                                  {busy ? '취합 중…' : '📥 발주서 다운'}
                                </button>
                              );
                            }
                            return (
                              <button
                                type="button"
                                onClick={() => handleBatchExcel(batch)}
                                title={
                                  isJebon
                                    ? '제본 관련 PDF 별첨 필수 — 엑셀과 함께 메일에 첨부'
                                    : allDispatched
                                      ? '발주완료 후에도 다시 받을 수 있습니다'
                                      : '발주서 엑셀 다운로드'
                                }
                                className={`${rowActionBtnBase} ${prepActionBtnClass}`}
                              >
                                📥 발주서 다운
                              </button>
                            );
                          })()}
                        </td>
                        {showGroupwareStep ? (
                          <td className="px-1 text-center whitespace-nowrap border-r border-slate-300">
                            <a
                              href={groupwareApprovalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={
                                allDispatched
                                  ? '결재 단계 완료 · 그룹웨어 기안 창을 다시 열 수 있습니다'
                                  : '그룹웨어 결재 기안 작성 창 열기'
                              }
                              className={`${rowActionBtnBase} ${prepActionBtnClass}`}
                            >
                              사무용품(다과)신청서 ↗
                            </a>
                          </td>
                        ) : null}
                        <td className="px-2 text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openEmailModal(batch)}
                            title={
                              allDispatched
                                ? '발주완료 후에도 메일 양식을 다시 열 수 있습니다'
                                : '그룹웨어 발송용 메일 양식 열기'
                            }
                            className={`${rowActionBtnBase} ${prepActionBtnClass}`}
                          >
                            메일 바로가기
                          </button>
                        </td>
                        <td className="px-2 text-center border-r border-slate-300">
                          {allDispatched ? (
                            <div className="inline-flex items-center justify-center gap-0.5">
                              <span className="font-medium text-slate-800 whitespace-nowrap tabular-nums">
                                {batch.dispatchedAt
                                  ? getKSTDateString(batch.dispatchedAt)
                                  : '-'}
                              </span>
                              <button
                                type="button"
                                disabled={!canAct}
                                title="발주메일 송부완료 취소"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleCancelDispatch(batch);
                                }}
                                className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                                  canAct
                                    ? 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                                    : 'text-slate-300 cursor-not-allowed'
                                }`}
                              >
                                <svg
                                  viewBox="0 0 20 20"
                                  className="w-4 h-4"
                                  fill="currentColor"
                                  aria-hidden
                                >
                                  <circle cx="10" cy="4.5" r="1.6" />
                                  <circle cx="10" cy="10" r="1.6" />
                                  <circle cx="10" cy="15.5" r="1.6" />
                                </svg>
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={!canAct}
                              title={undefined}
                              onClick={() => openDispatchModal(batch)}
                              className={`${rowActionBtnBase} ${
                                canAct
                                  ? 'bg-blue-600 hover:bg-blue-700 text-white'
                                  : DISABLED_ACTION_BTN
                              }`}
                            >
                              →발주메일 송부완료
                            </button>
                          )}
                        </td>
                        <td
                          className="px-2 text-center cursor-pointer"
                          onClick={() => toggleBatchExpand(batch.id)}
                          title="클릭하면 신청 상세를 펼칩니다"
                        >
                          {(() => {
                            const sum = getBatchReceiveSummary(batch);
                            if (sum.total === 0 || !allDispatched) {
                              return <span className="text-slate-300">-</span>;
                            }
                            const doneCls = 'font-medium text-slate-800 whitespace-nowrap';
                            const pendingNormal =
                              sum.normalTotal > 0 &&
                              sum.normalReceived < sum.normalTotal;

                            const receiveNode = pendingNormal ? (
                              <span className="font-medium text-red-600 whitespace-nowrap">
                                수령 {sum.normalReceived}/{sum.normalTotal}
                                {sum.normalTotal - sum.normalReceived > 0
                                  ? ` · 대기 ${sum.normalTotal - sum.normalReceived}`
                                  : null}
                              </span>
                            ) : sum.normalTotal > 0 ? (
                              <span className={doneCls}>
                                수령완료 {sum.normalReceived}/{sum.normalTotal}
                              </span>
                            ) : null;

                            const directNode =
                              sum.directTotal > 0 ? (
                                <span
                                  className={
                                    sum.directCompleted === sum.directTotal
                                      ? doneCls
                                      : 'font-medium text-red-600 whitespace-nowrap'
                                  }
                                >
                                  고객사 직발송 {sum.directCompleted}/{sum.directTotal}
                                </span>
                              ) : null;

                            if (receiveNode && directNode) {
                              return (
                                <div className="flex flex-col items-center justify-center gap-0.5 leading-tight">
                                  {receiveNode}
                                  {directNode}
                                </div>
                              );
                            }
                            return (
                              receiveNode ||
                              directNode || (
                                <span className="text-slate-300">-</span>
                              )
                            );
                          })()}
                        </td>
                        <td className="px-2 text-center border-r border-slate-300">
                          {batch.status === PRODUCTION_STATUS.VERIFIED ? (
                            <button
                              type="button"
                              disabled={!canAct}
                              title={undefined}
                              onClick={() => handleArchiveBatch(batch)}
                              className={`${rowActionBtnBase} ${
                                canAct
                                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                  : DISABLED_ACTION_BTN
                              }`}
                            >
                              →명세대조로 보내기
                            </button>
                          ) : (
                            <span className="font-medium text-slate-300">—</span>
                          )}
                        </td>
                        <td className="px-0.5 text-center whitespace-nowrap">
                          <button
                            type="button"
                            disabled={!canAct}
                            title={!canAct ? '처리 권한 필요' : '더보기'}
                            onClick={(e) => {
                              if (!canAct) return;
                              const r = (e.currentTarget as HTMLButtonElement).getBoundingClientRect();
                              const width = 220;
                              setActionMenu((prev) =>
                                prev?.id === batch.id
                                  ? null
                                  : {
                                      id: batch.id,
                                      top: r.bottom + 4,
                                      left: Math.min(
                                        Math.max(12, r.right - width),
                                        window.innerWidth - width - 12
                                      ),
                                    }
                              );
                            }}
                            className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                              canAct
                                ? actionMenu?.id === batch.id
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
                      </tr>

                      {expandedBatchIds.has(batch.id) &&
                        (getBatchLabelKind(batch, activeCategory) === 'office' ? (
                          <tr className="bg-slate-200/90 text-slate-700 text-[10px] font-medium border-y border-slate-300">
                            <td className="h-11 px-2 text-center border-l-4 border-l-blue-500 bg-slate-200/90">
                              NO
                            </td>
                            <td className="h-11 px-2 text-left whitespace-nowrap">관리번호</td>
                            <td className="h-11 px-1 text-left whitespace-nowrap">신청일</td>
                            <td className="h-11 px-2 text-left border-r border-slate-300">
                              <div className="flex items-center justify-between gap-1.5 min-w-0">
                                <span className="whitespace-nowrap">관리용 제목</span>
                                <span className="whitespace-nowrap shrink-0">신청자</span>
                              </div>
                            </td>
                            <td
                              colSpan={orderProgressColSpan}
                              className="h-11 px-2 text-center border-r border-slate-300 whitespace-nowrap"
                            >
                              견적 품목 · 코드 (외주견적서~발주확정)
                            </td>
                            <td className="h-11 px-1 py-1 text-center align-middle">
                              {(() => {
                                const receivable = getBatchReceivableOfficeItems(batch);
                                const canBulk =
                                  canAct && allDispatched && receivable.length > 0;
                                return (
                                  <button
                                    type="button"
                                    disabled={!canBulk}
                                    title={
                                      !allDispatched
                                        ? '발주확정을 먼저 해 주세요'
                                        : receivable.length === 0
                                          ? '수령 대기 품목이 없습니다'
                                          : `미수령 ${receivable.length}건 일괄 수령확정`
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleConfirmReceiveAllOffice(batch);
                                    }}
                                    className={`px-2.5 py-1.5 text-[10px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                                      canBulk
                                        ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                        : DISABLED_ACTION_BTN
                                    }`}
                                  >
                                    일괄 수령확정
                                    {receivable.length > 0 ? `(${receivable.length})` : ''}
                                  </button>
                                );
                              })()}
                            </td>
                            <td className="h-11 px-1 text-center text-slate-400 border-r border-slate-300">
                              —
                            </td>
                            <td className="h-11 px-2 text-center text-slate-400">—</td>
                          </tr>
                        ) : (
                          <tr className="bg-slate-200/90 text-slate-700 text-[10px] font-medium border-y border-slate-300">
                            <td className="h-9 px-2 text-center border-l-4 border-l-blue-500 bg-slate-200/90">
                              NO
                            </td>
                            <td className="h-9 px-2 text-left whitespace-nowrap">관리번호</td>
                            <td className="h-9 px-1 text-left whitespace-nowrap">신청일</td>
                            <td className="h-9 px-2 text-left border-r border-slate-300">
                              <div className="flex items-center justify-between gap-1.5 min-w-0">
                                <span className="whitespace-nowrap">관리용 제목</span>
                                <span className="whitespace-nowrap shrink-0">신청자</span>
                              </div>
                            </td>
                            <td className="h-9 px-2 text-center whitespace-nowrap border-r border-slate-300">
                              원문확인
                            </td>
                            <td className="h-9 px-2 text-center text-slate-400">—</td>
                            <td className="h-9 px-1 text-center text-slate-400 border-r border-slate-300">
                              —
                            </td>
                            <td className="h-9 px-1 text-center whitespace-nowrap align-middle">
                              <div className="inline-flex flex-col items-center gap-0.5 py-1">
                                <span>수령검수</span>
                                {(() => {
                                  const receivable = getBatchReceivableNonOfficeItems(batch);
                                  const canBulk =
                                    canAct && allDispatched && receivable.length > 0;
                                  return (
                                    <button
                                      type="button"
                                      disabled={!canBulk}
                                      title={
                                        !allDispatched
                                            ? '발주확정을 먼저 해 주세요'
                                            : receivable.length === 0
                                              ? '수령 대기 건이 없습니다'
                                              : `미수령 ${receivable.length}건 일괄 수령확정`
                                      }
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleConfirmReceiveAllNonOffice(batch);
                                      }}
                                      className={`px-2.5 py-1.5 text-[10px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                                        canBulk
                                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                          : DISABLED_ACTION_BTN
                                      }`}
                                    >
                                      일괄 수령확정
                                      {receivable.length > 0 ? `(${receivable.length})` : ''}
                                    </button>
                                  );
                                })()}
                              </div>
                            </td>
                            <td className="h-9 px-2 text-center text-slate-400 border-r border-slate-300">
                              —
                            </td>
                            <td className="h-9 px-2 text-center text-slate-400">—</td>
                          </tr>
                        ))}

                      {expandedBatchIds.has(batch.id) &&
                        sortBatchItemsByAppliedAsc(batch.items || []).flatMap((item, itemIdx) => {
                          const officeStats =
                            item.category === 'OFFICE_SUPPLIES'
                              ? getOfficeQuoteReceiveStats(item)
                              : null;
                          const direct = isCustomerDirectShip(item);
                          const dispatched = isVendorDispatched(item.options || {});

                          if (item.category === 'OFFICE_SUPPLIES') {
                            const editing = officeEditRequestId === item.id;
                            const displayLines = editing
                              ? officeEditDrafts
                              : officeStats?.lines || [];
                            const lineRows =
                              displayLines.length > 0
                                ? displayLines
                                : editing
                                  ? []
                                  : [
                                      {
                                        lineNo: 0,
                                        code: '',
                                        productName: '(견적 품목 없음 — 강제수정으로 추가)',
                                        unitPrice: 0,
                                        qty: 0,
                                        supplyPrice: 0,
                                      } as OfficeQuoteLine,
                                    ];

                            /** 제목 행: 신청 관리용 제목 1줄 + 원문확인 */
                            const titleRow = (
                              <tr
                                key={`${item.id}-office-title`}
                                className="h-12 bg-slate-50/80 hover:bg-slate-100/80 text-[11px] font-medium text-slate-700 border-y border-slate-200"
                              >
                                <td className="px-2 text-center border-l-4 border-l-blue-500 bg-slate-100/70">
                                  <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                                    {itemIdx + 1}
                                  </span>
                                </td>
                                <td
                                  className="px-2 text-left font-mono text-slate-900 tabular-nums whitespace-nowrap truncate bg-slate-50/80"
                                  title={item.postNumber}
                                >
                                  {item.postNumber}
                                </td>
                                <td className="px-1 text-left text-slate-800 whitespace-nowrap tabular-nums bg-slate-50/80">
                                  {getKSTDateString(item.createdAt)}
                                </td>
                                <td
                                  className="px-2 text-left min-w-0 border-r border-slate-200 bg-slate-50/80"
                                  title={[item.title, item.userName]
                                    .filter(Boolean)
                                    .join(' / ')}
                                >
                                  <div className="flex items-center justify-between gap-1.5 min-w-0">
                                    <span className="truncate min-w-0 flex-1 font-medium text-slate-800">
                                      {item.title || '-'}
                                    </span>
                                    <span className="shrink-0 max-w-[3.75rem] text-right truncate text-slate-800">
                                      {item.userName || '-'}
                                    </span>
                                  </div>
                                </td>
                                <td
                                  colSpan={orderProgressColSpan}
                                  className="px-2 text-center text-[10px] font-medium text-slate-400 border-r border-slate-300 bg-slate-50/80"
                                >
                                  견적 {lineRows.length}품목 ↓
                                </td>
                                <td className="px-1 text-center bg-slate-50/80">
                                  {direct ? (
                                    <span className="text-[10px] font-medium text-indigo-600 whitespace-nowrap">
                                      고객사 직발송
                                    </span>
                                  ) : !dispatched ? (
                                    <span className="text-[10px] font-medium text-slate-300 whitespace-nowrap">
                                      -
                                    </span>
                                  ) : officeStats?.allReceived ? (
                                    <span className="text-[10px] font-medium text-slate-800 whitespace-nowrap">
                                      수령완료
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-medium text-red-600 whitespace-nowrap">
                                      수령 {officeStats?.receivedCount || 0}/
                                      {officeStats?.lines.length || 0}
                                    </span>
                                  )}
                                </td>
                                <td className="px-2 text-center text-slate-300 border-r border-slate-300 bg-slate-50/80">
                                  —
                                </td>
                                <td className="px-2 text-center text-slate-300 bg-slate-50/80">
                                  —
                                </td>
                              </tr>
                            );

                            const mapped = lineRows.map((line, lineIdx) => {
                              const lineReceived =
                                line.lineNo > 0 &&
                                isOfficeQuoteLineReceived(item, line.lineNo);
                              return (
                                <tr
                                  key={`${item.id}-q${editing ? `e${lineIdx}` : line.lineNo}`}
                                  className={`h-12 bg-white hover:bg-slate-50/90 text-[11px] font-medium text-slate-700 border-y border-slate-100 ${
                                    editing ? 'bg-amber-50/40' : ''
                                  }`}
                                >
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
                                    colSpan={orderProgressColSpan}
                                    className="px-2 text-left border-r border-slate-300 bg-slate-50/50"
                                    title={
                                      [line.code, line.productName].filter(Boolean).join(' · ') ||
                                      ''
                                    }
                                  >
                                    {editing ? (
                                      <div className="flex items-center gap-2 min-w-0">
                                        <input
                                          type="text"
                                          value={line.code || ''}
                                          onChange={(e) => {
                                            const v = e.target.value;
                                            setOfficeEditDrafts((prev) =>
                                              prev.map((row, i) =>
                                                i === lineIdx ? { ...row, code: v } : row
                                              )
                                            );
                                          }}
                                          className="w-[6.5rem] shrink-0 rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] font-mono outline-none"
                                          placeholder="코드"
                                          title="견적서 코드번호"
                                        />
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
                                                        (row.unitPrice || 0) > 0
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
                                          className="shrink-0 px-2 py-0.5 text-[9px] font-medium rounded text-rose-600 bg-rose-50 border border-rose-200"
                                        >
                                          삭제
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="truncate flex-1 min-w-0">
                                          {line.lineNo > 0 && (
                                            <span className="text-[10px] text-slate-400 font-mono mr-1">
                                              #{line.lineNo}
                                            </span>
                                          )}
                                          {String(line.code || '').trim() ? (
                                            <span
                                              className="inline-block max-w-[7rem] truncate align-bottom text-[11px] font-mono font-medium text-indigo-700 mr-1.5"
                                              title={`코드 ${line.code}`}
                                            >
                                              {line.code}
                                            </span>
                                          ) : null}
                                          <span title={line.productName || ''}>
                                            {line.productName || '-'}
                                          </span>
                                        </span>
                                        {line.qty > 0 && (
                                          <span className="shrink-0 text-[10px] font-medium text-slate-500 tabular-nums">
                                            {line.qty}개
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-1 text-center bg-slate-50/50">
                                    {editing ? (
                                      <span className="text-[10px] font-medium text-amber-700">
                                        수정중
                                      </span>
                                    ) : (
                                      (() => {
                                        if (direct) {
                                          return (
                                            <span className="text-[10px] font-medium text-indigo-600 whitespace-nowrap">
                                              고객사 직발송
                                            </span>
                                          );
                                        }
                                        if (
                                          !dispatched &&
                                          item.status !== PRODUCTION_STATUS.VERIFIED
                                        ) {
                                          return (
                                            <span className="text-[10px] font-medium text-slate-400 whitespace-nowrap">
                                              발주완료 대기
                                            </span>
                                          );
                                        }
                                        if (line.lineNo <= 0) {
                                          return (
                                            <span className="text-[10px] font-medium text-slate-400">
                                              —
                                            </span>
                                          );
                                        }
                                        if (lineReceived) {
                                          return (
                                            <button
                                              type="button"
                                              disabled={!canAct}
                                              title={
                                                '클릭 시 이 품목 수령 해제'
                                              }
                                              onClick={() =>
                                                handleConfirmReceiveLine(item, line, false, batch)
                                              }
                                              className={`px-2.5 py-1 text-[10px] font-medium rounded-lg whitespace-nowrap ${
                                                canAct
                                                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                                                  : DISABLED_ACTION_BTN
                                              }`}
                                            >
                                              ✓ 수령
                                            </button>
                                          );
                                        }
                                        return (
                                          <button
                                            type="button"
                                            disabled={!canAct}
                                            title={
                                              '이 품목 수령 체크'
                                            }
                                            onClick={() =>
                                              handleConfirmReceiveLine(item, line, true, batch)
                                            }
                                            className={`px-2.5 py-1 text-[10px] font-medium rounded-lg whitespace-nowrap ${
                                              canAct
                                                ? 'bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-300'
                                                : DISABLED_ACTION_BTN
                                            }`}
                                          >
                                            수령
                                          </button>
                                        );
                                      })()
                                    )}
                                  </td>
                                  <td className="px-2 text-center text-slate-300 border-r border-slate-300 bg-slate-50/50">
                                    —
                                  </td>
                                  <td className="px-2 text-center text-slate-300 bg-slate-50/50">
                                    —
                                  </td>
                                </tr>
                              );
                            });

                            const footer: React.ReactElement[] = [];
                            if (editing) {
                              footer.push(
                                <tr key={`${item.id}-office-edit-bar`} className="bg-amber-50/70">
                                  <td
                                    colSpan={tableColCount}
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
                                        className="px-2.5 py-1 text-[10px] font-medium rounded-lg bg-white border border-amber-300 text-amber-900 hover:bg-amber-100"
                                      >
                                        + 항목 추가
                                      </button>
                                      <button
                                        type="button"
                                        disabled={officeEditSaving}
                                        onClick={cancelOfficeForceEdit}
                                        className="px-2.5 py-1 text-[10px] font-medium rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"
                                      >
                                        취소
                                      </button>
                                      <button
                                        type="button"
                                        disabled={officeEditSaving || !canAct}
                                        onClick={() => saveOfficeForceEdit(item)}
                                        className="px-2.5 py-1 text-[10px] font-medium rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
                                      >
                                        {officeEditSaving ? '저장 중…' : '저장'}
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            } else {
                              footer.push(
                                <tr key={`${item.id}-office-tools`} className="bg-slate-50/80">
                                  <td
                                    colSpan={tableColCount}
                                    className="px-3 py-2 border-l-4 border-l-blue-500"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <button
                                        type="button"
                                        disabled={!canAct}
                                        title={
                                          '견적 품목 강제 수정·삭제·추가'
                                        }
                                        onClick={() => beginOfficeForceEdit(item)}
                                        className={`px-2.5 py-1 text-[10px] font-medium rounded-lg whitespace-nowrap ${
                                          canAct
                                            ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                                            : DISABLED_ACTION_BTN
                                        }`}
                                      >
                                        강제수정모드
                                      </button>
                                      <div className="flex flex-wrap items-center gap-2">
                                        {!officeStats?.allReceived &&
                                        dispatched &&
                                        !direct &&
                                        item.status !== PRODUCTION_STATUS.VERIFIED ? (
                                          <>
                                            <span className="text-[10px] font-medium text-emerald-800">
                                              견적 수령 {officeStats?.receivedCount || 0}/
                                              {officeStats?.lines.length || 0}품목
                                            </span>
                                            <button
                                              type="button"
                                              disabled={!canAct}
                                              title={
                                                '남은 품목 포함 전체 수령확정'
                                              }
                                              onClick={() => handleConfirmReceive(item, batch)}
                                              className={`px-2.5 py-1 text-[10px] font-medium rounded-lg whitespace-nowrap ${
                                                canAct
                                                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                                  : DISABLED_ACTION_BTN
                                              }`}
                                            >
                                              전체 수령확정
                                            </button>
                                          </>
                                        ) : officeStats?.allReceived ? (
                                          <span className="text-[10px] font-medium text-slate-800">
                                            견적 {officeStats.lines.length}품목 수령완료
                                            {item.status === PRODUCTION_STATUS.VERIFIED
                                              ? ' · 신청건 수령확정됨'
                                              : ''}
                                          </span>
                                        ) : (
                                          <span className="text-[10px] font-medium text-slate-400">
                                            견적 {officeStats?.lines.length || 0}품목
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              );
                            }

                            return [titleRow, ...mapped, ...footer];
                          }

                          return [
                            <tr
                              key={item.id}
                              className="h-12 bg-slate-50/80 hover:bg-slate-100/80 text-[11px] font-medium text-slate-700 border-y border-slate-200"
                            >
                              <td className="px-2 text-center border-l-4 border-l-blue-500 bg-slate-100/70">
                                <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                                  {itemIdx + 1}
                                </span>
                              </td>
                              <td
                                className="px-2 text-left font-mono text-slate-900 tabular-nums whitespace-nowrap truncate bg-slate-50/80"
                                title={item.postNumber}
                              >
                                {item.postNumber}
                              </td>
                              <td className="px-1 text-left text-slate-800 whitespace-nowrap tabular-nums bg-slate-50/80">
                                {getKSTDateString(item.createdAt)}
                              </td>
                              <td
                                className="px-2 text-left min-w-0 border-r border-slate-200 bg-slate-50/80"
                                title={[item.title, item.userName]
                                  .filter(Boolean)
                                  .join(' / ')}
                              >
                                <div className="flex items-center justify-between gap-1.5 min-w-0">
                                  <span className="truncate min-w-0 flex-1 font-medium text-slate-800">
                                    {item.title || '-'}
                                  </span>
                                  <span className="shrink-0 max-w-[3.75rem] text-right truncate text-slate-800">
                                    {item.userName || '-'}
                                  </span>
                                </div>
                              </td>
                              <td className="px-2 text-center bg-slate-50/80 border-r border-slate-300">
                                <div className="inline-flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setDetailItem(item)}
                                    className="px-2 py-1 text-[10px] font-medium rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200"
                                  >
                                    원문확인
                                  </button>
                                  <span className="text-[9px] font-medium text-slate-400 tabular-nums whitespace-nowrap">
                                    {item.quantity}
                                    {formatQuantityUnit(item)}
                                  </span>
                                </div>
                              </td>
                              <td className="px-2 text-center text-slate-300 bg-slate-50/80">—</td>
                              <td className="px-1 text-center text-slate-300 border-r border-slate-200 bg-slate-50/80">
                                —
                              </td>
                              <td className="px-1 text-center bg-slate-50/80">
                                {(() => {
                                  if (direct) {
                                    return (
                                      <span className="text-[10px] font-medium text-indigo-600 whitespace-nowrap">
                                        고객사 직발송
                                      </span>
                                    );
                                  }
                                  if (item.status === PRODUCTION_STATUS.VERIFIED) {
                                    return (
                                      <span className="text-[10px] font-medium text-slate-800 whitespace-nowrap">
                                        수령완료
                                      </span>
                                    );
                                  }
                                  if (!dispatched) {
                                    return (
                                      <span className="text-[10px] font-medium text-slate-400 whitespace-nowrap">
                                        발주완료 대기
                                      </span>
                                    );
                                  }
                                  return (
                                    <button
                                      type="button"
                                      disabled={!canAct}
                                      title={undefined}
                                      onClick={() => handleConfirmReceive(item, batch)}
                                      className={`px-2.5 py-1 text-[10px] font-medium rounded-lg whitespace-nowrap transition-colors ${
                                        canAct
                                          ? 'bg-emerald-50/80 text-emerald-700 border border-emerald-400 hover:bg-emerald-100'
                                          : DISABLED_ACTION_BTN
                                      }`}
                                    >
                                      수령확정
                                    </button>
                                  );
                                })()}
                              </td>
                              <td className="px-2 text-center text-slate-300 border-r border-slate-300 bg-slate-50/80">
                                —
                              </td>
                              <td className="px-2 text-center text-slate-300 bg-slate-50/80">—</td>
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
            currentPage={batchPage}
            totalPages={totalPages}
            onPageChange={setBatchPage}
          />
        )}
      </div>
      </div>
      </div>

      {emailBatch && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-[2.5rem] shadow-2xl max-w-4xl w-full p-8 space-y-6">
            <div className="border-b border-slate-100 pb-5 space-y-4">
              <div className="w-full min-w-0">
                <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                  📋 그룹웨어 발송용 메일 양식 미리보기
                </h2>
                <p className="text-xs text-slate-500 font-bold mt-2 leading-relaxed">
                  1) 수신 업체를 선택시 본문 자동 반영됩니다.
                  <br />
                  2) 바로가기 클릭시 (제목·본문 복사) + (발주파일 다운로드) + (그룹웨어 메일 창
                  열기) + (발주메일 송부완료 처리) 됩니다.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full">
                <select
                  value={selectedVendorId}
                  onChange={(e) => setSelectedVendorId(e.target.value)}
                  className="bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-black py-2.5 px-3 rounded-xl outline-none focus:ring-2 focus:ring-indigo-300 w-48 cursor-pointer"
                >
                  {vendors.map((vendor) => (
                    <option key={vendor.id} value={vendor.id}>
                      {vendor.label}
                      {vendor.managerName ? ` (${vendor.managerName})` : ''}
                    </option>
                  ))}
                  {vendors.length === 0 && <option value="">등록된 업체 없음</option>}
                </select>
                <button
                  type="button"
                  disabled={!canAct}
                  title={undefined}
                  onClick={() => {
                    setVendorForm(EMPTY_VENDOR_FORM);
                    setIsVendorModalOpen(true);
                  }}
                  className={`px-4 py-2.5 font-black text-xs rounded-xl transition-colors whitespace-nowrap shadow-sm ${
                    canAct
                      ? 'bg-slate-800 text-white hover:bg-slate-900'
                      : DISABLED_ACTION_BTN
                  }`}
                >
                  ⚙️ 업체 관리
                </button>
                <button
                  type="button"
                  disabled={!canAct}
                  title={'로그인 계정별 제목·본문 양식'}
                  onClick={() => {
                    setMailTemplateEditor({
                      subjectTemplate: mailSettings.subjectTemplate,
                      bodyTemplate: mailSettings.bodyTemplate,
                    });
                  }}
                  className={`px-4 py-2.5 font-black text-xs rounded-xl transition-colors whitespace-nowrap shadow-sm ${
                    canAct
                      ? 'bg-slate-800 text-white hover:bg-slate-900'
                      : DISABLED_ACTION_BTN
                  }`}
                >
                  ⚙️ 개인 본문 문구 설정
                </button>
                <button
                  type="button"
                  title="로그인 계정별 그룹웨어 메일 바로가기 주소"
                  onClick={() => {
                    setMailShortcutEditor(
                      resolveProdMailShortcutUrl(mailSettings.mailShortcutUrl)
                    );
                  }}
                  className="px-4 py-2.5 font-black text-xs rounded-xl shadow-sm bg-slate-800 text-white hover:bg-slate-900 transition-colors whitespace-nowrap"
                >
                  ⚙ 그룹웨어 경로설정
                </button>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-black text-slate-500 mb-1.5 ml-1">
                  담당자 이메일
                </label>
                <div className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-black text-slate-800 select-all cursor-text">
                  {activeVendor?.email?.trim() || (
                    <span className="text-slate-400">선택한 업체 이메일이 없습니다.</span>
                  )}
                </div>
              </div>
              <div>
                <label className="block text-xs font-black text-slate-500 mb-1.5 ml-1">
                  메일 제목 (클릭 시 자동 선택)
                </label>
                <div className="w-full min-w-0 overflow-x-auto p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-black text-slate-800 select-all cursor-text whitespace-nowrap">
                  {emailSubject}
                </div>
              </div>
              <div>
                <label className="block text-xs font-black text-slate-500 mb-1.5 ml-1">
                  메일 본문 (클릭 시 자동 선택)
                </label>
                <textarea
                  readOnly
                  rows={10}
                  value={emailBody}
                  className="w-full p-4 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 whitespace-pre-wrap resize-none focus:outline-none select-all cursor-text"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 mt-2 flex-wrap">
              <button
                type="button"
                onClick={() => setEmailBatch(null)}
                className="px-5 py-2.5 bg-slate-100 font-black text-xs rounded-xl hover:bg-slate-200 text-slate-700 transition-colors"
              >
                닫기
              </button>
              <button
                type="button"
                disabled={mailOpenBusy}
                onClick={() => void handleOpenMailShortcut()}
                title="제목·본문 복사 + 발주파일 다운로드 후 그룹웨어 메일 창 열기"
                className="px-6 py-2.5 bg-indigo-600 text-white font-black text-xs rounded-xl hover:bg-indigo-700 shadow-md transition-colors disabled:opacity-60"
              >
                {mailOpenBusy
                  ? '준비 중…'
                  : '전체복사 / 발주확정 / 그룹웨어 메일 바로가기 ↗'}
              </button>
            </div>
          </div>
        </div>
      )}

      {groupwareApprovalEditor != null && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 className="text-base font-medium text-slate-900">그룹웨어 결재 바로가기 경로 설정</h3>
            <p className="mt-2 text-[11px] font-medium leading-relaxed text-slate-500">
              개인별로 그룹웨어 결재 기안 경로를 설정하세요. 본인 계정에만 저장됩니다.
              <br />
              <span className="text-indigo-600">
                그룹웨어 전자결재 &gt; 공통 기안문서 (template_key=66)
              </span>
            </p>
            <input
              type="text"
              value={groupwareApprovalEditor}
              onChange={(e) => setGroupwareApprovalEditor(e.target.value)}
              className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-indigo-400"
              placeholder={DEFAULT_PROD_GROUPWARE_APPROVAL_URL}
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGroupwareApprovalEditor(null)}
                className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-medium text-slate-600"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleSaveGroupwareApproval()}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white"
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}

      {mailShortcutEditor != null && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 className="text-base font-black text-slate-900">그룹웨어 경로설정</h3>
            <p className="mt-2 text-[11px] font-bold leading-relaxed text-slate-500">
              기본 경로가 이미 들어 있습니다. 전체 URL을 붙여넣어도{' '}
              <span className="text-slate-700">token·currentemail은 저장 시 자동 제거</span>
              됩니다. (token은 세션용, 메일은 열 때 로그인 계정으로 붙입니다.)
              이 계정에만 저장되며, 비우면 기본 주소로 저장됩니다.
            </p>
            <input
              type="text"
              value={mailShortcutEditor}
              onChange={(e) => setMailShortcutEditor(e.target.value)}
              className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-800 outline-none focus:border-indigo-400"
              placeholder={DEFAULT_PROD_MAIL_SHORTCUT_URL}
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMailShortcutEditor(null)}
                className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-black text-slate-600"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleSaveMailShortcut}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-black text-white"
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}

      {isVendorModalOpen && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center z-[60] p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-[2.5rem] shadow-2xl max-w-5xl w-full p-8 space-y-6">
            <div className="border-b border-slate-100 pb-4 flex justify-between items-center">
              <div>
                <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                  ⚙️ 외주업체 마스터 데이터 관리
                </h2>
                <p className="text-xs text-slate-500 font-bold mt-1">
                  제작물 외주 협력사 정보를 관리합니다.
                </p>
              </div>
              {vendorForm.id && (
                <span className="bg-amber-100 text-amber-800 text-[11px] font-black px-3 py-1 rounded-lg animate-pulse">
                  ✏️ 현재 업체 정보 수정 중
                </span>
              )}
            </div>

            <div
              className={`flex flex-wrap gap-2 items-end p-4 rounded-2xl border transition-all ${
                vendorForm.id ? 'bg-amber-50/50 border-amber-200' : 'bg-slate-50 border-slate-200'
              }`}
            >
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[10px] font-black text-slate-500 mb-1 ml-1">
                  업체명
                </label>
                <input
                  type="text"
                  value={vendorForm.label}
                  onChange={(e) => setVendorForm({ ...vendorForm, label: e.target.value })}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs font-bold outline-none bg-white"
                  placeholder="업체명을 작성하세요"
                />
              </div>
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[10px] font-black text-slate-500 mb-1 ml-1">
                  담당자명/직급
                </label>
                <input
                  type="text"
                  value={vendorForm.managerName}
                  onChange={(e) => setVendorForm({ ...vendorForm, managerName: e.target.value })}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs font-bold outline-none bg-white"
                  placeholder="ex) 홍길동 팀장 / 담당자"
                />
              </div>
              <div className="flex-1 min-w-[160px]">
                <label className="block text-[10px] font-black text-slate-500 mb-1 ml-1">
                  이메일
                </label>
                <input
                  type="email"
                  value={vendorForm.email}
                  onChange={(e) => setVendorForm({ ...vendorForm, email: e.target.value })}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs font-bold outline-none bg-white"
                  placeholder="print@..."
                />
              </div>
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[10px] font-black text-slate-500 mb-1 ml-1">
                  비고
                </label>
                <input
                  type="text"
                  value={vendorForm.items}
                  onChange={(e) => setVendorForm({ ...vendorForm, items: e.target.value })}
                  className="w-full p-2 border border-slate-300 rounded-lg text-xs font-bold outline-none bg-white"
                  placeholder="자유 기재"
                />
              </div>
              <div className="flex gap-1">
                {vendorForm.id ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setVendorForm(EMPTY_VENDOR_FORM)}
                      className="px-3 py-2 h-[34px] bg-slate-200 text-slate-700 font-black text-xs rounded-lg hover:bg-slate-300"
                    >
                      취소
                    </button>
                    <button
                      type="button"
                      onClick={handleUpdateVendor}
                      className="px-4 py-2 h-[34px] bg-amber-500 text-white font-black text-xs rounded-lg hover:bg-amber-600 shadow-sm"
                    >
                      수정 완료
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleCreateVendor}
                    className="px-5 py-2 h-[34px] bg-indigo-600 text-white font-black text-xs rounded-lg hover:bg-indigo-700 shadow-sm"
                  >
                    신규 등록
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-80 overflow-y-auto border border-slate-200 rounded-2xl isolate">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 text-slate-600 font-black tracking-widest sticky top-0 z-10 shadow-[0_1px_0_0_rgb(226,232,240)]">
                  <tr>
                    <th className="py-2 px-3 pl-4 bg-slate-100">업체명</th>
                    <th className="py-2 px-3 bg-slate-100">담당자</th>
                    <th className="py-2 px-3 bg-slate-100">이메일</th>
                    <th className="py-2 px-3 bg-slate-100">비고</th>
                    <th className="py-2 px-3 text-center pr-4 bg-slate-100">제어 기능</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-bold text-slate-700">
                  {vendors.map((v) => (
                    <tr
                      key={v.id}
                      className={`hover:bg-slate-50 ${vendorForm.id === v.id ? 'bg-amber-50/40' : ''}`}
                    >
                      <td className="py-1.5 px-3 pl-4 font-black text-slate-900">{v.label}</td>
                      <td className="py-1.5 px-3">{v.managerName || '-'}</td>
                      <td className="py-1.5 px-3 font-mono text-slate-500">{v.email || '-'}</td>
                      <td
                        className="py-1.5 px-3 text-slate-500 max-w-[180px] truncate"
                        title={v.items || ''}
                      >
                        {v.items || <span className="text-slate-300">-</span>}
                      </td>
                      <td className="py-1.5 px-3 pr-4 text-center">
                        <div className="flex justify-center gap-1">
                          <button
                            type="button"
                            disabled={!canAct}
                            title={undefined}
                            onClick={() => {
                              setVendorForm({
                                id: v.id,
                                label: v.label || '',
                                managerName: v.managerName || '',
                                email: v.email || '',
                                items: v.items || '',
                              });
                            }}
                            className={`px-2.5 py-1 rounded-md text-[10px] border ${
                              canAct
                                ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                                : DISABLED_ACTION_BTN
                            }`}
                          >
                            ✏️ 수정
                          </button>
                          <button
                            type="button"
                            disabled={!(isSeedVendor(v) ? canDeleteLv1 : canAct)}
                            title={
                              isSeedVendor(v)
                                ? canDeleteLv1
                                  ? undefined
                                  : '시드 업체 삭제는 LV_1 권한 필요'
                                : undefined
                            }
                            onClick={() => handleDeleteVendor(v)}
                            className={`px-2.5 py-1 rounded-md text-[10px] border ${
                              (isSeedVendor(v) ? canDeleteLv1 : canAct)
                                ? 'border-rose-200 text-rose-600 hover:bg-rose-50'
                                : DISABLED_ACTION_BTN
                            }`}
                          >
                            {isSeedVendor(v) ? '삭제(LV_1)' : '삭제'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {vendors.length === 0 && (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-slate-400">
                        등록된 업체가 없습니다.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={!canAct}
                title={!canAct ? '편집 권한(Edit)이 필요합니다.' : undefined}
                onClick={async () => {
                  if (!canAct) return;
                  if (
                    !confirm(
                      '시드 기본 외주업체(아트로릭·한생미디어 3종·드림디포) 중 없거나 삭제된 항목만 다시 채웁니다.\n이미 있는 업체 값은 변경되지 않습니다. 계속할까요?'
                    )
                  ) {
                    return;
                  }
                  try {
                    const res = await fetch('/api/production/custom/admin/vendors', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ action: 'restore-seeds' }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(data.message || '시드 업체 복구 실패');
                    alert(data.message || '시드 업체 복구 완료');
                    await fetchVendors();
                  } catch (error: any) {
                    alert(error.message || '시드 업체 복구 실패');
                  }
                }}
                className={`px-3 py-2 text-[10px] font-black rounded-xl border ${
                  canAct
                    ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                    : DISABLED_ACTION_BTN
                }`}
              >
                시드 항목 복구(Edit)
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsVendorModalOpen(false);
                  setVendorForm(EMPTY_VENDOR_FORM);
                }}
                className="px-6 py-2.5 bg-slate-900 text-white font-black text-xs rounded-xl hover:bg-black transition-colors"
              >
                닫기 및 적용
              </button>
            </div>
          </div>
        </div>
      )}

      {mailTemplateEditor && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl space-y-4">
            <div>
              <h3 className="text-base font-black text-slate-900">개인 메일 본문 설정</h3>
              <p className="mt-2 text-[11px] font-bold leading-relaxed text-slate-500">
                제목·본문 양식은 로그인 계정별로 저장됩니다. 플레이스홀더:{' '}
                {'{{BATCH_NO}}'}(묶음번호), {'{{COUNT}}'}(건수),{' '}
                {'{{VENDOR_NAME}}'}(업체명), {'{{VENDOR_MANAGER}}'}(담당자),{' '}
                {'{{DEPT_NAME}}'}(로그인 부서), {'{{SENDER_NAME}}'}(로그인 이름),{' '}
                {'{{CATEGORY}}'}(현판/제본/제작물),{' '}
                {'{{SHIPPING_ADDRESS}}'}(실배송지)
                <br />
                사무문구류는 견적서 전용 기본 본문을 사용합니다.
              </p>
            </div>
            <div>
              <label className="block text-[10px] font-black text-slate-500 mb-1">제목 양식</label>
              <input
                type="text"
                value={mailTemplateEditor.subjectTemplate}
                onChange={(e) =>
                  setMailTemplateEditor({
                    ...mailTemplateEditor,
                    subjectTemplate: e.target.value,
                  })
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-800 outline-none focus:border-indigo-400"
              />
            </div>
            <div>
              <label className="block text-[10px] font-black text-slate-500 mb-1">본문 양식</label>
              <textarea
                rows={12}
                value={mailTemplateEditor.bodyTemplate}
                onChange={(e) =>
                  setMailTemplateEditor({
                    ...mailTemplateEditor,
                    bodyTemplate: e.target.value,
                  })
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-800 outline-none focus:border-indigo-400 whitespace-pre-wrap"
              />
            </div>
            <div className="flex justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  setMailTemplateEditor({
                    subjectTemplate: DEFAULT_PROD_MAIL_SUBJECT,
                    bodyTemplate: DEFAULT_PROD_MAIL_BODY,
                  })
                }
                className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-black text-slate-600"
              >
                기본값 불러오기
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setMailTemplateEditor(null)}
                  className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-black text-slate-600"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleSaveMailTemplates}
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-black text-white"
                >
                  저장
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {dispatchModalBatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-fade-in backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 space-y-4 animate-scale-up">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-black text-slate-800 flex items-center gap-2">
                <span>📅</span>
                <span>발주완료일을 기록합니다.</span>
              </h3>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                실제 메일 발송일 등 발주 요청일을 입력하세요.<br />
                기본값은 오늘(Today)이며 달력에서 변경할 수 있습니다.
              </p>
            </div>

            <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200/80 space-y-2">
              <div
                className="font-mono font-bold text-indigo-700 text-xs sm:text-[13px] break-all leading-snug tracking-tight"
                title={dispatchModalBatch.id}
              >
                {formatBatchListLabel(
                  dispatchModalBatch.id,
                  batchLabelOpts(getBatchLabelKind(dispatchModalBatch, activeCategory))
                )}
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600 pt-2 border-t border-slate-200/70">
                <span className="font-bold text-slate-500">수량 / 건수:</span>
                <span className="font-bold text-slate-800">
                  총 {dispatchModalBatch.totalQuantity}개 ({dispatchModalBatch.items?.length || 0}건)
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-black text-slate-700">
                  날짜:
                </label>
                <button
                  type="button"
                  onClick={() => setDispatchDateInput(getKSTDateString())}
                  className="text-[11px] font-bold text-blue-600 hover:text-blue-800 hover:underline"
                >
                  오늘(Today)로 설정
                </button>
              </div>
              <input
                type="date"
                value={dispatchDateInput}
                onChange={(e) => setDispatchDateInput(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono font-bold text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 shadow-sm"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDispatchModalBatch(null)}
                disabled={dispatchSubmitting}
                className="rounded-xl bg-slate-100 hover:bg-slate-200 px-4 py-2 text-xs font-black text-slate-600 transition-colors"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleConfirmDispatch}
                disabled={dispatchSubmitting}
                className="rounded-xl bg-blue-600 hover:bg-blue-700 px-5 py-2 text-xs font-black text-white shadow-sm transition-colors disabled:opacity-50 flex items-center gap-1.5"
              >
                {dispatchSubmitting ? '저장 중...' : '확인'}
              </button>
            </div>
          </div>
        </div>
      )}

      {actionMenu &&
        createPortal(
          <div
            ref={actionMenuRef}
            style={{ top: actionMenu.top, left: actionMenu.left }}
            className="fixed z-[500] w-[220px] rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-left"
          >
            {(() => {
              const menuBatch = batches.find((b) => b.id === actionMenu.id);
              const dispatchedLocked = menuBatch
                ? getBatchDispatchState(menuBatch).allDispatched
                : true;
              const canRestore =
                canAct &&
                menuBatch?.status === PRODUCTION_STATUS.ORDERED &&
                !dispatchedLocked;
              return (
                <button
                  type="button"
                  disabled={!canRestore}
                  title={
                    dispatchedLocked
                      ? '발주메일 송부완료를 먼저 취소해야 신청대기판으로 복구할 수 있습니다'
                      : '묶음 해제 후 신청대기판으로 복구'
                  }
                  className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40 disabled:text-slate-400 disabled:hover:bg-white whitespace-nowrap"
                  onClick={() => {
                    setActionMenu(null);
                    if (!menuBatch || !canRestore) return;
                    void handleCancelBatch(menuBatch);
                  }}
                >
                  ↺ 신청대기판 복구
                </button>
              );
            })()}
          </div>,
          document.body
        )}

      {detailItem && (
        <ProductionRequestDetailModal
          item={detailItem as any}
          onClose={() => setDetailItem(null)}
          allowEdit={false}
        />
      )}
    </>
  );
}
