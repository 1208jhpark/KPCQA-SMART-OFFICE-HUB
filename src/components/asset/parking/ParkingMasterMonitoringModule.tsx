'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import CorpCardScaffold from '@/components/asset/corp-card/CorpCardScaffold';
import ParkingPendingCategoryChart from '@/components/asset/parking/ParkingPendingCategoryChart';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';
import LocalQrImage from '@/components/common/LocalQrImage';
import { formatKSTDateTimeMinute, getKSTDateString } from '@/utils/dateUtils';
import { getParkingOnsiteUrl } from '@/utils/equipmentQr';
import {
  PARKING_CATEGORY_OPTIONS,
  normalizeParkingCategory,
  PARKING_HISTORY_PATH,
  PARKING_MASTER_TABS,
  PARKING_MONITORING_PATH,
  PARKING_STATUS_CLASS,
  PARKING_STATUS_LABEL,
  type ParkingPermitStatus,
  normalizeParkingStatus,
  parkingProxyReceiveLabel,
} from '@/lib/parking-permit';

type ParkingItem = {
  id: string;
  postNumber: string;
  unitId?: string;
  unitName: string;
  applicantName: string;
  category: string;
  quantity: number;
  payee: string;
  purpose: string;
  useDate: string;
  checkoutDate?: string | null;
  checkoutByName?: string;
  status: string;
  managerConfirmedBy?: string;
  managerConfirmedAt?: string | Date | null;
  createdAt?: string | Date | null;
};

type UnitOption = { id: string; unit_name: string };
type MemberOption = { id: string; name: string; email: string; unitName: string };

type ConfirmDraft = {
  unitId: string;
  unitName: string;
  checkoutByName: string;
  category: string;
  quantity: string;
};

function formatYmd(raw?: string | Date | null) {
  if (!raw) return '-';
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return getKSTDateString(raw) || '-';
}

function todayYmd() {
  return getKSTDateString() || '';
}

function ManagerConfirmStamp({
  name,
  at,
}: {
  name: string;
  at?: string | Date | null;
}) {
  const full = formatKSTDateTimeMinute(at) || '';
  const datePart = full.split(/\s+/)[0] || getKSTDateString(at ?? undefined) || '-';
  return (
    <span className="block leading-tight" title={`${name} ${datePart}`.trim()}>
      <span className="block tabular-nums text-[11px] font-medium text-slate-700">
        {datePart}
      </span>
      <span className="truncate block text-[10px] font-medium text-sky-700">{name}</span>
    </span>
  );
}

const CELL = 'px-1.5 py-2.5 border-r border-slate-100';
/** 법인카드 모니터링 반출 확인과 동일 */
const CONFIRM_BTN_CHECKOUT =
  'inline-flex items-center justify-center w-[5.25rem] min-w-[5.25rem] px-2 py-1.5 rounded-md text-[11px] font-bold whitespace-nowrap border border-amber-500 bg-amber-400 text-slate-900 shadow-sm hover:bg-amber-500 hover:border-amber-600 disabled:opacity-60';
const CONFIRM_CELL_CHECKOUT = 'bg-amber-50';

