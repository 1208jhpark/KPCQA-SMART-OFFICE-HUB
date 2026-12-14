'use client';

import ProductionDeptShell from '@/components/production/ProductionDeptShell';

/** 탭 이동 시 배너·유저 state 유지 — sign 라인 셸 */
export default function ProductionSignLayout({ children }: { children: React.ReactNode }) {
  return <ProductionDeptShell line="sign">{children}</ProductionDeptShell>;
}
