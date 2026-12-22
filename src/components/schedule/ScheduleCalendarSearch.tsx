'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getKSTDateString } from '@/utils/dateUtils';

const YM_RE = /^\d{4}-\d{2}$/;

function currentYm() {
  return (getKSTDateString() || '').slice(0, 7);
}

/** YYYY-MM → 해당 월 1일 / 말일 */
function monthStart(ym: string) {
  return YM_RE.test(ym) ? `${ym}-01` : '';
}

function monthEnd(ym: string) {
  if (!YM_RE.test(ym)) return '';
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${ym}-${String(last).padStart(2, '0')}`;
}

function formatYm(ym: string) {
  if (!YM_RE.test(ym)) return '';
  const [y, m] = ym.split('-');
  return `${y}.${m}`;
}

export type ScheduleSearchHit = {
  id: string;
  title: string;
  note?: string | null;
  location?: string | null;
  time_text?: string | null;
  attendees?: string | null;
  start_date: string;
  end_date?: string | null;
  color?: string | null;
  creator_name?: string | null;
};

type SearchSource = 'calendar' | 'workboard';

const WORK_STATUS_COLOR: Record<string, string> = {
  TODO: '#94a3b8',
  DOING: '#6366f1',
  DONE: '#10b981',
};

const WORK_STATUS_LABEL: Record<string, string> = {
  TODO: '할 일',
  DOING: '진행 중',
  DONE: '완료',
};

/** 워크보드 카드 → 검색 결과 공통 형태 */
function mapWorkItem(raw: Record<string, unknown>): ScheduleSearchHit {
  const lines = Array.isArray(raw.lines) ? (raw.lines as Array<Record<string, unknown>>) : [];
  const lineText = lines
    .map((l) => {
      const area = String(l.area || '').trim();
      const who = String(l.assignee_name || '').trim();
      return area && who ? `${area}(${who})` : area || who;
    })
    .filter(Boolean)
    .join(', ');
  const status = String(raw.status || 'TODO').toUpperCase();
  const board = String(raw.board_date || '').slice(0, 10);
  const due = String(raw.due_date || '').slice(0, 10);
  return {
    id: String(raw.id || ''),
    title: String(raw.title || ''),
    note: String(raw.note || ''),
    start_date: board,
    end_date: due && due >= board ? due : board,
    time_text: WORK_STATUS_LABEL[status] || '',
    attendees: lineText || String(raw.assignee_name || ''),
    color: WORK_STATUS_COLOR[status] || WORK_STATUS_COLOR.TODO,
    creator_name: String(raw.creator_name || ''),
  };
}

function splitLines(raw: string) {
  return String(raw || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function hitMain(ev: ScheduleSearchHit) {
  return splitLines(ev.title)[0] || '';
}

function hitDetails(ev: ScheduleSearchHit) {
  const fromNote = splitLines(String(ev.note || ''));
  if (fromNote.length > 0) return fromNote;
  return splitLines(ev.title).slice(1);
}

function formatRange(ev: ScheduleSearchHit) {
  const start = ev.start_date;
  const end = ev.end_date && ev.end_date !== ev.start_date ? ev.end_date : '';
  return end ? `${start} ~ ${end.slice(5)}` : start;
}

function Highlight({ text, keyword }: { text: string; keyword: string }) {
  if (!keyword) return <>{text}</>;
  const lower = text.toLowerCase();
  const key = keyword.toLowerCase();
  const parts: React.ReactNode[] = [];
  let from = 0;
  let idx = lower.indexOf(key, from);
  while (idx >= 0) {
    if (idx > from) parts.push(text.slice(from, idx));
    parts.push(
      <mark key={idx} className="bg-amber-200/80 text-inherit rounded-sm px-0.5">
        {text.slice(idx, idx + key.length)}
      </mark>
    );
    from = idx + key.length;
    idx = lower.indexOf(key, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

/**
 * `/schedule/dashboard` 공유 일정 · `/schedule/work-board` 업무 카드 키워드 검색
 * (년월 ~ 년월, 기본 이번 달)
 */
export default function ScheduleCalendarSearch({
  onSelect,
  source = 'calendar',
}: {
  onSelect: (hit: ScheduleSearchHit) => void;
  source?: SearchSource;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ScheduleSearchHit[]>([]);
  const [limited, setLimited] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [fromYm, setFromYm] = useState(currentYm);
  const [toYm, setToYm] = useState(currentYm);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const keyword = query.trim();
  const range = useMemo(() => {
    let a = fromYm;
    let b = toYm;
    if (YM_RE.test(a) && YM_RE.test(b) && a > b) [a, b] = [b, a];
    return { from: monthStart(a), to: monthEnd(b) };
  }, [fromYm, toYm]);
  const periodLabel = useMemo(() => {
    const a = formatYm(fromYm);
    const b = formatYm(toYm);
    if (!a && !b) return '전체 기간';
    if (a && a === b) return a;
    return `${a || '처음'} ~ ${b || '끝'}`;
  }, [fromYm, toYm]);

  useEffect(() => {
    if (!keyword) {
      setHits([]);
      setLimited(false);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: keyword, t: String(Date.now()) });
        if (range.from) params.set('from', range.from);
        if (range.to) params.set('to', range.to);
        const endpoint =
          source === 'workboard' ? '/api/schedule/work-board' : '/api/schedule/dept-calendar';
        const res = await fetch(`${endpoint}?${params.toString()}`, {
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setHits([]);
          setError(String(data.error || '검색에 실패했습니다.'));
          return;
        }
        setError(null);
        if (source === 'workboard') {
          const items = Array.isArray(data.items) ? data.items : [];
          setHits(items.map((it: Record<string, unknown>) => mapWorkItem(it)));
        } else {
          setHits(Array.isArray(data.events) ? data.events : []);
        }
        setLimited(Boolean(data.limited));
      } catch {
        if (!cancelled) {
          setHits([]);
          setError('네트워크 오류로 검색하지 못했습니다.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [keyword, range.from, range.to, source]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={rootRef} className="relative w-full sm:w-[34rem] flex items-center gap-1.5">
      <input
        type="month"
        value={fromYm}
        onChange={(e) => {
          setFromYm(e.target.value);
          setOpen(true);
        }}
        className="h-8 w-[8.5rem] shrink-0 rounded-lg border border-slate-200 bg-white px-2 text-[12px] text-slate-700 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
        aria-label="검색 시작 년월"
      />
      <span className="text-[12px] text-slate-400 shrink-0">~</span>
      <input
        type="month"
        value={toYm}
        onChange={(e) => {
          setToYm(e.target.value);
          setOpen(true);
        }}
        className="h-8 w-[8.5rem] shrink-0 rounded-lg border border-slate-200 bg-white px-2 text-[12px] text-slate-700 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
        aria-label="검색 종료 년월"
      />
      <div className="relative flex-1 min-w-0">
        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[12px] text-slate-400">
          🔍
        </span>
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              (e.target as HTMLInputElement).blur();
            }
            if (e.key === 'Enter' && hits[0]) {
              onSelect(hits[0]);
              setOpen(false);
            }
          }}
          placeholder={
            source === 'workboard'
              ? '업무 검색 (제목·메모·세부분야·담당자)'
              : '일정 검색 (캘린더·상세 일정 내용)'
          }
          className="w-full h-8 rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-[12px] text-slate-800 outline-none placeholder:text-slate-400 focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
        />
      </div>

      {open && keyword ? (
        <div className="absolute right-0 top-full mt-1.5 z-40 w-full sm:w-[30rem] max-h-[60vh] overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="sticky top-0 bg-white/95 backdrop-blur px-3 py-2 border-b border-slate-100 text-[11px] text-slate-500">
            {loading ? (
              <p>검색 중…</p>
            ) : error ? (
              <p className="text-amber-700">{error}</p>
            ) : (
              <p>
                「{keyword}」 · {periodLabel} · {hits.length}건
                {limited ? ' (최근 200건까지 표시)' : ''}
              </p>
            )}
          </div>
          {!loading && !error && hits.length === 0 ? (
            <p className="px-3 py-6 text-center text-[12px] text-slate-400">
              일치하는 일정이 없습니다.
            </p>
          ) : null}
          <ul className="py-1">
            {hits.map((ev) => {
              const main = hitMain(ev);
              const details = hitDetails(ev);
              const extra = [ev.time_text, ev.location, ev.attendees]
                .map((s) => String(s || '').trim())
                .filter(Boolean)
                .join(' · ');
              return (
                <li key={ev.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(ev);
                      setOpen(false);
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-indigo-50 flex gap-2.5"
                  >
                    <span
                      className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: ev.color || '#7baaf7' }}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[10px] tabular-nums text-slate-400">
                        {formatRange(ev)}
                        {ev.creator_name ? ` · ${ev.creator_name}` : ''}
                      </span>
                      <span className="block text-[12px] font-medium text-slate-800 truncate">
                        <Highlight text={main ? `[${main}]` : '(제목 없음)'} keyword={keyword} />
                      </span>
                      {details.length > 0 ? (
                        <span className="block text-[11px] text-slate-500 line-clamp-2">
                          <Highlight text={details.join(' · ')} keyword={keyword} />
                        </span>
                      ) : null}
                      {extra ? (
                        <span className="block text-[10px] text-slate-400 truncate">
                          <Highlight text={extra} keyword={keyword} />
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
