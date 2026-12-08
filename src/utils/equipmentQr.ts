import QRCode from 'qrcode';

function appOrigin(): string {
  const raw =
    (typeof process !== 'undefined' &&
      (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_SITE_URL)) ||
    (typeof window !== 'undefined' ? window.location.origin : '');
  let base = String(raw || '').trim().replace(/\/$/, '');
  if (!base) return '';
  // 폰 카메라가 URL로 인식하려면 http(s):// 필수 (없으면 메모장/텍스트로만 열림)
  if (!/^https?:\/\//i.test(base)) {
    base = `http://${base}`;
  }
  return base;
}

/** 임의 문자열로 QR PNG data URL 생성 (외부 API 미사용) */
export async function generateQrDataUrl(payload: string, size = 250): Promise<string> {
  return QRCode.toDataURL(payload, {
    width: size,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#ffffff' },
  });
}

export async function generateQrDataUrlMap(
  items: { key: string; payload: string }[],
  size = 150
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    items.map(async ({ key, payload }) => [key, await generateQrDataUrl(payload, size)] as const)
  );
  return Object.fromEntries(entries);
}

/** 장비 공개 검증 URL */
export function getEquipmentVerifyUrl(equipmentId: string): string {
  return `${appOrigin()}/equipment/verify?id=${encodeURIComponent(equipmentId)}`;
}

export async function generateEquipmentQrDataUrl(equipmentId: string, size = 250): Promise<string> {
  return generateQrDataUrl(getEquipmentVerifyUrl(equipmentId), size);
}

export async function generateEquipmentQrDataUrls(
  equipmentIds: string[],
  size = 150
): Promise<Record<string, string>> {
  return generateQrDataUrlMap(
    equipmentIds.map((id) => ({ key: id, payload: getEquipmentVerifyUrl(id) })),
    size
  );
}

/** 법인카드 현장수령(QR) URL — /m/verify 와 같은 로그인·허브 없는 모바일 전용 */
export function getCorpCardOnsiteUrl(): string {
  return `${appOrigin()}/m/corp-card`;
}

/** 주차권 현장신청(QR) URL — 로그인·허브 없는 모바일 전용 */
export function getParkingOnsiteUrl(): string {
  return `${appOrigin()}/m/parking`;
}

/** 소모품 현장 지급요청(QR) URL — 로그인·허브 없는 모바일 전용 (/m/parking 과 동일 패턴) */
export function getSuppliesOnsiteUrl(): string {
  return `${appOrigin()}/m/supplies`;
}

/** @deprecated use getSuppliesOnsiteUrl */
export function getSuppliesInventoryUrl(): string {
  return getSuppliesOnsiteUrl();
}

/** IT 자산 모바일 검증 URL */
export function getItAssetVerifyUrl(assetCode: string): string {
  return `${appOrigin()}/m/verify?id=${encodeURIComponent(assetCode)}`;
}

export async function generateItAssetQrDataUrl(assetCode: string, size = 250): Promise<string> {
  return generateQrDataUrl(getItAssetVerifyUrl(assetCode), size);
}

/** 일괄 라벨 인쇄용 — key = 자산번호(code) */
export async function generateItAssetQrDataUrls(
  assetCodes: string[],
  size = 150
): Promise<Record<string, string>> {
  return generateQrDataUrlMap(
    assetCodes.map((code) => ({ key: code, payload: getItAssetVerifyUrl(code) })),
    size
  );
}
