'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import LoadingState from '@/components/common/LoadingState';
import { DEFAULT_PROD_GROUPWARE_APPROVAL_URL } from '@/lib/production-groupware-approval';
import { formatKSTDateTimeMinute, getKSTNowYearMonth } from '@/utils/dateUtils';
import {
  type RefreshmentAction,
  type RefreshmentGroup,
  type RefreshmentOrderRow,
  type RefreshmentStatus,
} from '@/lib/refreshment-order';

const EMART_MALL_CART_URL = 'https://pay.ssg.com/cart/dmsShpp.ssg?gnb=cart';
const EMART_MALL_ESTIMATE_URL = 'https://pay.ssg.com/cart/orderEstimatePopup.ssg';

const OTHER_CENTER_TITLE = '해당 센터 구성원만 누를 수 있습니다';

const STEP_BASE =
  'w-[9.5rem] min-h-[3rem] shrink-0 rounded-lg border px-2 py-0.5 flex flex-col items-center justify-center text-center leading-tight';

function Arrow() {
  return <span className="shrink-0 text-slate-300 text-sm" aria-hidden>→</span>;
}

function TwoLineLabel({ top, bottom }: { top: string; bottom: string }) {
  return (
    <>
      <span>{top}</span>
      <span>{bottom}</span>
    </>
  );
}

function IdleStep({ label }: { label: React.ReactNode }) {
  return (
    <div className={`${STEP_BASE} border-slate-200 bg-slate-50 text-slate-400`}>
      <span className="text-xs font-medium flex flex-col items-center leading-tight">{label}</span>
    </div>
  );
}

function DoneStep({
  label,
  name,
  at,
  tone,
  onUndo,
  undoDisabled = false,
}: {
  label: string;
  name: string;
  at: string | null;
  tone: 'amber' | 'emerald' | 'slate';
  onUndo?: () => void;
  undoDisabled?: boolean;
}) {
  const cls =
    tone === 'amber'
      ? 'border-amber-300 bg-amber-50 text-amber-700'
      : tone === 'slate'
        ? 'border-slate-200 bg-slate-50 text-slate-400'
        : 'border-emerald-200 bg-emerald-50 text-emerald-700';
  return (
    <div className={`${STEP_BASE} ${cls} relative ${onUndo ? '!pl-1.5 !pr-9' : ''}`}>
      <span className="text-xs font-semibold whitespace-nowrap">{label}</span>
      <span className={`max-w-full truncate text-[11px] font-medium ${tone === 'slate' ? 'text-slate-400' : 'text-slate-700'}`} title={name}>{name}</span>
      <span className={`text-[10px] tabular-nums whitespace-nowrap ${tone === 'slate' ? 'text-slate-400' : 'text-slate-500'}`}>{formatKSTDateTimeMinute(at)}</span>
      {onUndo ? (
        <button
          type="button"
          disabled={undoDisabled}
          onClick={onUndo}
          title={`${label} 취소`}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded border border-slate-300 bg-white px-1 py-0.5 text-[10px] font-medium leading-none text-slate-500 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
        >
          취소
        </button>
      ) : null}
    </div>
  );
}

