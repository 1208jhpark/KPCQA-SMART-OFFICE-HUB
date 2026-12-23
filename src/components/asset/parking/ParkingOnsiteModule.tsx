'use client';

import { useCallback, useEffect, useState } from 'react';
import { getKSTDateString } from '@/utils/dateUtils';
import {
  PARKING_CATEGORY_OPTIONS,
  PARKING_PURPOSE_CUSTOM,
  PARKING_PURPOSE_OPTIONS,
  isParkingAllDayCategory,
  normalizeParkingCategory,
  parkingProxyReceiveLabel,
  parkingPurposeOptionStyle,
  parkingPurposeSelectStyle,
} from '@/lib/parking-permit';

type UnitOpt = { id: string; name: string };
type MemberOpt = { id: string; name: string; emailLocal?: string; unitName: string };
type PendingItem = {
  id: string;
  postNumber: string;
  applicantName: string;
  category: string;
  quantity: number;
  payee: string;
  purpose: string;
  useDate: string;
  checkoutByName?: string;
};
type Step = 'landing' | 'dept' | 'name' | 'list' | 'form' | 'change' | 'done';

function todayYmd() {
  return getKSTDateString() || '';
}

function currentRecipient(row: PendingItem) {
  return String(row.checkoutByName || row.applicantName || '').trim();
}

