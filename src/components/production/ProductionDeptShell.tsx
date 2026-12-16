'use client';

import { isSystemLv1User } from '@/lib/permission-utils';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  PRODUCTION_BIND_TABS,
  PRODUCTION_DEPT_MASTER_TABS,
  PRODUCTION_PRINT_TABS,
  PRODUCTION_SIGN_TABS,
  resolveInterfaceStepTabs,
  type InterfaceMenuRow,
} from '@/lib/interface-step-tabs';
import {
  productionLineBase,
  productionLinePath,
  type ProductionLineId,
} from '@/lib/production-line';

const PAGE_HINT_BY_LEAF: Record<string, React.ReactNode> = {
  apply: '외주 요청을 같은 양식으로 신청하여, 부서 발주 대장에 모읍니다.',
  order: '부서원의 발주 신청건을 검수, 접수하여 발주로 이관 관리합니다.',
  history: '연계 조직 신청을 공정상태·분류철로 조회합니다.',
  inspection:
    '진행 중인 외주 발주 묶음의 상태를 추적하고, 물품 수령 및 검수 작업을 처리하는 관리 대장입니다.',
  settlement: '경영기획센터에서 공유한 명세서와 발주내역을 대조합니다.',
  archive: '명세서 대조 및 중앙 관리자의 최종 마감이 완료된 과거 발주 이력을 보관합니다.',
};

const TABS_BY_LINE = {
  'dept-master': PRODUCTION_DEPT_MASTER_TABS,
  sign: PRODUCTION_SIGN_TABS,
  bind: PRODUCTION_BIND_TABS,
  print: PRODUCTION_PRINT_TABS,
} as const;

type PermissionSummary = {
  masterName: string;
  accessDesignate: string;
  accessOrg: string;
  accessLevel: string;
  editDesignate: string;
  editLevel: string;
};

type ProductionDeptShellProps = {
  children: React.ReactNode;
  line?: ProductionLineId;
  /** 미지정 시 pathname 기준 기본 안내문 사용 */
  pageHint?: React.ReactNode;
};

