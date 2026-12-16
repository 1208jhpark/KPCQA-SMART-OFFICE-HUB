'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  BatchShippingApplyScope,
  BatchShippingInput,
  buildProductionShippingAddress,
  filterSelectableProductionCompanyAddresses,
  resolveDeliveryMode,
  validateBatchShippingInput,
} from '@/lib/production-shipping';
import {
  displaySignValidPeriod,
  formatJebonCertPhaseForDisplay,
  formatPrintItemInfoSpec,
} from '@/lib/production-sign-excel';
import { formatKrPhoneInput } from '@/lib/format-kr-phone';

type CompanyAddressRow = {
  id: string;
  label: string;
  zipCode: string;
  addressKo: string;
  addressDetailKo?: string;
  isActive?: boolean;
};

export type BatchShippingSubmitPayload = {
  shipping: BatchShippingInput;
  scope: BatchShippingApplyScope;
};

type Props = {
  open: boolean;
  title?: string;
  description?: string;
  /** 적용 범위 선택 UI (발주·검수 묶음 배송지) */
  showApplyScope?: boolean;
  totalCount?: number;
  unenteredCount?: number;
  enteredCount?: number;
  /** @deprecated 호환용 */
  totalJebonCount?: number;
  /** @deprecated 호환용 */
  deferredCount?: number;
  saving?: boolean;
  submitLabel?: string;
  /**
   * 최근 입력정보 저장 키 분류
   * — 현판 / 제본 / 기타제작 / 사무문구 각각 분리
   */
  categoryScope?: string;
  /**
   * default: 전사·고객사·신규검색 버튼
   * companySelect: 신청폼 사무용품과 동일 — 전사 공통주소 드롭다운(+자동) · 최근불러오기 유지
   */
  addressLoadMode?: 'default' | 'companySelect';
  /** 모달 오픈 시 수령인·연락처(내선) 기본값 — 발주 버튼 누른 로그인 사용자 */
  defaultReceiverName?: string;
  defaultReceiverPhone?: string;
  /**
   * 추가 상세주소 기본값 (예: 한국생산성본부인증원 + 소속명)
   * — 전사주소 상세와 별도 입력란으로 표시 후 제출 시 합침
   */
  defaultDetailExtra?: string;
  /**
   * 단일발주 전용 — 원문 세부명세·배송모드 안내 표시
   * (묶음발주 적용범위 UI와 분리)
   */
  reviewSnapshot?: {
    postNumber?: string;
    category?: string;
    title?: string;
    quantity?: number;
    userName?: string;
    options?: Record<string, unknown> | null;
  } | null;
  /**
   * 묶음발주 — 현판·제본·기타제작 세부명세를 프로젝트(행) 단위 표로 한눈에 표시
   */
  batchReviewItems?: Array<{
    id?: string;
    postNumber?: string;
    userName?: string;
    category?: string;
    quantity?: number;
    options?: Record<string, unknown> | null;
  }> | null;
  onClose: () => void;
  onSubmit: (payload: BatchShippingSubmitPayload) => void | Promise<void>;
};

function signSpecCells(opts: Record<string, any>) {
  const plate = opts.plateMasterInfo as { label?: string; size?: string } | undefined;
  const project = String(opts.certType || '').includes('ISO')
    ? opts.isoCompanyName
    : opts.projectName;
  const cell = (v: unknown) => {
    const s = String(v ?? '').trim();
    return s || '-';
  };
  return {
    certType: cell(opts.certType),
    certLevel: cell(opts.certLevel),
    plate: plate ? `${plate.label || '-'} (${plate.size || '-'})` : '-',
    project: cell(project),
    certNumber: cell(opts.certNumber),
    validPeriod: cell(displaySignValidPeriod(opts.formattedValidPeriod)),
  };
}

/** 기타제작 명세 한 줄 — apply/상세 순서 */
function printSpecCells(opts: Record<string, any>, quantity?: number) {
  const cell = (v: unknown) => {
    const s = String(v ?? '').trim();
    return s || '-';
  };
  const info = opts.printItemMasterInfo as
    | { unitLabel?: string; isCustom?: boolean }
    | undefined;
  const unitRaw = String(info?.unitLabel || '').trim();
  const unit = unitRaw.replace(/\([^)]*\)/g, '').trim() || unitRaw || 'EA';
  const qty =
    quantity != null && Number.isFinite(Number(quantity))
      ? `${Number(quantity)}${unit}`
      : '-';
  let extra = '-';
  const rawCustom = opts.customRequests;
  if (Array.isArray(rawCustom)) {
    const parts = rawCustom
      .map((r: unknown) => {
        if (typeof r === 'string') return r.trim();
        if (r && typeof r === 'object' && 'value' in (r as object)) {
          return String((r as { value?: unknown }).value || '').trim();
        }
        return '';
      })
      .filter(Boolean);
    if (parts.length > 0) extra = parts.join(' · ');
  }
  return {
    item: cell(formatPrintItemInfoSpec(opts)),
    phrase1: cell(opts.printItemDetails),
    phrase2: cell(opts.printDeliveryDetails),
    qty,
    extra,
  };
}

/** 제본 명세 한 줄 — apply 순서·간결값 */
function jebonSpecCells(opts: Record<string, any>) {
  const cell = (v: unknown) => {
    const s = String(v ?? '').trim();
    return s || '-';
  };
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
  const sizeBrief = [sizeKind, sizeOnly].filter(Boolean).join(' · ') || '-';
  const coverBrief = cell(opts.coverColor);
  const innerBrief = cell(opts.innerColor);
  return {
    certType: cell(opts.certType),
    certPhase: formatJebonCertPhaseForDisplay(opts.certType, opts.certPhase),
    project: cell(opts.jebonBuildingName || opts.coverName),
    coverDate: cell(opts.formattedCompDate),
    size: sizeBrief,
    cover: coverBrief,
    inner: innerBrief,
    bindMethod: cell(opts.jebonBindMethod),
    printSide: cell(opts.jebonPrintSide),
  };
}

function shippingDestMeta(item: {
  category?: string;
  options?: Record<string, unknown> | null;
}) {
  const opts = (item.options || {}) as Record<string, unknown>;
  const mode = resolveDeliveryMode({ category: item.category, options: opts });
  if (mode === 'HQ_RECEIVE') {
    return { mode: 'HQ_RECEIVE' as const, label: '인증원 수령', address: '' };
  }
  const address = buildProductionShippingAddress({
    shippingZipCode: String(opts.shippingZipCode || ''),
    shippingAddressRoad: String(opts.shippingAddressRoad || ''),
    shippingAddressDetail: String(opts.shippingAddressDetail || ''),
    shippingAddress: String(opts.shippingAddress || ''),
  });
  const receiver = String(opts.receiverName || '').trim();
  const phone = String(opts.receiverPhone || '').trim();
  const detail = [receiver && `수령 ${receiver}`, phone && phone, address]
    .filter(Boolean)
    .join(' · ');
  return {
    mode: 'CUSTOMER_DIRECT' as const,
    label: '실배송지 입력건',
    address: detail || address || '(주소 미입력)',
  };
}

