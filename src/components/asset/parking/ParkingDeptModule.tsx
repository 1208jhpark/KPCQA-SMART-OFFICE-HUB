'use client';

import React, { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CorpCardScaffold from '@/components/asset/corp-card/CorpCardScaffold';
import { getKSTDateString } from '@/utils/dateUtils';
import {
  DEFAULT_PARKING_GROUPWARE_URL,
  resolveParkingGroupwareUrl,
} from '@/lib/parking-groupware';
import {
  PARKING_CATEGORY_OPTIONS,
  PARKING_DEPT_PATH,
  PARKING_DEPT_TABS,
  PARKING_PURPOSE_CUSTOM,
  PARKING_PURPOSE_OPTIONS,
  PARKING_STATUS_CLASS,
  PARKING_STATUS_LABEL,
  type ParkingPermitStatus,
  isParkingAllDayCategory,
  normalizeParkingCategory,
  normalizeParkingStatus,
  parkingProxyReceiveLabel,
  parkingPurposeOptionStyle,
  parkingPurposeSelectStyle,
  resolveParkingPurposeSelect,
} from '@/lib/parking-permit';

type DeptMember = { id: string; name: string; email: string; unitName: string };

const SETTINGS_PATH = '/api/asset/parking/dept/settings';
const GROUPWARE_STORAGE_PREFIX = 'parking_groupware_url:';

function groupwareStorageKey(userKey: string) {
  return `${GROUPWARE_STORAGE_PREFIX}${String(userKey || 'anon').trim().toLowerCase()}`;
}

function ParkingGroupwareShortcut({
  url,
  onSettings,
  className = '',
}: {
  url: string;
  onSettings?: () => void;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center flex-wrap gap-1 ${className}`}>
      <span className="text-[11px] font-medium text-amber-800">
        💡 종일권은 신청 전 그룹웨어 결재가 필수입니다.
      </span>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 h-8 px-3 rounded-md text-[13px] font-medium bg-sky-600 text-white hover:bg-sky-700"
      >
        주차권(종일권) 지급 신청서 바로가기
        <span aria-hidden>↗</span>
      </a>
      <button
        type="button"
        onClick={onSettings}
        aria-label="그룹웨어 바로가기 경로 설정"
        title="개인 경로 설정"
        className="h-6 w-6 rounded-md text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700"
      >
        ⚙
      </button>
    </span>
  );
}

type ParkingItem = {
  id: string;
  postNumber: string;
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
  createdAt?: string | Date | null;
  rejectedAt?: string | Date | null;
  rejectedByName?: string;
  rejectReason?: string;
};

type EditDraft = {
  useDate: string;
  category: string;
  quantity: string;
  payee: string;
  purposeSelect: string;
  purposeCustom: string;
  checkoutByName: string;
};

function formatYmd(raw?: string | Date | null) {
  if (!raw) return '-';
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return getKSTDateString(raw) || '-';
}

function todayYmd() {
  return getKSTDateString() || '';
}

const CELL = 'px-1.5 py-2.5 border-r border-slate-100';
const INPUT =
  'w-full h-8 rounded-md border border-sky-200 bg-white px-1.5 text-[11px] text-slate-900 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-100';

export default function ParkingDeptModule() {
  const [items, setItems] = useState<ParkingItem[]>([]);
  const [unitName, setUnitName] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [useDate, setUseDate] = useState(todayYmd());
  const [category, setCategory] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [payee, setPayee] = useState('');
  const [purposeSelect, setPurposeSelect] = useState('');
  const [purposeCustom, setPurposeCustom] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [actionKebab, setActionKebab] = useState<{
    id: string;
    top: number;
    left: number;
  } | null>(null);
  const actionKebabRef = useRef<HTMLDivElement | null>(null);
  const [rejectReasonItem, setRejectReasonItem] = useState<ParkingItem | null>(null);
  const [groupwareUrl, setGroupwareUrl] = useState(DEFAULT_PARKING_GROUPWARE_URL);
  const [groupwareEditor, setGroupwareEditor] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState('');
  const [deptMembers, setDeptMembers] = useState<DeptMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [drafterId, setDrafterId] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [myUserId, setMyUserId] = useState('');
  const isAllDay = isParkingAllDayCategory(category);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/asset/parking/dept?t=${Date.now()}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setItems([]);
        setError(String(data.error || '목록을 불러오지 못했습니다.'));
        return;
      }
      setUnitName(String(data.unitName || '').trim());
      const rows = Array.isArray(data.items) ? (data.items as ParkingItem[]) : [];
      // 발급 대기·반려만 표시 — 발급완료는 마스터에서 관리
      setItems(
        rows.filter((row) => {
          const st = normalizeParkingStatus(row.status);
          return st === 'PENDING' || st === 'REJECTED';
        })
      );
    } catch {
      setItems([]);
      setError('목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadDeptMembers = useCallback(async () => {
    setMembersLoading(true);
    try {
      const res = await fetch('/api/asset/parking/dept/members', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDeptMembers([]);
        return;
      }
      const list = Array.isArray(data.members) ? (data.members as DeptMember[]) : [];
      setDeptMembers(list);
      const selfId = String(data.myUserId || '').trim();
      if (selfId) {
        setMyUserId(selfId);
        setDrafterId((prev) => prev || selfId);
        setRecipientId((prev) => prev || selfId);
      }
    } catch {
      setDeptMembers([]);
    } finally {
      setMembersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isAllDay) return;
    if (deptMembers.length > 0 || membersLoading) return;
    void loadDeptMembers();
  }, [isAllDay, deptMembers.length, membersLoading, loadDeptMembers]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${SETTINGS_PATH}?t=${Date.now()}`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || cancelled) return;
        const email = String(data.userEmail || '').trim();
        if (email) setUserEmail(email);
        try {
          const stored = localStorage.getItem(groupwareStorageKey(email));
          if (stored) {
            setGroupwareUrl(resolveParkingGroupwareUrl(stored));
          }
        } catch {
          /* ignore */
        }
        const url = String(data.groupwareShortcutUrl || '').trim();
        if (!url) return;
        const next = resolveParkingGroupwareUrl(url);
        setGroupwareUrl(next);
        try {
          if (email) localStorage.setItem(groupwareStorageKey(email), next);
        } catch {
          /* ignore */
        }
      } catch {
        /* keep default */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveGroupware = async () => {
    if (groupwareEditor == null) return;
    const next = resolveParkingGroupwareUrl(groupwareEditor);
    setGroupwareUrl(next);
    try {
      if (userEmail) localStorage.setItem(groupwareStorageKey(userEmail), next);
    } catch {
      /* ignore */
    }
    try {
      await fetch(SETTINGS_PATH, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupwareShortcutUrl: next }),
      });
    } catch {
      /* local save still applied */
    }
    setGroupwareEditor(null);
  };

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

  const visible = items;
  const pendingCount = items.filter(
    (row) => normalizeParkingStatus(row.status) === 'PENDING'
  ).length;
  const rejectedCount = items.filter(
    (row) => normalizeParkingStatus(row.status) === 'REJECTED'
  ).length;
  const resolvedPurpose =
    purposeSelect === PARKING_PURPOSE_CUSTOM
      ? purposeCustom.trim()
      : purposeSelect.trim();
  const canSubmit =
    Boolean(useDate) &&
    Boolean(category.trim()) &&
    Boolean(payee.trim()) &&
    Boolean(resolvedPurpose) &&
    Number(quantity) >= 1 &&
    (!isAllDay || (Boolean(drafterId) && Boolean(recipientId)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!useDate) return alert('반출예정일을 선택해 주세요.');
    if (!category.trim()) return alert('구분을 선택해 주세요.');
    if (!payee.trim()) return alert('지급처를 입력해 주세요.');
    if (!purposeSelect) return alert('용도를 선택해 주세요.');
    if (!resolvedPurpose) {
      return alert(
        purposeSelect === PARKING_PURPOSE_CUSTOM
          ? '용도를 직접 입력해 주세요.'
          : '용도를 선택해 주세요.'
      );
    }
    if (isAllDay) {
      if (!drafterId) return alert('기안자를 선택해 주세요.');
      if (!recipientId) return alert('수령자를 선택해 주세요.');
    }
    const qty = Math.max(1, Math.round(Number(quantity) || 1));
    setSaving(true);
    try {
      const res = await fetch('/api/asset/parking/dept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          useDate,
          category: normalizeParkingCategory(category),
          quantity: qty,
          payee: payee.trim(),
          purpose: resolvedPurpose,
          ...(isAllDay
            ? {
                applicantUserId: drafterId,
                recipientUserId: recipientId,
              }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(String(data.error || '신청에 실패했습니다.'));
        return;
      }
      setUseDate(todayYmd());
      setCategory('');
      setQuantity('1');
      setPayee('');
      setPurposeSelect('');
      setPurposeCustom('');
      setDrafterId(myUserId);
      setRecipientId(myUserId);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (item: ParkingItem) => {
    const purposeParts = resolveParkingPurposeSelect(item.purpose || '');
    setEditingId(item.id);
    setDraft({
      useDate: formatYmd(item.checkoutDate || item.useDate) || todayYmd(),
      category: normalizeParkingCategory(item.category) || '',
      quantity: String(item.quantity ?? 1),
      payee: item.payee || '',
      purposeSelect: purposeParts.select,
      purposeCustom: purposeParts.custom,
      checkoutByName: String(item.checkoutByName || item.applicantName || '').trim(),
    });
    setActionKebab(null);
    if (deptMembers.length === 0 && !membersLoading) void loadDeptMembers();
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft(null);
  };

  const saveEdit = async (item: ParkingItem) => {
    if (!draft) return;
    if (!draft.useDate) return alert('반출예정일을 선택해 주세요.');
    if (!draft.category.trim()) return alert('구분을 선택해 주세요.');
    if (!draft.payee.trim()) return alert('지급처를 입력해 주세요.');
    if (!draft.purposeSelect) return alert('용도를 선택해 주세요.');
    if (!draft.checkoutByName.trim()) return alert('반출예정자를 선택해 주세요.');
    const purposeValue =
      draft.purposeSelect === PARKING_PURPOSE_CUSTOM
        ? draft.purposeCustom.trim()
        : draft.purposeSelect.trim();
    if (!purposeValue) {
      return alert(
        draft.purposeSelect === PARKING_PURPOSE_CUSTOM
          ? '용도를 직접 입력해 주세요.'
          : '용도를 선택해 주세요.'
      );
    }
    const qty = Math.max(1, Math.round(Number(draft.quantity) || 1));
    const isResubmit = normalizeParkingStatus(item.status) === 'REJECTED';
    if (isResubmit && !confirm(`「${item.postNumber}」을(를) 수정 내용으로 재신청할까요?`)) {
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/asset/parking/dept', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: item.id,
          ...(isResubmit ? { action: 'resubmit' } : {}),
          useDate: draft.useDate,
          category: normalizeParkingCategory(draft.category),
          quantity: qty,
          payee: draft.payee.trim(),
          purpose: purposeValue,
          checkoutByName: draft.checkoutByName.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(
          String(data.error || (isResubmit ? '재신청에 실패했습니다.' : '수정에 실패했습니다.'))
        );
        return;
      }
      cancelEdit();
      await load();
    } finally {
      setSaving(false);
    }
  };

  const cancelItem = async (item: ParkingItem) => {
    if (!confirm(`「${item.postNumber}」 신청을 취소할까요?`)) return;
    setSaving(true);
    setActionKebab(null);
    try {
      const res = await fetch('/api/asset/parking/dept', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, action: 'cancel' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(String(data.error || '취소에 실패했습니다.'));
        return;
      }
      if (editingId === item.id) cancelEdit();
      setItems((prev) => prev.filter((row) => row.id !== item.id));
    } finally {
      setSaving(false);
    }
  };

  const kebabItem = actionKebab
    ? items.find((row) => row.id === actionKebab.id) || null
    : null;

  return (
    <CorpCardScaffold
      titleEn="Parking Permit"
      title="주차권 신청"
      description={`${unitName || '소속 부서'} 주차권을 반출 전에 신청합니다. 발급 완료 건은 마스터에서 확인합니다.`}
      tabs={PARKING_DEPT_TABS}
      tabPrefix="/asset/parking/dept"
      bannerLead="dept"
      bannerTone="slate"
      menuPath={PARKING_DEPT_PATH}
    >
      <form
        onSubmit={(e) => void submit(e)}
        className="mb-4 rounded-2xl border-2 border-sky-300 bg-gradient-to-r from-sky-50 via-white to-emerald-50 p-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-3">
          <div>
            <p className="text-[13px] font-semibold text-slate-800">주차권 바로 신청</p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              반출예정일 · 구분 · 수량 · 지급처 · 용도를 선택한 뒤 신청하세요
            </p>
          </div>
          <ParkingGroupwareShortcut
            url={groupwareUrl}
            onSettings={() => setGroupwareEditor(groupwareUrl)}
            className="justify-end"
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block space-y-1.5 w-[11.5rem] shrink-0">
            <span className="text-[11px] font-semibold text-sky-800">반출예정일</span>
            <input
              type="date"
              required
              value={useDate}
              onChange={(e) => setUseDate(e.target.value)}
              className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
            />
          </label>
          <label className="block space-y-1.5 w-[10.5rem] shrink-0">
            <span className="text-[11px] font-semibold text-sky-800">구분</span>
            <select
              required
              value={category}
              onChange={(e) => {
                const next = e.target.value;
                setCategory(next);
                if (!isParkingAllDayCategory(next)) {
                  setDrafterId(myUserId);
                  setRecipientId(myUserId);
                }
              }}
              className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
            >
              <option value="" disabled>
                선택
              </option>
              {PARKING_CATEGORY_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt === '종일' ? '종일(사전결제필요)' : opt}
                </option>
              ))}
            </select>
          </label>
          {isAllDay ? (
            <>
              <label className="block space-y-1.5 w-[10.5rem] shrink-0">
                <span className="text-[11px] font-semibold text-sky-800">기안자</span>
                <select
                  required
                  value={drafterId}
                  onChange={(e) => setDrafterId(e.target.value)}
                  disabled={membersLoading}
                  className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100 disabled:bg-slate-50"
                >
                  <option value="">
                    {membersLoading ? '불러오는 중…' : '기안자 선택'}
                  </option>
                  {deptMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1.5 w-[10.5rem] shrink-0">
                <span className="text-[11px] font-semibold text-sky-800">수령자</span>
                <select
                  required
                  value={recipientId}
                  onChange={(e) => setRecipientId(e.target.value)}
                  disabled={membersLoading}
                  className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100 disabled:bg-slate-50"
                >
                  <option value="">
                    {membersLoading ? '불러오는 중…' : '수령자 선택'}
                  </option>
                  {deptMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
          <label className="block space-y-1.5 w-[5.5rem] shrink-0">
            <span className="text-[11px] font-semibold text-sky-800">수량</span>
            <input
              type="number"
              required
              min={1}
              max={9999}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
            />
          </label>
          <label className="block space-y-1.5 w-[12rem] shrink-0">
            <span className="text-[11px] font-semibold text-sky-800">지급처</span>
            <input
              required
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none placeholder:text-slate-400 focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
              placeholder="지급처"
            />
          </label>
          <label
            className={`block space-y-1.5 ${
              purposeSelect === PARKING_PURPOSE_CUSTOM
                ? 'w-[9.5rem] shrink-0'
                : 'flex-1 min-w-[12rem]'
            }`}
          >
            <span className="text-[11px] font-semibold text-sky-800">용도</span>
            <select
              required
              value={purposeSelect}
              onChange={(e) => {
                const next = e.target.value;
                setPurposeSelect(next);
                if (next !== PARKING_PURPOSE_CUSTOM) setPurposeCustom('');
              }}
              style={parkingPurposeSelectStyle(purposeSelect)}
              className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
            >
              <option value="" disabled>
                선택
              </option>
              {PARKING_PURPOSE_OPTIONS.map((opt) => (
                <option key={opt} value={opt} style={parkingPurposeOptionStyle(opt)}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
          {purposeSelect === PARKING_PURPOSE_CUSTOM ? (
            <label className="block space-y-1.5 flex-1 min-w-[14rem]">
              <span className="text-[11px] font-semibold text-sky-800">용도 직접 입력</span>
              <input
                required
                value={purposeCustom}
                onChange={(e) => setPurposeCustom(e.target.value)}
                className="w-full h-11 rounded-xl border-2 border-sky-200 bg-white px-3.5 text-[14px] font-medium text-slate-900 outline-none placeholder:text-slate-400 focus:border-sky-500 focus:ring-2 focus:ring-sky-100"
                placeholder="용도를 입력하세요"
              />
            </label>
          ) : null}
          <button
            type="submit"
            disabled={saving || !canSubmit}
            className="h-11 px-6 rounded-xl bg-emerald-600 text-[14px] font-semibold text-white shadow-md hover:bg-emerald-700 disabled:opacity-50 shrink-0 ml-auto"
          >
            {saving ? '신청 중…' : '주차권 신청'}
          </button>
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden">
        <div className="p-4 px-6 bg-zinc-700 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-2.5 h-2.5 rounded-full bg-zinc-300" />
            <h2 className="text-sm font-medium text-white tracking-tight">
              {unitName ? `${unitName} 부서 신청 현황` : '부서 신청 현황'}
            </h2>
            <span className="text-[11px] font-medium bg-white/15 text-white px-2 py-0.5 rounded-md">
              {visible.length}건
            </span>
            {pendingCount > 0 ? (
              <span className="text-[11px] font-medium bg-amber-400/90 text-amber-950 px-2 py-0.5 rounded-md">
                대기 {pendingCount}
              </span>
            ) : null}
            {rejectedCount > 0 ? (
              <span className="text-[11px] font-medium bg-rose-400/90 text-rose-950 px-2 py-0.5 rounded-md">
                반려 {rejectedCount}
              </span>
            ) : null}
          </div>
          <span className="text-[10px] font-medium text-white/70">발급 대기·반려 표시</span>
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
          ) : visible.length === 0 ? (
            <p className="py-16 text-center text-slate-400 text-xs">신청 내역이 없습니다.</p>
          ) : (
            <table className="w-full min-w-[960px] table-fixed text-center border-collapse">
              <colgroup>
                <col className="w-[3%]" />
                <col className="w-[7%]" />
                <col className="w-[7%]" />
                <col className="w-[7%]" />
                <col className="w-[6%]" />
                <col className="w-[9%]" />
                <col className="w-[6%]" />
                <col className="w-[4%]" />
                <col className="w-[16%]" />
                <col className="w-[24%]" />
                <col className="w-[5%]" />
                <col className="w-[6%]" />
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
                  <th className="px-1.5 py-2.5">관리액션</th>
                </tr>
              </thead>
              <tbody className="text-[11px]">
                {visible.map((item, index) => {
                  const st = (normalizeParkingStatus(item.status) ||
                    'PENDING') as ParkingPermitStatus;
                  const canManage = st === 'PENDING' || st === 'REJECTED';
                  const isEditing = editingId === item.id && !!draft;
                  const checkoutDate = item.checkoutDate || item.useDate;
                  const checkoutBy = item.checkoutByName || item.applicantName || '';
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
                        {isEditing ? (
                          <input
                            type="date"
                            value={draft.useDate}
                            onChange={(e) =>
                              setDraft((prev) =>
                                prev ? { ...prev, useDate: e.target.value } : prev
                              )
                            }
                            className={INPUT}
                          />
                        ) : (
                          formatYmd(checkoutDate)
                        )}
                      </td>
                      <td className={`${CELL} text-slate-700`}>
                        {isEditing ? (
                          <select
                            value={
                              PARKING_CATEGORY_OPTIONS.includes(
                                draft.category as (typeof PARKING_CATEGORY_OPTIONS)[number]
                              )
                                ? draft.category
                                : ''
                            }
                            onChange={(e) =>
                              setDraft((prev) =>
                                prev ? { ...prev, category: e.target.value } : prev
                              )
                            }
                            className={INPUT}
                          >
                            <option value="" disabled>
                              선택
                            </option>
                            {PARKING_CATEGORY_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : (
                          normalizeParkingCategory(item.category) || '-'
                        )}
                      </td>
                      <td className={`${CELL} text-slate-700`}>
                        {item.unitName || unitName || '-'}
                      </td>
                      <td className={`${CELL} text-slate-700`}>
                        {isEditing ? (
                          <select
                            value={draft.checkoutByName}
                            onChange={(e) =>
                              setDraft((prev) =>
                                prev ? { ...prev, checkoutByName: e.target.value } : prev
                              )
                            }
                            disabled={membersLoading && deptMembers.length === 0}
                            className={INPUT}
                          >
                            {!draft.checkoutByName ? (
                              <option value="" disabled>
                                {membersLoading ? '불러오는 중…' : '선택'}
                              </option>
                            ) : null}
                            {draft.checkoutByName &&
                            !deptMembers.some((m) => m.name === draft.checkoutByName) ? (
                              <option value={draft.checkoutByName}>{draft.checkoutByName}</option>
                            ) : null}
                            {deptMembers.map((m) => (
                              <option key={m.id} value={m.name}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        ) : checkoutBy ? (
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
                        {isEditing ? (
                          <input
                            type="number"
                            min={1}
                            max={9999}
                            value={draft.quantity}
                            onChange={(e) =>
                              setDraft((prev) =>
                                prev ? { ...prev, quantity: e.target.value } : prev
                              )
                            }
                            className={INPUT}
                          />
                        ) : (
                          item.quantity ?? 1
                        )}
                      </td>
                      <td className={`${CELL} text-slate-700`}>
                        {isEditing ? (
                          <input
                            value={draft.payee}
                            onChange={(e) =>
                              setDraft((prev) =>
                                prev ? { ...prev, payee: e.target.value } : prev
                              )
                            }
                            className={INPUT}
                          />
                        ) : (
                          item.payee || '-'
                        )}
                      </td>
                      <td className={`${CELL} text-slate-700`}>
                        {isEditing ? (
                          <div className="flex flex-col gap-1">
                            <select
                              value={draft.purposeSelect}
                              onChange={(e) => {
                                const next = e.target.value;
                                setDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        purposeSelect: next,
                                        purposeCustom:
                                          next === PARKING_PURPOSE_CUSTOM
                                            ? prev.purposeCustom
                                            : '',
                                      }
                                    : prev
                                );
                              }}
                              style={parkingPurposeSelectStyle(draft.purposeSelect)}
                              className={INPUT}
                            >
                              <option value="" disabled>
                                선택
                              </option>
                              {PARKING_PURPOSE_OPTIONS.map((opt) => (
                                <option key={opt} value={opt} style={parkingPurposeOptionStyle(opt)}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                            {draft.purposeSelect === PARKING_PURPOSE_CUSTOM ? (
                              <input
                                value={draft.purposeCustom}
                                onChange={(e) =>
                                  setDraft((prev) =>
                                    prev
                                      ? { ...prev, purposeCustom: e.target.value }
                                      : prev
                                  )
                                }
                                className={INPUT}
                                placeholder="직접 입력"
                              />
                            ) : null}
                          </div>
                        ) : (
                          <span className="block truncate" title={item.purpose || undefined}>
                            {item.purpose || '-'}
                          </span>
                        )}
                      </td>
                      <td className={CELL}>
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-medium ${PARKING_STATUS_CLASS[st]}`}
                        >
                          {PARKING_STATUS_LABEL[st]}
                        </span>
                      </td>
                      <td className="px-1.5 py-2.5">
                        {isEditing ? (
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void saveEdit(item)}
                              className="text-[10px] font-medium px-1.5 py-1 rounded-md bg-sky-600 text-white disabled:opacity-40"
                            >
                              {st === 'REJECTED' ? '재신청' : '저장'}
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={cancelEdit}
                              className="text-[10px] font-medium px-1.5 py-1 rounded-md border border-slate-200 text-slate-600 disabled:opacity-40"
                            >
                              닫기
                            </button>
                          </div>
                        ) : canManage ? (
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
                                left: Math.max(8, rect.right - 148),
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
              className="fixed z-[500] w-[148px] rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-left"
            >
              {normalizeParkingStatus(kebabItem.status) === 'REJECTED' ? (
                <button
                  type="button"
                  disabled={saving}
                  className="w-full px-3 py-2 text-left text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  onClick={() => {
                    setRejectReasonItem(kebabItem);
                    setActionKebab(null);
                  }}
                >
                  반려사유보기
                </button>
              ) : null}
              <button
                type="button"
                disabled={saving}
                className="w-full px-3 py-2 text-left text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                onClick={() => startEdit(kebabItem)}
              >
                {normalizeParkingStatus(kebabItem.status) === 'REJECTED'
                  ? '수정 후 재신청'
                  : '수정'}
              </button>
              <button
                type="button"
                disabled={saving}
                className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                onClick={() => void cancelItem(kebabItem)}
              >
                신청취소
              </button>
            </div>,
            document.body
          )
        : null}

      {rejectReasonItem ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setRejectReasonItem(null)}
          role="presentation"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-3"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="반려 사유"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-medium text-slate-900">반려 사유</h3>
              <span className="text-[11px] font-medium text-slate-500">
                {rejectReasonItem.postNumber}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 space-x-2">
              <span>처리자 {rejectReasonItem.rejectedByName || '-'}</span>
              <span>·</span>
              <span>처리일 {formatYmd(rejectReasonItem.rejectedAt) || '-'}</span>
            </div>
            <p className="min-h-[5rem] rounded-xl border border-rose-100 bg-rose-50/60 px-3 py-2.5 text-[13px] text-slate-800 whitespace-pre-wrap break-words">
              {String(rejectReasonItem.rejectReason || '').trim() || '입력된 반려 사유가 없습니다.'}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setRejectReasonItem(null)}
                className="h-8 px-3 rounded-md text-[11px] font-medium border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              >
                닫기
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = rejectReasonItem;
                  setRejectReasonItem(null);
                  startEdit(target);
                }}
                className="h-8 px-3 rounded-md text-[11px] font-medium bg-sky-600 text-white hover:bg-sky-700"
              >
                수정 후 재신청
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {groupwareEditor != null ? (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-3">
            <h3 className="text-base font-medium text-slate-900">그룹웨어 바로가기 경로 설정</h3>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              개인별로 그룹웨어 경로를 설정하세요. 본인 계정에만 저장됩니다.
            </p>
            <p className="text-[11px] text-slate-500">
              그룹웨어 전자결재 &gt; 주차권(종일권) 지급 신청서
            </p>
            <input
              type="url"
              value={groupwareEditor}
              onChange={(e) => setGroupwareEditor(e.target.value)}
              className="w-full h-10 rounded-lg border border-slate-200 px-3 text-xs text-slate-900 outline-none focus:border-sky-500"
              placeholder={DEFAULT_PARKING_GROUPWARE_URL}
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setGroupwareEditor(null)}
                className="h-8 px-3 rounded-md text-[11px] font-medium border border-slate-200 bg-slate-50 text-slate-600"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleSaveGroupware()}
                className="h-8 px-3 rounded-md text-[11px] font-medium bg-sky-600 text-white hover:bg-sky-700"
              >
                저장
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </CorpCardScaffold>
  );
}
