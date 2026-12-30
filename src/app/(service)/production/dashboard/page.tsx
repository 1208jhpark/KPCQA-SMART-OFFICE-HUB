'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { checkMenuPermission } from '@/lib/permission-utils';
import { resolveEntryHref } from '@/lib/resolve-entry-href';
import { REFRESHMENT_DEPT_PATH, REFRESHMENT_STATUS_PATH } from '@/lib/refreshment-order';

type HubKey = 'dept-master' | 'sign' | 'bind' | 'print' | 'refreshments' | 'admin';
type Theme = 'indigo' | 'amber' | 'teal' | 'slate' | 'rose' | 'violet' | 'sky';

type HubLink = {
  href: string;
  label: string;
  /** Access 검사 path (없으면 href) */
  accessPath?: string;
  primary?: boolean;
};

type HubDef = {
  key: HubKey;
  path: string;
  titleEn: string;
  theme: Theme;
  fallbackTitle: string;
  fallbackIcon: string;
  fallbackDesc: string;
  buttonLabel: string;
  defaultEntry: string;
  /** 있으면 카드에 복수 바로가기 버튼 */
  links?: HubLink[];
};

const DEPT_MASTER_APPLY = '/production/custom/dept-master/apply';
const DEPT_MASTER_HISTORY = '/production/custom/dept-master/history';
const SIGN_APPLY = '/production/custom/sign/apply';
const SIGN_HISTORY = '/production/custom/sign/history';
const BIND_APPLY = '/production/custom/bind/apply';
const BIND_HISTORY = '/production/custom/bind/history';
const PRINT_APPLY = '/production/custom/print/apply';
const PRINT_HISTORY = '/production/custom/print/history';
const REFRESHMENT_HUB = '/production/refreshments';

const ADMIN_DASHBOARD = '/production/custom/admin/dashboard';

function lineHub(
  key: HubKey,
  path: string,
  titleEn: string,
  theme: Theme,
  fallbackTitle: string,
  fallbackIcon: string,
  fallbackDesc: string,
  applyHref: string,
  historyHref: string
): HubDef {
  return {
    key,
    path,
    titleEn,
    theme,
    fallbackTitle,
    fallbackIcon,
    fallbackDesc,
    buttonLabel: `${fallbackTitle}로 →`,
    defaultEntry: applyHref,
    links: [
      {
        href: applyHref,
        accessPath: applyHref,
        label: '발주 대장 →',
        primary: true,
      },
      {
        href: historyHref,
        accessPath: historyHref,
        label: '부서 전체 이력 →',
        primary: false,
      },
    ],
  };
}

/** 일상 업무 카드 (상단) — 라인별 부서 허브 */
const MAIN_HUBS: HubDef[] = [
  {
    key: 'refreshments',
    path: REFRESHMENT_HUB,
    titleEn: 'Refreshments',
    theme: 'teal',
    fallbackTitle: '다과신청',
    fallbackIcon: '🍪',
    fallbackDesc: '다과신청 순번·현황을 관리합니다.',
    buttonLabel: '다과신청 →',
    defaultEntry: REFRESHMENT_STATUS_PATH,
    links: [
      {
        href: REFRESHMENT_STATUS_PATH,
        accessPath: REFRESHMENT_STATUS_PATH,
        label: '다과신청 →',
        primary: true,
      },
      {
        href: REFRESHMENT_DEPT_PATH,
        accessPath: REFRESHMENT_DEPT_PATH,
        label: '부서신청기록 →',
        primary: false,
      },
    ],
  },
  lineHub(
    'dept-master',
    '/production/custom/dept-master',
    'Office Supplies',
    'amber',
    '사무용품',
    '📎',
    '사무용품 발주·검수·정산을 관리합니다.',
    DEPT_MASTER_APPLY,
    DEPT_MASTER_HISTORY
  ),
  lineHub(
    'sign',
    '/production/custom/sign',
    'Sign / Plate',
    'rose',
    '현판/명판/상패',
    '📛',
    '현판 발주·검수·정산을 관리합니다.',
    SIGN_APPLY,
    SIGN_HISTORY
  ),
  lineHub(
    'bind',
    '/production/custom/bind',
    'Bookbinding',
    'violet',
    '제본',
    '📚',
    '제본 발주·검수·정산을 관리합니다.',
    BIND_APPLY,
    BIND_HISTORY
  ),
  lineHub(
    'print',
    '/production/custom/print',
    'Print Items',
    'sky',
    '기타 제작물',
    '📜',
    '기타제작 발주·검수·정산을 관리합니다.',
    PRINT_APPLY,
    PRINT_HISTORY
  ),
];

