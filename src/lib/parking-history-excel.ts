import { writeGroupedOrderExcelBuffer, type OrderExcelGroup } from '@/lib/production-sign-excel';
import { parkingProxyReceiveLabel } from '@/lib/parking-permit';
import { getKSTDateString } from '@/utils/dateUtils';

/** 명함발주와 동일 톤의 그룹 헤더 */
const CONTENT_COLORS = {
  groupFill: 'FF546E7A',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;
const PAYEE_COLORS = {
  groupFill: 'FF3949AB',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;
const CONFIRM_COLORS = {
  groupFill: 'FF673AB7',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;

export const PARKING_HISTORY_HEADERS = [
  'NO',
  '반출일자',
  '구분',
  '반출부서',
  '반출자',
  '수량',
  '지급처',
  '용도',
  '관리담당자 확인',
] as const;

export type ParkingHistoryHeader = (typeof PARKING_HISTORY_HEADERS)[number];

const PARKING_HISTORY_GROUPS: OrderExcelGroup<ParkingHistoryHeader>[] = [
  {
    label: '반출정보',
    keys: ['반출일자', '구분', '반출부서', '반출자', '수량'],
    ...CONTENT_COLORS,
  },
  {
    label: '지급정보',
    keys: ['지급처', '용도'],
    ...PAYEE_COLORS,
  },
  {
    label: '확인',
    keys: ['관리담당자 확인'],
    ...CONFIRM_COLORS,
  },
];

const PARKING_HISTORY_CENTER_KEYS = new Set<ParkingHistoryHeader>([
  'NO',
  '반출일자',
  '구분',
  '반출부서',
  '반출자',
  '수량',
  '관리담당자 확인',
]);

export type ParkingHistoryExcelSource = {
  checkoutDate?: string | null;
  useDate?: string | null;
  category?: string | null;
  unitName?: string | null;
  checkoutByName?: string | null;
  applicantName?: string | null;
  quantity?: number | null;
  payee?: string | null;
  purpose?: string | null;
  managerConfirmedBy?: string | null;
};

function dash(v: unknown) {
  const s = String(v ?? '').trim();
  return s || '-';
}

function formatYmd(raw?: string | Date | null) {
  if (!raw) return '-';
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return getKSTDateString(raw) || '-';
}

export function buildParkingHistoryExcelRows(
  items: ParkingHistoryExcelSource[]
): Array<Record<ParkingHistoryHeader, string | number>> {
  return items.map((r, idx) => {
    const checkoutBy = String(r.checkoutByName || r.applicantName || '').trim();
    const proxy = parkingProxyReceiveLabel(checkoutBy, r.applicantName);
    return {
      NO: idx + 1,
      반출일자: formatYmd(r.checkoutDate || r.useDate),
      구분: dash(r.category),
      반출부서: dash(r.unitName),
      반출자: proxy ? `${dash(checkoutBy)}\n(${proxy})` : dash(checkoutBy),
      수량: Number(r.quantity) > 0 ? Number(r.quantity) : 1,
      지급처: dash(r.payee),
      용도: dash(r.purpose),
      '관리담당자 확인': dash(r.managerConfirmedBy),
    };
  });
}

/** 주차권 발급 이력 — 명함발주서와 같은 그룹행·3톤 스타일 */
export async function writeParkingHistoryExcelBuffer(
  items: ParkingHistoryExcelSource[],
  opts?: { sheetName?: string }
): Promise<ArrayBuffer> {
  const rows = buildParkingHistoryExcelRows(items);
  return writeGroupedOrderExcelBuffer({
    sheetName: opts?.sheetName || '주차권발급이력',
    headers: PARKING_HISTORY_HEADERS,
    groups: PARKING_HISTORY_GROUPS,
    rows,
    centerKeys: PARKING_HISTORY_CENTER_KEYS,
  });
}