function ShippingDestCell({
  item,
  expanded,
  onToggle,
}: {
  item: { category?: string; options?: Record<string, unknown> | null };
  expanded: boolean;
  onToggle: () => void;
}) {
  const meta = shippingDestMeta(item);
  if (meta.mode === 'HQ_RECEIVE') {
    return (
      <span className="inline-flex items-center font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 whitespace-nowrap">
        인증원 수령
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onToggle}
      title={expanded ? '클릭 시 접기' : '클릭 시 배송지 보기'}
      className="text-left max-w-full"
    >
      <span className="inline-flex items-center font-bold text-sky-800 bg-sky-50 px-1.5 py-0.5 rounded border border-sky-200 whitespace-nowrap hover:bg-sky-100">
        실배송지 입력건{expanded ? '' : ' · 보기'}
      </span>
      {expanded ? (
        <span className="mt-0.5 block text-[10px] font-semibold text-slate-600 leading-snug break-all">
          {meta.address}
        </span>
      ) : null}
    </button>
  );
}

const RECENT_SHIPPING_KEY_PREFIX = 'production-batch-shipping-recent';

const RECENT_SCOPE_LABEL: Record<string, string> = {
  SIGN: '현판',
  JEBON: '제본',
  PRINT: '기타제작',
  OFFICE_SUPPLIES: '사무용품',
  OTHER: '기타',
};

function normalizeRecentScope(categoryId?: string): string {
  const key = String(categoryId || '').trim().toUpperCase();
  if (key === 'SIGN' || key === 'JEBON' || key === 'PRINT' || key === 'OFFICE_SUPPLIES') {
    return key;
  }
  return 'OTHER';
}

function recentShippingStorageKey(categoryId?: string): string {
  return `${RECENT_SHIPPING_KEY_PREFIX}:${normalizeRecentScope(categoryId)}`;
}

const emptyForm = (): BatchShippingInput => ({
  receiverName: '',
  receiverPhone: '',
  shippingZipCode: '',
  shippingAddressRoad: '',
  shippingAddressDetail: '',
  companyAddressLabel: '',
});

function parseRecentShippingRaw(raw: string | null): BatchShippingInput | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BatchShippingInput>;
    const next: BatchShippingInput = {
      receiverName: String(parsed.receiverName || '').trim(),
      receiverPhone: String(parsed.receiverPhone || '').trim(),
      shippingZipCode: String(parsed.shippingZipCode || '').trim(),
      shippingAddressRoad: String(parsed.shippingAddressRoad || '').trim(),
      shippingAddressDetail: String(parsed.shippingAddressDetail || '').trim(),
      companyAddressLabel: String(parsed.companyAddressLabel || '').trim(),
    };
    if (
      !next.receiverName &&
      !next.receiverPhone &&
      !next.shippingZipCode &&
      !next.shippingAddressRoad
    ) {
      return null;
    }
    return next;
  } catch {
    return null;
  }
}

function readRecentShipping(categoryId?: string): BatchShippingInput | null {
  if (typeof window === 'undefined') return null;
  return parseRecentShippingRaw(localStorage.getItem(recentShippingStorageKey(categoryId)));
}

function saveRecentShipping(shipping: BatchShippingInput, categoryId?: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      recentShippingStorageKey(categoryId),
      JSON.stringify({
        receiverName: shipping.receiverName,
        receiverPhone: shipping.receiverPhone,
        shippingZipCode: shipping.shippingZipCode,
        shippingAddressRoad: shipping.shippingAddressRoad,
        shippingAddressDetail: shipping.shippingAddressDetail || '',
        companyAddressLabel: shipping.companyAddressLabel || '',
      })
    );
  } catch {
    /* ignore quota / private mode */
  }
}

