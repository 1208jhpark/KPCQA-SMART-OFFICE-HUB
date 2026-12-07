'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** 구 경로 호환 — 모바일 전용 /m/corp-card 로 이동 */
export default function CorpCardOnsiteRedirectPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/m/corp-card');
  }, [router]);
  return (
    <div className="min-h-[100dvh] bg-slate-100 flex items-center justify-center text-xs text-slate-400">
      현장수령 화면으로 이동 중…
    </div>
  );
}
