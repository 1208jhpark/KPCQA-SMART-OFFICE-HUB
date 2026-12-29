'use client';

import React, { useEffect, useState } from 'react';

/** 제작물 공통 배너 규격 */
export default function RefreshmentBanner({
  menuPath,
  label,
  fallbackTitle,
  description,
  showDept = false,
}: {
  menuPath: string;
  label: string;
  fallbackTitle: string;
  description: string;
  showDept?: boolean;
}) {
  const [user, setUser] = useState<any>(null);
  const [title, setTitle] = useState(fallbackTitle);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const ts = Date.now();
    const get = (url: string) =>
      fetch(url, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);
    Promise.all([
      get(`/api/auth/me?t=${ts}`),
      get(`/api/admin/interface?t=${ts}`),
    ]).then(([me, menus]) => {
      setUser(me);
      const menu = Array.isArray(menus) ? menus.find((m: any) => m.path === menuPath) : null;
      if (menu?.name) setTitle(String(menu.name).replace(/\s+/g, ' ').trim());
      setReady(true);
    });
  }, [menuPath]);

  return (
    <div className="w-full bg-gradient-to-r from-slate-950 via-slate-900 to-slate-800 rounded-3xl text-white shadow-lg relative overflow-hidden px-6 md:px-8 py-6">
      <div className="absolute right-0 top-0 w-64 h-64 bg-indigo-500/12 rounded-full blur-3xl -translate-y-1/3 translate-x-1/4 pointer-events-none" />
      <div className="absolute left-1/4 bottom-0 w-48 h-48 bg-slate-500/10 rounded-full blur-3xl translate-y-1/2 pointer-events-none" />
      <div className="relative z-10">
        <h3 className="text-[10px] font-medium uppercase tracking-widest text-indigo-400 mb-2.5">
          {label}
        </h3>
        <h1 className="text-2xl tracking-tight leading-none">
          {showDept ? (
            <>
              <span className="text-indigo-400 font-normal inline-block min-w-[4.5rem]">
                {!ready ? (
                  <span className="inline-block h-6 w-28 rounded bg-white/15 animate-pulse align-middle" />
                ) : (
                  user?.unit?.unit_name || '소속 부서'
                )}
              </span>
              <span className="text-white/30 font-normal mx-2.5">|</span>
            </>
          ) : null}
          <span className="text-white font-medium">{title}</span>
        </h1>
        <p className="text-slate-400 text-xs mt-3 leading-relaxed">{description}</p>
      </div>
    </div>
  );
}
