/**
 * /asset/businesscard/dept 명함 시안(디자인) 선택
 * - thumbSrc: 목록용 앞면만
 * - previewSrc: 클릭 시 앞·뒤(국/영) 전체
 */
export type BusinessCardDeptDesign = {
  id: string;
  label: string;
  description: string;
  /** 목록 썸네일(앞면) */
  thumbSrc: string;
  /** 확대 미리보기(앞·뒤) */
  previewSrc: string;
};

export const BUSINESS_CARD_DEPT_DESIGNS: BusinessCardDeptDesign[] = [
  {
    id: 'basic',
    label: '1. 기본형(인증원 내부)',
    description: '기본형 · 앞면 표시 · 클릭 시 앞·뒤',
    thumbSrc: '/businesscard/designs/01-basic-front.png',
    previewSrc: '/businesscard/designs/01-basic-full.png',
  },
  {
    id: 'standard-cert',
    label: '2. 표준인증본부(별도제작시안)',
    description: '표준인증본부(별도제작시안) · 앞면 표시 · 클릭 시 앞·뒤',
    thumbSrc: '/businesscard/designs/02-isms-front.png',
    previewSrc: '/businesscard/designs/02-isms-full.png',
  },
];

export const BUSINESS_CARD_DEPT_DESIGN_DEFAULT = BUSINESS_CARD_DEPT_DESIGNS[0].id;

export function resolveBusinessCardDeptDesign(id: string | null | undefined) {
  const key = String(id || '').trim();
  return (
    BUSINESS_CARD_DEPT_DESIGNS.find((d) => d.id === key) ||
    BUSINESS_CARD_DEPT_DESIGNS[0]
  );
}
