/**
 * /asset/businesscard/dept 전용 직함 표기 (한글 / 영문)
 * — /admin/users 직책·직급과 분리
 */
export type BusinessCardDeptTitleOption = {
  label: string;
  value: string;
};

export const BUSINESS_CARD_DEPT_TITLE_OPTIONS: BusinessCardDeptTitleOption[] = [
  { label: '인증심사원', value: 'Auditor' },
  { label: '심사원', value: 'Auditor' },
];

/** 드롭다운 직접입력 옵션 value */
export const BUSINESS_CARD_DEPT_TITLE_MANUAL = '__MANUAL__';
