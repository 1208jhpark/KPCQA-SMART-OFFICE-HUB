/**
 * 기타제작(인쇄물) — 그룹웨어 결재 바로가기
 *
 * 원본 예:
 *   https://gw.kpcqa.or.kr/#/popup?MicroModuleCode=ea&tiKeyCode=mg_101&callComp=UCAP001&popupUUID=…
 *   - popupUUID 등 일회성 값은 제외 (로그인 사용자별 튕김 방지)
 */

/** 인쇄물 제작 신청서 결재양식 — 세션 UUID 제외한 고정 경로 */
export const DEFAULT_PROD_PRINT_GROUPWARE_URL =
  'https://gw.kpcqa.or.kr/#/popup?MicroModuleCode=ea&tiKeyCode=mg_101&callComp=UCAP001';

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

function sanitizeGwPrintPopupUrl(u: URL): string {
  const { path, params } = parseHashRoute(u.hash);
  for (const key of EPHEMERAL_HASH_KEYS) params.delete(key);

  if (!params.get('MicroModuleCode')) params.set('MicroModuleCode', 'ea');
  if (!params.get('tiKeyCode')) params.set('tiKeyCode', 'mg_101');
  if (!params.get('callComp')) params.set('callComp', 'UCAP001');

  const next = new URL(u.origin);
  const routePath = path.includes('popup') ? path : '/popup';
  next.hash = buildHashRoute(routePath, params);
  return next.toString();
}

export function resolveProductionPrintGroupwareUrl(raw?: string | null): string {
  const t = String(raw || '').trim();
  if (!t) return DEFAULT_PROD_PRINT_GROUPWARE_URL;
  try {
    const u = new URL(t);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return DEFAULT_PROD_PRINT_GROUPWARE_URL;
    }
    if (u.hash && u.hash.includes('popup')) {
      return sanitizeGwPrintPopupUrl(u);
    }
    return u.toString();
  } catch {
    return DEFAULT_PROD_PRINT_GROUPWARE_URL;
  }
}
