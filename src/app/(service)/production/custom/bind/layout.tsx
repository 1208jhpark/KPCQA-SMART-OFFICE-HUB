'use client';

import ProductionDeptShell from '@/components/production/ProductionDeptShell';

/** 탭 이동 시 배너·유저 state 유지 — bind(제본) 라인 셸 */
export default function ProductionBindLayout({ children }: { children: React.ReactNode }) {
  return <ProductionDeptShell line="bind">{children}</ProductionDeptShell>;
}
