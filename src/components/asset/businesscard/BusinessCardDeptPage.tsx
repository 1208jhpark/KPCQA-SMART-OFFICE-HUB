'use client';

import BusinessCardMyPage from '@/components/asset/businesscard/BusinessCardMyPage';

/** 부서용(외부 심사원) 명함 — my-page와 동일 틀, 계정정보 연동 없음 */
export default function BusinessCardDeptPage() {
  return <BusinessCardMyPage variant="dept" />;
}