function ShortcutStep({
  label,
  href,
  title,
  className,
  onClick,
}: {
  label: string;
  href: string;
  title: string;
  className: string;
  onClick?: () => void;
}) {
  const cls = `inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-dashed bg-white px-3.5 text-xs font-medium underline-offset-2 transition-colors hover:underline ${className}`;
  const inner = (
    <>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
      <span aria-hidden className="text-[11px]">↗</span>
    </>
  );
  if (onClick) {
    return (
      <button type="button" title={title} onClick={onClick} className={cls}>
        {inner}
      </button>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={title} className={cls}>
      {inner}
    </a>
  );
}

function UndoButton({ title, disabled, onClick }: { title: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
      className="shrink-0 whitespace-nowrap rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px] font-medium leading-none text-slate-500 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
    >
      취소
    </button>
  );
}

const PAY_UNIT_TITLE = '경영기획본부(PMD)·경영기획센터(PMC)만 누를 수 있습니다';

function ActionStep({
  label,
  disabled,
  blocked,
  onClick,
  emphasized = false,
  blockedTitle = OTHER_CENTER_TITLE,
}: {
  label: React.ReactNode;
  disabled: boolean;
  blocked: boolean;
  onClick: () => void;
  emphasized?: boolean;
  blockedTitle?: string;
}) {
  const tone = emphasized
    ? blocked
      ? 'border-sky-100 bg-sky-100 text-sky-700 cursor-not-allowed'
      : 'border-indigo-600 bg-indigo-600 text-white hover:border-indigo-700 hover:bg-indigo-700'
    : `border-indigo-300 bg-white text-indigo-700 ${blocked ? 'cursor-not-allowed' : 'hover:bg-indigo-50'}`;
  return (
    <button
      type="button"
      disabled={disabled}
      aria-disabled={blocked || disabled}
      title={blocked ? blockedTitle : undefined}
      onClick={() => {
        if (!blocked) onClick();
      }}
      className={`${STEP_BASE} text-xs font-semibold shadow-sm transition-colors ${tone} disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400 disabled:shadow-none disabled:cursor-not-allowed`}
    >
      {label}
    </button>
  );
}

export default function RefreshmentStatusModule() {
  const todayRef = useRef(getKSTNowYearMonth());
  const [today, setToday] = useState(todayRef.current);
  const [year, setYear] = useState(today.year);
  const [month, setMonth] = useState(today.month);
  const [groups, setGroups] = useState<RefreshmentGroup[]>([]);
  const [orders, setOrders] = useState<RefreshmentOrderRow[]>([]);
  const [active, setActive] = useState<RefreshmentOrderRow | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [canConfirmPay, setCanConfirmPay] = useState(false);
  const [myUnitId, setMyUnitId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadedKey, setLoadedKey] = useState('');
  const [approvalAsk, setApprovalAsk] = useState(false);
  const periodKey = `${year}-${month}`;
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mySeq = ++seq.current;
    try {
      const res = await fetch(
        `/api/production/refreshments/status?year=${year}&month=${month}`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (mySeq !== seq.current) return;
      if (!res.ok) throw new Error(data.message || data.error || '현황을 불러오지 못했습니다.');
      setGroups(data.groups || []);
      setOrders(data.orders || []);
      setActive(data.active || null);
      setCanEdit(Boolean(data.canEdit));
      setCanConfirmPay(Boolean(data.canConfirmPay));
      setMyUnitId(String(data.myUnitId || ''));
      setLoadedKey(`${year}-${month}`);
      setError('');
    } catch (err: any) {
      if (mySeq === seq.current) setError(err?.message || '현황을 불러오지 못했습니다.');
    } finally {
      if (mySeq === seq.current) setLoading(false);
    }
  }, [year, month]);

  useEffect(() => {
    setOrders([]);
    void load();
    // 다른 센터의 진행 상황을 반영
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const syncTodayMonth = () => {
      const next = getKSTNowYearMonth();
      const prev = todayRef.current;
      if (prev.year === next.year && prev.month === next.month) return;
      todayRef.current = next;
      setToday(next);
      setYear(next.year);
      setMonth(next.month);
    };
    const timer = window.setInterval(syncTodayMonth, 15000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') syncTodayMonth();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', syncTodayMonth);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', syncTodayMonth);
    };
  }, []);

  const orderByUnit = useMemo(() => new Map(orders.map((o) => [o.unitId, o])), [orders]);

  const act = async (action: RefreshmentAction, unitId: string, status?: RefreshmentStatus) => {
    if (busy || loadedKey !== periodKey) return;
    if (action === 'order' ? !canConfirmPay : unitId !== myUnitId) return;
    setBusy(true);
    seq.current += 1;
    try {
      const res = await fetch('/api/production/refreshments/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, unitId, year, month, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || data.error || '처리에 실패했습니다.');
        await load();
        return;
      }
      seq.current += 1;
      setOrders(data.orders || []);
      setActive(data.active || null);
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setBusy(false);
    }
  };

  const openApprovalSite = () => {
    window.open(DEFAULT_PROD_GROUPWARE_APPROVAL_URL, '_blank', 'noopener,noreferrer');
  };

  const shiftMonth = (delta: number) => {
    const idx = year * 12 + (month - 1) + delta;
    setYear(Math.floor(idx / 12));
    setMonth((idx % 12) + 1);
  };

  const years = Array.from(new Set([today.year - 1, today.year, today.year + 1, year])).sort();
  const totalCenters = groups.reduce((n, g) => n + g.centers.length, 0);

  const centers = groups.flatMap((g) => g.centers);
  const centerById = new Map(centers.map((c) => [c.id, c]));
  const running = orders.find(
    (o) => o.status === 'READY' || o.status === 'STARTED' || o.status === 'CART_DONE'
  );
  const queued = orders
    .filter((o) => o.status === 'QUEUED' && centerById.has(o.unitId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const unqueued = centers.filter((c) => !orderByUnit.has(c.id));
  const completed = orders
    .filter((o) => o.status === 'ORDERED' && centerById.has(o.unitId))
    .sort((a, b) => (a.orderedAt || '').localeCompare(b.orderedAt || ''));
  const otherMonthActive = Boolean(active && (active.year !== year || active.month !== month));
  const ready = loadedKey === periodKey;
  const undoFor = (o: RefreshmentOrderRow, step: RefreshmentStatus) =>
    o.unitId === myUnitId && canEdit && ready && o.status === step && !(step === 'ORDERED' && o.followed)
      ? () => void act('undo', o.unitId, step)
      : undefined;
  const leaveReady = running ? undoFor(running, 'READY') : undefined;
  const canCartNow = Boolean(
    running &&
      (running.status === 'READY' || running.status === 'STARTED') &&
      running.unitId === myUnitId &&
      canEdit &&
      ready &&
      !busy
  );

  const onApprovalNo = () => {
    setApprovalAsk(false);
    openApprovalSite();
  };

  const onApprovalYes = () => {
    if (!running || running.unitId !== myUnitId) return;
    setApprovalAsk(false);
    openApprovalSite();
    if (canCartNow) {
      void act('cart', running.unitId);
      return;
    }
    if (running.status !== 'READY' && running.status !== 'STARTED') {
      alert('지금은 결재 상신 완료 처리를 할 수 없습니다.');
      return;
    }
    if (running.unitId !== myUnitId) {
      alert('해당 센터 구성원만 결재 상신 완료 처리를 할 수 있습니다.');
      return;
    }
    if (!canEdit) {
      alert('편집 권한이 필요합니다.');
      return;
    }
    alert('지금은 결재 상신 완료 처리를 할 수 없습니다. 잠시 후 다시 시도해 주세요.');
  };

  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-5 px-6 py-4 font-sans text-slate-900 animate-fade-in">

      <div className="relative overflow-hidden flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-emerald-600 px-6 py-5 text-white shadow-md">
        <div className="relative z-10 flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-label="이전 달"
            onClick={() => shiftMonth(-1)}
            className="w-9 h-9 rounded-lg border border-white/30 bg-white/15 text-white hover:bg-white/25"
          >
            ‹
          </button>
          <select
            aria-label="년도"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            className="h-9 px-2.5 rounded-lg border border-white/30 bg-white/15 text-sm font-medium text-white [&>option]:bg-white [&>option]:text-slate-800"
          >
            {years.map((y) => (
              <option key={y} value={y}>{y}년</option>
            ))}
          </select>
          <select
            aria-label="월"
            value={month}
            onChange={(e) => setMonth(Number(e.target.value))}
            className="h-9 px-2.5 rounded-lg border border-white/30 bg-white/15 text-sm font-medium text-white [&>option]:bg-white [&>option]:text-slate-800"
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={m}>{m}월</option>
            ))}
          </select>
          <button
            type="button"
            aria-label="다음 달"
            onClick={() => shiftMonth(1)}
            className="w-9 h-9 rounded-lg border border-white/30 bg-white/15 text-white hover:bg-white/25"
          >
            ›
          </button>
          <h1 className="ml-3 text-2xl font-semibold tracking-tight leading-none">
            <span className="font-bold text-yellow-300">{year}년 {month}월</span>{' '}
            <span className="font-normal text-white/80">신청분</span>
          </h1>
        </div>
        {running ? (
          <div className="relative z-10 ml-auto flex items-center gap-3">
            <span className="rounded-md bg-white/20 border border-white/40 px-2 py-1 text-xs font-medium leading-none">
              {running.status === 'READY' ? '진행 대기' : '진행 중'}
            </span>
            <span className="text-3xl font-bold tracking-tight leading-none text-yellow-300">
              {centerById.get(running.unitId)?.name || running.unitName}
            </span>
          </div>
        ) : null}
        {active && otherMonthActive ? (
          <span className="relative z-10 rounded-md bg-white/20 border border-white/40 px-2 py-1 text-[13px] font-medium text-white">
            {active.unitName} {active.status === 'READY' ? '진행 대기' : '진행 중'} ({active.year}년 {active.month}월분)
          </span>
        ) : null}
      </div>

      {error ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          {error}
          <button type="button" onClick={() => void load()} className="ml-2 underline">
            다시 시도
          </button>
        </div>
      ) : null}

      {loading ? (
        <LoadingState />
      ) : (
        <>
          <section className="bg-white rounded-xl border border-slate-200 border-t-[6px] border-t-emerald-600 shadow-sm overflow-x-auto">
            <div className="min-w-fit">
              <div className="flex items-center justify-between px-4 py-2.5 bg-emerald-50 border-b border-emerald-100">
                <h2 className="text-sm font-semibold text-emerald-800">진행보드</h2>
                <span className="text-[11px] text-emerald-700/70">한 번에 한 센터만 진행합니다</span>
              </div>
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                  <tr>
                    <th className="h-8 px-4 font-medium w-56">센터</th>
                    <th className="h-8 px-4 font-medium">진행 단계</th>
                  </tr>
                </thead>
                <tbody>
                  {running ? (
                    <tr className="bg-white">
                      <td className="px-4 py-2 text-sm font-semibold text-slate-800 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          {centerById.get(running.unitId)?.name || running.unitName}
                          {leaveReady ? (
                            <UndoButton title="진행보드에서 빼기" disabled={busy} onClick={leaveReady} />
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 pt-2 pb-5">
                        <div className="flex items-center gap-2">
                          {running.status === 'READY' ? (
                            <button
                              type="button"
                              disabled={!canEdit || busy || !ready}
                              aria-disabled={running.unitId !== myUnitId || undefined}
                              title={running.unitId !== myUnitId ? OTHER_CENTER_TITLE : '다과신청 시작'}
                              onClick={() => {
                                if (running.unitId === myUnitId) void act('start', running.unitId);
                              }}
                              className={`${STEP_BASE} text-xs font-semibold shadow-sm transition-colors ${
                                running.unitId !== myUnitId
                                  ? 'border-sky-100 bg-sky-100 text-sky-700 cursor-not-allowed'
                                  : 'border-indigo-600 bg-indigo-600 text-white hover:border-indigo-700 hover:bg-indigo-700'
                              } disabled:border-slate-200 disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none disabled:cursor-not-allowed`}
                            >
                              <TwoLineLabel top="다과 신청 진행" bottom="(클릭)" />
                            </button>
                          ) : (
                            <DoneStep
                              label="진행중"
                              name={running.startedByName}
                              at={running.startedAt}
                              tone="slate"
                              onUndo={undoFor(running, 'STARTED')}
                              undoDisabled={busy}
                            />
                          )}
                          <Arrow />
                          <div className="relative shrink-0">
                            <ShortcutStep
                              label="이마트몰 바로가기"
                              href={EMART_MALL_CART_URL}
                              title="이마트몰 장바구니 열기"
                              className={
                                running.status === 'STARTED'
                                  ? 'border-emerald-500 text-emerald-700 hover:bg-emerald-50'
                                  : 'border-slate-300 text-slate-400 hover:bg-slate-50'
                              }
                            />
                            <a
                              href={EMART_MALL_ESTIMATE_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="이마트몰 견적서 다운로드"
                              className={`absolute left-1/2 top-full mt-0.5 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium leading-none underline-offset-2 hover:underline ${
                                running.status === 'STARTED' ? 'text-emerald-700' : 'text-slate-400'
                              }`}
                            >
                              견적서 다운
                            </a>
                          </div>
                          <Arrow />
                          <div className="relative shrink-0">
                            <ShortcutStep
                              label="다과신청서 바로가기"
                              href={DEFAULT_PROD_GROUPWARE_APPROVAL_URL}
                              title="그룹웨어 다과신청서 열기"
                              className={
                                running.status === 'STARTED'
                                  ? 'border-emerald-500 text-emerald-700 hover:bg-emerald-50'
                                  : 'border-slate-300 text-slate-400 hover:bg-slate-50'
                              }
                              onClick={() => setApprovalAsk(true)}
                            />
                            <span className="pointer-events-none absolute left-1/2 top-full mt-0.5 -translate-x-1/2 whitespace-nowrap text-[10px] font-medium leading-none text-slate-400">
                              *견적서 별첨 필요
                            </span>
                          </div>
                          <Arrow />
                          {running.status === 'READY' ? (
                            <IdleStep label={<TwoLineLabel top="결재 상신 완료" bottom="(클릭)" />} />
                          ) : running.status === 'STARTED' ? (
                            <ActionStep
                              label={<TwoLineLabel top="결재 상신 완료" bottom="(클릭)" />}
                              emphasized
                              disabled={!canEdit || busy || !ready}
                              blocked={running.unitId !== myUnitId}
                              onClick={() => void act('cart', running.unitId)}
                            />
                          ) : (
                            <DoneStep
                              label="결재 상신 완료"
                              name={running.cartByName}
                              at={running.cartAt}
                              tone="slate"
                              onUndo={undoFor(running, 'CART_DONE')}
                              undoDisabled={busy}
                            />
                          )}
                          <Arrow />
                          {running.status === 'CART_DONE' ? (
                            <ActionStep
                              label="경영기획센터 결제 대기"
                              disabled={!canEdit || busy || !ready}
                              blocked={!canConfirmPay}
                              blockedTitle={PAY_UNIT_TITLE}
                              onClick={() => void act('order', running.unitId)}
                            />
                          ) : (
                            <IdleStep label="경영기획센터 결제 대기" />
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <tr>
                      <td colSpan={2} className="h-16 px-4 text-center text-xs text-slate-400">
                        {!ready
                          ? '불러오는 중입니다.'
                          : active && otherMonthActive
                            ? `${active.year}년 ${active.month}월분 ${active.unitName} 다과신청이 진행 중입니다.`
                            : '진행 중인 센터가 없습니다. 아래 대기보드에서 다과 신청 순번대기를 눌러 주세요.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <div className="!mt-10 grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
            <section className="min-w-0 bg-white rounded-xl border border-slate-200 border-t-[3px] border-t-sky-400 shadow-sm overflow-x-auto">
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-sky-50 border-b border-sky-100">
                <h2 className="shrink-0 text-sm font-semibold text-sky-800">대기보드</h2>
                <span className="text-[11px] text-sky-700/70">
                  순번대기 <strong className="text-sky-700 tabular-nums">{queued.length}</strong> · 진행보드가 끝나면 1순위부터 올라갑니다
                </span>
              </div>
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                  <tr>
                    <th className="h-8 px-4 font-medium w-16 text-center">No.</th>
                    <th className="h-8 px-4 font-medium w-44">센터</th>
                    <th className="h-8 px-4 font-medium">순번</th>
                  </tr>
                </thead>
                <tbody>
                  {queued.length + unqueued.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="h-16 text-center text-xs text-slate-400">
                        {centers.length === 0 ? '등록된 센터가 없습니다.' : '대기 중인 센터가 없습니다.'}
                      </td>
                    </tr>
                  ) : null}
                  {queued.map((o, i) => {
                    const undo = undoFor(o, 'QUEUED');
                    return (
                      <tr key={o.unitId} className="border-b border-slate-100 bg-indigo-50/40">
                        <td className="px-4 py-1.5 text-center">
                          <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-xs font-semibold text-white tabular-nums">
                            {i + 1}
                          </span>
                        </td>
                        <td className="px-4 py-1.5 text-sm font-semibold text-slate-800 whitespace-nowrap">
                          {centerById.get(o.unitId)?.name}
                        </td>
                        <td className="px-4 py-1.5">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex w-36 h-8 shrink-0 items-center justify-center rounded-lg border border-indigo-200 bg-white text-xs font-semibold text-indigo-700">
                              순서 확정
                            </span>
                            <div className="flex flex-col whitespace-nowrap leading-tight">
                              <span className="text-xs text-slate-600">{o.startedByName}</span>
                              <span className="text-[11px] tabular-nums text-slate-400">{formatKSTDateTimeMinute(o.createdAt)}</span>
                            </div>
                            {undo ? <UndoButton title="순서 확정 취소" disabled={busy} onClick={undo} /> : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {unqueued.map((center) => {
                    const blocked = center.id !== myUnitId;
                    return (
                      <tr key={center.id} className="border-b border-slate-100">
                        <td className="px-4 py-1.5 text-center text-xs text-slate-300">-</td>
                        <td className="px-4 py-1.5 text-sm font-medium text-slate-800 whitespace-nowrap">{center.name}</td>
                        <td className="px-4 py-1.5">
                          <button
                            type="button"
                            disabled={!canEdit || busy || !ready || otherMonthActive}
                            aria-disabled={blocked || undefined}
                            title={
                              otherMonthActive
                                ? '다른 달의 다과신청이 끝난 뒤 신청할 수 있습니다'
                                : blocked
                                  ? OTHER_CENTER_TITLE
                                  : canEdit
                                    ? undefined
                                    : '편집 권한이 필요합니다'
                            }
                            onClick={() => {
                              if (!blocked) void act('queue', center.id);
                            }}
                            className={`w-36 h-8 shrink-0 whitespace-nowrap rounded-lg text-xs font-semibold shadow-sm transition-colors ${
                              blocked
                                ? 'bg-sky-100 text-sky-700 cursor-not-allowed'
                                : 'bg-indigo-600 text-white hover:bg-indigo-700'
                            } disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none disabled:cursor-not-allowed`}
                          >
                            다과 신청 순번대기
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>

            <section className="min-w-0 bg-white rounded-xl border border-slate-200 border-t-[3px] border-t-slate-400 shadow-sm overflow-x-auto">
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-slate-100 border-b border-slate-200">
                <h2 className="shrink-0 text-sm font-semibold text-slate-700">완료보드</h2>
                <span className="text-[11px] text-slate-500">
                  주문완료 <strong className="text-slate-600 tabular-nums">{completed.length}</strong> / {totalCenters}
                </span>
              </div>
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                  <tr>
                    <th className="h-8 px-4 font-medium w-16 text-center">No.</th>
                    <th className="h-8 px-4 font-medium w-44">센터</th>
                    <th className="h-8 px-4 font-medium">완료</th>
                  </tr>
                </thead>
                <tbody>
                  {completed.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="h-16 text-center text-xs text-slate-400">
                        주문완료된 센터가 없습니다.
                      </td>
                    </tr>
                  ) : null}
                  {completed.map((o, i) => {
                    const undo = undoFor(o, 'ORDERED');
                    return (
                      <tr key={o.unitId} className="border-b border-slate-100">
                        <td className="px-4 py-1.5 text-center text-xs tabular-nums text-slate-500">
                          {i + 1}
                        </td>
                        <td className="px-4 py-1.5 text-sm font-medium text-slate-800 whitespace-nowrap">
                          {centerById.get(o.unitId)?.name}
                        </td>
                        <td className="px-4 py-1.5">
                          <div className="flex items-center gap-3">
                            <span className="inline-flex w-24 h-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 text-xs font-semibold text-slate-600">
                              주문완료
                            </span>
                            <div className="flex flex-col whitespace-nowrap leading-tight">
                              <span className="text-xs text-slate-600">{o.orderedByName}</span>
                              <span className="text-[11px] tabular-nums text-slate-400">{formatKSTDateTimeMinute(o.orderedAt)}</span>
                            </div>
                            {undo ? <UndoButton title="주문완료 취소" disabled={busy} onClick={undo} /> : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          </div>
        </>
      )}

      {approvalAsk ? (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="refreshment-approval-ask"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <p id="refreshment-approval-ask" className="text-sm font-semibold text-slate-800">
              결재 상신 완료 처리 하시겠습니까?
            </p>
            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={() => setApprovalAsk(false)}
                className="self-start rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                닫기
              </button>
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={onApprovalNo}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  아니오(경로만 이동)
                </button>
                <button
                  type="button"
                  disabled={!running || running.unitId !== myUnitId}
                  title={!running || running.unitId !== myUnitId ? OTHER_CENTER_TITLE : undefined}
                  onClick={onApprovalYes}
                  className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:hover:bg-slate-200"
                >
                  네(경로이동+완료처리)
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
