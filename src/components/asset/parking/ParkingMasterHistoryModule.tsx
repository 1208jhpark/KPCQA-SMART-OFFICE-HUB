'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import CorpCardScaffold from '@/components/asset/corp-card/CorpCardScaffold';
import ParkingPendingCategoryChart from '@/components/asset/parking/ParkingPendingCategoryChart';
import WindowedPagination from '@/components/common/WindowedPagination';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';
import { getKSTDateString, getKSTNowYearMonth, getKSTYearMonthParts } from '@/utils/dateUtils';
import { writeParkingHistoryExcelBuffer } from '@/lib/parking-history-excel';
import {
  PARKING_HISTORY_PATH,
  PARKING_MASTER_TABS,
  normalizeParkingCategory,
  normalizeParkingStatus,
  parkingProxyReceiveLabel,
} from '@/lib/parking-permit';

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
  managerConfirmedBy?: string;
  managerConfirmedAt?: string | Date | null;
  createdAt?: string | Date | null;
  issuedAt?: string | Date | null;
};

function formatYmd(raw?: string | Date | null) {
  if (!raw) return '-';
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return getKSTDateString(raw) || '-';
}

function itemCheckoutYmd(item: ParkingItem) {
  return formatYmd(item.checkoutDate || item.useDate || item.issuedAt);
}

function ManagerConfirmStamp({ name }: { name: string }) {
  return (
    <span className="truncate block text-[11px] font-medium text-sky-700" title={name}>
      {name}
    </span>
  );
}

async function downloadExcelJsFile(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const CELL = 'px-1.5 py-2.5 border-r border-slate-100';
const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];

