'use client';

import { useCallback, useEffect, useState } from 'react';
import { getKSTDateString } from '@/utils/dateUtils';

type UnitOpt = { id: string; name: string };
type MemberOpt = { id: string; name: string; emailLocal?: string; unitName: string };
type CardOpt = {
  id: string;
  name: string;
  issuer: string;
  last4: string;
  unitId: string;
  unitName: string;
  usageId?: string;
  holderName?: string;
  applicantName?: string;
  pickupType?: 'SELF' | 'PROXY' | string;
  place?: string;
  purpose?: string;
  expectedReturnAt?: string;
  expectedReturnTime?: string;
  reserved?: boolean;
  reservedBy?: string;
  reservedAt?: string;
  usageStatus?:
    | 'AVAILABLE'
    | 'RESERVED'
    | 'CHECKOUT_PENDING'
    | 'CHECKED_OUT'
    | 'RETURNING'
    | string;
  selectable?: boolean;
};

function onsiteUsageLabel(card: CardOpt) {
  const holder = String(card.holderName || '').trim();
  const status = String(card.usageStatus || '').toUpperCase();
  if (status === 'RESERVED') return holder ? `예약중(${holder})` : '예약중';
  if (status === 'CHECKOUT_PENDING') return holder ? `수령 대기중(${holder})` : '수령 대기중';
  if (status === 'CHECKED_OUT') return holder ? `대여중(${holder})` : '대여중';
  if (status === 'RETURNING') return holder ? `반납 대기중(${holder})` : '반납 대기중';
  if (card.reserved) {
    const who = String(card.reservedBy || holder || '').trim();
    return who ? `예약중(${who})` : '예약중';
  }
  return '신청가능';
}

function onsiteUsageBadgeClass(card: CardOpt) {
  const status = String(card.usageStatus || '').toUpperCase();
  const base = 'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium border';
  if (status === 'RESERVED' || card.reserved) {
    return `${base} bg-red-50 border-red-200 text-red-700`;
  }
  if (status === 'CHECKOUT_PENDING') {
    return `${base} bg-amber-50 border-amber-200 text-amber-800`;
  }
  if (status === 'CHECKED_OUT') {
    return `${base} bg-sky-50 border-sky-200 text-blue-700`;
  }
  if (status === 'RETURNING') {
    return `${base} bg-violet-50 border-violet-200 text-violet-800`;
  }
  return `${base} bg-emerald-50 border-emerald-200 text-emerald-800`;
}

function canSelectCheckoutCard(card: CardOpt) {
  if (card.selectable === false) return false;
  if (card.selectable === true) return true;
  const status = String(card.usageStatus || '').toUpperCase();
  if (
    !status ||
    status === 'AVAILABLE' ||
    status === 'RESERVED' ||
    status === 'CHECKOUT_PENDING'
  ) {
    return true;
  }
  if (card.reserved) return true;
  return false;
}

function isCheckoutPendingCard(card: CardOpt | null) {
  return String(card?.usageStatus || '').toUpperCase() === 'CHECKOUT_PENDING';
}

/** 수령대기 건의 기존 기안자 / 기존 대리수령자(본인수령이면 빈값) */
function pendingExisting(card: CardOpt) {
  const applicant = String(card.applicantName || '').trim();
  const holder = String(card.holderName || '').trim();
  const isProxy = card.pickupType
    ? String(card.pickupType).toUpperCase() === 'PROXY'
    : Boolean(holder && holder !== applicant);
  return { applicant, proxy: isProxy ? holder : '' };
}

const DEFAULT_RETURN_TIME = '18:00';

