/**
 * 주차권 — 그룹웨어 종일권 지급 신청서 바로가기
 *
 * 신형(gw SPA popup):
 *   https://gw.kpcqa.or.kr/#/popup?MicroModuleCode=ea&tiKeyCode=mg_10&callComp=UCAP001
 *   - popupUUID 등 일회성 값은 저장·기본값에서 제외 (튕김 방지)
 */

/** 주차권(종일권) 지급 신청서(template mg_10) — 세션 UUID 제외한 고정 경로 */
export const DEFAULT_PARKING_GROUPWARE_URL =
  'https://gw.kpcqa.or.kr/#/popup?MicroModuleCode=ea&tiKeyCode=mg_10&callComp=UCAP001';

const EPHEMERAL_HASH_KEYS = [
  'popupUUID',
  'popupUuid',
  'uuid',
  'token',
  'access_token',
  'jsessionid',
] as const;

function parseHashRoute(hash: string): { path: string; params: URLSearchParams } {
  const raw = String(hash || '').replace(/^#/, '');
  const q = raw.indexOf('?');
  if (q < 0) return { path: raw || '/popup', params: new URLSearchParams() };
  return {
    path: raw.slice(0, q) || '/popup',
    params: new URLSearchParams(raw.slice(q + 1)),
  };
}

function buildHashRoute(path: string, params: URLSearchParams): string {
  const qs = params.toString();
  const p = path.startsWith('/') ? path : `/${path}`;
  return qs ? `#${p}?${qs}` : `#${p}`;
}

function isGwParkingPopup(u: URL): boolean {
  const host = u.hostname.toLowerCase();
  const hash = u.hash || '';
  return (
    host.includes('gw.kpcqa') ||
    hash.includes('tiKeyCode=mg_10') ||
    (hash.includes('#/popup') && hash.includes('MicroModuleCode=ea'))
  );
}

function sanitizeGwParkingUrl(u: URL): string {
  const { path, params } = parseHashRoute(u.hash);
  for (const key of EPHEMERAL_HASH_KEYS) params.delete(key);

  if (!params.get('MicroModuleCode')) params.set('MicroModuleCode', 'ea');
  if (!params.get('tiKeyCode')) params.set('tiKeyCode', 'mg_10');
  if (!params.get('callComp')) params.set('callComp', 'UCAP001');

  const next = new URL(u.origin);
  const routePath = path.includes('popup') ? path : '/popup';
  next.hash = buildHashRoute(routePath, params);
  return next.toString();
}

export function resolveParkingGroupwareUrl(raw?: string | null): string {
  const t = String(raw || '').trim();
  if (!t) return DEFAULT_PARKING_GROUPWARE_URL;
  try {
    const u = new URL(t);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return DEFAULT_PARKING_GROUPWARE_URL;
    }
    if (isGwParkingPopup(u) || (u.hash && u.hash.includes('popup'))) {
      return sanitizeGwParkingUrl(u);
    }
    return u.toString();
  } catch {
    return DEFAULT_PARKING_GROUPWARE_URL;
  }
}
