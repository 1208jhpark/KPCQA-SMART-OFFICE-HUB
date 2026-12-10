'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { getKSTDateString } from '@/utils/dateUtils';
import { displaySignValidPeriod, formatPrintItemInfoSpec } from '@/lib/production-sign-excel';
import { isHqReceiveShip, resolveDeliveryMode } from '@/lib/production-shipping';
import { canEditProductionApplicantSource } from '@/lib/production-status';
import { formatKrPhoneInput } from '@/lib/format-kr-phone';
import {
  formatSuppliesQuoteFileSize,
  getSuppliesQuoteAttachment,
  parseOfficeQuoteFromWorkbook,
  serializeOfficeQuoteLinesToRawText,
  type OfficeQuoteLine,
} from '@/lib/production-office-statement-match';

const HISTORY_CATEGORIES = [
  { id: 'ALL', label: '전체 내역', icon: '📋' },
  { id: 'SIGN', label: '현판/명판/상패', icon: '📛' },
  { id: 'JEBON', label: '제본', icon: '📚' },
  { id: 'PRINT', label: '기타 제작물', icon: '📜' },
  { id: 'OFFICE_SUPPLIES', label: '사무문구류', icon: '📎' },
];

/** 신청 수량 단위: 제본=부, 기타제작=마스터 단위, 사무문구=건, 그 외=EA */
function formatQuantityUnit(item: {
  category?: string;
  options?: { printItemMasterInfo?: { unitLabel?: string; unitValue?: string } };
}) {
  if (item.category === 'JEBON') return '부';
  if (item.category === 'OFFICE_SUPPLIES') return '건';
  if (item.category === 'PRINT') {
    const label = item.options?.printItemMasterInfo?.unitLabel;
    if (label) return String(label);
  }
  return 'EA';
}

type CustomRequestRow = { id: number; value: string };

function normalizeCustomRequests(raw: unknown): CustomRequestRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((req: any, i: number) => {
    if (typeof req === 'string') {
      return { id: Date.now() + i, value: req };
    }
    const value = String(req?.value || '');
    return {
      id: typeof req?.id === 'number' ? req.id : Date.now() + i,
      value,
    };
  });
}

function isJebonNormalCert(certType: string | undefined | null) {
  if (!certType) return false;
  const t = String(certType);
  return t === 'NORMAL' || t.includes('일반');
}

/** 제본 판형 — 종류(jebonSizeType) · 치수(jebonSize) 분리 표시 */
function resolveJebonSizeDisplay(options: Record<string, unknown> | undefined | null) {
  const typeCode = String(options?.jebonSizeType || '').trim();
  const sizeSpec = String(options?.jebonSize || '').trim();

  if (!typeCode && !sizeSpec) {
    return { kind: null as string | null, spec: null as string | null };
  }

  if (!typeCode) {
    if (/×|mm|절|\d/.test(sizeSpec) && sizeSpec.length > 3) {
      return { kind: null, spec: sizeSpec };
    }
    return { kind: sizeSpec, spec: null };
  }

  const isCustom = typeCode === '비규격' || typeCode === 'CUSTOM';
  if (isCustom) {
    return { kind: typeCode, spec: sizeSpec || null };
  }

  const spec = sizeSpec && sizeSpec !== typeCode ? sizeSpec : null;
  return { kind: typeCode, spec };
}

/** 신청 탭(ProductionApplyForm) jebonFormSteps와 동일 번호 체계 */
function getJebonFormSteps() {
  return {
    certType: 1,
    certPhase: 2,
    building: 3,
    coverDate: 4,
    size: 5,
    cover: 6,
    inner: 7,
    customRequest: 8,
    formTitle: 9,
  };
}

function getCategoryLabel(catId: string) {
  const found = HISTORY_CATEGORIES.find((c) => c.id === catId);
  return found ? found.label : catId;
}

const DetailSectionTitle = ({ title }: { title: string }) => (
  <h4 className="font-black text-slate-800 text-sm border-b pb-2 mb-3 mt-2 tracking-tight flex items-center gap-1.5">
    <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm"></span>
    {title}
  </h4>
);

const DetailRow = ({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
  /** @deprecated 내용값은 일괄 검정(slate-800) — 호환용으로만 유지 */
  highlight?: boolean;
}) => (
  <div className="flex flex-col gap-1 border-b border-slate-100 pb-2.5">
    <span className="text-[10px] font-black text-slate-400 uppercase tracking-tight">{label}</span>
    <span className="text-xs font-bold text-slate-800">
      {value || <span className="text-slate-300 font-medium">해당없음 / 미기입</span>}
    </span>
  </div>
);

type Props = {
  item: any;
  onClose: () => void;
  /** when true and status is in editableStatuses, show 수정/저장 */
  allowEdit?: boolean;
  /**
   * Interface Edit 권한으로 수정하는 경우 `Edit` — 버튼에 `수정(Edit)` 표기.
   * 신청자 본인 수정(이력)은 생략 → `수정`.
   */
  editPermissionTag?: 'Edit';
  /** statuses that allow inline edit (default: PENDING only — personal history) */
  editableStatuses?: string[];
  /** PATCH endpoint for save (default: personal apply/history) */
  editApiPath?: string;
  /** called after successful save so parent can refresh list */
  onSaved?: (updated: any) => void;
};