/** 완료 메시지의 변경 부분(→ 이후)만 파란 굵은 글씨로 강조 */
function highlightChanges(message: string) {
  const parts = String(message || '').split(/(→[^.()]*)/g);
  return parts.map((part, i) =>
    part.startsWith('→') ? (
      <span key={i} className="font-semibold text-blue-600">
        {part}
      </span>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}

type FlowMode = 'checkout' | 'return';
type Step = 'landing' | 'mode' | 'dept' | 'name' | 'cards' | 'form' | 'done';

function digitsOnly(raw: string) {
  return raw.replace(/[^\d]/g, '');
}

function formatAmountInput(raw: string) {
  const d = digitsOnly(raw);
  if (!d) return '';
  return d.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export default function CorpCardOnsiteModule() {
  const [step, setStep] = useState<Step>('landing');
  const [mode, setMode] = useState<FlowMode>('checkout');
  const [units, setUnits] = useState<UnitOpt[]>([]);
  const [members, setMembers] = useState<MemberOpt[]>([]);
  const [cards, setCards] = useState<CardOpt[]>([]);
  const [unitId, setUnitId] = useState('');
  const [unitName, setUnitName] = useState('');
  const [member, setMember] = useState<MemberOpt | null>(null);
  const [card, setCard] = useState<CardOpt | null>(null);
  const [place, setPlace] = useState('');
  const [purpose, setPurpose] = useState('');
  const [expectedReturnAt, setExpectedReturnAt] = useState('');
  const [expectedReturnTime, setExpectedReturnTime] = useState(DEFAULT_RETURN_TIME);
  const [amount, setAmount] = useState('');
  const [pickupMode, setPickupMode] = useState<'SELF' | 'PROXY'>('SELF');
  const [applicantMemberId, setApplicantMemberId] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [doneMsg, setDoneMsg] = useState('');

  const minReturnDate = getKSTDateString() || '';
  const isReturn = mode === 'return';

  const loadUnits = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/asset/corp-card/onsite', { cache: 'no-store' });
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
        `/api/asset/corp-card/onsite?unitId=${encodeURIComponent(id)}&list=members`,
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

  const loadCards = useCallback(async (id: string, flow: FlowMode) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/asset/corp-card/onsite?unitId=${encodeURIComponent(id)}&mode=${flow}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '카드 목록을 불러오지 못했습니다.');
      setCards(Array.isArray(data.cards) ? data.cards : []);
      setStep('cards');
    } catch (e) {
      setError(e instanceof Error ? e.message : '카드 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  const startFlow = () => {
    setStep('mode');
    setError('');
  };

  const chooseMode = (next: FlowMode) => {
    setMode(next);
    setUnitId('');
    setUnitName('');
    setMember(null);
    setMembers([]);
    setCard(null);
    setCards([]);
    setPlace('');
    setPurpose('');
    setExpectedReturnAt('');
    setExpectedReturnTime(DEFAULT_RETURN_TIME);
    setAmount('');
    setPickupMode('SELF');
    setApplicantMemberId('');
    setError('');
    setStep('dept');
    void loadUnits();
  };

  const selectUnit = (id: string, name: string) => {
    setUnitId(id);
    setUnitName(name);
    setMember(null);
    setMembers([]);
    setCard(null);
    setCards([]);
    setError('');
    void loadMembers(id);
  };

  const selectMember = (m: MemberOpt) => {
    setMember(m);
    setError('');
    void loadCards(unitId, mode);
  };

  const selectCard = (c: CardOpt) => {
    if (!isReturn && !canSelectCheckoutCard(c)) {
      setError(`${onsiteUsageLabel(c)} 카드는 수령 신청할 수 없습니다.`);
      return;
    }
    const pending = !isReturn && isCheckoutPendingCard(c);
    setCard(c);
    setPlace(String(c.place || '').trim());
    setPurpose(String(c.purpose || '').trim());
    setExpectedReturnAt(pending ? String(c.expectedReturnAt || '').trim() : '');
    setExpectedReturnTime(
      (pending && String(c.expectedReturnTime || '').trim()) || DEFAULT_RETURN_TIME
    );
    setAmount('');
    setApplicantMemberId('');
    if (pending && member) {
      const applicant = String(c.applicantName || '').trim();
      setPickupMode(applicant && applicant === member.name ? 'SELF' : 'PROXY');
    } else {
      setPickupMode('SELF');
    }
    setStep('form');
    setError('');
  };

  const submit = async () => {
    if (!card || !member) return;
    const isPendingChange = !isReturn && isCheckoutPendingCard(card);
    if (
      isPendingChange &&
      pickupMode === 'PROXY' &&
      pendingExisting(card).applicant === member.name
    ) {
      setError('기안자 본인은 대리수령자가 될 수 없습니다. 기안자 본인을 선택해 주세요.');
      return;
    }
    if (
      !isReturn &&
      !isPendingChange &&
      pickupMode === 'PROXY' &&
      !applicantMemberId
    ) {
      setError('기안자를 선택해 주세요.');
      return;
    }
    if (
      !isReturn &&
      !isPendingChange &&
      pickupMode === 'PROXY' &&
      applicantMemberId === member.id
    ) {
      setError('기안자와 대리수령자(본인)는 다른 사람으로 선택해 주세요.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const applicant =
        !isReturn && pickupMode === 'PROXY'
          ? members.find((m) => m.id === applicantMemberId)
          : null;
      const res = await fetch('/api/asset/corp-card/onsite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          isReturn
            ? {
                action: 'RETURN',
                cardId: card.id,
                unitId,
                userId: member.id,
                place,
                purpose,
                amount: digitsOnly(amount),
              }
            : {
                action: 'CHECKOUT',
                cardId: card.id,
                unitId,
                userId: member.id,
                place,
                purpose,
                expectedReturnAt: expectedReturnAt
                  ? `${expectedReturnAt}T${expectedReturnTime || DEFAULT_RETURN_TIME}`
                  : '',
                pickupType: pickupMode,
                ...(applicant
                  ? {
                      applicantUserId: applicant.id,
                      applicantName: applicant.name,
                    }
                  : {}),
              }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '신청에 실패했습니다.');
      setDoneMsg(
        String(
          data.message ||
            (isReturn
              ? '현장반납 신청이 접수되었습니다.'
              : '현장수령 신청이 접수되었습니다.')
        )
      );
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : '신청에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setStep('landing');
    setMode('checkout');
    setUnitId('');
    setUnitName('');
    setMember(null);
    setMembers([]);
    setCard(null);
    setCards([]);
    setPlace('');
    setPurpose('');
    setExpectedReturnAt('');
    setAmount('');
    setPickupMode('SELF');
    setApplicantMemberId('');
    setDoneMsg('');
    setError('');
  };

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = '현장 부서카드 수령·반납';
    }
  }, []);

  const pendingPickupChange = !isReturn && isCheckoutPendingCard(card);
  const applicantOptions = members.filter((m) => m.id !== member?.id);
  const formReady = isReturn
    ? Boolean(place.trim() && purpose.trim() && digitsOnly(amount))
    : pendingPickupChange
      ? Boolean(place.trim() && purpose.trim() && expectedReturnAt)
      : Boolean(
          place.trim() &&
            purpose.trim() &&
            expectedReturnAt &&
            (pickupMode !== 'PROXY' || applicantMemberId)
        );

  return (
    <div className="min-h-[100dvh] bg-slate-100 text-slate-900 font-sans">
      <div className="mx-auto max-w-md px-4 py-8 pb-16">
        <p className="text-[10px] font-medium uppercase tracking-widest text-emerald-600 mb-2">
          Corporate Card · On-site
        </p>

        {error ? (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        ) : null}

        {step === 'landing' ? (
          <div className="mt-6 flex flex-col items-center text-center gap-6 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-5 py-10">
            <div className="w-16 h-16 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-2xl text-emerald-700">
              ▦
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight leading-snug text-slate-900">
                현장 부서카드 수령·반납
              </h1>
              <p className="text-xs text-slate-500 mt-3 leading-relaxed px-1">
                로그인 없이 현장에서 법인카드 수령 또는 반납을 신청합니다.
                <br />
                담당자 확인 후 처리가 완료됩니다.
              </p>
            </div>
            <button
              type="button"
              onClick={startFlow}
              className="w-full rounded-2xl bg-emerald-600 text-white font-semibold text-sm py-4 active:scale-[0.99] transition shadow-sm"
            >
              시작하기
            </button>
          </div>
        ) : null}

        {step === 'mode' ? (
          <div className="mt-6 space-y-3">
            <div className="flex items-center justify-between gap-2 mb-1">
              <h2 className="text-sm font-medium text-slate-800">무엇을 하시겠어요?</h2>
              <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                처음
              </button>
            </div>
            <button
              type="button"
              onClick={() => chooseMode('checkout')}
              className="w-full text-left rounded-2xl border border-slate-200 bg-white px-4 py-4 shadow-sm hover:border-emerald-400 active:scale-[0.99] transition"
            >
              <div className="text-sm font-semibold text-slate-900">수령</div>
              <div className="text-[11px] text-slate-500 mt-1">가용 카드를 현장에서 수령 신청합니다.</div>
            </button>
            <button
              type="button"
              onClick={() => chooseMode('return')}
              className="w-full text-left rounded-2xl border border-slate-200 bg-white px-4 py-4 shadow-sm hover:border-emerald-400 active:scale-[0.99] transition"
            >
              <div className="text-sm font-semibold text-slate-900">반납</div>
              <div className="text-[11px] text-slate-500 mt-1">대여 중인 카드를 현장에서 반납 신청합니다.</div>
            </button>
          </div>
        ) : null}

        {step === 'dept' ? (
          <div className="mt-2 space-y-2">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-medium text-slate-800">
                부서 선택 · {isReturn ? '반납' : '수령'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setStep('mode');
                  setError('');
                }}
                className="text-[11px] text-slate-500 underline"
              >
                수령/반납 유형 변경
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
                    className="w-full text-left rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm text-slate-800 shadow-sm hover:border-emerald-300 active:scale-[0.99] transition"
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
              <h2 className="text-sm font-medium text-slate-800">
                {isReturn ? '반납자 선택' : '받으러 온 분 선택'}
              </h2>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    reset();
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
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
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
              {unitName} · {isReturn ? '반납' : '수령'}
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
                    className="w-full text-left rounded-xl border border-transparent px-3 py-3 text-sm text-slate-800 hover:bg-emerald-50 hover:border-emerald-100 active:scale-[0.99] transition"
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

        {step === 'cards' ? (
          <div className="mt-2 space-y-2">
            <div className="flex items-start justify-between gap-2 mb-3">
              <div>
                <h2 className="text-sm font-medium text-slate-800">
                  {isReturn ? '반납 가능 카드' : '부서 카드 목록'}
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {unitName} · {member?.name || ''}
                </p>
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    reset();
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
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
            {loading ? (
              <p className="text-xs text-slate-400 py-10 text-center">불러오는 중…</p>
            ) : cards.length === 0 ? (
              <p className="text-xs text-slate-400 py-10 text-center">
                {isReturn
                  ? '현재 반납할 대여 중 카드가 없습니다.'
                  : '등록된 부서 카드가 없습니다.'}
              </p>
            ) : (
              cards.map((c) => {
                const selectable = isReturn || canSelectCheckoutCard(c);
                const statusText = isReturn
                  ? c.holderName
                    ? `대여중(${c.holderName})`
                    : '대여중'
                  : onsiteUsageLabel(c);
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={!selectable}
                    onClick={() => selectCard(c)}
                    className={`w-full text-left rounded-2xl border px-4 py-3.5 shadow-sm transition ${
                      selectable
                        ? 'border-slate-200 bg-white hover:border-emerald-300 active:scale-[0.99]'
                        : 'border-slate-100 bg-slate-50 opacity-80 cursor-not-allowed'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className={`text-sm font-medium min-w-0 ${
                          selectable ? 'text-slate-800' : 'text-slate-500'
                        }`}
                      >
                        {c.name}
                      </div>
                      <span className={onsiteUsageBadgeClass(isReturn ? { ...c, usageStatus: 'CHECKED_OUT' } : c)}>
                        {statusText}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      {c.issuer || '카드'} · ****{c.last4}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        ) : null}

        {step === 'form' && card && member ? (
          <div className="mt-2 space-y-4 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-4 py-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">
                {isReturn
                  ? '반납 신청'
                  : pendingPickupChange
                    ? '수령자 변경'
                    : '수령 신청'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setStep('cards');
                  setError('');
                }}
                className="text-[11px] text-slate-500 underline"
              >
                카드 변경
              </button>
            </div>
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="font-medium text-emerald-900 min-w-0 truncate">{card.name}</div>
                {pendingPickupChange ? (
                  <span className="shrink-0 rounded-md border border-emerald-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                    신청내역
                  </span>
                ) : null}
              </div>
              <div className="text-emerald-700/80 mt-0.5">
                {unitName} · {member.name} · ****{card.last4}
              </div>
              {pendingPickupChange ? (
                <div className="mt-2 text-[11px] text-amber-900 leading-relaxed space-y-0.5">
                  <p>
                    기안:{' '}
                    <span className="font-medium">{pendingExisting(card).applicant || '-'}</span>
                  </p>
                  <p>
                    대리수령:{' '}
                    <span className="font-medium">{pendingExisting(card).proxy || '없음'}</span>
                  </p>
                </div>
              ) : null}
            </div>
            {isReturn ? (
              <label className="block space-y-1.5">
                <span className="text-[11px] text-slate-600">사용금액</span>
                <input
                  value={amount}
                  onChange={(e) => setAmount(formatAmountInput(e.target.value))}
                  inputMode="numeric"
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-500"
                  placeholder=""
                />
              </label>
            ) : null}
            <label className="block space-y-1.5">
              <span className="text-[11px] text-slate-600">사용처</span>
              <input
                value={place}
                onChange={(e) => setPlace(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-500"
                placeholder=""
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] text-slate-600">사용목적</span>
              <input
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-500"
                placeholder=""
              />
            </label>
            {!isReturn ? (
              <div className="space-y-1.5">
                <span className="block text-[11px] text-slate-600">
                  반납예정일
                  {pendingPickupChange &&
                  card.expectedReturnAt &&
                  (expectedReturnAt !== card.expectedReturnAt ||
                    expectedReturnTime !== (card.expectedReturnTime || DEFAULT_RETURN_TIME)) ? (
                    <span className="ml-1 font-semibold text-blue-700">
                      (기존 {card.expectedReturnAt}
                      {card.expectedReturnTime ? ` ${card.expectedReturnTime}` : ''} → 변경)
                    </span>
                  ) : null}
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    aria-label="반납예정 날짜"
                    value={expectedReturnAt}
                    min={minReturnDate}
                    onChange={(e) => setExpectedReturnAt(e.target.value)}
                    onClick={(e) => {
                      const el = e.currentTarget;
                      try {
                        el.showPicker?.();
                      } catch {
                        /* native picker unavailable */
                      }
                    }}
                    className="min-w-0 flex-[3] rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm text-slate-900 outline-none focus:border-emerald-500 cursor-pointer"
                  />
                  <input
                    type="time"
                    aria-label="반납예정 시간"
                    step={600}
                    value={expectedReturnTime}
                    onChange={(e) => setExpectedReturnTime(e.target.value || DEFAULT_RETURN_TIME)}
                    onClick={(e) => {
                      const el = e.currentTarget;
                      try {
                        el.showPicker?.();
                      } catch {
                        /* native picker unavailable */
                      }
                    }}
                    className="min-w-0 flex-[2] rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm text-slate-900 outline-none focus:border-emerald-500 cursor-pointer tabular-nums"
                  />
                </div>
              </div>
            ) : null}
            {!isReturn ? (
              <div className="space-y-2">
                <span className="block text-[12px] font-semibold text-blue-600">
                  현장 카드 수령자({member?.name || '선택 이름'})
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPickupMode('SELF');
                      setApplicantMemberId('');
                    }}
                    className={`flex-1 rounded-xl border px-3 py-2.5 text-xs font-medium transition ${
                      pickupMode === 'SELF'
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    기안자 본인
                  </button>
                  <button
                    type="button"
                    onClick={() => setPickupMode('PROXY')}
                    className={`flex-1 rounded-xl border px-3 py-2.5 text-xs font-medium transition ${
                      pickupMode === 'PROXY'
                        ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    대리수령
                  </button>
                </div>
                {pendingPickupChange ? (
                  <div className="rounded-xl border border-blue-100 bg-blue-50/60 px-3 py-2 text-[12px] font-medium text-slate-700 leading-relaxed space-y-0.5">
                    {pickupMode === 'SELF' ? (
                      <>
                        <p>
                          기존 기안 ({pendingExisting(card).applicant || '-'}) →{' '}
                          <span className="font-bold text-blue-700">변경 ({member.name})</span>
                        </p>
                        <p>
                          기존 대리수령 ({pendingExisting(card).proxy || '없음'}) →{' '}
                          <span className="font-bold text-blue-700">없음</span>
                        </p>
                      </>
                    ) : (
                      <p>
                        기존 대리수령 ({pendingExisting(card).proxy || '없음'}) →{' '}
                        <span className="font-bold text-blue-700">변경 ({member.name})</span>
                      </p>
                    )}
                  </div>
                ) : null}
                {!pendingPickupChange && pickupMode === 'PROXY' ? (
                  <label className="block space-y-1.5 pt-1">
                    <span className="text-[11px] text-slate-600">
                      기안자 선택<span className="ml-0.5 text-rose-500">*</span>
                    </span>
                    <select
                      value={applicantMemberId}
                      onChange={(e) => setApplicantMemberId(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-500"
                    >
                      <option value="">기안자 이름을 선택하세요</option>
                      {applicantOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                          {m.emailLocal ? ` (${m.emailLocal})` : ''}
                        </option>
                      ))}
                    </select>
                    <p className="text-[10px] text-slate-400">
                      대리수령자는 본인({member?.name || '-'})으로 등록됩니다.
                    </p>
                  </label>
                ) : null}
              </div>
            ) : null}
            <button
              type="button"
              disabled={submitting || !formReady}
              onClick={() => void submit()}
              className="w-full rounded-2xl bg-emerald-600 text-white font-medium text-sm py-3.5 disabled:opacity-40 active:scale-[0.99] transition"
            >
              {submitting
                ? '신청 중…'
                : isReturn
                  ? '현장반납신청'
                  : pendingPickupChange
                    ? '수령자 변경'
                    : '현장수령신청'}
            </button>
          </div>
        ) : null}

        {step === 'done' ? (
          <div className="mt-8 text-center space-y-4 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-5 py-10">
            <div className="mx-auto w-14 h-14 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center text-2xl text-emerald-700">
              ✓
            </div>
            <p className="text-sm text-slate-800 leading-relaxed px-2">
              {highlightChanges(doneMsg)}
            </p>
            <p className="text-[11px] text-slate-500">
              {isReturn
                ? '담당자 반납 확인 후 처리가 완료됩니다.'
                : '담당자 반출 확인 후 카드를 수령해 주세요.'}
            </p>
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