export default function ParkingMasterHistoryModule() {
  const nowYm = getKSTNowYearMonth();
  const { editorNames } = useDeptAssignees(PARKING_HISTORY_PATH);
  const [items, setItems] = useState<ParkingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [selectedYear, setSelectedYear] = useState(String(nowYm.year));
  const [selectedMonth, setSelectedMonth] = useState(
    String(nowYm.month).padStart(2, '0')
  );
  const [selectedUnit, setSelectedUnit] = useState('ALL');
  const [chartCategory, setChartCategory] = useState('');
  const [excelBusy, setExcelBusy] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ t: String(Date.now()) });
      if (q.trim()) params.set('q', q.trim());
      const res = await fetch(`/api/asset/parking/master/history?${params}`, {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setItems([]);
        setError(String(data.error || '이력을 불러오지 못했습니다.'));
        return;
      }
      const rows = Array.isArray(data.items) ? (data.items as ParkingItem[]) : [];
      setItems(rows.filter((row) => normalizeParkingStatus(row.status) === 'ISSUED'));
    } catch {
      setItems([]);
      setError('이력을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, [q]);

  useEffect(() => {
    void load();
  }, [load]);

  const availableYears = useMemo(() => {
    const years = items
      .map((row) => getKSTYearMonthParts(itemCheckoutYmd(row))?.year)
      .filter(Boolean) as string[];
    const unique = Array.from(new Set(years)).sort((a, b) => b.localeCompare(a));
    const curr = String(nowYm.year);
    if (!unique.includes(curr)) unique.unshift(curr);
    return unique;
  }, [items, nowYm.year]);

  const availableUnits = useMemo(() => {
    const names = items
      .map((row) => String(row.unitName || '').trim())
      .filter(Boolean);
    return Array.from(new Set(names)).sort((a, b) => a.localeCompare(b, 'ko'));
  }, [items]);

  const scopeFilteredItems = useMemo(() => {
    return items.filter((row) => {
      const parts = getKSTYearMonthParts(itemCheckoutYmd(row));
      if (selectedYear !== 'ALL' && parts?.year !== selectedYear) return false;
      if (selectedMonth !== 'ALL' && parts?.month !== selectedMonth) return false;
      if (selectedUnit !== 'ALL' && String(row.unitName || '').trim() !== selectedUnit) {
        return false;
      }
      return true;
    });
  }, [items, selectedYear, selectedMonth, selectedUnit]);

  const filteredItems = useMemo(() => {
    const selected = normalizeParkingCategory(chartCategory);
    if (!selected) return scopeFilteredItems;
    return scopeFilteredItems.filter(
      (row) => normalizeParkingCategory(row.category) === selected
    );
  }, [scopeFilteredItems, chartCategory]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / itemsPerPage));
  const paginatedItems = useMemo(
    () => filteredItems.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage),
    [filteredItems, currentPage]
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedYear, selectedMonth, selectedUnit, chartCategory, items.length]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const handleExcelDownload = async () => {
    if (filteredItems.length === 0) return alert('내려받을 내역이 없습니다.');
    setExcelBusy(true);
    try {
      const buffer = await writeParkingHistoryExcelBuffer(filteredItems, {
        sheetName: '주차권발급이력',
      });
      const yLabel = selectedYear === 'ALL' ? '전체' : selectedYear;
      const mLabel = selectedMonth === 'ALL' ? '전체' : selectedMonth;
      const uLabel = selectedUnit === 'ALL' ? '전부서' : selectedUnit;
      await downloadExcelJsFile(
        buffer,
        `주차권발급이력_${yLabel}_${mLabel}_${uLabel}_${getKSTDateString()}.xlsx`
      );
    } catch (err) {
      console.error(err);
      alert('엑셀 다운로드에 실패했습니다.');
    } finally {
      setExcelBusy(false);
    }
  };

  return (
    <CorpCardScaffold
      titleEn="Parking Permit History"
      title="전사 주차권 발급 이력"
      description="발급 완료된 주차권 이력을 조회합니다."
      tabs={PARKING_MASTER_TABS}
      tabPrefix="/asset/parking/master"
      hideUserName
      bannerTone="slate"
      showPermissionChips
      menuPath={PARKING_HISTORY_PATH}
    >
      <ParkingPendingCategoryChart
        items={scopeFilteredItems}
        selectedCategory={chartCategory}
        onSelectedCategory={setChartCategory}
        title="발급 완료 주차권"
        hint="조회 조건(연·월·부서) 기준 · 구분(1시간~종일권)"
        quantityBadgeLabel="발급"
        quantityTooltipLabel="발급 완료"
        emptyText="해당 조회 조건의 발급 완료 주차권이 없습니다."
        barName="발급 완료"
        tone="sky"
      />
      <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden">
        <div className="p-4 px-6 bg-zinc-700 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <div className="w-2.5 h-2.5 rounded-full bg-zinc-300" />
            <h2 className="text-sm font-medium text-white tracking-tight">발급 완료 이력</h2>
            <span className="text-[11px] font-medium bg-white/15 text-white px-2 py-0.5 rounded-md">
              {filteredItems.length}건
            </span>
            <DeptAssigneeLine editorNames={editorNames} onColor />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 bg-white px-2.5 rounded-lg border border-slate-200 shadow-sm h-7 box-border">
              <span className="text-[10px] font-medium text-slate-400 uppercase leading-none">
                연도
              </span>
              <select
                value={selectedYear}
                onChange={(e) => {
                  setSelectedYear(e.target.value);
                  setChartCategory('');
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
                onChange={(e) => {
                  setSelectedMonth(e.target.value);
                  setChartCategory('');
                }}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-4 leading-none py-0"
              >
                <option value="ALL">전체</option>
                {MONTHS.map((month) => (
                  <option key={month} value={month}>
                    {Number(month)}월
                  </option>
                ))}
              </select>
              <div className="w-px h-3 bg-slate-300 shrink-0" />
              <span className="text-[10px] font-medium text-slate-400 uppercase leading-none">
                부서
              </span>
              <select
                value={selectedUnit}
                onChange={(e) => {
                  setSelectedUnit(e.target.value);
                  setChartCategory('');
                }}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-4 leading-none py-0 max-w-[140px]"
              >
                <option value="ALL">전체</option>
                {availableUnits.map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </div>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void load();
              }}
              placeholder="번호·이름·부서·지급처"
              className="h-7 w-40 rounded-md border border-slate-200 px-2 text-[10px] outline-none focus:border-slate-400"
            />
            <button
              type="button"
              onClick={() => void load()}
              className="h-7 px-2.5 rounded-md border border-slate-200 bg-white text-[10px] font-medium text-slate-700 hover:bg-slate-50"
            >
              검색
            </button>
            <button
              type="button"
              onClick={() => void handleExcelDownload()}
              disabled={excelBusy || filteredItems.length === 0}
              className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-[10px] font-medium shadow-sm hover:bg-emerald-700 transition-all whitespace-nowrap disabled:opacity-50"
            >
              {excelBusy ? 'EXCEL 준비 중…' : '목록 EXCEL 다운로드'}
            </button>
          </div>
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
              {scopeFilteredItems.length === 0
                ? '해당 조회 조건의 이력이 없습니다.'
                : '선택한 구분의 이력이 없습니다.'}
            </p>
          ) : (
            <table className="w-full min-w-[900px] table-fixed text-center border-collapse">
              <colgroup>
                <col className="w-[4%]" />
                <col className="w-[10%]" />
                <col className="w-[8%]" />
                <col className="w-[12%]" />
                <col className="w-[10%]" />
                <col className="w-[6%]" />
                <col className="w-[16%]" />
                <col className="w-[22%]" />
                <col className="w-[12%]" />
              </colgroup>
              <thead className="text-[11px] font-medium border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">No</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">반출일자</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">구분</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">반출부서</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">반출자</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">수량</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">지급처</th>
                  <th className="px-1.5 py-2.5 border-r border-slate-200">용도</th>
                  <th className="px-1.5 py-2.5">관리담당자 확인</th>
                </tr>
              </thead>
              <tbody className="text-[11px]">
                {paginatedItems.map((item, index) => {
                  const managerName = String(item.managerConfirmedBy || '').trim();
                  const checkoutBy =
                    item.checkoutByName || item.applicantName || '';
                  const proxyLabel = parkingProxyReceiveLabel(
                    checkoutBy,
                    item.applicantName
                  );
                  const rowNo =
                    filteredItems.length - ((currentPage - 1) * itemsPerPage + index);
                  return (
                    <tr
                      key={item.id}
                      className="border-b border-slate-100 hover:bg-slate-50/80"
                    >
                      <td className={`${CELL} tabular-nums text-slate-500`}>{rowNo}</td>
                      <td className={`${CELL} tabular-nums text-slate-700`}>
                        {itemCheckoutYmd(item)}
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
                      <td className="px-1.5 py-2.5">
                        {managerName ? (
                          <ManagerConfirmStamp name={managerName} />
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
        {!loading && filteredItems.length > 0 ? (
          <WindowedPagination
            currentPage={currentPage}
            totalPages={totalPages}
            onPageChange={setCurrentPage}
          />
        ) : null}
      </div>
    </CorpCardScaffold>
  );
}