export default function ProductionBatchShippingModal({
  open,
  title = '묶음 배송지 일괄 설정',
  description = '선택한 건에 동일한 실배송지를 적용합니다.',
  showApplyScope = false,
  totalCount,
  unenteredCount,
  enteredCount,
  totalJebonCount = 0,
  deferredCount = 0,
  saving = false,
  submitLabel = '배송지 적용',
  categoryScope,
  addressLoadMode = 'default',
  defaultReceiverName = '',
  defaultReceiverPhone = '',
  defaultDetailExtra = '',
  reviewSnapshot = null,
  batchReviewItems = null,
  onClose,
  onSubmit,
}: Props) {
  const total = totalCount ?? totalJebonCount ?? 0;
  const unentered = unenteredCount ?? deferredCount ?? 0;
  const entered = enteredCount ?? Math.max(0, total - unentered);
  const recentScope = normalizeRecentScope(categoryScope);
  const recentScopeLabel = RECENT_SCOPE_LABEL[recentScope] || '기타';
  const useCompanySelect = addressLoadMode === 'companySelect';
  const showDetailExtra = Boolean(String(defaultDetailExtra || '').trim());
  const isSingleReview = Boolean(reviewSnapshot);
  const batchSignRows = useMemo(() => {
    if (isSingleReview) return [];
    const rows = Array.isArray(batchReviewItems) ? batchReviewItems : [];
    return rows.filter((r) => String(r.category || '').toUpperCase() === 'SIGN');
  }, [batchReviewItems, isSingleReview]);
  const batchJebonRows = useMemo(() => {
    if (isSingleReview) return [];
    const rows = Array.isArray(batchReviewItems) ? batchReviewItems : [];
    return rows.filter((r) => String(r.category || '').toUpperCase() === 'JEBON');
  }, [batchReviewItems, isSingleReview]);
  const batchPrintRows = useMemo(() => {
    if (isSingleReview) return [];
    const rows = Array.isArray(batchReviewItems) ? batchReviewItems : [];
    return rows.filter((r) => String(r.category || '').toUpperCase() === 'PRINT');
  }, [batchReviewItems, isSingleReview]);
  const singleOpts = (reviewSnapshot?.options || {}) as Record<string, any>;
  const singleCategory = String(reviewSnapshot?.category || '').toUpperCase();
  const singleDeliveryMode = reviewSnapshot
    ? resolveDeliveryMode({
        category: reviewSnapshot.category,
        options: singleOpts,
      })
    : null;
  const singleIsHqReceive = singleDeliveryMode === 'HQ_RECEIVE';
  /** 인증원 수령(미입력) 건이 있을 때만 주소 선택·입력 UI 표시 */
  const showAddressEditor = isSingleReview
    ? singleIsHqReceive
    : unentered > 0;

  const [form, setForm] = useState<BatchShippingInput>(emptyForm());
  /** 건물·층 상세와 별도: 기관명+소속 등 */
  const [detailExtra, setDetailExtra] = useState('');
  const [companyAddresses, setCompanyAddresses] = useState<CompanyAddressRow[]>([]);
  const [selectedCompanyAddressId, setSelectedCompanyAddressId] = useState('');
  const [selectedSourceLabel, setSelectedSourceLabel] = useState('');
  const [applyScope, setApplyScope] = useState<BatchShippingApplyScope>('deferred');
  const [showCompanyAddrPicker, setShowCompanyAddrPicker] = useState(false);
  const [showMarketingClientPicker, setShowMarketingClientPicker] = useState(false);
  const [marketingClients, setMarketingClients] = useState<any[]>([]);
  const [marketingClientSearch, setMarketingClientSearch] = useState('');
  const [marketingClientsLoading, setMarketingClientsLoading] = useState(false);
  const [hasRecentShipping, setHasRecentShipping] = useState(false);
  /** 실배송지 입력건 행 — 클릭 시 주소 펼침 */
  const [expandedShipKeys, setExpandedShipKeys] = useState<Set<string>>(() => new Set());

  const toggleShipExpand = (key: string) => {
    setExpandedShipKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const mergeDetail = (building: string | undefined, extra: string) =>
    [String(building || '').trim(), String(extra || '').trim()].filter(Boolean).join(' ');

  const formWithMergedDetail = (): BatchShippingInput => ({
    ...form,
    shippingAddressDetail: mergeDetail(form.shippingAddressDetail, detailExtra),
  });

  const activeCompanyAddresses = useMemo(
    () => filterSelectableProductionCompanyAddresses(companyAddresses),
    [companyAddresses]
  );

  const filteredMarketingClients = useMemo(() => {
    const q = marketingClientSearch.trim().toLowerCase();
    if (!q) return marketingClients;
    return marketingClients.filter((c) =>
      String(c?.name || '')
        .toLowerCase()
        .includes(q)
    );
  }, [marketingClients, marketingClientSearch]);

  useEffect(() => {
    if (!open) return;
    const name = String(defaultReceiverName || '').trim();
    const phone = String(defaultReceiverPhone || '').trim();
    const extra = String(defaultDetailExtra || '').trim();
    setForm({
      ...emptyForm(),
      ...(name ? { receiverName: name } : {}),
      ...(phone ? { receiverPhone: phone } : {}),
    });
    setDetailExtra(extra);
    setSelectedCompanyAddressId('');
    setSelectedSourceLabel('');
    setApplyScope(unentered > 0 ? 'deferred' : 'all');
    setExpandedShipKeys(new Set());
    setShowCompanyAddrPicker(false);
    setShowMarketingClientPicker(false);
    setHasRecentShipping(Boolean(readRecentShipping(recentScope)));
    fetch(`/api/asset/businesscard/master/addresses?t=${Date.now()}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : []))
      .then((rows) => setCompanyAddresses(Array.isArray(rows) ? rows : []))
      .catch(() => setCompanyAddresses([]));
  }, [open, unentered, recentScope, defaultReceiverName, defaultReceiverPhone, defaultDetailExtra]);

  /** companySelect: 주소 비어 있으면 첫 전사 공통주소 자동 적용 */
  useEffect(() => {
    if (!open || !useCompanySelect) return;
    if (selectedCompanyAddressId) return;
    if (form.shippingZipCode?.trim()) return;
    if (activeCompanyAddresses.length === 0) return;
    applyCompanyAddress(activeCompanyAddresses[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 모달 오픈 시 최초 자동 채움
  }, [
    open,
    useCompanySelect,
    activeCompanyAddresses,
    selectedCompanyAddressId,
    form.shippingZipCode,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const scriptId = 'kakao-postcode-script-production-batch';
    if (!document.getElementById(scriptId)) {
      const script = document.createElement('script');
      script.id = scriptId;
      script.src = '//t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
      script.async = true;
      document.head.appendChild(script);
    }
  }, []);

  if (!open) return null;

  const openPostcode = () => {
    if (typeof window !== 'undefined' && (window as any).daum?.Postcode) {
      new (window as any).daum.Postcode({
        oncomplete: (data: any) => {
          setSelectedCompanyAddressId('');
          setSelectedSourceLabel('신규 검색');
          setForm((prev) => ({
            ...prev,
            shippingZipCode: data.zonecode,
            shippingAddressRoad: data.roadAddress || data.address,
            shippingAddressDetail: '',
            companyAddressLabel: '',
          }));
        },
      }).open();
    } else {
      alert('주소 검색 엔진을 로드 중입니다. 잠시 후 다시 클릭해 주세요.');
    }
  };

  const applyCompanyAddress = (addrId: string) => {
    setSelectedCompanyAddressId(addrId);
    if (!addrId) return;
    const target = companyAddresses.find((a) => a.id === addrId);
    if (!target) return;
    setSelectedSourceLabel(target.label);
    setForm((prev) => ({
      ...prev,
      shippingZipCode: target.zipCode || '',
      shippingAddressRoad: target.addressKo || '',
      shippingAddressDetail: String(target.addressDetailKo || '').trim(),
      companyAddressLabel: target.label,
    }));
    setShowCompanyAddrPicker(false);
  };

  const openCompanyAddrPicker = () => {
    const active = filterSelectableProductionCompanyAddresses(companyAddresses);
    if (active.length === 0) {
      return alert('명함에 등록된 전사 공통 주소가 없습니다.');
    }
    if (active.length === 1) {
      applyCompanyAddress(active[0].id);
      return;
    }
    setShowCompanyAddrPicker(true);
  };

  const openMarketingClientPicker = async () => {
    setShowMarketingClientPicker(true);
    setMarketingClientSearch('');
    setMarketingClientsLoading(true);
    try {
      const res = await fetch(
        `/api/marketing/clients?lite=1&includeArchived=1&t=${Date.now()}`,
        { cache: 'no-store' }
      );
      if (!res.ok) {
        setMarketingClients([]);
        alert(
          '고객사 주소관리 목록을 불러오지 못했습니다. 「제작물 > 고객사 주소관리」 메뉴 권한을 확인해 주세요.'
        );
        return;
      }
      setMarketingClients(await res.json());
    } catch {
      setMarketingClients([]);
      alert('고객사 주소관리 목록을 불러오지 못했습니다.');
    } finally {
      setMarketingClientsLoading(false);
    }
  };

  const applyMarketingClientAddress = (client: any) => {
    const zip = String(client?.zip_code || '').trim();
    const road = String(client?.address_road || '').trim();
    const detail = String(client?.address_detail || '').trim();
    const legacy = String(client?.location || '').trim();
    if (!zip && !road && !detail && !legacy) {
      return alert('선택한 고객사에 등록된 주소가 없습니다.');
    }
    const label = String(client?.name || '').trim();
    setSelectedCompanyAddressId('');
    setSelectedSourceLabel(label || '고객사 주소');
    setForm((prev) => ({
      ...prev,
      shippingZipCode: zip,
      shippingAddressRoad: road || (!zip && !detail ? legacy : road),
      shippingAddressDetail: detail,
      companyAddressLabel: label,
    }));
    setShowMarketingClientPicker(false);
  };

  const loadRecentShipping = () => {
    const recent = readRecentShipping(recentScope);
    if (!recent) {
      return alert(`${recentScopeLabel} 분류로 최근에 입력한 배송지 정보가 없습니다.`);
    }
    setSelectedCompanyAddressId('');
    setSelectedSourceLabel(`최근 입력정보(${recentScopeLabel})`);
    // 최근 저장분은 이미 합쳐진 상세이므로 추가상세란은 비워 중복 방지
    setDetailExtra('');
    setForm(recent);
    setHasRecentShipping(true);
  };

  const handleSubmit = async () => {
    /** 인증원 수령 없음(실배송지 입력건만) — 주소 재입력 없이 세부명세 확인 후 진행 */
    if (!showAddressEditor) {
      await onSubmit({ shipping: formWithMergedDetail(), scope: 'all' });
      return;
    }
    const shipping = formWithMergedDetail();
    const err = validateBatchShippingInput(shipping);
    if (err) return alert(err);
    const scope: BatchShippingApplyScope = showApplyScope ? applyScope : 'all';
    if (showApplyScope) {
      const targetCount = scope === 'all' ? total : unentered;
      if (targetCount <= 0) {
        return alert('선택한 적용 범위에 해당하는 건이 없습니다.');
      }
    }
    saveRecentShipping(shipping, recentScope);
    setHasRecentShipping(true);
    await onSubmit({ shipping, scope });
  };

  const preview = buildProductionShippingAddress(formWithMergedDetail());

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 bg-slate-900/50 backdrop-blur-sm">
      <div
        className={`bg-white rounded-2xl shadow-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200 ${
          useCompanySelect ? 'max-w-6xl' : 'max-w-5xl'
        }`}
      >
        <div className="shrink-0 px-4 pt-3 pb-2 border-b border-slate-100 space-y-2">
          <div>
            <h3 className="text-lg font-black text-slate-900">{title}</h3>
            <p className="text-xs text-slate-500 mt-0.5 font-semibold leading-snug">
              {description}
            </p>
          </div>

          {/* 단일발주: 세부명세 한 행 표 (묶음발주와 동일) */}
          {isSingleReview && singleCategory === 'SIGN' ? (
            <div className="space-y-1.5">
              <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                📛 현판 / 명판 / 상패 제작 및 인증 세부 명세
              </h4>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full min-w-[60rem] table-fixed border-collapse text-left">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr className="text-[11px] font-black whitespace-nowrap h-9">
                      <th className="px-2 py-1.5 w-[5rem]">신청자</th>
                      <th className="px-2 py-1.5 w-[7rem]">1. 인증종류</th>
                      <th className="px-2 py-1.5 w-[8.5rem]">2. 등급</th>
                      <th className="px-2 py-1.5 w-[7rem]">3. 품목</th>
                      <th className="px-2 py-1.5 w-[7.5rem]">4. 프로젝트명</th>
                      <th className="px-2 py-1.5 w-[6.5rem]">5. 인증번호</th>
                      <th className="px-2 py-1.5 w-[8.5rem]">6. 유효기간</th>
                      <th className="px-2 py-1.5 w-[9rem]">7. 배송지</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white text-xs font-semibold text-slate-800">
                    {(() => {
                      const cells = signSpecCells(singleOpts);
                      const applicant = String(reviewSnapshot?.userName || '').trim() || '-';
                      const shipKey = 'single-sign';
                      return (
                        <tr className="h-9 align-top">
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={applicant}>
                            {applicant}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.certType}>
                            {cells.certType}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.certLevel}>
                            {cells.certLevel}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.plate}>
                            {cells.plate}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.project}>
                            {cells.project}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.certNumber}>
                            {cells.certNumber}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.validPeriod}>
                            {cells.validPeriod}
                          </td>
                          <td className="px-2 py-1">
                            <ShippingDestCell
                              item={{
                                category: reviewSnapshot?.category,
                                options: reviewSnapshot?.options,
                              }}
                              expanded={expandedShipKeys.has(shipKey)}
                              onToggle={() => toggleShipExpand(shipKey)}
                            />
                          </td>
                        </tr>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {isSingleReview && singleCategory === 'JEBON' ? (
            <div className="space-y-1.5">
              <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                📚 제본 인쇄 도서 제작 명세
              </h4>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full min-w-[62rem] table-fixed border-collapse text-left">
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
                      <th className="px-1.5 py-1.5 w-[5.5rem]">10. 배송지</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white text-xs font-semibold text-slate-800">
                    {(() => {
                      const cells = jebonSpecCells(singleOpts);
                      const applicant = String(reviewSnapshot?.userName || '').trim() || '-';
                      const shipKey = 'single-jebon';
                      return (
                        <tr className="h-9 align-top">
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={applicant}>
                            {applicant}
                          </td>
                          <td
                            className="px-1.5 py-1 leading-tight break-keep"
                            title={cells.certType}
                          >
                            {cells.certType}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.certPhase}>
                            {cells.certPhase}
                          </td>
                          <td
                            className="px-1.5 py-1 leading-tight break-keep"
                            title={cells.project}
                          >
                            {cells.project}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.coverDate}>
                            {cells.coverDate}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.size}>
                            {cells.size}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.cover}>
                            {cells.cover}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.inner}>
                            {cells.inner}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.bindMethod}>
                            {cells.bindMethod}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.printSide}>
                            {cells.printSide}
                          </td>
                          <td className="px-1.5 py-1">
                            <ShippingDestCell
                              item={{
                                category: reviewSnapshot?.category,
                                options: reviewSnapshot?.options,
                              }}
                              expanded={expandedShipKeys.has(shipKey)}
                              onToggle={() => toggleShipExpand(shipKey)}
                            />
                          </td>
                        </tr>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {isSingleReview && singleCategory === 'PRINT' ? (
            <div className="space-y-1.5">
              <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                📜 기성서식 및 제작성 소모품 청구 명세
              </h4>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full min-w-[56rem] table-fixed border-collapse text-left">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr className="text-[11px] font-black whitespace-nowrap h-9">
                      <th className="px-2 py-1.5 w-[5rem]">신청자</th>
                      <th className="px-2 py-1.5 w-[10rem]">1. 선택물품 정보/규격</th>
                      <th className="px-2 py-1.5 w-[8rem]">2. 인쇄 제작 문구1</th>
                      <th className="px-2 py-1.5 w-[8rem]">3. 인쇄 제작 문구2</th>
                      <th className="px-2 py-1.5 w-[5.5rem]">4. 신청수량</th>
                      <th className="px-2 py-1.5 w-[7rem]">5. 추가제작변수</th>
                      <th className="px-2 py-1.5 w-[9rem]">6. 배송지</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white text-xs font-semibold text-slate-800">
                    {(() => {
                      const cells = printSpecCells(
                        singleOpts,
                        reviewSnapshot?.quantity
                      );
                      const applicant = String(reviewSnapshot?.userName || '').trim() || '-';
                      const shipKey = 'single-print';
                      return (
                        <tr className="h-9 align-top">
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={applicant}>
                            {applicant}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.item}>
                            {cells.item}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.phrase1}>
                            {cells.phrase1}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.phrase2}>
                            {cells.phrase2}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.qty}>
                            {cells.qty}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.extra}>
                            {cells.extra}
                          </td>
                          <td className="px-2 py-1">
                            <ShippingDestCell
                              item={{
                                category: reviewSnapshot?.category,
                                options: reviewSnapshot?.options,
                              }}
                              expanded={expandedShipKeys.has(shipKey)}
                              onToggle={() => toggleShipExpand(shipKey)}
                            />
                          </td>
                        </tr>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {/* 묶음발주: 프로젝트당 1행 표 — 단일발주와 동일 글씨 크기, 5건 후 스크롤 */}
          {batchSignRows.length > 0 ? (
            <div className="space-y-1.5">
              <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                📛 현판 / 명판 / 상패 제작 및 인증 세부 명세
                <span className="ml-1 text-xs font-medium text-slate-500">
                  ({batchSignRows.length}건)
                </span>
              </h4>
              <div className="overflow-auto max-h-[calc(2.25rem+5*2.75rem)] rounded-lg border border-slate-200">
                <table className="w-full min-w-[66rem] table-fixed border-collapse text-left">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 z-[1]">
                    <tr className="text-[11px] font-black whitespace-nowrap h-9">
                      <th className="px-2 py-1.5 w-[2.5rem] text-center">No</th>
                      <th className="px-2 py-1.5 w-[5rem]">신청자</th>
                      <th className="px-2 py-1.5 w-[7rem]">1. 인증종류</th>
                      <th className="px-2 py-1.5 w-[8.5rem]">2. 등급</th>
                      <th className="px-2 py-1.5 w-[7rem]">3. 품목</th>
                      <th className="px-2 py-1.5 w-[7.5rem]">4. 프로젝트명</th>
                      <th className="px-2 py-1.5 w-[6.5rem]">5. 인증번호</th>
                      <th className="px-2 py-1.5 w-[8.5rem]">6. 유효기간</th>
                      <th className="px-2 py-1.5 w-[9rem]">7. 배송지</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white text-xs font-semibold text-slate-800">
                    {batchSignRows.map((row, idx) => {
                      const cells = signSpecCells((row.options || {}) as Record<string, any>);
                      const applicant = String(row.userName || '').trim() || '-';
                      const shipKey = String(row.id || row.postNumber || idx);
                      return (
                        <tr
                          key={row.id || `${row.postNumber || 'row'}-${idx}`}
                          className="h-9 align-top hover:bg-slate-50/80"
                        >
                          <td className="px-2 py-1 text-center tabular-nums text-slate-500">
                            {idx + 1}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={applicant}>
                            {applicant}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.certType}>
                            {cells.certType}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.certLevel}>
                            {cells.certLevel}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.plate}>
                            {cells.plate}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.project}>
                            {cells.project}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.certNumber}>
                            {cells.certNumber}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.validPeriod}>
                            {cells.validPeriod}
                          </td>
                          <td className="px-2 py-1">
                            <ShippingDestCell
                              item={row}
                              expanded={expandedShipKeys.has(shipKey)}
                              onToggle={() => toggleShipExpand(shipKey)}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {batchJebonRows.length > 0 ? (
            <div className="space-y-1.5">
              <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                📚 제본 인쇄 도서 제작 명세
                <span className="ml-1 text-xs font-medium text-slate-500">
                  ({batchJebonRows.length}건)
                </span>
              </h4>
              <div className="overflow-auto max-h-[calc(2.25rem+5*2.75rem)] rounded-lg border border-slate-200">
                <table className="w-full min-w-[66rem] table-fixed border-collapse text-left">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 z-[1]">
                    <tr className="text-[11px] font-black whitespace-nowrap h-9">
                      <th className="px-1.5 py-1.5 w-[2.25rem] text-center">No</th>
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
                      <th className="px-1.5 py-1.5 w-[5.5rem]">10. 배송지</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white text-xs font-semibold text-slate-800">
                    {batchJebonRows.map((row, idx) => {
                      const cells = jebonSpecCells((row.options || {}) as Record<string, any>);
                      const applicant = String(row.userName || '').trim() || '-';
                      const shipKey = String(row.id || row.postNumber || idx);
                      return (
                        <tr
                          key={row.id || `${row.postNumber || 'row'}-${idx}`}
                          className="h-9 align-top hover:bg-slate-50/80"
                        >
                          <td className="px-2 py-1 text-center tabular-nums text-slate-500">
                            {idx + 1}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={applicant}>
                            {applicant}
                          </td>
                          <td
                            className="px-1.5 py-1 leading-tight break-keep"
                            title={cells.certType}
                          >
                            {cells.certType}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.certPhase}>
                            {cells.certPhase}
                          </td>
                          <td
                            className="px-1.5 py-1 leading-tight break-keep"
                            title={cells.project}
                          >
                            {cells.project}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.coverDate}>
                            {cells.coverDate}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.size}>
                            {cells.size}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.cover}>
                            {cells.cover}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.inner}>
                            {cells.inner}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.bindMethod}>
                            {cells.bindMethod}
                          </td>
                          <td className="px-1.5 py-1 whitespace-nowrap truncate" title={cells.printSide}>
                            {cells.printSide}
                          </td>
                          <td className="px-1.5 py-1">
                            <ShippingDestCell
                              item={row}
                              expanded={expandedShipKeys.has(shipKey)}
                              onToggle={() => toggleShipExpand(shipKey)}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {batchPrintRows.length > 0 ? (
            <div className="space-y-1.5">
              <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                📜 기성서식 및 제작성 소모품 청구 명세
                <span className="ml-1 text-xs font-medium text-slate-500">
                  ({batchPrintRows.length}건)
                </span>
              </h4>
              <div className="overflow-auto max-h-[calc(2.25rem+5*2.75rem)] rounded-lg border border-slate-200">
                <table className="w-full min-w-[62rem] table-fixed border-collapse text-left">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 z-[1]">
                    <tr className="text-[11px] font-black whitespace-nowrap h-9">
                      <th className="px-2 py-1.5 w-[2.5rem] text-center">No</th>
                      <th className="px-2 py-1.5 w-[5rem]">신청자</th>
                      <th className="px-2 py-1.5 w-[10rem]">1. 선택물품 정보/규격</th>
                      <th className="px-2 py-1.5 w-[8rem]">2. 인쇄 제작 문구1</th>
                      <th className="px-2 py-1.5 w-[8rem]">3. 인쇄 제작 문구2</th>
                      <th className="px-2 py-1.5 w-[5.5rem]">4. 신청수량</th>
                      <th className="px-2 py-1.5 w-[7rem]">5. 추가제작변수</th>
                      <th className="px-2 py-1.5 w-[9rem]">6. 배송지</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white text-xs font-semibold text-slate-800">
                    {batchPrintRows.map((row, idx) => {
                      const cells = printSpecCells(
                        (row.options || {}) as Record<string, any>,
                        row.quantity
                      );
                      const applicant = String(row.userName || '').trim() || '-';
                      const shipKey = String(row.id || row.postNumber || idx);
                      return (
                        <tr
                          key={row.id || `${row.postNumber || 'row'}-${idx}`}
                          className="h-9 align-top hover:bg-slate-50/80"
                        >
                          <td className="px-2 py-1 text-center tabular-nums text-slate-500">
                            {idx + 1}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={applicant}>
                            {applicant}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.item}>
                            {cells.item}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.phrase1}>
                            {cells.phrase1}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.phrase2}>
                            {cells.phrase2}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.qty}>
                            {cells.qty}
                          </td>
                          <td className="px-2 py-1 whitespace-nowrap truncate" title={cells.extra}>
                            {cells.extra}
                          </td>
                          <td className="px-2 py-1">
                            <ShippingDestCell
                              item={row}
                              expanded={expandedShipKeys.has(shipKey)}
                              onToggle={() => toggleShipExpand(shipKey)}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {isSingleReview ? (
            singleCategory === 'PRINT' ? (
              <p className="text-xs font-medium text-slate-500">
                아래에서 실배송지를 확인·입력한 뒤 발주하세요.
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {singleIsHqReceive ? (
                  <span className="inline-flex items-center gap-1 font-bold text-amber-800 bg-amber-50 px-2.5 py-1 rounded-md border border-amber-200">
                    인증원 수령 선택건
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-bold text-sky-800 bg-sky-50 px-2.5 py-1 rounded-md border border-sky-200">
                    실배송지 입력건
                  </span>
                )}
                <span className="text-xs font-medium text-slate-500">
                  {singleIsHqReceive
                    ? '아래에서 실배송지를 확인·입력한 뒤 발주하세요.'
                    : '세부명세·배송지를 확인한 뒤 발주하세요. (7열 배송지 · 보기)'}
                </span>
              </div>
            )
          ) : null}

          {/* 묶음발주: 인증원 수령(미입력) 건이 있을 때만 주소 일괄 입력 UI */}
          {showApplyScope && !isSingleReview && unentered > 0 ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="inline-flex items-center gap-1 font-bold text-amber-800 bg-amber-50 px-2.5 py-1 rounded-md border border-amber-200">
                  인증원 수령 선택 · 실배송지 일괄 입력
                </span>
                <span className="text-xs font-medium text-slate-500">
                  아래 주소상태·적용 범위를 확인한 뒤 배송지를 입력하세요.
                </span>
              </div>
              <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
                <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                🚚 최종 제작 사양 배송 주소지
              </h4>
              <div className="space-y-1.5 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="font-black text-slate-700">주소상태:</span>
                  <span className="inline-flex items-center gap-1 font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                    인증원 수령 선택건 <strong className="font-black">({unentered}건)</strong>
                  </span>
                  <span className="text-slate-300">/</span>
                  <span className="inline-flex items-center gap-1 font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                    실배송지 입력건 <strong className="font-black">({entered}건)</strong>
                  </span>
                  <span className="text-slate-300">/</span>
                  <span className="inline-flex items-center gap-1 font-bold text-slate-700 bg-white px-1.5 py-0.5 rounded border border-slate-300">
                    총 대상 건 <strong className="font-black">({total}건)</strong>
                  </span>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    className={`flex items-center gap-2 cursor-pointer select-none px-2 py-1 rounded-md transition-colors ${
                      applyScope === 'deferred'
                        ? 'bg-white border border-indigo-300 shadow-sm'
                        : 'hover:bg-slate-100/80 border border-transparent'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={applyScope === 'deferred'}
                      onChange={() => setApplyScope('deferred')}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                    />
                    <span className="text-[11px] font-bold text-slate-800 leading-tight">
                      인증원 수령 선택({unentered}건)에 대해서만 실배송지 일괄 설정
                    </span>
                  </label>

                  <label
                    className={`flex items-center gap-2 cursor-pointer select-none px-2 py-1 rounded-md transition-colors ${
                      applyScope === 'all'
                        ? 'bg-white border border-indigo-300 shadow-sm'
                        : 'hover:bg-slate-100/80 border border-transparent'
                    } ${total <= 0 ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={applyScope === 'all'}
                      disabled={total <= 0}
                      onChange={() => total > 0 && setApplyScope('all')}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:cursor-not-allowed"
                    />
                    <span className="text-[11px] font-bold text-slate-800 leading-tight">
                      총 대상 건({total}건)의 실배송지를 일괄 강제 변경(기존 입력된 개별 배송지를
                      무시)
                    </span>
                  </label>
                </div>
              </div>
            </div>
          ) : null}

          {showApplyScope && !isSingleReview && unentered <= 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="inline-flex items-center gap-1 font-bold text-sky-800 bg-sky-50 px-2.5 py-1 rounded-md border border-sky-200">
                실배송지 입력건 ({entered}건)
              </span>
              <span className="text-xs font-medium text-slate-500">
                세부명세·배송지를 확인한 뒤 발주하세요. (7열 배송지 · 보기)
              </span>
            </div>
          ) : null}
        </div>

        {showAddressEditor ? (
        <div className="shrink-0 px-4 py-2.5 space-y-1.5">
          {!(showApplyScope && !isSingleReview && unentered > 0) ? (
            <h4 className="font-black text-slate-800 text-base tracking-tight flex items-center gap-1.5">
              <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
              🚚 최종 제작 사양 배송 주소지
            </h4>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {!useCompanySelect ? (
              <>
                <span className="text-[10px] font-medium text-slate-500 tracking-widest shrink-0">
                  배송지 주소 불러오기
                </span>
                <button
                  type="button"
                  onClick={openCompanyAddrPicker}
                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[10px] font-medium text-slate-700 hover:border-blue-400 hover:bg-blue-50 transition-colors shadow-sm"
                  title="명함 등록 주소"
                >
                  전사 공통주소
                </button>
                <button
                  type="button"
                  onClick={() => void openMarketingClientPicker()}
                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[10px] font-medium text-slate-700 hover:border-sky-400 hover:bg-sky-50 transition-colors shadow-sm"
                  title="제작물 · 고객사 주소관리 *실배송지 확인 필수"
                >
                  고객사 주소관리
                </button>
                <button
                  type="button"
                  onClick={openPostcode}
                  className="px-2.5 py-1.5 bg-slate-900 text-white rounded-lg text-[10px] font-medium hover:bg-slate-800 transition-colors shadow-sm"
                  title="우편번호 검색"
                >
                  신규 검색
                </button>
                {selectedSourceLabel ? (
                  <span className="text-[9px] text-blue-600 font-medium">
                    선택됨: {selectedSourceLabel}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="text-[10px] font-medium text-slate-500 tracking-widest shrink-0">
                배송지 · 전사 공통주소 선택
              </span>
            )}
            <button
              type="button"
              onClick={loadRecentShipping}
              disabled={!hasRecentShipping}
              className="ml-auto px-3 py-1.5 bg-amber-400 border border-amber-500 rounded-lg text-[10px] font-medium text-amber-950 hover:bg-amber-300 hover:border-amber-600 transition-colors shadow-sm disabled:opacity-40 disabled:cursor-not-allowed"
              title={`${recentScopeLabel} 분류에서 직전에 입력·적용한 수령인~상세주소`}
            >
              최근 입력정보 불러오기({recentScopeLabel})
            </button>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2 space-y-1.5">
            {useCompanySelect ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 bg-white border border-slate-200 rounded-lg px-2.5 h-9">
                    <span className="text-[9px] font-medium text-slate-400 shrink-0">
                      수령인 <span className="text-red-500">*</span>
                    </span>
                    <input
                      type="text"
                      placeholder="성명"
                      value={form.receiverName}
                      onChange={(e) => setForm({ ...form, receiverName: e.target.value })}
                      className="min-w-0 flex-1 text-xs font-medium outline-none bg-transparent"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0 bg-white border border-slate-200 rounded-lg px-2.5 h-9">
                    <span className="text-[9px] font-medium text-slate-400 shrink-0">
                      내선 <span className="text-red-500">*</span>
                    </span>
                    <input
                      type="text"
                      placeholder="내선번호"
                      value={form.receiverPhone}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          receiverPhone: e.target.value.replace(/[^\d-]/g, '').slice(0, 20),
                        })
                      }
                      inputMode="numeric"
                      maxLength={20}
                      className="min-w-0 flex-1 text-xs font-medium outline-none bg-transparent"
                    />
                  </div>
                  <div className="min-w-0 relative">
                    <span className="absolute -top-1.5 left-2 z-[1] px-1 text-[9px] font-black text-amber-800 bg-amber-100 rounded border border-amber-400">
                      주소 선택
                    </span>
                    <select
                      value={selectedCompanyAddressId}
                      onChange={(e) => applyCompanyAddress(e.target.value)}
                      className="w-full h-9 px-2.5 pt-0.5 bg-amber-50 border-2 border-amber-500 rounded-lg text-[12px] font-bold text-amber-950 outline-none ring-1 ring-amber-200 focus:ring-amber-400 focus:border-amber-600 shadow-sm cursor-pointer"
                      title="전사 공통주소 선택"
                    >
                      <option value="">▼ 전사 공통주소 선택</option>
                      {activeCompanyAddresses.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0 bg-white border border-slate-200 rounded-lg px-2.5 h-9">
                    <span className="text-[9px] font-medium text-slate-400 shrink-0">
                      우편 <span className="text-red-500">*</span>
                    </span>
                    <input
                      type="text"
                      readOnly
                      value={form.shippingZipCode}
                      placeholder="자동"
                      className="min-w-0 flex-1 font-mono text-xs font-medium text-blue-600 bg-transparent outline-none"
                    />
                  </div>
                </div>
                <div
                  className={`grid grid-cols-1 gap-1.5 ${
                    showDetailExtra
                      ? 'lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.85fr)_minmax(0,1.15fr)]'
                      : 'lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0 h-9 px-2.5 border border-slate-200 rounded-lg bg-white">
                    <span className="text-[9px] font-medium text-slate-400 shrink-0 whitespace-nowrap">
                      도로명 <span className="text-red-500">*</span>
                    </span>
                    <input
                      type="text"
                      value={form.shippingAddressRoad}
                      onChange={(e) => {
                        setForm({
                          ...form,
                          shippingAddressRoad: e.target.value,
                          companyAddressLabel: '',
                        });
                        if (selectedCompanyAddressId) setSelectedCompanyAddressId('');
                        if (selectedSourceLabel) setSelectedSourceLabel('');
                      }}
                      placeholder="불러오기·검색 후 수정 가능"
                      className="min-w-0 flex-1 text-slate-700 text-xs font-medium outline-none bg-transparent"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0 h-9 px-2.5 bg-white border border-slate-200 rounded-lg">
                    <span className="text-[9px] font-medium text-blue-600 shrink-0">
                      상세 <span className="text-red-500">*</span>
                    </span>
                    <input
                      type="text"
                      value={form.shippingAddressDetail || ''}
                      onChange={(e) => {
                        setForm({ ...form, shippingAddressDetail: e.target.value });
                        if (selectedCompanyAddressId) setSelectedCompanyAddressId('');
                      }}
                      placeholder="동·호수·층 등"
                      className="min-w-0 flex-1 text-xs font-medium text-slate-800 outline-none bg-transparent"
                    />
                  </div>
                  {showDetailExtra ? (
                    <div className="flex items-center gap-1.5 min-w-0 h-9 px-2.5 bg-white border border-indigo-200 rounded-lg">
                      <span className="text-[9px] font-medium text-indigo-600 shrink-0">
                        상세
                      </span>
                      <input
                        type="text"
                        value={detailExtra}
                        onChange={(e) => setDetailExtra(e.target.value)}
                        placeholder="기관명·소속"
                        className="min-w-0 flex-1 text-xs font-medium text-slate-800 outline-none bg-transparent"
                      />
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
            <div className="flex flex-wrap xl:flex-nowrap items-stretch gap-2">
              <div className="flex items-center gap-1.5 shrink-0 w-full sm:w-auto sm:min-w-[7.5rem] bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                <span className="text-[9px] font-medium text-slate-400 shrink-0">
                  수령인 <span className="text-red-500">*</span>
                </span>
                <input
                  type="text"
                  placeholder="성명"
                  value={form.receiverName}
                  onChange={(e) => setForm({ ...form, receiverName: e.target.value })}
                  className="min-w-0 w-20 sm:w-24 text-xs font-medium outline-none bg-transparent"
                />
              </div>
              <div className="flex items-center gap-1.5 shrink-0 w-full sm:w-auto sm:min-w-[9.5rem] bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                <span className="text-[9px] font-medium text-slate-400 shrink-0">
                  연락처 <span className="text-red-500">*</span>
                </span>
                <input
                  type="text"
                  placeholder="연락처"
                  value={form.receiverPhone}
                  onChange={(e) =>
                    setForm({ ...form, receiverPhone: formatKrPhoneInput(e.target.value) })
                  }
                  inputMode="numeric"
                  maxLength={13}
                  className="min-w-0 w-28 text-xs font-medium outline-none bg-transparent"
                />
              </div>
              <div className="flex items-center gap-1.5 shrink-0 bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                <span className="text-[9px] font-medium text-slate-400">
                  우편 <span className="text-red-500">*</span>
                </span>
                <input
                  type="text"
                  readOnly
                  value={form.shippingZipCode}
                  placeholder="자동"
                  className="w-14 font-mono text-center text-xs font-medium text-blue-600 bg-transparent outline-none"
                />
              </div>
              <div className="flex-[2] min-w-[10rem] h-10 px-3 border border-slate-200 rounded-xl bg-white flex items-center gap-1.5">
                <span className="text-[9px] font-medium text-slate-400 shrink-0 whitespace-nowrap">
                  도로명 <span className="text-red-500">*</span>
                </span>
                <input
                  type="text"
                  value={form.shippingAddressRoad}
                  onChange={(e) => {
                    setForm({
                      ...form,
                      shippingAddressRoad: e.target.value,
                      companyAddressLabel: '',
                    });
                    if (selectedCompanyAddressId) setSelectedCompanyAddressId('');
                    if (selectedSourceLabel) setSelectedSourceLabel('');
                  }}
                  placeholder="불러오기·검색 후 수정 가능"
                  className="min-w-0 flex-1 text-slate-700 text-xs font-medium outline-none bg-transparent"
                />
              </div>
              <div className="flex items-center gap-1.5 flex-1 min-w-[8rem] bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                <span className="text-[9px] font-medium text-blue-600 shrink-0">
                  상세 <span className="text-red-500">*</span>
                </span>
                <input
                  type="text"
                  value={form.shippingAddressDetail || ''}
                  onChange={(e) => {
                    setForm({ ...form, shippingAddressDetail: e.target.value });
                    if (selectedCompanyAddressId) setSelectedCompanyAddressId('');
                  }}
                  placeholder="동·호수 등"
                  className="min-w-0 flex-1 text-xs font-medium text-slate-800 outline-none bg-transparent"
                />
              </div>
            </div>
            )}
            {preview ? (
              <p className="text-[10px] text-slate-500 font-medium px-0.5 break-words leading-snug">
                미리보기: {preview}
              </p>
            ) : null}
          </div>
        </div>
        ) : null}

        <div className="shrink-0 px-4 py-2.5 border-t border-slate-100 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-3.5 py-2 rounded-lg text-[11px] font-black text-slate-500 bg-slate-100 hover:bg-slate-200"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving}
            className="px-3.5 py-2 rounded-lg text-[11px] font-black text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving
              ? '저장 중…'
              : !showAddressEditor
                ? '세부명세 확인 · 발주 진행'
                : submitLabel}
          </button>
        </div>
      </div>

      {showCompanyAddrPicker && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[130] flex items-center justify-center p-4"
          onClick={() => setShowCompanyAddrPicker(false)}
        >
          <div
            className="bg-white w-full max-w-lg rounded-2xl border border-slate-200 shadow-2xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-slate-800">전사 공통주소 선택</h3>
              <button
                type="button"
                onClick={() => setShowCompanyAddrPicker(false)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 font-medium text-sm hover:bg-slate-200"
              >
                ✕
              </button>
            </div>
            <p className="text-[10px] text-slate-400 font-medium mb-3">(명함 등록 주소)</p>
            <div className="max-h-[50vh] overflow-y-auto space-y-2">
              {activeCompanyAddresses.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => applyCompanyAddress(a.id)}
                    className="w-full text-left px-3 py-2.5 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50 transition-colors"
                  >
                    <div className="text-[12px] font-medium text-slate-800">🏢 {a.label}</div>
                    <div className="text-[10px] font-medium text-slate-500 mt-0.5">
                      [{a.zipCode}] {[a.addressKo, a.addressDetailKo].filter(Boolean).join(' ')}
                    </div>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {showMarketingClientPicker && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[130] flex items-center justify-center p-4"
          onClick={() => setShowMarketingClientPicker(false)}
        >
          <div
            className="bg-white w-full max-w-xl rounded-2xl border border-slate-200 shadow-2xl p-5 flex flex-col max-h-[80vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 shrink-0">
              <h3 className="text-sm font-medium text-slate-800">고객사 주소관리 불러오기</h3>
              <button
                type="button"
                onClick={() => setShowMarketingClientPicker(false)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 font-medium text-sm hover:bg-slate-200"
              >
                ✕
              </button>
            </div>
            <p className="text-[10px] text-slate-400 font-medium mb-2 shrink-0">
              (제작물 · 고객사 주소관리){' '}
              <span className="text-amber-600">*실배송지 확인 필수</span>
            </p>
            <input
              type="text"
              value={marketingClientSearch}
              onChange={(e) => setMarketingClientSearch(e.target.value)}
              placeholder="회사명 검색..."
              className="w-full mb-3 px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-medium outline-none focus:border-sky-400 shrink-0"
            />
            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
              {marketingClientsLoading ? (
                <div className="py-10 text-center text-[11px] font-medium text-slate-400 animate-pulse">
                  고객사 불러오는 중...
                </div>
              ) : filteredMarketingClients.length === 0 ? (
                <div className="py-10 text-center text-[11px] font-medium text-slate-300">
                  {marketingClientSearch.trim()
                    ? '검색 결과가 없습니다.'
                    : '회사명 키워드를 입력하면 관련 고객사만 표시됩니다.'}
                </div>
              ) : (
                filteredMarketingClients.map((c) => {
                  const zip = c.zip_code || '';
                  const road = c.address_road || '';
                  const detail = c.address_detail || '';
                  const loc =
                    [zip && `[${zip}]`, road, detail].filter(Boolean).join(' ') ||
                    c.location ||
                    '주소 없음';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => applyMarketingClientAddress(c)}
                      className="w-full text-left px-3 py-2.5 rounded-xl border border-slate-200 hover:border-sky-400 hover:bg-sky-50 transition-colors"
                    >
                      <div className="text-[12px] font-medium text-slate-800 truncate">{c.name}</div>
                      <div
                        className="text-[10px] font-medium text-slate-500 mt-0.5 truncate"
                        title={loc}
                      >
                        {loc}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