/** Access 있는 사용자만 — 하단 우측 명세대조 바로가기 */
const ADMIN_HUB: HubDef = {
  key: 'admin',
  path: '/production/custom/admin',
  titleEn: 'Master Admin',
  theme: 'slate',
  fallbackTitle: '경영기획센터 마스터 관리',
  fallbackIcon: '🛠️',
  fallbackDesc: '전사 검수완료·명세 대조를 통합 관제합니다.',
  buttonLabel: '명세대조 대시보드 →',
  defaultEntry: ADMIN_DASHBOARD,
  links: [
    {
      href: ADMIN_DASHBOARD,
      // Interface Access 기준 경로: /production/custom/admin
      accessPath: '/production/custom/admin',
      label: '명세대조 대시보드 →',
      primary: true,
    },
  ],
};

function normalizePath(path: string) {
  return String(path || '')
    .replace(/\/$/, '')
    .toLowerCase();
}

function findMenuByPath(menus: any[], path: string) {
  const target = normalizePath(path);
  return (
    menus.find((m: any) => normalizePath(m.path) === target) ||
    menus
      .filter((m: any) => {
        const mp = normalizePath(m.path);
        return mp && (target === mp || target.startsWith(`${mp}/`) || mp.startsWith(`${target}/`));
      })
      .sort(
        (a: any, b: any) =>
          String(b.path || '').length - String(a.path || '').length
      )[0] ||
    null
  );
}

/**
 * 허브 path Access — 해당 path 또는 그 하위만 검사.
 * 상위(`/production` 등) Access로 하위 마스터 카드가 열리면 안 됨.
 */
function canAccessHubPath(
  hubPath: string,
  user: any,
  menus: any[],
  units: any[]
): boolean {
  if (!user || !hubPath || !menus.length) return false;
  const target = normalizePath(hubPath);
  const related = menus.filter((m: any) => {
    const mp = normalizePath(m.path);
    if (!mp || mp === '/home') return false;
    return mp === target || mp.startsWith(`${target}/`);
  });
  if (related.length === 0) return false;
  return related.some((m: any) => checkMenuPermission(user, m, menus, units).hasAccess);
}