export default function ProductionRequestDetailModal({
  item,
  onClose,
  allowEdit = false,
  editPermissionTag,
  editableStatuses = ['PENDING'],
  editApiPath = '/api/production/custom/my-orders/history',
  onSaved,
}: Props) {
  const [detailItem, setDetailItem] = useState(item);
  const [detailEditing, setDetailEditing] = useState(false);
  const [detailDraft, setDetailDraft] = useState<any>(null);
  const [detailSaving, setDetailSaving] = useState(false);
  const [quoteReplaceFile, setQuoteReplaceFile] = useState<File | null>(null);
  const [quoteReplaceParseError, setQuoteReplaceParseError] = useState('');
  const [quoteReplaceParsing, setQuoteReplaceParsing] = useState(false);
  const quoteReplaceInputRef = useRef<HTMLInputElement>(null);

  const isExcelQuoteFile = (file: File) => /\.(xls|xlsx)$/i.test(file.name);
  const isPdfQuoteFile = (file: File) => /\.pdf$/i.test(file.name);

  const parseExcelQuoteIntoDraft = async (file: File) => {
    setQuoteReplaceParsing(true);
    setQuoteReplaceParseError('');
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', cellDates: true });
      const lines = parseOfficeQuoteFromWorkbook(wb, (sheet) =>
        XLSX.utils.sheet_to_json(sheet as XLSX.WorkSheet, {
          header: 1,
          raw: true,
          defval: '',
        }) as unknown[][]
      );
      if (lines.length === 0) {
        patchDraftOptions({
          suppliesQuoteKind: 'excel',
          suppliesQuoteLines: [],
          suppliesQuoteRawText: '',
        });
        setQuoteReplaceParseError(
          '견적 품목(번호·제품명·수량)을 읽지 못했습니다. 드림디포 엑셀 견적서인지 확인해 주세요.'
        );
        return;
      }
      patchDraftOptions({
        suppliesQuoteKind: 'excel',
        suppliesQuoteLines: lines,
        suppliesQuoteRawText: serializeOfficeQuoteLinesToRawText(lines),
      });
    } catch {
      patchDraftOptions({
        suppliesQuoteKind: 'excel',
        suppliesQuoteLines: [],
        suppliesQuoteRawText: '',
      });
      setQuoteReplaceParseError('엑셀 견적서를 열지 못했습니다.');
    } finally {
      setQuoteReplaceParsing(false);
    }
  };
  const [companyAddresses, setCompanyAddresses] = useState<
    { id: string; label: string; zipCode: string; addressKo: string; addressDetailKo?: string; isActive?: boolean }[]
  >([]);
  const [vendorOptions, setVendorOptions] = useState<{ id: string; label: string }[]>([]);
  const [plateOptions, setPlateOptions] = useState<
    { code: string; label: string; size: string; price: number }[]
  >([]);
  const [certOptions, setCertOptions] = useState<
    { certId: string; label: string; type: string; grades: string[] }[]
  >([]);
  const [printItemOptions, setPrintItemOptions] = useState<
    {
      id: string;
      name: string;
      size: string;
      supplier: string;
      orderQty: number;
      unitValue?: string;
      isCustom: boolean;
    }[]
  >([]);

  useEffect(() => {
    setDetailItem(item);
    setDetailEditing(false);
    setDetailDraft(null);
  }, [item]);

  useEffect(() => {
    if (typeof window !== 'undefined' && !(window as any).daum?.Postcode) {
      const script = document.createElement('script');
      script.src = '//t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
      script.async = true;
      document.head.appendChild(script);
    }
  }, []);

  const openDetailPostcode = () => {
    if (typeof window !== 'undefined' && (window as any).daum?.Postcode) {
      new (window as any).daum.Postcode({
        oncomplete: (data: any) => {
          setDetailDraft((prev: any) => {
            if (!prev) return prev;
            return {
              ...prev,
              options: {
                ...prev.options,
                companyAddressLabel: '',
                selectedCompanyAddressId: '',
                shippingZipCode: data.zonecode,
                shippingAddressRoad: data.roadAddress || data.address,
              },
            };
          });
        },
      }).open();
    } else {
      alert('주소 검색 엔진을 로드 중입니다. 잠시 후 다시 클릭해 주세요.');
    }
  };

  const canShowEdit =
    allowEdit &&
    Boolean(detailItem?.status) &&
    editableStatuses.includes(detailItem.status) &&
    (detailItem.status !== 'ORDERED' ||
      canEditProductionApplicantSource(detailItem.status, detailItem.options));

  const jebonDetailCertType =
    detailItem?.category === 'JEBON'
      ? detailEditing
        ? detailDraft?.options?.certType
        : detailItem?.options?.certType
      : null;
  const jebonFormSteps = useMemo(
    () => getJebonFormSteps(),
    [jebonDetailCertType]
  );
  const jebonIsNormal = isJebonNormalCert(jebonDetailCertType);
  const jebonSizeDisplay = useMemo(
    () =>
      detailItem?.category === 'JEBON'
        ? resolveJebonSizeDisplay(detailItem?.options)
        : { kind: null, spec: null },
    [detailItem?.category, detailItem?.options]
  );
  const selectedDraftPrintItem = useMemo(() => {
    if (detailItem?.category !== 'PRINT') return null;
    const draftId = detailDraft?.options?.printItemId;
    if (draftId) return printItemOptions.find((row) => row.id === draftId) || null;
    const draftName = detailDraft?.options?.printItemType;
    if (!draftName) return null;
    return printItemOptions.find((row) => row.name === draftName) || null;
  }, [detailDraft?.options?.printItemId, detailDraft?.options?.printItemType, detailItem?.category, printItemOptions]);
  const isDraftPrintCustomItem = selectedDraftPrintItem?.isCustom === true;

  const printItemReferenceText = (printItem: {
    size: string;
    supplier: string;
    orderQty: number;
    unitValue?: string;
  }) => {
    const unitValue = printItem.unitValue || 'VAL_1';
    const unitLabel =
      unitValue === 'VAL_BOX' || unitValue === 'VAL_2'
        ? 'BOX'
        : unitValue === 'VAL_SET' || unitValue === 'VAL_4'
          ? 'SET'
          : unitValue === 'VAL_PACK' || unitValue === 'VAL_5'
            ? 'PACK'
            : unitValue === 'VAL_BOOK' || unitValue === 'VAL_7'
              ? '권'
              : unitValue === 'VAL_SHEET' || unitValue === 'VAL_8'
                ? '장'
                : unitValue === 'VAL_COPY' || unitValue === 'VAL_6'
                  ? '부'
                  : '개';
    const parts = [
      printItem.size?.trim(),
      printItem.supplier?.trim(),
      printItem.orderQty > 0 ? `${printItem.orderQty}${unitLabel}` : '',
    ].filter(Boolean);
    return parts.length ? `(${parts.join('/')})` : '';
  };

  const patchDraftOptions = (patch: Record<string, unknown>) => {
    setDetailDraft((prev: any) => {
      if (!prev) return prev;
      return { ...prev, options: { ...prev.options, ...patch } };
    });
  };

  const applyDraftPrintItemSelection = (itemId: string) => {
    const row = printItemOptions.find((r) => r.id === itemId);
    if (!row) {
      patchDraftOptions({
        printItemId: '',
        printItemType: '',
        printCustomName: '',
        printItemMasterInfo: null,
      });
      return;
    }
    patchDraftOptions({
      printItemId: row.id,
      printItemType: row.name,
      printCustomName: row.isCustom ? '' : row.name,
      printItemMasterInfo: {
        id: row.id,
        name: row.name,
        size: row.size,
        supplier: row.supplier,
        orderQty: row.orderQty,
        unitValue: row.unitValue || 'VAL_1',
        unitLabel: row.unitValue || 'VAL_1',
        isCustom: row.isCustom,
      },
    });
    setDetailDraft((prev: any) =>
      prev
        ? {
            ...prev,
            quantity: Math.max(1, Number(row.orderQty) || 1),
          }
        : prev
    );
  };

  const startDetailEdit = async () => {
    if (!canShowEdit || !detailItem) return;
    const initialDeliveryMode = resolveDeliveryMode({
      category: detailItem.category,
      options: detailItem.options,
    });
    setQuoteReplaceFile(null);
    setQuoteReplaceParseError('');
    setQuoteReplaceParsing(false);
    if (quoteReplaceInputRef.current) quoteReplaceInputRef.current.value = '';
    setDetailDraft({
      title: detailItem.title || '',
      quantity: detailItem.quantity || 1,
      options: {
        ...(detailItem.options || {}),
        deliveryMode: initialDeliveryMode,
        jebonBatchShipping: initialDeliveryMode === 'HQ_RECEIVE',
        formattedValidPeriod: displaySignValidPeriod(
          detailItem.options?.formattedValidPeriod
        ),
        customRequests: normalizeCustomRequests(detailItem.options?.customRequests),
      },
    });
    setDetailEditing(true);
    const ts = Date.now();
    try {
      const [addrRes, vendRes, plateRes, certRes, printRes] = await Promise.all([
        fetch(`/api/asset/businesscard/master/addresses?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/production/custom/admin/vendors?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/production/custom/admin/plates?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/production/custom/admin/certs?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/production/custom/admin/print-items?t=${ts}`, { cache: 'no-store' }),
      ]);
      if (addrRes.ok) {
        const rows = await addrRes.json();
        setCompanyAddresses(Array.isArray(rows) ? rows : []);
      }
      if (vendRes.ok) {
        const rows = await vendRes.json();
        setVendorOptions(
          Array.isArray(rows)
            ? rows.map((v: any) => ({ id: v.id, label: v.label }))
            : []
        );
      }
      if (plateRes.ok) {
        const rows = await plateRes.json();
        setPlateOptions(
          Array.isArray(rows)
            ? rows.map((p: any) => ({
                code: p.code,
                label: p.label,
                size: p.size || '',
                price: Number(p.price) || 0,
              }))
            : []
        );
      }
      if (certRes.ok) {
        const rows = await certRes.json();
        setCertOptions(
          Array.isArray(rows)
            ? rows.map((c: any) => ({
                certId: c.certId || c.id,
                label: c.label,
                type: c.type,
                grades: Array.isArray(c.grades) ? c.grades.map(String) : [],
              }))
            : []
        );
      }
      if (printRes.ok) {
        const rows = await printRes.json();
        setPrintItemOptions(
          Array.isArray(rows)
            ? rows.map((printRow: any) => ({
                id: String(printRow.id || ''),
                name: String(printRow.name || ''),
                size: String(printRow.size || ''),
                supplier: String(printRow.supplier || ''),
                orderQty: Math.max(1, Number(printRow.orderQty) || 1),
                unitValue: String(printRow.unitValue || 'VAL_1'),
                isCustom: printRow.isCustom === true,
              }))
            : []
        );
      }
    } catch {
      /* ignore */
    }
  };

  const cancelDetailEdit = () => {
    setDetailEditing(false);
    setDetailDraft(null);
    setQuoteReplaceFile(null);
    setQuoteReplaceParseError('');
    setQuoteReplaceParsing(false);
    if (quoteReplaceInputRef.current) quoteReplaceInputRef.current.value = '';
  };

  const applyCompanyAddressToDraft = (addressId: string) => {
    const target = companyAddresses.find((a) => a.id === addressId);
    setDetailDraft((prev: any) => {
      if (!prev) return prev;
      if (!target) {
        return {
          ...prev,
          options: {
            ...prev.options,
            companyAddressLabel: '',
            selectedCompanyAddressId: '',
          },
        };
      }
      return {
        ...prev,
        options: {
          ...prev.options,
          selectedCompanyAddressId: addressId,
          companyAddressLabel: target.label,
          shippingZipCode: target.zipCode || '',
          shippingAddressRoad: target.addressKo || '',
          shippingAddressDetail: String(target.addressDetailKo || '').trim(),
          shippingAddress: [
            target.zipCode && `[${target.zipCode}]`,
            target.addressKo,
            target.addressDetailKo,
          ]
            .filter(Boolean)
            .join(' '),
        },
      };
    });
  };

  const saveDetailEdit = async () => {
    if (!detailItem || !detailDraft) return;
    const title = String(detailDraft.title || '').trim();
    if (!title) return alert('관리용 제목을 입력해 주세요.');
    const opts = detailDraft.options || {};
    const isBatch = isHqReceiveShip({
      category: detailItem.category,
      options: opts,
    });
    if (!isBatch) {
      if (!String(opts.receiverName || '').trim() || !String(opts.receiverPhone || '').trim()) {
        return alert('수령인 성명과 연락처를 입력해 주세요.');
      }
      if (!String(opts.shippingZipCode || '').trim() || !String(opts.shippingAddressRoad || '').trim()) {
        return alert('배송지 우편번호·도로명을 확인해 주세요.');
      }
      if (!String(opts.shippingAddressDetail || '').trim()) {
        return alert('배송지 상세주소를 입력해 주세요.');
      }
    }
    if (detailItem.category === 'SIGN') {
      const projectOrOrg = String(opts.certType || '').includes('ISO')
        ? String(opts.isoCompanyName || '').trim()
        : String(opts.projectName || '').trim();
      if (!projectOrOrg) {
        return alert('프로젝트명/건물명/경영시스템 조직명을 입력해 주세요.');
      }
    }
    if (detailItem.category === 'PRINT') {
      if (!String(opts.printItemId || '').trim() && !String(opts.printItemType || '').trim()) {
        return alert('주문하실 소모품 종류를 선택해 주세요.');
      }
      if ((opts.printItemMasterInfo?.isCustom || opts.printCustomName) && !String(opts.printCustomName || '').trim()) {
        return alert('기타소모품 명칭/규격을 입력해 주세요.');
      }
    }
    if (detailItem.category === 'OFFICE_SUPPLIES') {
      if (quoteReplaceParsing) {
        return alert('엑셀 견적서 품목을 읽는 중입니다. 잠시 후 다시 저장해 주세요.');
      }
      const kind = String(opts.suppliesQuoteKind || '').toLowerCase();
      const lines = Array.isArray(opts.suppliesQuoteLines)
        ? (opts.suppliesQuoteLines as OfficeQuoteLine[])
        : [];
      if (kind === 'excel' || (quoteReplaceFile && isExcelQuoteFile(quoteReplaceFile))) {
        if (lines.length === 0) {
          return alert(
            quoteReplaceParseError ||
              '엑셀 견적서에서 품목을 읽지 못했습니다. 드림디포 엑셀 파일을 다시 첨부해 주세요.'
          );
        }
      }
      if (
        (kind === 'pdf' || (quoteReplaceFile && isPdfQuoteFile(quoteReplaceFile))) &&
        !String(opts.suppliesQuoteRawText || '').trim()
      ) {
        return alert('PDF 견적서 텍스트 내용을 붙여넣어 주세요.');
      }
    }
    if (!String(opts.vendor || '').trim()) {
      return alert('외주업체를 선택해 주세요.');
    }
    const shippingAddress = [
      opts.shippingZipCode && `[${opts.shippingZipCode}]`,
      opts.shippingAddressRoad,
      opts.shippingAddressDetail,
    ]
      .filter(Boolean)
      .join(' ');

    const customRequests = normalizeCustomRequests(opts.customRequests)
      .filter((r) => r.value.trim() !== '')
      .map(({ value }) => ({ value: value.trim() }));

    const formattedValidPeriod =
      detailItem.category === 'SIGN'
        ? displaySignValidPeriod(opts.formattedValidPeriod)
        : opts.formattedValidPeriod;

    const nextOptions = {
      ...opts,
      deliveryMode: isBatch ? 'HQ_RECEIVE' : 'CUSTOMER_DIRECT',
      jebonBatchShipping: isBatch,
      customRequests,
      ...(isBatch
        ? {
            receiverName: '',
            receiverPhone: '',
            shippingZipCode: '',
            shippingAddressRoad: '',
            shippingAddressDetail: '',
            shippingAddress: '',
            companyAddressLabel: '',
            selectedCompanyAddressId: '',
          }
        : {
            shippingAddress,
          }),
      ...(detailItem.category === 'SIGN' ? { formattedValidPeriod } : {}),
    };

    setDetailSaving(true);
    try {
      let optionsToSave = { ...nextOptions };
      if (quoteReplaceFile) {
        const fd = new FormData();
        fd.append('requestId', String(detailItem.id));
        fd.append('file', quoteReplaceFile);
        const up = await fetch('/api/production/custom/my-orders/quote-attachment', {
          method: 'POST',
          body: fd,
        });
        const upData = await up.json().catch(() => ({}));
        if (!up.ok) {
          alert(upData.message || '견적서 파일 저장에 실패했습니다.');
          return;
        }
        if (upData.attachment) {
          optionsToSave.suppliesQuoteAttachment = upData.attachment;
        }
        if (upData.options && typeof upData.options === 'object') {
          const uploaded = upData.options as Record<string, unknown>;
          if (uploaded.suppliesQuoteLines) {
            optionsToSave.suppliesQuoteLines = uploaded.suppliesQuoteLines;
          }
          if (uploaded.suppliesQuoteRawText) {
            optionsToSave.suppliesQuoteRawText = uploaded.suppliesQuoteRawText;
          }
          if (uploaded.suppliesQuoteKind) {
            optionsToSave.suppliesQuoteKind = uploaded.suppliesQuoteKind;
          }
        }
      }
      const res = await fetch(editApiPath, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: detailItem.id,
          action: 'update',
          title,
          quantity: Math.max(1, Number(detailDraft.quantity) || 1),
          options: optionsToSave,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '수정 저장에 실패했습니다.');
        return;
      }
      const updated = data.data || {
        ...detailItem,
        title,
        quantity: Math.max(1, Number(detailDraft.quantity) || 1),
        options: optionsToSave,
      };
      const merged = { ...detailItem, ...updated };
      setDetailItem(merged);
      setDetailEditing(false);
      setDetailDraft(null);
      setQuoteReplaceFile(null);
      setQuoteReplaceParseError('');
      onSaved?.(merged);
      alert('수정이 저장되었습니다.');
    } catch {
      alert('수정 저장 중 오류가 발생했습니다.');
    } finally {
      setDetailSaving(false);
    }
  };

  const handleClose = () => {
    cancelDetailEdit();
    onClose();
  };

  if (!detailItem) return null;

  return (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-[2.5rem] w-full max-w-4xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="bg-slate-900 p-6 text-white flex justify-between items-center px-8 shrink-0">
              <div>
                <h3 className="text-[10px] font-black tracking-widest text-blue-400 uppercase">
                  DEPARTMENTAL PRODUCTION SPECIFICATION
                </h3>
                <h2 className="text-xl font-black mt-0.5">
                  제작 신청서 상세 내역 ({detailItem.postNumber})
                </h2>
              </div>
              <button
                type="button"
                onClick={handleClose}
                className="bg-slate-800 hover:bg-slate-700 text-white font-black px-4 py-2 rounded-xl text-xs transition-all active:scale-95"
              >
                닫기 ✕
              </button>
            </div>

            <div className="p-8 overflow-y-auto bg-slate-50 space-y-6 flex-1">
              {detailItem.status === 'REJECTED' && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 px-5 py-4 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-black tracking-widest text-rose-600 uppercase">
                      신청 반려
                    </span>
                    {detailItem.options?.rejectedAt ? (
                      <span className="text-[10px] font-bold text-rose-400 font-mono">
                        {String(detailItem.options.rejectedAt)}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-sm font-bold text-rose-900 whitespace-pre-wrap leading-relaxed">
                    {String(detailItem.options?.rejectReason || '').trim() ||
                      '등록된 반려 사유가 없습니다.'}
                  </p>
                </div>
              )}

              {/* 블록 1. 기본 정보 */}
              <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                <DetailSectionTitle title="기본 정보 및 계정 연동 상태" />
                <div>
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-tight">
                    관리용 제목
                  </span>
                  {detailEditing ? (
                    <input
                      type="text"
                      value={detailDraft?.title || ''}
                      onChange={(e) =>
                        setDetailDraft((prev: any) => ({ ...prev, title: e.target.value }))
                      }
                      className="mt-1 w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-xs font-bold outline-none focus:border-blue-500"
                    />
                  ) : (
                    <div className="mt-1 text-sm font-black text-slate-800">
                      {detailItem.title || (
                        <span className="text-slate-300 font-medium">해당없음 / 미기입</span>
                      )}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <DetailRow label="관리번호" value={detailItem.postNumber} highlight={false} />
                  <DetailRow
                    label="신청일"
                    highlight={false}
                    value={getKSTDateString(detailItem.createdAt)}
                  />
                  <DetailRow label="소속 부서" value={detailItem.deptName} highlight={false} />
                  <DetailRow label="신청자" value={detailItem.userName} highlight={false} />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-1 border-t border-slate-100">
                  <DetailRow
                    label="외주업체"
                    highlight
                    value={
                      detailEditing ? (
                        <select
                          value={
                            vendorOptions.find((v) => v.label === detailDraft?.options?.vendor)?.id ||
                            ''
                          }
                          onChange={(e) => {
                            const v = vendorOptions.find((x) => x.id === e.target.value);
                            patchDraftOptions({ vendor: v?.label || '' });
                          }}
                          className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-black text-slate-800 outline-none cursor-pointer"
                        >
                          <option value="">외주업체 선택</option>
                          {vendorOptions.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        detailItem.options?.vendor
                      )
                    }
                  />
                  <DetailRow
                    label="업무 분류"
                    highlight={false}
                    value={getCategoryLabel(detailItem.category)}
                  />
                  <DetailRow
                    label={detailItem.category === 'OFFICE_SUPPLIES' ? '건' : '신청 총 수량'}
                    highlight
                    value={
                      detailEditing && detailItem.category !== 'OFFICE_SUPPLIES' ? (
                        <input
                          type="number"
                          min={1}
                          value={detailDraft?.quantity || 1}
                          onChange={(e) =>
                            setDetailDraft((prev: any) => ({
                              ...prev,
                              quantity: Math.max(1, parseInt(e.target.value, 10) || 1),
                            }))
                          }
                          className="w-24 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-black text-slate-800 outline-none"
                        />
                      ) : (
                        `${detailItem.quantity} ${formatQuantityUnit(detailItem)}`
                      )
                    }
                  />
                  {/* 윗줄 4열(신청자)과 세로 맞춤 — 빈 칸 */}
                  <div className="hidden lg:block" aria-hidden />
                </div>
              </div>

              {/* 블록 2. 💥 카테고리별 다이나믹 전용 스펙 분기 렌더링 구역 */}
              <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                
                {/* CASE A: 현판 / 명판 / 상패 (SIGN) */}
                {detailItem.category === 'SIGN' && (
                  <div className="animate-fade-in space-y-4">
                    <DetailSectionTitle title="📛 현판 / 명판 / 상패 제작 및 인증 세부 명세" />
                    {detailEditing ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            1. 인증의 종류
                          </label>
                          <select
                            value={detailDraft?.options?.certType || ''}
                            onChange={(e) => {
                              const cert = certOptions.find(
                                (c) => c.type === 'SIGN' && c.label === e.target.value
                              );
                              const grades = cert?.grades || [];
                              patchDraftOptions({
                                certType: e.target.value,
                                certLevel: grades[0] || '',
                              });
                            }}
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold outline-none cursor-pointer"
                          >
                            <option value="">인증 선택</option>
                            {certOptions
                              .filter((c) => c.type === 'SIGN')
                              .map((c) => (
                                <option key={c.certId} value={c.label}>
                                  {c.label}
                                </option>
                              ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            2. 인증 등급/종류 설정
                          </label>
                          {(() => {
                            const grades =
                              certOptions.find(
                                (c) =>
                                  c.type === 'SIGN' &&
                                  c.label === detailDraft?.options?.certType
                              )?.grades || [];
                            if (grades.length > 0) {
                              return (
                                <select
                                  value={detailDraft?.options?.certLevel || ''}
                                  onChange={(e) =>
                                    patchDraftOptions({ certLevel: e.target.value })
                                  }
                                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold outline-none cursor-pointer"
                                >
                                  {grades.map((g) => (
                                    <option key={g} value={g}>
                                      {g}
                                    </option>
                                  ))}
                                </select>
                              );
                            }
                            return (
                              <input
                                type="text"
                                value={detailDraft?.options?.certLevel || ''}
                                onChange={(e) =>
                                  patchDraftOptions({ certLevel: e.target.value })
                                }
                                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                              />
                            );
                          })()}
                        </div>
                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            3. 현판 품목 설정
                          </label>
                          <select
                            value={detailDraft?.options?.plateMasterInfo?.code || ''}
                            onChange={(e) => {
                              const p = plateOptions.find((x) => x.code === e.target.value);
                              patchDraftOptions({
                                plateType: p?.code || '',
                                plateMasterInfo: p
                                  ? {
                                      code: p.code,
                                      label: p.label,
                                      size: p.size,
                                      price: p.price,
                                    }
                                  : null,
                              });
                            }}
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold outline-none cursor-pointer"
                          >
                            <option value="">품목 선택</option>
                            {plateOptions.map((p) => (
                              <option key={p.code} value={p.code}>
                                {p.label} ({p.size})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            4. 프로젝트명/건물명/경영시스템 조직명{' '}
                            <span className="text-red-500">*</span>
                          </label>
                          <input
                            type="text"
                            value={
                              String(detailDraft?.options?.certType || '').includes('ISO')
                                ? detailDraft?.options?.isoCompanyName || ''
                                : detailDraft?.options?.projectName || ''
                            }
                            onChange={(e) =>
                              patchDraftOptions(
                                String(detailDraft?.options?.certType || '').includes('ISO')
                                  ? { isoCompanyName: e.target.value }
                                  : { projectName: e.target.value }
                              )
                            }
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            5. 인증번호
                          </label>
                          <input
                            type="text"
                            value={detailDraft?.options?.certNumber || ''}
                            onChange={(e) =>
                              patchDraftOptions({ certNumber: e.target.value })
                            }
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            6. 현판 유효기간
                          </label>
                          <input
                            type="text"
                            value={detailDraft?.options?.formattedValidPeriod || ''}
                            onChange={(e) =>
                              patchDraftOptions({ formattedValidPeriod: e.target.value })
                            }
                            placeholder="출력 양식 문자열"
                            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <DetailRow
                          label="1. 인증의 종류"
                          value={detailItem.options?.certType}
                        />
                        <DetailRow
                          label="2. 인증 등급/종류 설정"
                          value={detailItem.options?.certLevel}
                        />
                        <DetailRow
                          label="3. 현판 품목 설정"
                          value={
                            detailItem.options?.plateMasterInfo
                              ? `${detailItem.options.plateMasterInfo.label} (${detailItem.options.plateMasterInfo.size})`
                              : null
                          }
                        />
                        <DetailRow
                          label="4. 프로젝트명/건물명/경영시스템 조직명"
                          value={
                            String(detailItem.options?.certType || '').includes('ISO')
                              ? detailItem.options?.isoCompanyName
                              : detailItem.options?.projectName
                          }
                        />
                        <DetailRow
                          label="5. 인증번호"
                          value={detailItem.options?.certNumber}
                        />
                        <DetailRow
                          label="6. 현판 유효기간"
                          value={displaySignValidPeriod(
                            detailItem.options?.formattedValidPeriod
                          ) || null}
                          highlight
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* CASE B: 제본 (JEBON) — 신청 탭과 동일 순서·번호 */}
                {detailItem.category === 'JEBON' && (
                  <div className="animate-fade-in space-y-6">
                    <DetailSectionTitle title="📚 제본 인쇄 도서 제작 명세" />
                    {detailEditing ? (
                      <div className="space-y-6">
                        {/* 1. 제본 종류 · 2. 인증의 단계 */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-[10px] font-black text-slate-400 mb-1">
                              {jebonFormSteps.certType}. 제본 종류 선택
                            </label>
                            <select
                              value={detailDraft?.options?.certType || ''}
                              onChange={(e) => {
                                const nextLabel = e.target.value;
                                const nextIsNormal = isJebonNormalCert(nextLabel);
                                patchDraftOptions({
                                  certType: nextLabel,
                                  certPhase: nextIsNormal
                                    ? '해당없음'
                                    : detailDraft?.options?.certPhase === '해당없음'
                                      ? '예비인증'
                                      : detailDraft?.options?.certPhase || '예비인증',
                                });
                              }}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold outline-none cursor-pointer"
                            >
                              <option value="">제본 종류 선택</option>
                              {certOptions
                                .filter((c) => c.type === 'JEBON')
                                .map((c) => (
                                  <option key={c.certId} value={c.label}>
                                    {c.label}
                                  </option>
                                ))}
                            </select>
                          </div>
                          <div>
                              <label className="block text-[10px] font-black text-slate-400 mb-1">
                                {jebonFormSteps.certPhase}. 인증의 단계
                              </label>
                              <select
                                value={
                                  detailDraft?.options?.certPhase ||
                                  (jebonIsNormal ? '해당없음' : '예비인증')
                                }
                                onChange={(e) =>
                                  patchDraftOptions({ certPhase: e.target.value })
                                }
                                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold outline-none cursor-pointer"
                              >
                                <option value="해당없음">해당없음</option>
                                <option value="예비인증">예비인증</option>
                                <option value="본인증">본인증</option>
                              </select>
                            </div>
                        </div>

                        {/* 판형 · 표지 · 본문 — 3열 */}
                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                          <div className="bg-slate-50/50 p-4 rounded-2xl border border-slate-200 space-y-2">
                            <div className="text-[10px] font-black text-slate-500 tracking-widest uppercase">
                              📏 {jebonFormSteps.size}. 제본 판형 지정
                            </div>
                            <label className="block text-[10px] font-black text-slate-400 mb-1">
                              종류
                            </label>
                            <input
                              type="text"
                              value={detailDraft?.options?.jebonSizeType || ''}
                              onChange={(e) =>
                                patchDraftOptions({ jebonSizeType: e.target.value })
                              }
                              placeholder="예: A4, B5, 비규격"
                              className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-bold outline-none"
                            />
                            <label className="block text-[10px] font-black text-slate-400 mb-1">
                              치수
                            </label>
                            <input
                              type="text"
                              value={detailDraft?.options?.jebonSize || ''}
                              onChange={(e) =>
                                patchDraftOptions({ jebonSize: e.target.value })
                              }
                              placeholder="예: 210 × 297mm"
                              className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-800 outline-none"
                            />
                          </div>
                          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-2">
                            <div className="text-[10px] font-black text-slate-500 tracking-widest uppercase">
                              📘 {jebonFormSteps.cover}. 표지 (Cover) 스펙
                            </div>
                            <label className="block text-[10px] font-black text-slate-400 mb-1">
                              인쇄 방식
                            </label>
                            <select
                              value={detailDraft?.options?.coverColor || '컬러'}
                              onChange={(e) =>
                                patchDraftOptions({ coverColor: e.target.value })
                              }
                              className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-bold outline-none"
                            >
                              <option value="컬러">컬러 인쇄</option>
                              <option value="흑백">흑백 인쇄</option>
                            </select>
                            <label className="flex items-center gap-2 text-[10px] font-bold text-slate-500">
                              <input
                                type="checkbox"
                                checked={!!detailDraft?.options?.coverPageFromAttachment}
                                onChange={(e) =>
                                  patchDraftOptions({
                                    coverPageFromAttachment: e.target.checked,
                                    coverPageCount: e.target.checked
                                      ? ''
                                      : detailDraft?.options?.coverPageCount || '',
                                  })
                                }
                              />
                              면수는 첨부파일에 따름
                            </label>
                            {!detailDraft?.options?.coverPageFromAttachment && (
                              <input
                                type="number"
                                value={detailDraft?.options?.coverPageCount || ''}
                                onChange={(e) =>
                                  patchDraftOptions({ coverPageCount: e.target.value })
                                }
                                placeholder="면수 (ex. PDF 페이지 쪽수)"
                                className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs outline-none"
                              />
                            )}
                          </div>
                          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-2">
                            <div className="text-[10px] font-black text-slate-500 tracking-widest uppercase">
                              📄 {jebonFormSteps.inner}. 본문 (Inner) 스펙
                            </div>
                            <label className="block text-[10px] font-black text-slate-400 mb-1">
                              인쇄 방식
                            </label>
                            <select
                              value={detailDraft?.options?.innerColor || '흑백'}
                              onChange={(e) =>
                                patchDraftOptions({ innerColor: e.target.value })
                              }
                              className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-bold outline-none"
                            >
                              <option value="컬러">컬러 인쇄</option>
                              <option value="흑백">흑백 인쇄</option>
                            </select>
                            <label className="flex items-center gap-2 text-[10px] font-bold text-slate-500">
                              <input
                                type="checkbox"
                                checked={!!detailDraft?.options?.innerPageFromAttachment}
                                onChange={(e) =>
                                  patchDraftOptions({
                                    innerPageFromAttachment: e.target.checked,
                                    innerPageCount: e.target.checked
                                      ? ''
                                      : detailDraft?.options?.innerPageCount || '',
                                  })
                                }
                              />
                              면수는 첨부파일에 따름
                            </label>
                            {!detailDraft?.options?.innerPageFromAttachment && (
                              <input
                                type="number"
                                value={detailDraft?.options?.innerPageCount || ''}
                                onChange={(e) =>
                                  patchDraftOptions({ innerPageCount: e.target.value })
                                }
                                placeholder="면수 (ex. PDF 페이지 쪽수)"
                                className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs outline-none"
                              />
                            )}
                          </div>
                        </div>

                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            {jebonFormSteps.building}. 프로젝트명/건물명/표지제목
                          </label>
                          <input
                            type="text"
                            value={
                              detailDraft?.options?.jebonBuildingName ||
                              detailDraft?.options?.coverName ||
                              ''
                            }
                            onChange={(e) =>
                              patchDraftOptions({
                                jebonBuildingName: e.target.value,
                                coverName: e.target.value,
                              })
                            }
                            className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-black text-slate-400 mb-1">
                            {jebonFormSteps.coverDate}. 표지 일자(인증 완료일 등){' '}
                            <span className="text-slate-300 font-medium">(선택)</span>
                          </label>
                          <input
                            type="text"
                            value={detailDraft?.options?.formattedCompDate || ''}
                            onChange={(e) =>
                              patchDraftOptions({ formattedCompDate: e.target.value })
                            }
                            className="w-full border rounded-xl px-3 py-2 text-xs font-semibold outline-none bg-white border-slate-200"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-6">
                        {/* 1. 제본 종류 · 2. 인증의 단계 */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <DetailRow
                            label={`${jebonFormSteps.certType}. 제본 종류 선택`}
                            value={detailItem.options?.certType}
                          />
                          <DetailRow
                            label={`${jebonFormSteps.certPhase}. 인증의 단계`}
                            value={
                              detailItem.options?.certPhase ||
                              (jebonIsNormal ? '해당없음' : undefined)
                            }
                          />
                        </div>

                        {/* 판형 · 표지 · 본문 — 3열 */}
                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 shadow-sm space-y-2">
                            <div className="text-[10px] font-black text-slate-500 tracking-widest uppercase mb-1">
                              📏 {jebonFormSteps.size}. 제본 판형 지정
                            </div>
                            <DetailRow label="종류" value={jebonSizeDisplay.kind} />
                            <DetailRow label="치수" value={jebonSizeDisplay.spec} />
                          </div>
                          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 shadow-sm space-y-2">
                            <div className="text-[10px] font-black text-slate-500 tracking-widest uppercase mb-1">
                              📘 {jebonFormSteps.cover}. 표지 (Cover) 스펙
                            </div>
                            <DetailRow label="인쇄 방식" value={detailItem.options?.coverColor} />
                            <DetailRow
                              label="면수 (ex. PDF 페이지 쪽수)"
                              value={
                                detailItem.options?.coverPageFromAttachment
                                  ? '면수는 첨부파일에 따름'
                                  : detailItem.options?.coverPageCount
                                    ? `${detailItem.options.coverPageCount} 면`
                                    : null
                              }
                            />
                          </div>
                          <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 shadow-sm space-y-2">
                            <div className="text-[10px] font-black text-slate-500 tracking-widest uppercase mb-1">
                              📄 {jebonFormSteps.inner}. 본문 (Inner) 스펙
                            </div>
                            <DetailRow label="인쇄 방식" value={detailItem.options?.innerColor} />
                            <DetailRow
                              label="면수 (ex. PDF 페이지 쪽수)"
                              value={
                                detailItem.options?.innerPageFromAttachment
                                  ? '면수는 첨부파일에 따름'
                                  : detailItem.options?.innerPageCount
                                    ? `${detailItem.options.innerPageCount} 면`
                                    : null
                              }
                            />
                          </div>
                        </div>

                        <DetailRow
                          label={`${jebonFormSteps.building}. 프로젝트명/건물명/표지제목`}
                          value={
                            detailItem.options?.jebonBuildingName ||
                            detailItem.options?.coverName
                          }
                        />

                        <DetailRow
                          label={`${jebonFormSteps.coverDate}. 표지 일자(인증 완료일 등)`}
                          value={detailItem.options?.formattedCompDate}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* CASE C: 기성품 / 기타 제작물 (PRINT) 전용 화면 */}
                {detailItem.category === 'PRINT' && (
                  <div className="animate-fade-in space-y-4">
                    <DetailSectionTitle title="📜 기성서식 및 제작성 소모품 청구 명세" />
                    {detailEditing ? (
                      <div className="space-y-6">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                          <div>
                            <label className="block text-[10px] font-black text-slate-400 mb-2">
                              1. 주문 물품 선택
                            </label>
                            <select
                              value={selectedDraftPrintItem?.id || ''}
                              onChange={(e) => applyDraftPrintItemSelection(e.target.value)}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs font-semibold outline-none cursor-pointer"
                            >
                              <option value="">주문 물품을 선택해 주세요</option>
                              {printItemOptions.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.name}
                                  {printItemReferenceText(item) ? ` ${printItemReferenceText(item)}` : ''}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-black text-slate-400 mb-2">
                              {isDraftPrintCustomItem
                                ? '1. 기타소모품 명칭/규격 직접 기재'
                                : '선택 물품 정보/규격'}
                            </label>
                            {isDraftPrintCustomItem ? (
                              <div className="relative animate-fade-in">
                                <input
                                  type="text"
                                  placeholder="직접 기재"
                                  value={detailDraft?.options?.printCustomName || ''}
                                  onChange={(e) =>
                                    patchDraftOptions({ printCustomName: e.target.value })
                                  }
                                  className="w-full bg-white border-2 border-purple-400 focus:border-purple-600 focus:ring-2 focus:ring-purple-200 rounded-xl px-4 py-2.5 text-xs font-bold outline-none shadow-sm text-purple-900"
                                />
                                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[9px] font-black text-purple-500 bg-purple-50 px-2 py-0.5 rounded-md">
                                  입력모드
                                </span>
                              </div>
                            ) : (
                              <div className="w-full bg-slate-100/80 border border-slate-200 rounded-xl px-4 py-3 text-xs font-black text-slate-500 flex items-center justify-between gap-2 shadow-inner">
                                <span className="text-slate-700">
                                  {selectedDraftPrintItem
                                    ? [selectedDraftPrintItem.name, selectedDraftPrintItem.size]
                                        .filter(Boolean)
                                        .join(' ')
                                    : detailDraft?.options?.printItemType || '—'}
                                </span>
                                <span className="text-[10px] text-slate-400 font-bold tracking-wider shrink-0">
                                  ✔️ 선택사항 확인
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-[10px] font-black text-slate-400 mb-2">
                              2. 인쇄 제작 문구1
                            </label>
                            <input
                              type="text"
                              placeholder="예: 앞면 비고 또는 뒷면 비고 등"
                              value={detailDraft?.options?.printItemDetails || ''}
                              onChange={(e) =>
                                patchDraftOptions({ printItemDetails: e.target.value })
                              }
                              className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-xs font-medium outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-black text-slate-400 mb-2">
                              3. 인쇄 제작 문구2
                            </label>
                            <input
                              type="text"
                              placeholder="예: 앞면 비고 또는 뒷면 비고 등"
                              value={detailDraft?.options?.printDeliveryDetails || ''}
                              onChange={(e) =>
                                patchDraftOptions({ printDeliveryDetails: e.target.value })
                              }
                              className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-xs font-medium outline-none"
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <>
                        <DetailRow
                          label="선택 물품 정보/규격"
                          value={formatPrintItemInfoSpec(
                            (detailItem.options || {}) as Record<string, unknown>
                          )}
                          highlight
                        />
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <DetailRow label="2. 인쇄 제작 문구1" value={detailItem.options?.printItemDetails} />
                          <DetailRow label="3. 인쇄 제작 문구2" value={detailItem.options?.printDeliveryDetails} />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* CASE D: 사무문구류 정산 (OFFICE_SUPPLIES) 전용 화면 */}
                {detailItem.category === 'OFFICE_SUPPLIES' && (
                  <div className="animate-fade-in space-y-4">
                    <DetailSectionTitle title="📎 드림디포 견적서 첨부" />
                    {(() => {
                      const quoteAtt = getSuppliesQuoteAttachment(
                        detailEditing ? detailDraft?.options : detailItem.options
                      );
                      const sizeLabel = formatSuppliesQuoteFileSize(quoteAtt?.fileSize);
                      const displayName = quoteReplaceFile?.name || quoteAtt?.fileName || '';
                      const displaySize = quoteReplaceFile
                        ? `${Math.max(1, Math.round(quoteReplaceFile.size / 1024))}KB`
                        : sizeLabel;
                      const quoteKind = String(
                        (detailEditing ? detailDraft?.options?.suppliesQuoteKind : detailItem.options?.suppliesQuoteKind) ||
                          ''
                      ).toLowerCase();
                      const parsedLines = Array.isArray(
                        detailEditing
                          ? detailDraft?.options?.suppliesQuoteLines
                          : detailItem.options?.suppliesQuoteLines
                      )
                        ? (detailEditing
                            ? detailDraft?.options?.suppliesQuoteLines
                            : detailItem.options?.suppliesQuoteLines)
                        : [];
                      const parsedText = String(
                        (detailEditing
                          ? detailDraft?.options?.suppliesQuoteRawText
                          : detailItem.options?.suppliesQuoteRawText) || ''
                      );

                      return (
                        <>
                          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                            <span
                              className="min-w-0 flex-1 text-xs font-medium text-slate-800 truncate"
                              title={displayName}
                            >
                              {displayName
                                ? `${displayName}${displaySize ? ` (${displaySize})` : ''}`
                                : '첨부된 견적서 파일이 없습니다.'}
                            </span>
                            {quoteAtt?.url && !quoteReplaceFile ? (
                              <a
                                href={quoteAtt.url}
                                download={quoteAtt.fileName}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="shrink-0 px-2.5 py-1 text-[10px] font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700"
                              >
                                파일 열기
                              </a>
                            ) : null}
                            {detailEditing ? (
                              <>
                                <input
                                  ref={quoteReplaceInputRef}
                                  type="file"
                                  accept=".xls,.xlsx,.pdf,application/pdf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                                  className="hidden"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0] || null;
                                    if (!f) return;
                                    if (!isExcelQuoteFile(f) && !isPdfQuoteFile(f)) {
                                      alert('엑셀(.xls, .xlsx) 또는 PDF 파일만 첨부할 수 있습니다.');
                                      e.target.value = '';
                                      return;
                                    }
                                    setQuoteReplaceFile(f);
                                    if (isExcelQuoteFile(f)) {
                                      void parseExcelQuoteIntoDraft(f);
                                    } else {
                                      setQuoteReplaceParseError('');
                                      patchDraftOptions({
                                        suppliesQuoteKind: 'pdf',
                                        suppliesQuoteLines: [],
                                      });
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => quoteReplaceInputRef.current?.click()}
                                  className="shrink-0 px-2.5 py-1 text-[10px] font-medium rounded-lg bg-white border border-slate-200 text-slate-700 hover:border-blue-400 hover:bg-blue-50"
                                >
                                  파일 변경
                                </button>
                              </>
                            ) : null}
                          </div>
                          {detailEditing && quoteReplaceParsing ? (
                            <p className="text-[10px] font-medium text-slate-500">품목 인식 중…</p>
                          ) : null}
                          {detailEditing && quoteReplaceParseError ? (
                            <p className="text-[10px] font-medium text-rose-600">{quoteReplaceParseError}</p>
                          ) : null}
                          {detailEditing &&
                          !quoteReplaceParsing &&
                          !quoteReplaceParseError &&
                          parsedLines.length > 0 ? (
                            <p className="text-[10px] font-medium text-emerald-700">
                              품목 {parsedLines.length}건 인식 · 아래 파싱 내용이 함께 갱신됩니다
                            </p>
                          ) : null}
                          <DetailSectionTitle title="견적 내용 붙여넣기" />
                          {detailEditing && quoteKind === 'pdf' ? (
                            <textarea
                              value={parsedText}
                              onChange={(e) =>
                                patchDraftOptions({ suppliesQuoteRawText: e.target.value })
                              }
                              placeholder="PDF 견적서 텍스트 전체를 복사하여 붙여넣어 주세요."
                              className="w-full bg-slate-900 text-emerald-400 p-4 rounded-xl text-[11px] font-medium leading-relaxed whitespace-pre-wrap min-h-[180px] outline-none border border-slate-800"
                            />
                          ) : (
                            <div className="bg-slate-900 text-emerald-400 p-4 rounded-xl text-[11px] font-medium leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto shadow-inner border border-slate-800">
                              {parsedText || '저장된 텍스트 데이터가 비어 있습니다.'}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}

              </div>

              {/* 블록 3. 추가 제작 변수 (배송지보다 위) */}
              {detailItem.category !== 'OFFICE_SUPPLIES' &&
                (detailEditing ||
                  (Array.isArray(detailItem.options?.customRequests) &&
                    detailItem.options.customRequests.length > 0)) && (
                <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-3">
                  <div className="flex justify-between items-center gap-2">
                    <h4 className="font-black text-slate-800 text-sm tracking-tight flex items-center gap-1.5">
                      <span className="w-1.5 h-3.5 bg-blue-600 rounded-sm" />
                      {detailItem.category === 'JEBON'
                        ? `${jebonFormSteps.customRequest}. `
                        : detailItem.category === 'PRINT'
                          ? '4. '
                          : detailItem.category === 'SIGN'
                            ? '7. '
                            : ''}
                      ➕ 추가 제작 변수
                    </h4>
                    {detailEditing && (
                      <button
                        type="button"
                        onClick={() =>
                          patchDraftOptions({
                            customRequests: [
                              ...normalizeCustomRequests(detailDraft?.options?.customRequests),
                              { id: Date.now(), value: '' },
                            ],
                          })
                        }
                        className="px-2 py-0.5 bg-yellow-100 hover:bg-yellow-200 text-yellow-700 border border-yellow-300 rounded-md font-black text-[10px] flex items-center gap-1 transition-all shrink-0"
                      >
                        ➕ 추가
                      </button>
                    )}
                  </div>
                  <div className="border-b border-slate-100" />
                  {detailEditing ? (
                    <div className="space-y-2">
                      <p className="text-[9px] text-slate-400 font-bold leading-snug">
                        「➕ 추가」로 행을 만든 뒤, 내용을 입력한 항목만 저장됩니다. 신청 시 누락했거나 잘못 입력한 항목도 여기서 수정할 수 있습니다.
                      </p>
                      {normalizeCustomRequests(detailDraft?.options?.customRequests).length === 0 ? (
                        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/80 px-3 py-2.5 text-center text-[10px] font-bold text-slate-400">
                          추가할 요청사항이 있으면 우측 「➕ 추가」를 눌러주세요.
                        </div>
                      ) : (
                        normalizeCustomRequests(detailDraft?.options?.customRequests).map(
                          (req, index) => (
                            <div key={req.id} className="flex items-center gap-2">
                              <span className="text-slate-400 font-mono font-bold w-3.5 shrink-0 text-right text-[10px]">
                                {index + 1}.
                              </span>
                              <input
                                type="text"
                                placeholder="요청 사항 혹은 프리뷰 문구 보조 제어 스펙 등 자유롭게 기재"
                                value={req.value}
                                onChange={(e) => {
                                  const value = e.target.value;
                                  const next = normalizeCustomRequests(
                                    detailDraft?.options?.customRequests
                                  ).map((c) => (c.id === req.id ? { ...c, value } : c));
                                  patchDraftOptions({ customRequests: next });
                                }}
                                className="flex-1 min-w-0 bg-white border border-slate-200 rounded-lg px-3 py-2 text-[11px] font-semibold text-slate-800 outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const next = normalizeCustomRequests(
                                    detailDraft?.options?.customRequests
                                  ).filter((c) => c.id !== req.id);
                                  patchDraftOptions({ customRequests: next });
                                }}
                                className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition-all shrink-0 text-sm"
                                title="이 행 삭제"
                              >
                                🗑️
                              </button>
                            </div>
                          )
                        )
                      )}
                    </div>
                  ) : (
                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-1.5 font-bold">
                      {normalizeCustomRequests(detailItem.options?.customRequests).map(
                        (req, i) => (
                          <div key={req.id} className="flex gap-2 text-xs">
                            <span className="text-slate-400 font-mono">{i + 1}.</span>
                            <span className="text-slate-800">{req.value}</span>
                          </div>
                        )
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 블록 4. 배송지 */}
              <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
                {detailEditing ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <DetailSectionTitle title="🚚 최종 제작 사양 배송 주소지" />
                        {resolveDeliveryMode({
                          category: detailItem.category,
                          options: detailDraft?.options,
                        }) === 'CUSTOMER_DIRECT' && (
                          <span className="text-[11px] font-bold text-red-500 bg-red-50 px-2.5 py-1 rounded-lg border border-red-200">
                            고객사/현장 직발송 — 아래 실배송지를 입력해 주세요
                          </span>
                        )}
                        {resolveDeliveryMode({
                          category: detailItem.category,
                          options: detailDraft?.options,
                        }) === 'HQ_RECEIVE' && (
                          <span className="text-[11px] font-bold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200">
                            인증원 수령 — 실배송지는 부서 대장(발주)에서 묶음 배송 시 입력합니다
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 shrink-0 ml-auto">
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={
                              resolveDeliveryMode({
                                category: detailItem.category,
                                options: detailDraft?.options,
                              }) === 'CUSTOMER_DIRECT'
                            }
                            onChange={() =>
                              setDetailDraft((prev: any) => ({
                                ...prev,
                                options: {
                                  ...prev.options,
                                  deliveryMode: 'CUSTOMER_DIRECT',
                                  jebonBatchShipping: false,
                                },
                              }))
                            }
                            className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                          />
                          <span className="text-[11px] font-black text-slate-700">고객사 직발송</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={
                              resolveDeliveryMode({
                                category: detailItem.category,
                                options: detailDraft?.options,
                              }) === 'HQ_RECEIVE'
                            }
                            onChange={() =>
                              setDetailDraft((prev: any) => ({
                                ...prev,
                                options: {
                                  ...prev.options,
                                  deliveryMode: 'HQ_RECEIVE',
                                  jebonBatchShipping: true,
                                },
                              }))
                            }
                            className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                          />
                          <span className="text-[11px] font-black text-slate-700">인증원 수령/묶음 발주</span>
                        </label>
                      </div>
                    </div>

                    {resolveDeliveryMode({
                      category: detailItem.category,
                      options: detailDraft?.options,
                    }) === 'HQ_RECEIVE' ? (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs font-bold text-amber-900 space-y-1">
                        <p className="flex items-center gap-1.5 font-black">
                          <span>🏢</span>
                          <span>인증원 수령 / 묶음 발주 모드</span>
                        </p>
                        <p className="text-slate-600 font-medium">
                          개별 배송지를 입력하지 않고, 발주 관리 탭에서 묶음 발주 시 한 번에 배송 주소를 설정합니다.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-4 pt-1 animate-fade-in">
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                          <div className="md:col-span-3">
                            <label className="block text-[10px] font-black text-slate-500 tracking-widest mb-1.5">
                              수령인 성명
                            </label>
                            <input
                              type="text"
                              placeholder="수령인 성명"
                              value={detailDraft?.options?.receiverName || ''}
                              onChange={(e) =>
                                setDetailDraft((prev: any) => ({
                                  ...prev,
                                  options: { ...prev.options, receiverName: e.target.value },
                                }))
                              }
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
                            />
                          </div>
                          <div className="md:col-span-3">
                            <label className="block text-[10px] font-black text-slate-500 tracking-widest mb-1.5">
                              수령인 연락처
                            </label>
                            <input
                              type="text"
                              placeholder="수령인 연락처"
                              value={detailDraft?.options?.receiverPhone || ''}
                              onChange={(e) =>
                                setDetailDraft((prev: any) => ({
                                  ...prev,
                                  options: {
                                    ...prev.options,
                                    receiverPhone: formatKrPhoneInput(e.target.value),
                                  },
                                }))
                              }
                              inputMode="numeric"
                              maxLength={13}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500 focus:bg-white"
                            />
                          </div>
                          <div className="md:col-span-6">
                            <label className="block text-[10px] font-black text-slate-500 tracking-widest mb-1.5">
                              전사 공통 주소 불러오기
                            </label>
                            <select
                              value={
                                companyAddresses.find(
                                  (a) => a.label === detailDraft?.options?.companyAddressLabel
                                )?.id ||
                                detailDraft?.options?.selectedCompanyAddressId ||
                                ''
                              }
                              onChange={(e) => applyCompanyAddressToDraft(e.target.value)}
                              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 outline-none cursor-pointer focus:border-blue-500 focus:bg-white"
                            >
                              <option value="">직접 입력 / 주소 검색</option>
                              {companyAddresses
                                .filter((a) => a.isActive !== false)
                                .map((a) => (
                                  <option key={a.id} value={a.id}>
                                    🏢 {a.label} — {[a.addressKo, a.addressDetailKo].filter(Boolean).join(' ')}
                                  </option>
                                ))}
                            </select>
                          </div>
                        </div>

                        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2">
                          <div className="flex flex-wrap items-stretch gap-2">
                            <button
                              type="button"
                              onClick={openDetailPostcode}
                              className="shrink-0 px-3 h-10 bg-slate-900 text-white rounded-xl text-[11px] font-black shadow-sm hover:bg-slate-800 transition-all active:scale-95"
                            >
                              🔍 주소 검색
                            </button>
                            <div className="flex items-center gap-1.5 shrink-0 bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                              <span className="text-[9px] font-black text-slate-400">우편</span>
                              <input
                                type="text"
                                value={detailDraft?.options?.shippingZipCode || ''}
                                onChange={(e) =>
                                  setDetailDraft((prev: any) => ({
                                    ...prev,
                                    options: {
                                      ...prev.options,
                                      shippingZipCode: e.target.value,
                                      companyAddressLabel: '',
                                      selectedCompanyAddressId: '',
                                    },
                                  }))
                                }
                                placeholder="우편번호"
                                className="w-16 font-mono text-center text-xs font-black text-blue-600 bg-transparent outline-none"
                              />
                            </div>
                            <input
                              type="text"
                              value={detailDraft?.options?.shippingAddressRoad || ''}
                              onChange={(e) =>
                                setDetailDraft((prev: any) => ({
                                  ...prev,
                                  options: {
                                    ...prev.options,
                                    shippingAddressRoad: e.target.value,
                                    companyAddressLabel: '',
                                    selectedCompanyAddressId: '',
                                  },
                                }))
                              }
                              placeholder="도로명 주소 (검색 또는 전사 주소)"
                              className="flex-[2] min-w-[12rem] h-10 px-3 border border-slate-200 rounded-xl bg-white text-xs font-bold text-slate-800 outline-none focus:border-blue-500"
                            />
                            <div className="flex items-center gap-1.5 flex-[1.2] min-w-[12rem] max-w-[22rem] bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                              <span className="text-[9px] font-black text-blue-600 shrink-0">상세</span>
                              <input
                                type="text"
                                value={detailDraft?.options?.shippingAddressDetail || ''}
                                onChange={(e) =>
                                  setDetailDraft((prev: any) => ({
                                    ...prev,
                                    options: {
                                      ...prev.options,
                                      shippingAddressDetail: e.target.value,
                                    },
                                  }))
                                }
                                placeholder="상세주소 (동·호수 등)"
                                className="min-w-0 flex-1 text-xs font-semibold text-slate-800 outline-none bg-transparent"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <DetailSectionTitle title="🚚 최종 제작 사양 배송 주소지" />
                    {isHqReceiveShip({
                      category: detailItem.category,
                      options: detailItem.options,
                    }) ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs font-bold text-slate-700 space-y-1">
                        <p>
                          {resolveDeliveryMode({
                            category: detailItem.category,
                            options: detailItem.options,
                          }) === 'HQ_RECEIVE'
                            ? '☑ 인증원 수령/묶음 발주'
                            : '배송지 부서 대장 입력'}
                        </p>
                        <p className="text-slate-500 font-medium">
                          신청 시 개별 배송지 미기재 — 부서 발주 시 입력
                        </p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <DetailRow
                          label="수령인 성명"
                          value={detailItem.options?.receiverName}
                          highlight={false}
                        />
                        <DetailRow
                          label="수령인 연락처"
                          value={detailItem.options?.receiverPhone}
                          highlight={false}
                        />
                        <DetailRow
                          label="전사 공통 주소"
                          value={
                            detailItem.options?.companyAddressLabel ||
                            '직접 입력 / 주소 검색'
                          }
                          highlight={false}
                        />
                        <div className="col-span-1 md:col-span-3">
                          <DetailRow
                            label="배송지 (우편번호·도로명·상세)"
                            value={
                              detailItem.options?.shippingAddress ||
                              [
                                detailItem.options?.shippingZipCode &&
                                  `[${detailItem.options.shippingZipCode}]`,
                                detailItem.options?.shippingAddressRoad,
                                detailItem.options?.shippingAddressDetail,
                              ]
                                .filter(Boolean)
                                .join(' ')
                            }
                            highlight={false}
                          />
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* 시스템 내부 보조 서식 — 현판(SIGN)만 */}
              {detailItem.category === 'SIGN' && (
                <div className="bg-slate-200/50 p-6 rounded-2xl border border-slate-300 shadow-inner space-y-3">
                  <div className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                    INTERNAL SYSTEM ONLY
                  </div>
                  <div className="text-xs font-black text-slate-700">
                    🔒 시스템 내부 보관 보조 서식 (외주 발주서 제외 항목)
                  </div>
                  {detailEditing ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                      <div>
                        <label className="block text-[10px] font-black text-slate-500 mb-1">
                          현판 신청 회사 <span className="text-slate-400 font-medium">(선택)</span>
                        </label>
                        <input
                          type="text"
                          value={detailDraft?.options?.companyName || ''}
                          onChange={(e) =>
                            patchDraftOptions({ companyName: e.target.value })
                          }
                          className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-black text-slate-500 mb-1">
                          신청인 정보 <span className="text-slate-400 font-medium">(선택)</span>
                        </label>
                        <input
                          type="text"
                          value={detailDraft?.options?.applicantName || ''}
                          onChange={(e) =>
                            patchDraftOptions({ applicantName: e.target.value })
                          }
                          className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-black text-slate-500 mb-1">
                          기타 <span className="text-slate-400 font-medium">(선택)</span>
                        </label>
                        <input
                          type="text"
                          value={detailDraft?.options?.applicantPhone || ''}
                          onChange={(e) =>
                            patchDraftOptions({ applicantPhone: e.target.value })
                          }
                          className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-semibold outline-none"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                      <DetailRow
                        label="현판 신청 회사"
                        value={detailItem.options?.companyName}
                        highlight={false}
                      />
                      <DetailRow
                        label="신청인 정보"
                        value={detailItem.options?.applicantName}
                        highlight={false}
                      />
                      <DetailRow
                        label="기타"
                        value={detailItem.options?.applicantPhone}
                        highlight={false}
                      />
                    </div>
                  )}
                </div>
              )}

            </div>
            
            <div className="p-5 bg-white border-t border-slate-200 mt-auto shrink-0 flex flex-wrap justify-end gap-2">
              {canShowEdit && !detailEditing && (
                <button
                  type="button"
                  onClick={startDetailEdit}
                  className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-black text-xs transition-colors shadow-md"
                >
                  수정{editPermissionTag === 'Edit' ? '(Edit)' : ''}
                </button>
              )}
              {canShowEdit && detailEditing && (
                <>
                  <button
                    type="button"
                    onClick={cancelDetailEdit}
                    disabled={detailSaving}
                    className="px-6 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-black text-xs transition-colors"
                  >
                    수정 취소
                  </button>
                  <button
                    type="button"
                    onClick={saveDetailEdit}
                    disabled={detailSaving}
                    className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-black text-xs transition-colors shadow-md disabled:opacity-50"
                  >
                    {detailSaving ? '저장 중…' : '수정 확인'}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleClose}
                className="px-8 py-3 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-black text-xs transition-colors shadow-md"
              >
                확인 완료
              </button>
            </div>
          </div>
        </div>
  );
}
