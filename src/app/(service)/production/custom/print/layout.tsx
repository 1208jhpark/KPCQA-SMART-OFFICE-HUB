'use client';

import ProductionDeptShell from '@/components/production/ProductionDeptShell';

/** 탭 이동 시 배너·유저 state 유지 — print(기타 제작물) 라인 셸 */
export default function ProductionPrintLayout({ children }: { children: React.ReactNode }) {
  return <ProductionDeptShell line="print">{children}</ProductionDeptShell>;
}