export default function ProductionDashboardHub() {
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [allMenus, setAllMenus] = useState<any[]>([]);
  const [unitsList, setUnitsList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ts = Date.now();
        const [meRes, menuRes, unitsRes] = await Promise.all([
          fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }).catch(() => null),
          fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' }).catch(() => null),
          fetch(`/api/admin/units?active=true&t=${ts}`, { cache: 'no-store' }).catch(() => null),
        ]);

        const menus =
          menuRes && menuRes.ok
            ? await menuRes.json().then((d) => (Array.isArray(d) ? d : d?.data || []))
            : [];
        const units =
          unitsRes && unitsRes.ok
            ? await unitsRes.json().then((d) => (Array.isArray(d) ? d : d?.data || []))
            : [];
        const me = meRes && meRes.ok ? await meRes.json() : null;
        if (cancelled) return;
        setAllMenus(Array.isArray(menus) ? menus : []);
        setUnitsList(Array.isArray(units) ? units : []);
        setCurrentUser(me);
      } catch (err) {
        console.error('[production/dashboard]', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const buildCard = (hub: HubDef) => {
    const menu = findMenuByPath(allMenus, hub.path);
    // 사용자·메뉴 미준비/실패 시 카드 숨김 (fail-closed). 로딩 UI는 loading 분기로 처리.
    const ready = Boolean(currentUser) && allMenus.length > 0;
    const hasAccess = ready
      ? canAccessHubPath(hub.path, currentUser, allMenus, unitsList)
      : false;
    const entry =
      menu && currentUser
        ? resolveEntryHref(menu, allMenus, currentUser, unitsList) || hub.defaultEntry
        : hub.defaultEntry;

    const links = (hub.links || [])
      .map((link) => {
        const accessPath = link.accessPath || link.href;
        const allowed = ready
          ? canAccessHubPath(accessPath, currentUser, allMenus, unitsList)
          : false;
        return allowed ? link : null;
      })
      .filter(Boolean) as HubLink[];

    return {
      ...hub,
      title: String(menu?.name || '').trim() || hub.fallbackTitle,
      desc: String(menu?.description || menu?.page_description || '').trim() || hub.fallbackDesc,
      icon: String(menu?.icon || '').trim() || hub.fallbackIcon,
      href: entry,
      links,
      visible: hasAccess && (links.length > 0 || !hub.links),
    };
  };

  const mainCards = useMemo(
    () => MAIN_HUBS.map(buildCard).filter((c) => c.visible),
    [allMenus, currentUser, unitsList]
  );

  const adminCard = useMemo(() => {
    // /production/custom/admin Access 있는 사람만 — 확정 전·상위 메뉴 Access만으로는 숨김
    if (!currentUser || allMenus.length === 0) return null;
    if (!canAccessHubPath('/production/custom/admin', currentUser, allMenus, unitsList)) {
      return null;
    }
    const card = buildCard(ADMIN_HUB);
    return card.visible ? card : null;
  }, [allMenus, currentUser, unitsList]);

  return (
    <div className="min-h-screen bg-slate-50 font-sans pb-24">
      <div className="bg-slate-900 pt-16 pb-32 px-6">
        <div className="max-w-[1600px] mx-auto">
          <p className="text-indigo-400 font-black tracking-widest text-[11px] uppercase mb-4">
            PRODUCTION CENTER
          </p>
          <h1 className="text-4xl md:text-5xl font-extrabold text-white tracking-tight">
            제작 대시보드
          </h1>
          <p className="mt-3 text-sm font-medium text-slate-400 max-w-2xl leading-relaxed">
            다과신청 · 사무용품 · 현판 · 제본 · 기타제작으로 바로 이동합니다.
          </p>
        </div>
      </div>

      <div className="max-w-[1600px] mx-auto px-4 md:px-6 -mt-16 relative z-10">
        <div className="mx-auto w-full space-y-5">
          {loading ? (
            <div className="bg-white rounded-[1.75rem] border border-slate-200 p-16 text-center text-slate-400 text-sm font-medium shadow-sm">
              메뉴를 불러오는 중…
            </div>
          ) : mainCards.length === 0 && !adminCard ? (
            <div className="bg-white rounded-[1.75rem] border border-slate-200 p-16 text-center text-slate-400 text-sm font-medium shadow-sm">
              접근 가능한 제작 메뉴가 없습니다.
            </div>
          ) : (
            <>
              {mainCards.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 xl:gap-4">
                  {mainCards.map((card) => (
                    <div key={card.key} className="min-w-0">
                      <ProductionHubCard
                        title={card.title}
                        titleEn={card.titleEn}
                        desc={card.desc}
                        icon={card.icon}
                        theme={card.theme}
                        href={card.href}
                        buttonLabel={card.buttonLabel}
                        links={card.links}
                      />
                    </div>
                  ))}
                </div>
              ) : null}

              {adminCard ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 xl:gap-4">
                  <div className="min-w-0 sm:col-span-2 lg:col-span-2 lg:col-start-2 xl:col-span-2 xl:col-start-4">
                    <ProductionAdminCard
                      href={adminCard.links[0]?.href || ADMIN_DASHBOARD}
                    />
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

type CardProps = {
  title: string;
  titleEn: string;
  desc: string;
  icon: string;
  theme: Theme;
  href: string;
  buttonLabel: string;
  links?: HubLink[];
};

const THEME: Record<
  Theme,
  { iconBg: string; btn: string; badge: string }
> = {
  indigo: {
    iconBg: 'bg-indigo-50 text-indigo-600',
    btn: 'bg-indigo-600 hover:bg-indigo-700 shadow-indigo-600/20 text-white',
    badge: 'bg-indigo-100 text-indigo-700',
  },
  amber: {
    iconBg: 'bg-amber-50 text-amber-600',
    btn: 'bg-amber-600 hover:bg-amber-700 shadow-amber-600/20 text-white',
    badge: 'bg-amber-100 text-amber-700',
  },
  teal: {
    iconBg: 'bg-teal-50 text-teal-600',
    btn: 'bg-teal-600 hover:bg-teal-700 shadow-teal-600/20 text-white',
    badge: 'bg-teal-100 text-teal-700',
  },
  slate: {
    iconBg: 'bg-slate-100 text-slate-600',
    btn: 'bg-slate-700 hover:bg-slate-800 shadow-slate-700/20 text-white',
    badge: 'bg-slate-200 text-slate-700',
  },
  rose: {
    iconBg: 'bg-rose-50 text-rose-600',
    btn: 'bg-rose-600 hover:bg-rose-700 shadow-rose-600/20 text-white',
    badge: 'bg-rose-100 text-rose-700',
  },
  violet: {
    iconBg: 'bg-violet-50 text-violet-600',
    btn: 'bg-violet-600 hover:bg-violet-700 shadow-violet-600/20 text-white',
    badge: 'bg-violet-100 text-violet-700',
  },
  sky: {
    iconBg: 'bg-sky-50 text-sky-600',
    btn: 'bg-sky-600 hover:bg-sky-700 shadow-sky-600/20 text-white',
    badge: 'bg-sky-100 text-sky-700',
  },
};

function ProductionHubCard({
  title,
  titleEn,
  desc,
  icon,
  theme,
  href,
  buttonLabel,
  links,
}: CardProps) {
  const c = THEME[theme];
  const actions =
    links && links.length > 0
      ? links
      : [{ href, label: buttonLabel, primary: true }];

  return (
    <div className="bg-white rounded-[1.5rem] p-4 shadow-[0_8px_30px_rgb(0,0,0,0.03)] border border-slate-200/80 transition-all duration-300 hover:shadow-[0_16px_36px_rgb(0,0,0,0.07)] flex flex-col h-full min-h-[260px]">
      <div className="flex items-start gap-2.5 mb-3">
        <div
          className={`w-10 h-10 shrink-0 rounded-2xl flex items-center justify-center text-xl shadow-sm ${c.iconBg}`}
        >
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-medium text-slate-900 tracking-tight leading-tight">
            {title}
          </h2>
          <span
            className={`inline-block mt-1 px-2 py-0.5 rounded text-[9px] font-medium tracking-widest uppercase leading-none ${c.badge}`}
          >
            {titleEn}
          </span>
        </div>
      </div>

      <div className="h-[2.75rem] mb-3">
        <p className="text-[12px] text-slate-500 font-medium leading-[1.375rem] line-clamp-2">
          {desc}
        </p>
      </div>

      <div className="mt-auto pt-3 border-t border-slate-100 flex flex-col gap-2">
        {actions.map((action) => {
          const isPrimary = action.primary !== false || actions.length === 1;
          return (
            <Link
              key={action.href}
              href={action.href}
              className={`w-full flex items-center justify-center gap-1.5 py-2 rounded-xl font-medium text-[12px] shadow-sm tracking-wide transition-all active:scale-[0.98] ${
                isPrimary
                  ? c.btn
                  : 'text-slate-200 bg-slate-800 hover:bg-slate-900 border border-slate-700/60'
              }`}
            >
              {action.label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

/** Access 전용 — 상단 우측, 카드 2칸 너비의 얇은 가로 뱃지 */
function ProductionAdminCard({ href }: { href: string }) {
  return (
    <div className="rounded-[1.25rem] px-4 py-3 bg-gradient-to-r from-slate-900 via-indigo-950 to-indigo-900 shadow-[0_12px_36px_rgb(15,23,42,0.22)] border border-indigo-800/50 flex items-center gap-3">
      <div className="w-9 h-9 shrink-0 rounded-xl flex items-center justify-center text-lg shadow-sm bg-white/10 text-white">
        🛠️
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="text-[14px] font-medium text-white tracking-tight leading-tight truncate">
          [경영기획센터]
        </h2>
        <span className="inline-block mt-1 px-2 py-0.5 rounded text-[9px] font-medium tracking-widest uppercase leading-none bg-indigo-400/20 text-indigo-100">
          Master Admin
        </span>
      </div>
      <Link
        href={href}
        className="shrink-0 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl font-medium text-[12px] shadow-sm tracking-wide transition-all active:scale-[0.98] bg-white text-slate-900 hover:bg-indigo-50 whitespace-nowrap"
      >
        명세대조 보드 →
      </Link>
    </div>
  );
}
