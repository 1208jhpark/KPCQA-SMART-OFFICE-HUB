/** /admin/settings 알람 메일 자동발송 선택 목록. 실제 발송은 이후 연결. */

export type AlarmMailAudience = 'admin' | 'user';

export type AlarmMailKind = {
  id: string;
  label: string;
  audience: AlarmMailAudience;
  /** 홈 알람 클릭과 같은 이동 경로 */
  path: string;
};

export type AlarmMailTemplate = {
  subject: string;
  body: string;
};

export const ALARM_MAIL_PLACEHOLDERS = {
  ALARM: '{{ALARM}}',
  NAME: '{{NAME}}',
  DEPT: '{{DEPT}}',
  LINK: '{{LINK}}',
} as const;

const DEFAULT_ALARM_MAIL_BASE_URL = 'https://qa.kpcqa.or.kr:3000';

export function alarmMailBaseUrl() {
  return String(process.env.NEXT_PUBLIC_BASE_URL || DEFAULT_ALARM_MAIL_BASE_URL)
    .trim()
    .replace(/\/$/, '');
}

export function alarmMailPageUrl(kind: Pick<AlarmMailKind, 'path'>) {
  const path = String(kind.path || '/home').startsWith('/')
    ? String(kind.path || '/home')
    : `/${kind.path}`;
  return `${alarmMailBaseUrl()}${path}`;
}

export function defaultAlarmMailTemplate(kind: AlarmMailKind): AlarmMailTemplate {
  return {
    subject: `[WISE 알림] ${kind.label}`,
    body: `${kind.label} 알람이 발생했습니다.
시스템에서 확인해 주세요.

▶ 시스템 바로가기: ${alarmMailPageUrl(kind)}`,
  };
}

function resolveAlarmMailBody(kind: AlarmMailKind, body: string) {
  return body.replaceAll(ALARM_MAIL_PLACEHOLDERS.LINK, alarmMailPageUrl(kind));
}

export function normalizeAlarmMailTemplates(
  raw: unknown
): Record<string, AlarmMailTemplate> {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out: Record<string, AlarmMailTemplate> = {};
  for (const kind of ALARM_MAIL_KINDS) {
    const fallback = defaultAlarmMailTemplate(kind);
    const row = src[kind.id];
    const obj =
      row && typeof row === 'object' && !Array.isArray(row)
        ? (row as Record<string, unknown>)
        : {};
    const rawSubject = String(obj.subject ?? '').trim();
    const subject =
      !rawSubject || rawSubject === `[알림] ${kind.label}`
        ? fallback.subject
        : rawSubject;
    const body = resolveAlarmMailBody(kind, String(obj.body ?? '').trim());
    out[kind.id] = {
      subject,
      body: body || fallback.body,
    };
  }
  return out;
}

