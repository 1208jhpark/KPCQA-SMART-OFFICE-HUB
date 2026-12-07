'use client';

import React, { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  PARKING_CATEGORY_OPTIONS,
  normalizeParkingCategory,
} from '@/lib/parking-permit';

type ItemLike = {
  category?: string | null;
  quantity?: number | null;
};

function categoryLabel(raw: string) {
  const value = normalizeParkingCategory(raw);
  if (value === '종일') return '종일권';
  return value || '기타';
}

const TONE = {
  amber: {
    dot: 'bg-amber-500',
    badge: 'text-amber-800 bg-amber-50 border-amber-100',
    clear: 'hover:text-amber-700',
    tooltipQty: 'text-amber-700',
    cursor: 'rgba(245, 158, 11, 0.08)',
    bar: '#fbbf24',
    barSelected: '#d97706',
  },
  sky: {
    dot: 'bg-sky-500',
    badge: 'text-sky-800 bg-sky-50 border-sky-100',
    clear: 'hover:text-sky-700',
    tooltipQty: 'text-sky-700',
    cursor: 'rgba(14, 165, 233, 0.08)',
    bar: '#38bdf8',
    barSelected: '#0284c7',
  },
} as const;

export default function ParkingPendingCategoryChart({
  items,
  selectedCategory,
  onSelectedCategory,
  title = '반출 예정 주차권',
  hint = '발급 대기 · 구분(1시간~종일권)',
  quantityBadgeLabel = '예정',
  quantityTooltipLabel = '반출 예정',
  emptyText = '반출 예정 주차권이 없습니다.',
  barName = '반출 예정',
  tone = 'amber',
}: {
  items: ItemLike[];
  selectedCategory: string;
  onSelectedCategory: (category: string) => void;
  title?: string;
  hint?: string;
  quantityBadgeLabel?: string;
  quantityTooltipLabel?: string;
  emptyText?: string;
  barName?: string;
  tone?: keyof typeof TONE;
}) {
  const palette = TONE[tone] || TONE.amber;
  const chartRows = useMemo(() => {
    const qtyBy = new Map<string, number>();
    const reqBy = new Map<string, number>();
    for (const item of items) {
      const key = normalizeParkingCategory(item.category);
      if (!key) continue;
      const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
      qtyBy.set(key, (qtyBy.get(key) || 0) + qty);
      reqBy.set(key, (reqBy.get(key) || 0) + 1);
    }
    return PARKING_CATEGORY_OPTIONS.map((category) => ({
      category,
      name: categoryLabel(category),
      quantity: qtyBy.get(category) || 0,
      requests: reqBy.get(category) || 0,
      isSelected: selectedCategory === category,
    }));
  }, [items, selectedCategory]);

  const totalQty = chartRows.reduce((n, row) => n + row.quantity, 0);
  const totalReq = chartRows.reduce((n, row) => n + row.requests, 0);
  const chartHeight = 196;

  const selectCategory = (data: any) => {
    const category = String(data?.category || data?.payload?.category || '').trim();
    if (!category) return;
    onSelectedCategory(selectedCategory === category ? '' : category);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-md shadow-sm overflow-hidden">
      <div className="px-3 py-1.5 bg-slate-100/80 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <div className={`w-2 h-2 rounded-full ${palette.dot} shrink-0`} />
          <h2 className="text-[11px] font-medium text-slate-800 tracking-tight">
            📊 {title}
            <span className="ml-2 text-[9px] font-medium text-slate-500">{hint}</span>
          </h2>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
          <span
            className={`text-[10px] font-medium border px-1.5 py-0.5 rounded-md ${palette.badge}`}
          >
            {quantityBadgeLabel} {totalQty.toLocaleString()}매
          </span>
          <span className="text-[10px] font-medium text-slate-600 bg-white border border-slate-200 px-1.5 py-0.5 rounded-md">
            신청 {totalReq.toLocaleString()}건
          </span>
          {selectedCategory ? (
            <button
              type="button"
              onClick={() => onSelectedCategory('')}
              className={`text-[9px] font-medium text-slate-500 underline ${palette.clear}`}
            >
              구분 필터 해제
            </button>
          ) : null}
        </div>
      </div>
      <div className="px-2 py-1">
        {totalQty === 0 ? (
          <div className="h-[72px] flex items-center justify-center border border-dashed border-slate-200 bg-slate-50/60">
            <p className="text-[10px] font-medium text-slate-400">{emptyText}</p>
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <div style={{ height: chartHeight }} className="w-full min-w-[420px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={chartRows}
                  margin={{ top: 16, right: 8, left: 4, bottom: 8 }}
                  barCategoryGap="22%"
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis
                    type="category"
                    dataKey="name"
                    interval={0}
                    tickLine={false}
                    axisLine={{ stroke: '#e2e8f0' }}
                    tick={{ fontSize: 11, fontWeight: 500, fill: '#334155' }}
                  />
                  <YAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fontSize: 8, fontWeight: 500, fill: '#94a3b8' }}
                    tickLine={false}
                    axisLine={{ stroke: '#e2e8f0' }}
                    width={28}
                  />
                  <Tooltip
                    cursor={{ fill: palette.cursor }}
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const row = payload[0].payload as (typeof chartRows)[number];
                      return (
                        <div className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 shadow-md">
                          <p className="text-[10px] font-medium text-slate-800">{row.name}</p>
                          <p className={`text-[10px] font-medium mt-0.5 ${palette.tooltipQty}`}>
                            {quantityTooltipLabel} {row.quantity.toLocaleString()}매
                          </p>
                          <p className="text-[10px] font-medium text-slate-500 mt-0.5">
                            신청 {row.requests.toLocaleString()}건
                          </p>
                          <p className="text-[9px] font-medium text-slate-400 mt-0.5">
                            클릭하면 목록 구분 필터
                          </p>
                        </div>
                      );
                    }}
                  />
                  <Bar
                    dataKey="quantity"
                    name={barName}
                    maxBarSize={48}
                    cursor="pointer"
                    onClick={selectCategory}
                  >
                    {chartRows.map((row) => (
                      <Cell
                        key={row.category}
                        fill={row.isSelected ? palette.barSelected : palette.bar}
                      />
                    ))}
                    <LabelList
                      dataKey="quantity"
                      position="top"
                      content={(props: any) => {
                        const { x, y, width, value } = props;
                        if (x == null || y == null || value == null) return null;
                        const n = Number(value) || 0;
                        return (
                          <text
                            x={Number(x) + Number(width || 0) / 2}
                            y={Number(y) - 4}
                            textAnchor="middle"
                            fontSize={9}
                            fontWeight={500}
                            fill={n > 0 ? '#334155' : '#cbd5e1'}
                          >
                            {n.toLocaleString()}
                          </text>
                        );
                      }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