export default function ParkingMasterMonitoringModule() {
  const router = useRouter();
  const [items, setItems] = useState<ParkingItem[]>([]);
  const [summary, setSummary] = useState({ pendingCount: 0, issuedToday: 0 });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionKebab, setActionKebab] = useState<{
    id: string;
    top: number;
    left: number;
  } | null>(null);
  const actionKebabRef = useRef<HTMLDivElement | null>(null);
  const [units, setUnits] = useState<UnitOption[]>([]);
  const [confirmRow, setConfirmRow] = useState<ParkingItem | null>(null);
  const [confirmDraft, setConfirmDraft] = useState<ConfirmDraft | null>(null);
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [onsiteUrl, setOnsiteUrl] = useState('');
  const [chartCategory, setChartCategory] = useState('');
  const { editorNames } = useDeptAssignees(PARKING_MONITORING_PATH);

  const filteredItems = useMemo(() => {
    const selected = normalizeParkingCategory(chartCategory);
    if (!selected) return items;
    return items.filter(
      (row) => normalizeParkingCategory(row.category) === selected
    );
  }, [items, chartCategory]);

  useEffect(() => {
    setOnsiteUrl(getParkingOnsiteUrl());
  }, []);

  const printPayload = useMemo(() => onsiteUrl || '', [onsiteUrl]);

  const handlePrint = async () => {
    if (!printPayload) return;
    // noopener 를 넣으면 Chrome 등에서 window.open 이 null 을 반환해 인쇄가 안 됨
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) {
      alert('팝업이 차단되었습니다. 이 사이트 팝업을 허용한 뒤 다시 인쇄해 주세요.');
      return;
    }
    let src =
      (document.getElementById('parking-onsite-qr-img') as HTMLImageElement | null)?.src || '';
    if (!src) {
      try {
        const { generateQrDataUrl } = await import('@/utils/equipmentQr');
        src = await generateQrDataUrl(printPayload, 280);
      } catch {
        src = '';
      }
    }
    w.document.write(`<!DOCTYPE html><html><head><title>주차권 현장신청 QR</title>
<style>
  body{font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box;}
  h1{font-size:16px;font-weight:600;margin:0 0 8px;}
  p{font-size:12px;color:#475569;margin:0 0 16px;text-align:center;word-break:break-all;max-width:360px;}
  img{width:280px;height:280px;}
</style></head><body>
  <h1>현장 주차권 신청</h1>
  <p>${printPayload.replace(/</g, '&lt;')}</p>
  ${src ? `<img src="${src}" alt="QR" />` : '<p>QR 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.</p>'}
</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => {
      try {
        w.print();
      } catch {
        /* ignore */
      }
    }, 300);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/asset/parking/master/monitoring?status=PENDING&t=${Date.now()}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setItems([]);
        setError(String(data.error || '신청 현황을 불러오지 못했습니다.'));
        return;
      }
      const rows = Array.isArray(data.items) ? (data.items as ParkingItem[]) : [];
      setItems(rows.filter((row) => normalizeParkingStatus(row.status) === 'PENDING'));
      setSummary({
        pendingCount: Number(data.summary?.pendingCount || 0),
        issuedToday: Number(data.summary?.issuedToday || 0),
      });
    } catch {
      setItems([]);
      setError('신청 현황을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/admin/units?active=true&t=${Date.now()}`, {
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || cancelled) return;
        const rows = Array.isArray(data) ? data : Array.isArray(data.units) ? data.units : [];
        setUnits(
          rows
            .map((u: any) => ({
              id: String(u.id || '').trim(),
              unit_name: String(u.unit_name || u.unitName || '').trim(),
            }))
            .filter((u: UnitOption) => u.id && u.unit_name)
        );
      } catch {
        if (!cancelled) setUnits([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadMembers = useCallback(async (unitId: string, preferredName?: string) => {
    const uid = String(unitId || '').trim();
    if (!uid) {
      setMembers([]);
      return;
    }
    setMembersLoading(true);
    try {
      const res = await fetch(
        `/api/asset/parking/master/members?unitId=${encodeURIComponent(uid)}&t=${Date.now()}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      const rows = Array.isArray(data.members) ? (data.members as MemberOption[]) : [];
      const preferred = String(preferredName || '').trim();
      const list = [...rows];
      if (preferred && !list.some((m) => m.name === preferred)) {
        list.unshift({ id: `applicant:${preferred}`, name: preferred, email: '', unitName: '' });
      }
      setMembers(list);
      setConfirmDraft((prev) => {
        if (!prev) return prev;
        const stillOk = list.some((m) => m.name === prev.checkoutByName);
        if (stillOk) return prev;
        return {
          ...prev,
          checkoutByName: preferred || list[0]?.name || '',
        };
      });
    } catch {
      setMembers([]);
    } finally {
      setMembersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!confirmDraft?.unitId) return;
    void loadMembers(confirmDraft.unitId, confirmRow?.applicantName);
  }, [confirmDraft?.unitId, confirmRow?.applicantName, loadMembers]);

  useEffect(() => {
    if (!actionKebab) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (actionKebabRef.current?.contains(t)) return;
      if ((e.target as HTMLElement | null)?.closest?.('[data-action-kebab]')) return;
      setActionKebab(null);
    };
    const onWin = () => setActionKebab(null);
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('scroll', onWin, true);
    window.addEventListener('resize', onWin);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('scroll', onWin, true);
      window.removeEventListener('resize', onWin);
    };
  }, [actionKebab]);

  const reject = async (item: ParkingItem) => {
    const input = window.prompt('반려 사유를 입력하세요. (신청 부서에 표시됩니다)');
    if (input === null) return;
    const reason = input.trim();
    if (!confirm(`「${item.postNumber}」을(를) 반려할까요?`)) return;
    setSaving(true);
    setActionKebab(null);
    try {
      const res = await fetch('/api/asset/parking/master/monitoring', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, action: 'reject', rejectReason: reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(String(data.error || '반려 처리에 실패했습니다.'));
        return;
      }
      await load();
    } finally {
      setSaving(false);
    }
  };

  const openConfirmCheckout = (item: ParkingItem) => {
    const unitId = String(item.unitId || '').trim();
    const unitName = String(item.unitName || '').trim();
    setConfirmRow(item);
    setConfirmDraft({
      unitId,
      unitName,
      checkoutByName: String(item.checkoutByName || item.applicantName || '').trim(),
      category: normalizeParkingCategory(item.category),
      quantity: String(item.quantity ?? 1),
    });
  };

  const submitConfirmCheckout = async () => {
    if (!confirmRow || !confirmDraft) return;
    if (!confirmDraft.unitId) return alert('반출부서를 선택해 주세요.');
    if (!confirmDraft.checkoutByName.trim()) return alert('반출자를 선택해 주세요.');
    if (!confirmDraft.category.trim()) return alert('구분을 선택해 주세요.');
    const qty = Math.max(1, Math.round(Number(confirmDraft.quantity) || 1));
    setSaving(true);
    try {
      const res = await fetch('/api/asset/parking/master/monitoring', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: confirmRow.id,
          action: 'confirm-checkout',
          unitId: confirmDraft.unitId,
          unitName: confirmDraft.unitName,
          checkoutByName: confirmDraft.checkoutByName.trim(),
          category: confirmDraft.category.trim(),
          quantity: qty,
          checkoutDate: todayYmd(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(String(data.error || '반출 확인에 실패했습니다.'));
        return;
      }
      const doneId = confirmRow.id;
      setConfirmRow(null);
      setConfirmDraft(null);
      setItems((prev) => prev.filter((row) => row.id !== doneId));
      router.push(PARKING_HISTORY_PATH);
    } finally {
      setSaving(false);
    }
  };

  const kebabItem = actionKebab
    ? items.find((row) => row.id === actionKebab.id) || null
    : null;

  return (
    <>
    <CorpCardScaffold
      titleEn="Parking Permit Master"
      title="주차권 발급 모니터링"
      description="발급 대기 신청을 확인하고, 반출 확인 시 발급 완료·이력으로 넘깁니다."
      tabs={PARKING_MASTER_TABS}
      tabPrefix="/asset/parking/master"
      hideUserName
      bannerTone="slate"
      showPermissionChips
      menuPath={PARKING_MONITORING_PATH}
      bannerActions={
        <button
          type="button"
          onClick={() => setQrOpen(true)}
          title="현장신청 QR — 클릭하면 크게 보기·인쇄"
          aria-label="현장신청 QR 열기"
          className="shrink-0 rounded-lg border border-white/40 bg-white p-1.5 shadow-sm hover:ring-2 hover:ring-white/50 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          {printPayload ? (
            <LocalQrImage
              payload={printPayload}
              size={72}
              alt="현장신청 QR"
              className="block rounded-sm"
            />
          ) : (
            <span className="block w-[72px] h-[72px] rounded-sm bg-slate-100 animate-pulse" />
          )}
        </button>
      }
    >
      <ParkingPendingCategoryChart
        items={items}
        selectedCategory={chartCategory}
        onSelectedCategory={setChartCategory}
      />
      <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden">
        <div className="p-4 px-6 bg-zinc-700 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-2.5 h-2.5 rounded-full bg-zinc-300" />
            <h2 className="text-sm font-medium text-white tracking-tight">부서 신청 현황</h2>
            <span className="text-[11px] font-medium bg-white/15 text-white px-2 py-0.5 rounded-md">
              {filteredItems.length}건
            </span>
            {summary.pendingCount > 0 ? (
              <span className="text-[11px] font-medium bg-amber-400/90 text-amber-950 px-2 py-0.5 rounded-md">
                대기 {summary.pendingCount}
              </span>
            ) : null}
            <DeptAssigneeLine editorNames={editorNames} onColor />
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="h-7 px-2.5 rounded-md border border-slate-200 bg-white text-[10px] font-medium text-slate-700 hover:bg-slate-50"
          >
            새로고침
          </button>
        </div>

        {error ? (
          <div className="mx-4 mt-4 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3 text-xs font-medium text-amber-800">
            {error}
            <button type="button" onClick={() => void load()} className="ml-3 underline">
              다시 시도
            </button>
          </div>
        ) : null}

        <div className="overflow-x-auto">
          {loading ? (
            <p className="py-16 text-center text-slate-400 text-xs">불러오는 중…</p>
          ) : filteredItems.length === 0 ? (
            <p className="py-16 text-center text-slate-400 text-xs">
              {items.length === 0
                ? '발급 대기 신청이 없습니다.'
                : '선택한 구분의 발급 대기 신청이 없습니다.'}
            </p>
          ) : (
            <table className="w-full min-w-[1040px] table-fixed text-center border-collapse">
              <colgroup>
                <col className="w-[3%]" />
                <col className="w-[7%]" />
                <col className="w-[7%]" />
                <col className="w-[7%]" />
                <col className="w-[6%]" />
                <col className="w-[8%]" />
                <col className="w-[6%]" />
                <col className="w-[4%]" />
                <col className="w-[14%]" />
                <col className="w-[18%]" />
                <col className="w-[5%]" />
                <col className="w-[10%]" />
                <col className="w-[5%]" />
              </colgroup>
              <thead className="text-[11px] font-medium border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">No</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">신청일자</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">신청자</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">반출일자</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">구분</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">반출부서</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">반출예정자</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">수량</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">지급처</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">용도</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">상태</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">관리담당자 확인</th>
                  <th className="px-1.5 py-2.5">관리액션</th>
                </tr>
              </thead>
              <tbody className="text-[11px]">
                {filteredItems.map((item, index) => {
                  const st = (normalizeParkingStatus(item.status) ||
                    'PENDING') as ParkingPermitStatus;
                  const canManage = st === 'PENDING';
                  const managerName = String(item.managerConfirmedBy || '').trim();
                  const canConfirmCheckout = canManage && !managerName;
                  const checkoutDate = item.checkoutDate || item.useDate;
                  const checkoutBy =
                    item.checkoutByName ||
                    (st === 'ISSUED' ? item.applicantName : '');
                  const proxyLabel = parkingProxyReceiveLabel(
                    checkoutBy,
                    item.applicantName
                  );
                  return (
                    <tr
                      key={item.id}
                      className="border-b border-slate-100 hover:bg-slate-50/80"
                    >
                      <td className={`${CELL} tabular-nums text-slate-500`}>{index + 1}</td>
                      <td className={`${CELL} tabular-nums text-slate-700`}>
                        {formatYmd(item.createdAt)}
                      </td>
                      <td className={`${CELL} text-slate-800`}>{item.applicantName || '-'}</td>
                      <td className={`${CELL} tabular-nums text-slate-700`}>
                        {formatYmd(checkoutDate)}
                      </td>
                      <td className={`${CELL} text-slate-700`}>
                        {normalizeParkingCategory(item.category) || '-'}
                      </td>
                      <td className={`${CELL} text-slate-700`}>{item.unitName || '-'}</td>
                      <td className={`${CELL} text-slate-700`}>
                        {checkoutBy ? (
                          <span className="block leading-tight">
                            <span className="block">{checkoutBy}</span>
                            {proxyLabel ? (
                              <span className="block text-[10px] font-medium text-blue-700">
                                ({proxyLabel})
                              </span>
                            ) : null}
                          </span>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className={`${CELL} tabular-nums text-slate-700`}>
                        {item.quantity ?? 1}
                      </td>
                      <td className={`${CELL} text-slate-700`}>{item.payee || '-'}</td>
                      <td className={`${CELL} text-slate-700`}>
                        <span className="block truncate" title={item.purpose || undefined}>
                          {item.purpose || '-'}
                        </span>
                      </td>
                      <td className={CELL}>
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-medium ${PARKING_STATUS_CLASS[st]}`}
                        >
                          {PARKING_STATUS_LABEL[st]}
                        </span>
                      </td>
                      <td
                        className={`px-1.5 py-2.5 border-r border-slate-100 ${
                          canConfirmCheckout ? CONFIRM_CELL_CHECKOUT : ''
                        }`}
                      >
                        {managerName ? (
                          <ManagerConfirmStamp
                            name={managerName}
                            at={item.managerConfirmedAt}
                          />
                        ) : canConfirmCheckout ? (
                          <button
                            type="button"
                            disabled={saving}
                            title="반출 확인"
                            onClick={() => openConfirmCheckout(item)}
                            className={CONFIRM_BTN_CHECKOUT}
                          >
                            반출 확인
                          </button>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      <td className="px-1.5 py-2.5">
                        {canManage ? (
                          <button
                            type="button"
                            data-action-kebab
                            disabled={saving}
                            title="더보기"
                            onClick={(e) => {
                              const rect = (
                                e.currentTarget as HTMLButtonElement
                              ).getBoundingClientRect();
                              setActionKebab({
                                id: item.id,
                                top: rect.bottom + 4,
                                left: Math.max(8, rect.right - 132),
                              });
                            }}
                            className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                              actionKebab?.id === item.id
                                ? 'bg-slate-200 text-slate-800'
                                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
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
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {actionKebab && kebabItem
        ? createPortal(
            <div
              ref={actionKebabRef}
              style={{ top: actionKebab.top, left: actionKebab.left }}
              className="fixed z-[500] w-[132px] rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-left"
            >
              <button
                type="button"
                disabled={saving}
                className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                onClick={() => void reject(kebabItem)}
              >
                반려
              </button>
            </div>,
            document.body
          )
        : null}

      {confirmRow && confirmDraft ? (
        <div className="fixed inset-0 z-[55] bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-lg border border-slate-200 shadow-xl overflow-hidden">
            <div className="px-5 py-3 bg-amber-500 text-slate-900 text-sm font-semibold">
              반출 확인 · {confirmRow.postNumber}
            </div>
            <div className="p-5 space-y-3">
              <p className="text-[11px] font-medium text-slate-500">
                신청자 {confirmRow.applicantName || '-'} · 반출일자는 확인 당일(
                {todayYmd()})로 저장됩니다.
              </p>
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">반출부서</span>
                <select
                  value={confirmDraft.unitId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const found = units.find((u) => u.id === nextId);
                    setConfirmDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            unitId: nextId,
                            unitName: found?.unit_name || prev.unitName,
                          }
                        : prev
                    );
                  }}
                  className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-900 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                >
                  {!confirmDraft.unitId ? (
                    <option value="" disabled>
                      선택
                    </option>
                  ) : null}
                  {confirmDraft.unitId &&
                  !units.some((u) => u.id === confirmDraft.unitId) ? (
                    <option value={confirmDraft.unitId}>
                      {confirmDraft.unitName || confirmDraft.unitId}
                    </option>
                  ) : null}
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.unit_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">반출자</span>
                <select
                  value={confirmDraft.checkoutByName}
                  disabled={membersLoading}
                  onChange={(e) =>
                    setConfirmDraft((prev) =>
                      prev ? { ...prev, checkoutByName: e.target.value } : prev
                    )
                  }
                  className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-900 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100 disabled:opacity-60"
                >
                  {!confirmDraft.checkoutByName ? (
                    <option value="" disabled>
                      {membersLoading ? '불러오는 중…' : '선택'}
                    </option>
                  ) : null}
                  {confirmDraft.checkoutByName &&
                  !members.some((m) => m.name === confirmDraft.checkoutByName) ? (
                    <option value={confirmDraft.checkoutByName}>
                      {confirmDraft.checkoutByName}
                    </option>
                  ) : null}
                  {members.map((m) => (
                    <option key={m.id} value={m.name}>
                      {m.name}
                    </option>
                  ))}
                </select>
                {(() => {
                  const proxyHint = parkingProxyReceiveLabel(
                    confirmDraft.checkoutByName,
                    confirmRow.applicantName
                  );
                  return proxyHint ? (
                    <p className="text-[11px] font-medium text-blue-700">({proxyHint})</p>
                  ) : null;
                })()}
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-slate-600">구분</span>
                  <select
                    value={
                      PARKING_CATEGORY_OPTIONS.includes(
                        confirmDraft.category as (typeof PARKING_CATEGORY_OPTIONS)[number]
                      )
                        ? confirmDraft.category
                        : confirmDraft.category
                          ? confirmDraft.category
                          : ''
                    }
                    onChange={(e) =>
                      setConfirmDraft((prev) =>
                        prev ? { ...prev, category: e.target.value } : prev
                      )
                    }
                    className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-900 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                  >
                    {!confirmDraft.category ? (
                      <option value="" disabled>
                        선택
                      </option>
                    ) : null}
                    {confirmDraft.category &&
                    !PARKING_CATEGORY_OPTIONS.includes(
                      confirmDraft.category as (typeof PARKING_CATEGORY_OPTIONS)[number]
                    ) ? (
                      <option value={confirmDraft.category}>{confirmDraft.category}</option>
                    ) : null}
                    {PARKING_CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-slate-600">수량</span>
                  <input
                    type="number"
                    min={1}
                    max={9999}
                    value={confirmDraft.quantity}
                    onChange={(e) =>
                      setConfirmDraft((prev) =>
                        prev ? { ...prev, quantity: e.target.value } : prev
                      )
                    }
                    className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-900 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                  />
                </label>
              </div>
              <p className="text-[11px] font-medium text-slate-500 leading-relaxed">
                위 내용으로 반출을 확인할까요? 확인 후 발급 완료로 처리되며 발급 이력으로 이동합니다.
              </p>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmRow(null);
                    setConfirmDraft(null);
                  }}
                  className="h-8 px-3 rounded-md text-[11px] font-medium border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                >
                  취소
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void submitConfirmCheckout()}
                  className={
                    saving
                      ? 'h-8 px-3 rounded-md text-[11px] font-bold bg-slate-300 text-white cursor-not-allowed'
                      : CONFIRM_BTN_CHECKOUT
                  }
                >
                  반출 확인
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </CorpCardScaffold>

      {qrOpen ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setQrOpen(false)}
          role="presentation"
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="현장신청 QR"
          >
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-medium text-slate-800">현장신청 QR</h3>
              <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                휴대폰으로 스캔하면 로그인 없이 현장 주차권 신청 화면이 열립니다.
              </p>
            </div>
            <div className="px-5 py-6 flex flex-col items-center gap-3">
              {printPayload ? (
                <LocalQrImage
                  payload={printPayload}
                  size={220}
                  alt="주차권 현장신청 QR"
                  className="rounded-lg border border-slate-100"
                />
              ) : (
                <div className="w-[220px] h-[220px] bg-slate-50 animate-pulse rounded-lg" />
              )}
              <QrPrintBridge payload={printPayload} />
              <p className="text-[10px] text-slate-400 text-center break-all px-2">{printPayload}</p>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-slate-600 hover:bg-slate-200/60"
              >
                닫기
              </button>
              <button
                type="button"
                onClick={handlePrint}
                disabled={!printPayload}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-white hover:bg-slate-900 disabled:opacity-40"
              >
                인쇄
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function QrPrintBridge({ payload }: { payload: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let cancelled = false;
    if (!payload) {
      setSrc('');
      return;
    }
    import('@/utils/equipmentQr').then(({ generateQrDataUrl }) =>
      generateQrDataUrl(payload, 280).then((url) => {
        if (!cancelled) setSrc(url);
      })
    );
    return () => {
      cancelled = true;
    };
  }, [payload]);
  if (!src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img id="parking-onsite-qr-img" src={src} alt="" className="hidden" width={280} height={280} />
  );
}