export default function ParkingOnsiteModule() {
  const [step, setStep] = useState<Step>('landing');
  const [units, setUnits] = useState<UnitOpt[]>([]);
  const [members, setMembers] = useState<MemberOpt[]>([]);
  const [unitId, setUnitId] = useState('');
  const [unitName, setUnitName] = useState('');
  const [member, setMember] = useState<MemberOpt | null>(null);
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [selectedPending, setSelectedPending] = useState<PendingItem | null>(null);
  const [useDate, setUseDate] = useState(todayYmd());
  const [category, setCategory] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [payee, setPayee] = useState('');
  const [purposeSelect, setPurposeSelect] = useState('');
  const [purposeCustom, setPurposeCustom] = useState('');
  const [drafterId, setDrafterId] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [doneMsg, setDoneMsg] = useState('');

  const isAllDay = isParkingAllDayCategory(category);
  const resolvedPurpose =
    purposeSelect === PARKING_PURPOSE_CUSTOM
      ? purposeCustom.trim()
      : purposeSelect.trim();
  const formReady =
    Boolean(useDate) &&
    Boolean(category.trim()) &&
    Boolean(payee.trim()) &&
    Boolean(resolvedPurpose) &&
    Number(quantity) >= 1 &&
    (!isAllDay || Boolean(drafterId));

  const loadUnits = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/asset/parking/onsite', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '부서 목록을 불러오지 못했습니다.');
      setUnits(Array.isArray(data.units) ? data.units : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : '부서 목록을 불러오지 못했습니다.');
      setUnits([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMembers = useCallback(async (id: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/asset/parking/onsite?unitId=${encodeURIComponent(id)}&list=members`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '직원 목록을 불러오지 못했습니다.');
      setMembers(Array.isArray(data.members) ? data.members : []);
      setStep('name');
    } catch (e) {
      setError(e instanceof Error ? e.message : '직원 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadPending = useCallback(async (id: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/asset/parking/onsite?unitId=${encodeURIComponent(id)}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '장부를 불러오지 못했습니다.');
      setPending(Array.isArray(data.items) ? data.items : []);
      setStep('list');
    } catch (e) {
      setError(e instanceof Error ? e.message : '장부를 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  const reset = () => {
    setStep('landing');
    setUnitId('');
    setUnitName('');
    setMember(null);
    setMembers([]);
    setPending([]);
    setSelectedPending(null);
    setUseDate(todayYmd());
    setCategory('');
    setQuantity('1');
    setPayee('');
    setPurposeSelect('');
    setPurposeCustom('');
    setDrafterId('');
    setDoneMsg('');
    setError('');
  };

  const startFlow = () => {
    setError('');
    setStep('dept');
    void loadUnits();
  };

  const selectUnit = (id: string, name: string) => {
    setUnitId(id);
    setUnitName(name);
    setMember(null);
    setMembers([]);
    setError('');
    void loadMembers(id);
  };

  const selectMember = (m: MemberOpt) => {
    setMember(m);
    setDrafterId('');
    setError('');
    void loadPending(unitId);
  };

  const selectPending = (row: PendingItem) => {
    setSelectedPending(row);
    setError('');
    setStep('change');
  };

  const submitChange = async () => {
    if (!member || !selectedPending) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/asset/parking/onsite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'CHANGE_RECIPIENT',
          id: selectedPending.id,
          unitId,
          userId: member.id,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '수령자 변경에 실패했습니다.');
      setDoneMsg(String(data.message || '수령자가 변경되었습니다.'));
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : '수령자 변경에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async () => {
    if (!member) return;
    if (!useDate) return setError('반출예정일을 선택해 주세요.');
    if (!category.trim()) return setError('구분을 선택해 주세요.');
    if (!payee.trim()) return setError('지급처를 입력해 주세요.');
    if (!resolvedPurpose) return setError('용도를 입력해 주세요.');
    if (isAllDay && !drafterId) return setError('기안자를 선택해 주세요.');
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/asset/parking/onsite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unitId,
          userId: member.id,
          useDate,
          category: normalizeParkingCategory(category),
          quantity: Math.max(1, Math.round(Number(quantity) || 1)),
          payee: payee.trim(),
          purpose: resolvedPurpose,
          ...(isAllDay
            ? { applicantUserId: drafterId, recipientUserId: member.id }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '신청에 실패했습니다.');
      setDoneMsg(String(data.message || '현장 주차권 신청이 접수되었습니다.'));
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : '신청에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = '현장 주차권 신청';
    }
  }, []);

  return (
    <div className="min-h-[100dvh] bg-slate-100 text-slate-900 font-sans">
      <div className="mx-auto max-w-md px-4 py-8 pb-16">
        <p className="text-[10px] font-medium uppercase tracking-widest text-amber-600 mb-2">
          Parking Permit · On-site
        </p>

        {error ? (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        ) : null}

        {step === 'landing' ? (
          <div className="mt-6 flex flex-col items-center text-center gap-6 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-5 py-10">
            <div className="w-16 h-16 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-2xl text-amber-700">
              ▦
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight leading-snug text-slate-900">
                현장 주차권 신청
              </h1>
              <p className="text-xs text-slate-500 mt-3 leading-relaxed px-1">
                로그인 없이 현장에서 주차권을 신청합니다.
                <br />
                발급 대기 건은 수령자를 본인으로 변경할 수 있습니다.
              </p>
            </div>
            <button
              type="button"
              onClick={startFlow}
              className="w-full rounded-2xl bg-amber-500 text-white font-semibold text-sm py-4 active:scale-[0.99] transition shadow-sm hover:bg-amber-600"
            >
              시작하기
            </button>
          </div>
        ) : null}

        {step === 'dept' ? (
          <div className="mt-2 space-y-2">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-medium text-slate-800">부서 선택</h2>
              <button
                type="button"
                onClick={reset}
                className="text-[11px] text-slate-500 underline"
              >
                처음
              </button>
            </div>
            {loading ? (
              <p className="text-xs text-slate-400 py-10 text-center">불러오는 중…</p>
            ) : units.length === 0 ? (
              <p className="text-xs text-slate-400 py-10 text-center">선택 가능한 부서가 없습니다.</p>
            ) : (
              <div className="max-h-[60vh] overflow-y-auto space-y-2 pr-0.5">
                {units.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => selectUnit(u.id, u.name)}
                    className="w-full text-left rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm text-slate-800 shadow-sm hover:border-amber-300 active:scale-[0.99] transition"
                  >
                    {u.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {step === 'name' ? (
          <div className="mt-2 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">받으러 온 분 선택</h2>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                  처음
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('dept');
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
                  부서 변경
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              {unitName} · 주차권 신청
            </div>
            <p className="text-[11px] text-slate-500">목록에서 본인 이름을 선택해 주세요.</p>
            {loading ? (
              <p className="text-xs text-slate-400 py-10 text-center">불러오는 중…</p>
            ) : members.length === 0 ? (
              <p className="text-xs text-slate-400 py-10 text-center">등록된 직원이 없습니다.</p>
            ) : (
              <div className="max-h-[55vh] overflow-y-auto space-y-1.5 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
                {members.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => selectMember(m)}
                    className="w-full text-left rounded-xl border border-transparent px-3 py-3 text-sm text-slate-800 hover:bg-amber-50 hover:border-amber-100 active:scale-[0.99] transition"
                  >
                    <div className="font-medium">
                      {m.name}
                      {m.emailLocal ? (
                        <span className="font-normal text-slate-400"> ({m.emailLocal})</span>
                      ) : null}
                    </div>
                    {m.unitName && m.unitName !== unitName ? (
                      <div className="text-[10px] text-slate-400 mt-0.5">{m.unitName}</div>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {step === 'list' && member ? (
          <div className="mt-2 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">발급 대기 장부</h2>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                  처음
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('name');
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
                  이름 변경
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              {unitName} · {member.name}
            </div>
            <p className="text-[11px] text-slate-500">
              발급 대기 건을 누르면 수령자를 본인으로 변경합니다.
            </p>
            {loading ? (
              <p className="text-xs text-slate-400 py-10 text-center">불러오는 중…</p>
            ) : pending.length === 0 ? (
              <p className="text-xs text-slate-400 py-8 text-center">발급 대기 신청이 없습니다.</p>
            ) : (
              <div className="max-h-[48vh] overflow-y-auto space-y-2 pr-0.5">
                {pending.map((row) => {
                  const applicant = String(row.applicantName || '').trim();
                  const recipient = currentRecipient(row);
                  const isProxy = Boolean(applicant && recipient && applicant !== recipient);
                  return (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => selectPending(row)}
                      className="w-full text-left rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm hover:border-amber-300 active:scale-[0.99] transition"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-sm font-medium text-slate-800">
                          {applicant || '-'}
                          {isProxy ? (
                            <span className="font-normal text-blue-500">
                              {' '}
                              (수령: {recipient})
                            </span>
                          ) : null}
                        </div>
                        <span className="shrink-0 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                          수령자 변경
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                        {row.useDate} · {row.category || '-'} · {row.quantity || 1}매
                        <br />
                        {row.payee || '-'} · {row.purpose || '-'}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setError('');
                setStep('form');
              }}
              className="w-full rounded-2xl bg-amber-500 text-white font-medium text-sm py-3.5 active:scale-[0.99] transition hover:bg-amber-600"
            >
              신규 신청
            </button>
          </div>
        ) : null}

        {step === 'change' && member && selectedPending ? (
          <div className="mt-2 space-y-4 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-4 py-5">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">수령자 변경</h2>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                  처음
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('list');
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
                  장부 보기
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 leading-relaxed space-y-1">
              <p className="text-[11px] font-medium text-slate-500">신청정보</p>
              <p>
                <span className="text-slate-500">신청자: </span>
                {selectedPending.applicantName || '-'}
              </p>
              <p>
                <span className="text-slate-500">수령일: </span>
                {selectedPending.useDate || '-'}
              </p>
              <p>
                <span className="text-slate-500">구분: </span>
                {selectedPending.category || '-'}
              </p>
              <p>
                <span className="text-slate-500">수량: </span>
                {selectedPending.quantity || 1}
              </p>
              <p>
                <span className="text-slate-500">지급처: </span>
                {selectedPending.payee || '-'}
              </p>
              <p>
                <span className="text-slate-500">용도: </span>
                {selectedPending.purpose || '-'}
              </p>
              <p>
                <span className="text-slate-500">수령자: </span>
                {currentRecipient(selectedPending) || '-'}
                {'->'}
                {member.name}
                {parkingProxyReceiveLabel(member.name, selectedPending.applicantName)
                  ? ' (대리수령)'
                  : ''}
              </p>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submitChange()}
              className="w-full rounded-2xl bg-amber-500 text-white font-medium text-sm py-3.5 disabled:opacity-40 active:scale-[0.99] transition hover:bg-amber-600"
            >
              {submitting ? '변경 중…' : '수령자 변경'}
            </button>
          </div>
        ) : null}

        {step === 'form' && member ? (
          <div className="mt-2 space-y-4 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-4 py-5">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">주차권 신청</h2>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                  처음
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('list');
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
                  장부 보기
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs">
              <div className="font-medium text-amber-900">
                {unitName} · {member.name}
              </div>
            </div>
            <label className="block space-y-1.5">
              <span className="text-[11px] text-slate-600">반출예정일</span>
              <input
                type="date"
                value={useDate}
                onChange={(e) => setUseDate(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-500"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] text-slate-600">구분</span>
              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  if (!isParkingAllDayCategory(e.target.value)) setDrafterId('');
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-500"
              >
                <option value="">선택</option>
                {PARKING_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt === '종일' ? '종일(사전결제필요)' : opt}
                  </option>
                ))}
              </select>
            </label>
            {isAllDay ? (
              <label className="block space-y-1.5">
                <span className="text-[11px] text-slate-600">기안자</span>
                <select
                  value={drafterId}
                  onChange={(e) => setDrafterId(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-500"
                >
                  <option value="">기안자 이름을 선택하세요</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-slate-400">
                  수령자는 본인({member.name})으로 등록됩니다.
                </p>
              </label>
            ) : null}
            <label className="block space-y-1.5">
              <span className="text-[11px] text-slate-600">수량</span>
              <input
                type="number"
                min={1}
                max={9999}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-500"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] text-slate-600">지급처</span>
              <input
                value={payee}
                onChange={(e) => setPayee(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-500"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] text-slate-600">용도</span>
              <select
                value={purposeSelect}
                onChange={(e) => {
                  setPurposeSelect(e.target.value);
                  if (e.target.value !== PARKING_PURPOSE_CUSTOM) setPurposeCustom('');
                }}
                style={parkingPurposeSelectStyle(purposeSelect)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-500"
              >
                <option value="">선택</option>
                {PARKING_PURPOSE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt} style={parkingPurposeOptionStyle(opt)}>
                    {opt}
                  </option>
                ))}
              </select>
            </label>
            {purposeSelect === PARKING_PURPOSE_CUSTOM ? (
              <label className="block space-y-1.5">
                <span className="text-[11px] text-slate-600">용도 직접 입력</span>
                <input
                  value={purposeCustom}
                  onChange={(e) => setPurposeCustom(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-amber-500"
                />
              </label>
            ) : null}
            <button
              type="button"
              disabled={submitting || !formReady}
              onClick={() => void submit()}
              className="w-full rounded-2xl bg-amber-500 text-white font-medium text-sm py-3.5 disabled:opacity-40 active:scale-[0.99] transition hover:bg-amber-600"
            >
              {submitting ? '신청 중…' : '현장 주차권 신청'}
            </button>
          </div>
        ) : null}

        {step === 'done' ? (
          <div className="mt-8 text-center space-y-4 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-5 py-10">
            <div className="mx-auto w-14 h-14 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center text-2xl text-amber-700">
              ✓
            </div>
            <p className="text-sm text-slate-800 leading-relaxed px-2">{doneMsg}</p>
            <p className="text-[11px] text-slate-500">담당자 발급 확인 후 처리가 완료됩니다.</p>
            <button
              type="button"
              onClick={reset}
              className="mt-2 rounded-xl border border-slate-200 px-5 py-2.5 text-xs text-slate-700 bg-slate-50"
            >
              처음으로
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
