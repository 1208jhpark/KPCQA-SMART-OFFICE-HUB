'use client';

import React, { useEffect, useMemo, useState } from 'react';
import LoadingState from '@/components/common/LoadingState';
import RefreshmentBanner from '@/components/production/refreshments/RefreshmentBanner';
import { getKSTDateString, getKSTNowYearMonth } from '@/utils/dateUtils';
import { REFRESHMENT_DEPT_PATH, type RefreshmentOrderRow } from '@/lib/refreshment-order';

export default function RefreshmentDeptModule() {
  const now = useMemo(() => getKSTNowYearMonth(), []);
  const [year, setYear] = useState(now.year);
  const [years, setYears] = useState<number[]>([now.year]);
  const [unitName, setUnitName] = useState('');
  const [orders, setOrders] = useState<RefreshmentOrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/production/refreshments/dept?year=${year}`, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || data.error || '기록을 불러오지 못했습니다.');
        if (cancelled) return;
        setYears(data.years || [year]);
        setUnitName(data.unitName || '');
        setOrders(data.orders || []);
        setError('');
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || '기록을 불러오지 못했습니다.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [year]);

  const rows = useMemo(() => {
    if (!unitName) return [];
    const byMonth = new Map(orders.map((o) => [o.month, o]));
    const lastMonth =
      year < now.year ? 12 : year === now.year ? now.month : 0;
    const months = new Set<number>(orders.map((o) => o.month));
    for (let m = 1; m <= lastMonth; m++) months.add(m);
    return Array.from(months)
      .sort((a, b) => b - a)
      .map((month) => {
        const o = byMonth.get(month);
        const done = o?.status === 'ORDERED';
        const missed = !o && (year < now.year || (year === now.year && month < now.month));
        return {
          month,
          done,
          missed,
          inProgress: o?.status === 'STARTED' || o?.status === 'CART_DONE',
          queued: o?.status === 'QUEUED' || o?.status === 'READY',
          queueLabel: o?.status === 'READY' ? '신청대기' : '순서확정',
          owner: o ? (done ? o.orderedByName : o.startedByName) : '',
          doneDate: done && o?.orderedAt ? getKSTDateString(o.orderedAt) : '',
        };
      });
  }, [orders, unitName, year, now]);

  const doneCount = rows.filter((r) => r.done).length;

  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6 p-8 font-sans text-slate-900 pb-24 animate-fade-in">
      <RefreshmentBanner
        menuPath={REFRESHMENT_DEPT_PATH}
        label="REFRESHMENT DEPT HISTORY"
        fallbackTitle="부서신청기록"
        description="소속 부서의 월별 다과신청 완료 현황을 조회합니다."
        showDept
      />

      <div className="flex flex-wrap items-center justify-between gap-3 bg-white px-4 py-3 rounded-xl border border-slate-200 shadow-sm">
        <select
          aria-label="년도"
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
          className="h-8 px-2 rounded-lg border border-slate-200 text-sm font-medium bg-white"
        >
          {years.map((y) => (
            <option key={y} value={y}>{y}년</option>
          ))}
        </select>
        <span className="text-xs text-slate-500 tabular-nums">
          완료 <strong className="text-emerald-600">{doneCount}</strong>건
        </span>
      </div>

      {error ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          {error}
        </div>
      ) : null}

      {loading ? (
        <LoadingState />
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-center text-sm border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
              <tr>
                {['년도', '월', '상태', '담당자', '완료일자'].map((h) => (
                  <th key={h} className="h-10 px-4 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="h-24 text-xs text-slate-400">
                    {unitName ? '신청기록이 없습니다.' : '소속 부서가 설정되어 있지 않습니다.'}
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.month} className="h-11 hover:bg-slate-50/70">
                    <td className="px-4 tabular-nums">{year}년</td>
                    <td className="px-4 tabular-nums">{r.month}월</td>
                    <td className="px-4">
                      {r.missed ? (
                        '-'
                      ) : (
                        <span
                          className={`inline-block min-w-[3.5rem] rounded-md border px-2 py-0.5 text-xs font-medium ${
                            r.done
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : r.inProgress
                                ? 'border-amber-300 bg-amber-50 text-amber-700'
                                : r.queued
                                  ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                                  : 'border-slate-200 bg-slate-50 text-slate-500'
                          }`}
                        >
                          {r.done ? '완료' : r.inProgress ? '진행중' : r.queued ? r.queueLabel : '대기중'}
                        </span>
                      )}
                    </td>
                    <td className="px-4">{r.owner || '-'}</td>
                    <td className="px-4 tabular-nums">{r.doneDate || '-'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
