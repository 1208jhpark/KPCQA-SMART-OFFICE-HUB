export const PARKING_CATEGORY_OPTIONS = [
  '1시간',
  '2시간',
  '4시간',
  '종일',
] as const;

export type ParkingCategory = (typeof PARKING_CATEGORY_OPTIONS)[number];

/** UI 표기 `종일(사전결제필요)` 등 → 저장값 `종일` */
export function normalizeParkingCategory(raw: unknown): string {
  const value = String(raw || '').trim();
  if (
    value === '종일(결재필요)' ||
    value === '종일(사전결제필요)' ||
    value.startsWith('종일(')
  ) {
    return '종일';
  }
  return value;
}

export function isParkingAllDayCategory(raw: unknown): boolean {
  return normalizeParkingCategory(raw) === '종일';
}

/** 용도 자주 쓰는 항목 — 맨 아래 기타(직접 입력) */
export const PARKING_PURPOSE_CUSTOM = '기타(직접 입력)' as const;

export const PARKING_PURPOSE_PRESETS = [
  '업무 미팅·회의',
  '심의·심사·평가·자문 위원 방문',
  '교육·행사',
] as const;

/** 예전에 저장된 용도 문구 → 현재 프리셋 (수정 팝업에서 '기타'로 튀지 않도록) */
const PARKING_PURPOSE_LEGACY_ALIASES: Record<string, string> = {
  '심사·교육·행사': '교육·행사',
  '심의·평가·자문 위원 방문': '심의·심사·평가·자문 위원 방문',
};

export const PARKING_PURPOSE_OPTIONS = [
  ...PARKING_PURPOSE_PRESETS,
  PARKING_PURPOSE_CUSTOM,
] as const;

export type ParkingPurposeOption = (typeof PARKING_PURPOSE_OPTIONS)[number];

/** 용도 드롭다운: '기타(직접 입력)'만 파란색 — Tailwind 색 클래스 충돌을 피하려 인라인 색 사용 */
const PARKING_PURPOSE_CUSTOM_COLOR = '#2563eb';
const PARKING_PURPOSE_DEFAULT_COLOR = '#0f172a';

export function parkingPurposeOptionStyle(option: string): { color: string } {
  return {
    color: option === PARKING_PURPOSE_CUSTOM ? PARKING_PURPOSE_CUSTOM_COLOR : PARKING_PURPOSE_DEFAULT_COLOR,
  };
}

export function parkingPurposeSelectStyle(selected: string): { color: string } | undefined {
  return selected === PARKING_PURPOSE_CUSTOM ? { color: PARKING_PURPOSE_CUSTOM_COLOR } : undefined;
}

export function resolveParkingPurposeSelect(purpose: string): {
  select: string;
  custom: string;
} {
  const raw = String(purpose || '').trim();
  const value = PARKING_PURPOSE_LEGACY_ALIASES[raw] ?? raw;
  if (
    (PARKING_PURPOSE_PRESETS as readonly string[]).includes(value)
  ) {
    return { select: value, custom: '' };
  }
  if (!value) return { select: '', custom: '' };
  return { select: PARKING_PURPOSE_CUSTOM, custom: value };
}

/** 반출자가 신청자와 다르면 `대리수령` */
export function parkingProxyReceiveLabel(
  checkoutByName?: string | null,
  applicantName?: string | null
): string | null {
  const by = String(checkoutByName || '').trim();
  const applicant = String(applicantName || '').trim();
  if (!by || !applicant || by === applicant) return null;
  return '대리수령';
}

export const PARKING_PERMIT_STATUSES = [
  'PENDING',
  'ISSUED',
  'REJECTED',
  'CANCELLED',
] as const;

export type ParkingPermitStatus = (typeof PARKING_PERMIT_STATUSES)[number];

export const PARKING_STATUS_LABEL: Record<ParkingPermitStatus, string> = {
  PENDING: '발급 대기',
  ISSUED: '발급 완료',
  REJECTED: '반려',
  CANCELLED: '신청 취소',
};

export const PARKING_STATUS_CLASS: Record<ParkingPermitStatus, string> = {
  PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
  ISSUED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  REJECTED: 'bg-rose-100 text-rose-800 border-rose-200',
  CANCELLED: 'bg-slate-100 text-slate-600 border-slate-200',
};

export const PARKING_DEPT_PATH = '/asset/parking/dept';
export const PARKING_MONITORING_PATH = '/asset/parking/master/monitoring';
export const PARKING_HISTORY_PATH = '/asset/parking/master/history';

export const PARKING_DEPT_TABS = [
  {
    id: 'dept',
    path: PARKING_DEPT_PATH,
    fallbackName: '부서 주차권 신청',
    fallbackIcon: '🅿️',
    activeColor: 'text-sky-600',
  },
] as const;

export const PARKING_MASTER_TABS = [
  {
    id: 'monitoring',
    path: PARKING_MONITORING_PATH,
    fallbackName: '발급 모니터링',
    fallbackIcon: '📡',
    activeColor: 'text-sky-600',
  },
  {
    id: 'history',
    path: PARKING_HISTORY_PATH,
    fallbackName: '발급 이력',
    fallbackIcon: '📜',
    activeColor: 'text-sky-600',
  },
] as const;

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeParkingStatus(raw: unknown): ParkingPermitStatus | null {
  const s = String(raw || '')
    .trim()
    .toUpperCase();
  return (PARKING_PERMIT_STATUSES as readonly string[]).includes(s)
    ? (s as ParkingPermitStatus)
    : null;
}

export function normalizeYmd(raw: unknown): string | null {
  const s = String(raw || '').trim();
  return YMD_RE.test(s) ? s : null;
}

export function normalizeVehicleNumber(raw: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, '')
    .slice(0, 20);
}

/** PK-YYMMDD-NNN — 날짜는 Asia/Seoul(KST) 기준 */
export function buildParkingPostNumber(
  seq: number,
  d: Date | string | number = Date.now()
): string {
  // 순환 import 방지: dateUtils와 동일한 KST en-CA 포맷
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(d));
  const [year, month, day] = ymd.split('-');
  const n = String(Math.max(1, Math.floor(seq))).padStart(3, '0');
  return `PK-${String(year).slice(2)}${month}${day}-${n}`;
}