export default function ProductionDeptShell({
  children,
  line = 'dept-master',
  pageHint,
}: ProductionDeptShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const basePath = productionLineBase(line);
  const menuPath = productionLinePath(line, 'order');
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [permissionSummary, setPermissionSummary] = useState<PermissionSummary | null>(null);
  const [interfaces, setInterfaces] = useState<InterfaceMenuRow[]>([]);
  const [menusReady, setMenusReady] = useState(false);
  const [userReady, setUserReady] = useState(false);
  const tabScrollerRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const myDeptName = useMemo(() => {
    const name = String(
      currentUser?.unit?.unit_name || currentUser?.dept_name || ''
    ).trim();
    return name;
  }, [currentUser]);

  const leafHintKey = useMemo(() => {
    const p = String(pathname || '');
    if (p.includes('/apply')) return 'apply';
    if (p.includes('/order')) return 'order';
    if (p.includes('/history')) return 'history';
    if (p.includes('/inspection')) return 'inspection';
    if (p.includes('/settlement')) return 'settlement';
    if (p.includes('/archive')) return 'archive';
    return 'order';
  }, [pathname]);

  useEffect(() => {
    const ts = Date.now();
    const summaryPath = pathname.startsWith(`${basePath}/`) ? pathname : menuPath;
    Promise.all([
      fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
      fetch(`/api/admin/interface/summary?path=${encodeURIComponent(summaryPath)}&t=${ts}`, {
        cache: 'no-store',
      })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
      fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : []))
        .catch(() => []),
    ]).then(([user, summary, menus]) => {
      setCurrentUser(user);
      setPermissionSummary(summary);
      setInterfaces(Array.isArray(menus) ? menus : []);
      setMenusReady(true);
      setUserReady(true);
    });
  }, [pathname, basePath, menuPath]);

  const tabs = useMemo(
    () =>
      menusReady
        ? resolveInterfaceStepTabs(TABS_BY_LINE[line], interfaces, basePath)
        : [],
    [menusReady, interfaces, line, basePath]
  );

  const activeTabIndex = useMemo(() => {
    if (tabs.length === 0) return -1;
    const exact = tabs.findIndex((t) => pathname === t.path || pathname.startsWith(`${t.path}/`));
    if (exact >= 0) return exact;
    return tabs.findIndex((t) => pathname.startsWith(t.path));
  }, [tabs, pathname]);

  const canGoPrevStep = activeTabIndex > 0;
  const canGoNextStep = activeTabIndex >= 0 && activeTabIndex < tabs.length - 1;

  const goAdjacentStep = useCallback(
    (dir: -1 | 1) => {
      const next = activeTabIndex + dir;
      if (next < 0 || next >= tabs.length) return;
      router.push(tabs[next].path);
    },
    [activeTabIndex, tabs, router]
  );

  const bannerTitle = useMemo(() => {
    if (!menusReady) return '부서 신청 대장';
    const current =
      interfaces.find((m) => m.path === pathname) ||
      interfaces.find((m) => pathname.startsWith(m.path)) ||
      interfaces.find((m) => m.path === menuPath);
    if (!current) return '부서 신청 대장';
    const parent = current.parent_id
      ? interfaces.find((m) => m.id === current.parent_id)
      : null;
    const fromParent = String(parent?.page_title || parent?.name || '').trim();
    if (fromParent) return fromParent;
    return String(current.page_title || current.name || '부서 신청 대장').trim();
  }, [interfaces, pathname, menusReady, menuPath]);

  const resolvedHint =
    pageHint ?? PAGE_HINT_BY_LEAF[leafHintKey] ??
    '연계 조직(본인·하위) 임직원의 제작 신청을 검토하고 묶음 발주합니다. master에서는 부서 발주 건을 중앙 대조합니다.';

  const updateTabScrollHints = useCallback(() => {
    const el = tabScrollerRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const max = el.scrollWidth - el.clientWidth;
    setCanScrollLeft(el.scrollLeft > 2);
    setCanScrollRight(max > 2 && el.scrollLeft < max - 2);
  }, []);

  useEffect(() => {
    updateTabScrollHints();
    const el = tabScrollerRef.current;
    if (!el) return;
    el.addEventListener('scroll', updateTabScrollHints, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateTabScrollHints) : null;
    ro?.observe(el);
    window.addEventListener('resize', updateTabScrollHints);
    return () => {
      el.removeEventListener('scroll', updateTabScrollHints);
      ro?.disconnect();
      window.removeEventListener('resize', updateTabScrollHints);
    };
  }, [tabs, menusReady, updateTabScrollHints]);

  useEffect(() => {
    const el = tabScrollerRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>('[data-step-active="true"]');
    active?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
    const t = window.setTimeout(updateTabScrollHints, 120);
    return () => window.clearTimeout(t);
  }, [pathname, tabs, updateTabScrollHints]);

  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6 p-8 font-sans text-slate-900 pb-24 animate-fade-in">
      <div className="w-full bg-gradient-to-r from-slate-950 via-slate-900 to-slate-800 rounded-3xl text-white shadow-lg relative overflow-hidden px-6 md:px-8 py-6">
        <div className="absolute right-0 top-0 w-64 h-64 bg-indigo-500/12 rounded-full blur-3xl -translate-y-1/3 translate-x-1/4 pointer-events-none" />
        <div className="absolute left-1/4 bottom-0 w-48 h-48 bg-slate-500/10 rounded-full blur-3xl translate-y-1/2 pointer-events-none" />
        <div className="relative z-10">
          <h3 className="text-[10px] font-medium uppercase tracking-widest text-indigo-400 mb-2.5">
            PRODUCTION DEPT ORDER CONTROL
          </h3>
          <h1 className="text-2xl tracking-tight leading-none">
            <span className="text-indigo-400 font-normal inline-block min-w-[4.5rem]">
              {!userReady ? (
                <span className="inline-block h-6 w-28 rounded bg-white/15 animate-pulse align-middle" />
              ) : (
                myDeptName || '소속 부서'
              )}
            </span>
            <span className="text-white/30 font-normal mx-2.5">|</span>
            <span className="text-white font-medium">{bannerTitle}</span>
          </h1>
          <p className="text-slate-400 text-xs mt-3 leading-relaxed">{resolvedHint}</p>
          {permissionSummary && isSystemLv1User(currentUser) && (
            <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-white/15">
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-white/10 border-white/25 text-slate-50 shadow-sm">
                <span>👑 Master 책임자:</span>
                <span>{permissionSummary.masterName}</span>
              </div>
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-purple-500/20 border-purple-300/40 text-purple-100 shadow-sm">
                <span>👁️ Access:</span>
                <span>{permissionSummary.accessDesignate}</span>
                <span className="opacity-50">|</span>
                <span className="truncate max-w-[160px]">Org: {permissionSummary.accessOrg}</span>
                <span className="opacity-50">|</span>
                <span>Level: {permissionSummary.accessLevel}</span>
              </div>
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-emerald-400/20 border-emerald-300/40 text-emerald-100 shadow-sm">
                <span>✍️ Edit:</span>
                <span>{permissionSummary.editDesignate}</span>
                <span className="opacity-50">|</span>
                <span>Level: {permissionSummary.editLevel}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="bg-white p-2 rounded-xl border border-slate-200 shadow-sm space-y-1.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="이전 단계로 이동"
            disabled={!canGoPrevStep}
            onClick={() => goAdjacentStep(-1)}
            className={`shrink-0 w-8 h-8 rounded-lg border text-sm font-black transition-colors ${
              canGoPrevStep
                ? 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                : 'bg-slate-50 border-slate-100 text-slate-300 cursor-default'
            }`}
          >
            ‹
          </button>

          <div className="relative min-w-0 flex-1">
            {canScrollLeft ? (
              <div
                className="pointer-events-none absolute inset-y-0 left-0 w-8 z-10 rounded-l-lg bg-gradient-to-r from-slate-100 to-transparent"
                aria-hidden
              />
            ) : null}
            {canScrollRight ? (
              <div
                className="pointer-events-none absolute inset-y-0 right-0 w-8 z-10 rounded-r-lg bg-gradient-to-l from-slate-100 to-transparent"
                aria-hidden
              />
            ) : null}
            <div
              ref={tabScrollerRef}
              className="flex items-center gap-1.5 bg-slate-100/80 p-1 rounded-lg min-h-[40px] overflow-x-auto scrollbar-none flex-nowrap"
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            >
              {!menusReady ? (
                <div className="h-8 w-72 rounded-md bg-slate-200/80 animate-pulse shrink-0" aria-hidden />
              ) : (
                tabs.map((tab, idx) => {
                  const isActive = pathname.startsWith(tab.path);
                  const showStepNo = idx < tabs.length - 1;
                  return (
                    <Link
                      key={tab.id}
                      href={tab.path}
                      data-step-active={isActive ? 'true' : 'false'}
                      className={`shrink-0 px-5 py-2 rounded-md text-xs font-black transition-all flex items-center gap-2 whitespace-nowrap ${
                        isActive
                          ? `bg-white ${tab.activeColor || 'text-indigo-600'} shadow-sm border border-slate-200/80`
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {showStepNo ? (
                        <span className="opacity-50 tabular-nums">{idx + 1}</span>
                      ) : null}
                      <span>{tab.label}</span>
                    </Link>
                  );
                })
              )}
            </div>
          </div>

          <button
            type="button"
            aria-label="다음 단계로 이동"
            disabled={!canGoNextStep}
            onClick={() => goAdjacentStep(1)}
            className={`shrink-0 w-8 h-8 rounded-lg border text-sm font-black transition-colors ${
              canGoNextStep
                ? 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                : 'bg-slate-50 border-slate-100 text-slate-300 cursor-default'
            }`}
          >
            ›
          </button>
        </div>
      </div>

      {children}
    </div>
  );
}