export const ALARM_MAIL_KINDS: AlarmMailKind[] = [
  { id: 'supply-low', label: '[소모품] 재고 부족', audience: 'admin', path: '/asset/supplies/master/dashboard' },
  { id: 'supply-out', label: '[소모품] 재고 품절', audience: 'admin', path: '/asset/supplies/master/dashboard' },
  { id: 'supply-new', label: '[소모품] 신규 신청 대기', audience: 'admin', path: '/asset/supplies/master/requests' },
  { id: 'it-inbox', label: '[IT자산] 사용자 의견 도착', audience: 'admin', path: '/equipment/it/master/dashboard' },
  { id: 'it-replace-d30', label: '[IT자산] 교체 예정 장비 (D-30)', audience: 'admin', path: '/equipment/it/master/dashboard' },
  { id: 'it-replace-overdue', label: '[IT자산] 교체 기한 초과 (D+)', audience: 'admin', path: '/equipment/it/master/dashboard' },
  { id: 'bc-pending', label: '[명함] 신규 접수 대기', audience: 'admin', path: '/asset/businesscard/master/requests' },
  { id: 'bc-proof-done', label: '[명함] 시안검수 완료', audience: 'admin', path: '/asset/businesscard/master/order' },
  { id: 'corp-card-checkout-pending', label: '[법인카드] 반출 신청', audience: 'admin', path: '/asset/corp-card/master/monitoring' },
  { id: 'corp-card-returning', label: '[법인카드] 반납 신청', audience: 'admin', path: '/asset/corp-card/master/monitoring' },
  { id: 'parking-checkout-pending', label: '[주차권] 반출 신청', audience: 'admin', path: '/asset/parking/master/monitoring' },
  { id: 'prod-statement-OFFICE_SUPPLIES', label: '[제작물] 명세서 대조 요청 (사무용품)', audience: 'admin', path: '/production/custom/dept-master/settlement' },
  { id: 'prod-statement-SIGN', label: '[제작물] 명세서 대조 요청 (현판/명판/상패)', audience: 'admin', path: '/production/custom/sign/settlement' },
  { id: 'prod-statement-JEBON', label: '[제작물] 명세서 대조 요청 (제본)', audience: 'admin', path: '/production/custom/bind/settlement' },
  { id: 'prod-statement-PRINT', label: '[제작물] 명세서 대조 요청 (기타 제작물)', audience: 'admin', path: '/production/custom/print/settlement' },
  { id: 'prod-statement-memo-OFFICE_SUPPLIES', label: '[제작물] 관리자 메모 확인 요청 (사무용품)', audience: 'admin', path: '/production/custom/dept-master/settlement' },
  { id: 'prod-statement-memo-SIGN', label: '[제작물] 관리자 메모 확인 요청 (현판/명판/상패)', audience: 'admin', path: '/production/custom/sign/settlement' },
  { id: 'prod-statement-memo-JEBON', label: '[제작물] 관리자 메모 확인 요청 (제본)', audience: 'admin', path: '/production/custom/bind/settlement' },
  { id: 'prod-statement-memo-PRINT', label: '[제작물] 관리자 메모 확인 요청 (기타 제작물)', audience: 'admin', path: '/production/custom/print/settlement' },
  { id: 'equip-calib', label: '[현장장비] 검교정 일정 확인', audience: 'admin', path: '/equipment/main' },
  { id: 'mkt-pending', label: '[마케팅] 물품 지급 대기', audience: 'admin', path: '/marketing/distribution/dept' },
  { id: 'sv-del-pending-always', label: '[설문/배송] 상시신청 신규 접수', audience: 'admin', path: '/survey/delivery/admin/active-surveys' },
  { id: 'sv-del-pending-period', label: '[설문/배송] 기간신청 신규 접수', audience: 'admin', path: '/survey/delivery/admin/active-surveys' },
  { id: 'refreshment-cart-done', label: '[다과] 결재 상신 완료', audience: 'admin', path: '/production/refreshments/status' },

  { id: 'supply-approved', label: '[소모품] 지급승인 완료', audience: 'user', path: '/asset/supplies/dept' },
  { id: 'it-opinion', label: '[IT자산] 관리자 의견 도착', audience: 'user', path: '/equipment/it/personal' },
  { id: 'it-nudge', label: '[IT자산] 실사 참여 요청', audience: 'user', path: '/equipment/it/personal' },
  { id: 'it-audit-d3', label: '[IT자산] 실사 마감 임박 (D-3)', audience: 'user', path: '/equipment/it/personal' },
  { id: 'it-audit-new', label: '[IT자산] 신규 실사 안내', audience: 'user', path: '/equipment/it/personal' },
  { id: 'bc-receive', label: '[명함] 명함 수령 대기', audience: 'user', path: '/asset/businesscard/my-page' },
  { id: 'bc-proof-review', label: '[명함] 시안 검수 요청', audience: 'user', path: '/asset/businesscard/my-page' },
  { id: 'mkt-approved', label: '[마케팅] 신청 승인 완료', audience: 'user', path: '/marketing/distribution/register' },
  { id: 'sv-del-nudge', label: '[설문/배송] 설문 참여 요청', audience: 'user', path: '/survey/delivery/dashboard' },
  { id: 'sv-del-d3', label: '[설문/배송] 설문 마감 임박 (D-3)', audience: 'user', path: '/survey/delivery/dashboard' },
  { id: 'sv-del-open', label: '[설문/배송] 신규 설문 게시', audience: 'user', path: '/survey/delivery/dashboard' },
  { id: 'sv-del-feedback', label: '[설문/배송] 관리자 보완 요청', audience: 'user', path: '/survey/delivery/my-submissions' },
  { id: 'sv-gen-nudge', label: '[설문/일반] 설문 참여 요청', audience: 'user', path: '/survey/general/dashboard' },
  { id: 'sv-gen-d3', label: '[설문/일반] 설문 마감 임박 (D-3)', audience: 'user', path: '/survey/general/dashboard' },
  { id: 'sv-gen-open', label: '[설문/일반] 신규 설문 게시', audience: 'user', path: '/survey/general/dashboard' },
  { id: 'refreshment-ready', label: '[다과] 다과신청 차례', audience: 'user', path: '/production/refreshments/status' },
];

const KIND_IDS = new Set(ALARM_MAIL_KINDS.map((k) => k.id));

export function normalizeAlarmMailEnabled(raw: unknown): Record<string, boolean> {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out: Record<string, boolean> = {};
  for (const kind of ALARM_MAIL_KINDS) {
    out[kind.id] = src[kind.id] === true;
  }
  return out;
}

export function isAlarmMailKindId(id: string): boolean {
  return KIND_IDS.has(id);
}
