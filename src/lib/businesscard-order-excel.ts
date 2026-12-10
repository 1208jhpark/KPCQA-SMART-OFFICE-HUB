import { createGroupedOrderWorkbook } from '@/lib/production-sign-excel';
import { stripBusinessCardEnPlus } from '@/lib/businesscard-phone';
import {
  BUSINESS_CARD_DEPT_DESIGNS,
  resolveBusinessCardDeptDesign,
} from '@/lib/businesscard-dept-designs';

/** 제작물 dept-master/inspection 발주서와 동일한 3톤 그룹 헤더 */
const CONTENT_COLORS = {
  groupFill: 'FF546E7A',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;
const CONTACT_COLORS = {
  groupFill: 'FF3949AB',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;
const EN_COLORS = {
  groupFill: 'FF673AB7',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;
const SHIP_COLORS = {
  groupFill: 'FF00897B',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;

const BASE_HEADERS = [
  'NO',
  '관리번호',
  '수량(통)',
  '성명',
  '신청일자',
  '본부',
  '소속',
  '직책/직급',
  '추가사항',
  '우편번호',
  '주소',
  '휴대전화',
  '전화번호',
  '팩스',
  '이메일',
  '추가이메일',
  '영문이름',
  '영문본부',
  '영문소속',
  '영문직책',
  '영문추가',
  '영문주소',
  '영문 휴대전화',
  '영문전화',
  '영문팩스',
  '이메일(영문)',
  '추가이메일(영문)',
] as const;

const SHIP_HEADERS = [
  '수령인',
  '배송연락처',
  '배송우편번호',
  '배송도로명',
  '배송상세',
] as const;

export const BUSINESS_CARD_ORDER_HEADERS = [...BASE_HEADERS, ...SHIP_HEADERS] as const;

export type BusinessCardOrderHeader = (typeof BUSINESS_CARD_ORDER_HEADERS)[number];

const BASE_GROUPS = [
  {
    label: '발주내용',
    keys: [
      '관리번호',
      '수량(통)',
      '성명',
      '신청일자',
      '본부',
      '소속',
      '직책/직급',
      '추가사항',
    ] as BusinessCardOrderHeader[],
    ...CONTENT_COLORS,
  },
  {
    label: '연락처·주소',
    keys: [
      '우편번호',
      '주소',
      '휴대전화',
      '전화번호',
      '팩스',
      '이메일',
      '추가이메일',
    ] as BusinessCardOrderHeader[],
    ...CONTACT_COLORS,
  },
  {
    label: '영문정보',
    keys: [
      '영문이름',
      '영문본부',
      '영문소속',
      '영문직책',
      '영문추가',
      '영문주소',
      '영문 휴대전화',
      '영문전화',
      '영문팩스',
      '이메일(영문)',
      '추가이메일(영문)',
    ] as BusinessCardOrderHeader[],
    ...EN_COLORS,
  },
];

const SHIP_GROUP = {
  label: '제작완료 후 배송주소',
  keys: [
    '수령인',
    '배송연락처',
    '배송우편번호',
    '배송도로명',
    '배송상세',
  ] as BusinessCardOrderHeader[],
  ...SHIP_COLORS,
};

const BUSINESS_CARD_ORDER_CENTER_KEYS = new Set<BusinessCardOrderHeader>([
  'NO',
  '관리번호',
  '수량(통)',
  '신청일자',
  '우편번호',
  '배송우편번호',
]);

export type BusinessCardOrderExcelSource = {
  postNumber?: string | null;
  quantity?: number | null;
  userName?: string | null;
  applyDate?: string | null;
  deptHead?: string | null;
  deptName?: string | null;
  title?: string | null;
  additionalKo?: string | null;
  zipCode?: string | null;
  addressKo?: string | null;
  mobile?: string | null;
  phone?: string | null;
  fax?: string | null;
  email?: string | null;
  emailExtra?: string | null;
  userNameEn?: string | null;
  deptHeadEn?: string | null;
  deptNameEn?: string | null;
  titleEn?: string | null;
  additionalEn?: string | null;
  addressEn?: string | null;
  mobileEn?: string | null;
  phoneEn?: string | null;
  faxEn?: string | null;
  emailEn?: string | null;
  emailExtraEn?: string | null;
  receiverName?: string | null;
  receiverPhone?: string | null;
  shippingZipCode?: string | null;
  shippingAddressRoad?: string | null;
  shippingAddressDetail?: string | null;
  /** 부서 시안 id (basic / standard-cert …) */
  designType?: string | null;
  /** 개인 / 관리자대행 / 부서 */
  applicantType?: string | null;
};

function isDeptApplicantType(v: string | null | undefined) {
  return String(v || '').trim() === '부서';
}

function dash(v: unknown) {
  const s = String(v ?? '').trim();
  return s || '-';
}

export function buildBusinessCardOrderExcelRows(
  items: BusinessCardOrderExcelSource[],
  opts?: { includeShipping?: boolean }
): Array<Record<string, string | number>> {
  const withShip = Boolean(opts?.includeShipping);
  return items.map((r, idx) => {
    const base: Record<string, string | number> = {
      NO: idx + 1,
      관리번호: dash(r.postNumber),
      '수량(통)': Number(r.quantity) > 0 ? Number(r.quantity) : 1,
      성명: dash(r.userName),
      신청일자: dash(r.applyDate),
      본부: dash(r.deptHead),
      소속: dash(r.deptName),
      '직책/직급': dash(r.title),
      추가사항: dash(r.additionalKo),
      우편번호: dash(r.zipCode),
      주소: dash(r.addressKo),
      휴대전화: dash(r.mobile),
      전화번호: dash(r.phone),
      팩스: dash(r.fax),
      이메일: dash(r.email),
      추가이메일: dash(r.emailExtra),
      영문이름: dash(r.userNameEn),
      영문본부: dash(r.deptHeadEn),
      영문소속: dash(r.deptNameEn),
      영문직책: dash(r.titleEn),
      영문추가: dash(r.additionalEn),
      영문주소: dash(r.addressEn),
      '영문 휴대전화': dash(stripBusinessCardEnPlus(r.mobileEn || '')),
      영문전화: dash(stripBusinessCardEnPlus(r.phoneEn || '')),
      영문팩스: dash(stripBusinessCardEnPlus(r.faxEn || '')),
      '이메일(영문)': dash(r.emailEn || r.email),
      '추가이메일(영문)': dash(r.emailExtraEn || r.emailExtra),
    };
    if (withShip) {
      base['수령인'] = dash(r.receiverName);
      base['배송연락처'] = dash(r.receiverPhone);
      base['배송우편번호'] = dash(r.shippingZipCode);
      base['배송도로명'] = dash(r.shippingAddressRoad);
      base['배송상세'] = dash(r.shippingAddressDetail);
    }
    return base;
  });
}

/** PNG IHDR에서 원본 가로·세로 (브라우저에서도 디코더 없이 가능) */
function readPngPixelSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    return null;
  }
  const width =
    ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
  const height =
    ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
  if (!width || !height) return null;
  return { width, height };
}

/** max 박스 안에 비율 유지(contain) */
function fitImageContain(
  natW: number,
  natH: number,
  maxW: number,
  maxH: number
): { width: number; height: number } {
  const w = Math.max(1, natW);
  const h = Math.max(1, natH);
  const scale = Math.min(maxW / w, maxH / h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/** public 경로 PNG → ExcelJS 이미지 버퍼 (브라우저 fetch / 서버 fs) */
async function loadDesignPngBytes(publicSrc: string): Promise<Uint8Array | null> {
  const src = String(publicSrc || '').trim();
  if (!src) return null;
  try {
    if (typeof window === 'undefined') {
      const fs = await import('fs/promises');
      const path = await import('path');
      const rel = src.replace(/^\//, '').replace(/\//g, path.sep);
      const file = path.join(process.cwd(), 'public', rel);
      return new Uint8Array(await fs.readFile(file));
    }
    const res = await fetch(src);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * 2시트: 선택한 시안(앞·뒤 미리보기) 이미지 — 외주 제작 참고용
 * 동일 designType은 한 번만 넣고, 적용 대상자 이름을 함께 표기
 */
async function appendBusinessCardDesignSheet(
  workbook: import('exceljs').Workbook,
  items: BusinessCardOrderExcelSource[]
) {
  const sheet = workbook.addWorksheet('시안디자인');
  sheet.getColumn(1).width = 56;
  sheet.getColumn(2).width = 28;

  const title = sheet.getCell(1, 1);
  title.value = '명함 시안디자인 (외주제작 참고 · 선택 시안 이미지)';
  title.font = { bold: true, size: 12, name: '맑은 고딕', color: { argb: 'FF1E293B' } };
  sheet.getRow(1).height = 22;

  const note = sheet.getCell(2, 1);
  note.value =
    '※ 1시트 발주 데이터와 함께 전달하세요. 아래 이미지는 신청 시 선택한 시안(앞·뒤)입니다.';
  note.font = { size: 9, name: '맑은 고딕', color: { argb: 'FF64748B' } };

  // designType → 대상자 목록
  const byDesign = new Map<string, string[]>();
  for (const item of items) {
    const key = String(item.designType || '').trim() || BUSINESS_CARD_DEPT_DESIGNS[0]?.id || 'basic';
    const name = String(item.userName || '').trim() || '-';
    const list = byDesign.get(key) || [];
    list.push(name);
    byDesign.set(key, list);
  }
  if (byDesign.size === 0) {
    byDesign.set(BUSINESS_CARD_DEPT_DESIGNS[0]?.id || 'basic', ['-']);
  }

  let cursorRow = 4; // 1-based
  /** 엑셀 안 표시 최대 박스 — 원본(2400×2720 세로형) 비율 유지 */
  const MAX_IMG_W = 480;
  const MAX_IMG_H = 560;

  for (const [designId, names] of byDesign) {
    const design = resolveBusinessCardDeptDesign(designId);
    const labelCell = sheet.getCell(cursorRow, 1);
    labelCell.value = design.label;
    labelCell.font = { bold: true, size: 11, name: '맑은 고딕', color: { argb: 'FF0F172A' } };
    cursorRow += 1;

    const whoCell = sheet.getCell(cursorRow, 1);
    whoCell.value = `적용 대상: ${names.join(', ')}`;
    whoCell.font = { size: 9, name: '맑은 고딕', color: { argb: 'FF475569' } };
    cursorRow += 1;

    const bytes = await loadDesignPngBytes(design.previewSrc);
    if (bytes && bytes.length > 0) {
      const nat = readPngPixelSize(bytes) || { width: 2400, height: 2720 };
      const { width: imgWidth, height: imgHeight } = fitImageContain(
        nat.width,
        nat.height,
        MAX_IMG_W,
        MAX_IMG_H
      );
      const imageId = workbook.addImage({
        // 브라우저·Node 공통: Uint8Array (exceljs Buffer 호환)
        buffer: bytes as unknown as import('exceljs').Buffer,
        extension: 'png',
      });
      // exceljs: row/col are 0-based for tl
      sheet.addImage(imageId, {
        tl: { col: 0, row: cursorRow - 1 },
        ext: { width: imgWidth, height: imgHeight },
      });
      // 대략 row height 15px 기준 여유 행
      const rowsPerImage = Math.ceil(imgHeight / 15) + 1;
      cursorRow += rowsPerImage + 1;
    } else {
      const miss = sheet.getCell(cursorRow, 1);
      miss.value = `(시안 이미지를 불러오지 못했습니다: ${design.previewSrc})`;
      miss.font = { size: 9, name: '맑은 고딕', color: { argb: 'FFB91C1C' } };
      cursorRow += 2;
    }
    cursorRow += 1;
  }
}

/** 명함 발주서 — 제작물 inspection 발주서와 같은 그룹행·3톤 스타일 (열 너비 자동) */
export async function writeBusinessCardOrderExcelBuffer(
  items: BusinessCardOrderExcelSource[],
  opts?: {
    sheetName?: string;
    includeShipping?: boolean;
    /** 2시트에 선택 시안 이미지 포함 (기본: includeShipping과 동일) */
    includeDesignSheet?: boolean;
  }
): Promise<ArrayBuffer> {
  const includeShipping = Boolean(opts?.includeShipping);
  const includeDesignSheet = Boolean(
    opts?.includeDesignSheet ?? opts?.includeShipping
  );
  const headers = includeShipping
    ? ([...BASE_HEADERS, ...SHIP_HEADERS] as BusinessCardOrderHeader[])
    : ([...BASE_HEADERS] as BusinessCardOrderHeader[]);
  const groups = includeShipping ? [...BASE_GROUPS, SHIP_GROUP] : BASE_GROUPS;
  const rows = buildBusinessCardOrderExcelRows(items, { includeShipping });
  const { workbook } = await createGroupedOrderWorkbook({
    sheetName: opts?.sheetName || '명함발주서',
    headers,
    groups,
    rows: rows as Array<Record<BusinessCardOrderHeader, string | number>>,
    centerKeys: BUSINESS_CARD_ORDER_CENTER_KEYS,
  });
  if (includeDesignSheet) {
    await appendBusinessCardDesignSheet(workbook, items);
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return buffer as ArrayBuffer;
}

/**
 * 보관함 발주서 엑셀
 * - 시트1 `일반제작`: my-page / 관리자대행 (배송·시안시트 없음)
 * - 시트2 `부서제작`: applicantType=부서 (배송주소 포함, 시안디자인 시트 없음)
 */
export async function writeBusinessCardArchiveOrderExcelBuffer(
  items: BusinessCardOrderExcelSource[]
): Promise<ArrayBuffer> {
  const general = items.filter((r) => !isDeptApplicantType(r.applicantType));
  const dept = items.filter((r) => isDeptApplicantType(r.applicantType));

  const generalHeaders = [...BASE_HEADERS] as BusinessCardOrderHeader[];
  const deptHeaders = [...BASE_HEADERS, ...SHIP_HEADERS] as BusinessCardOrderHeader[];

  const { workbook } = await createGroupedOrderWorkbook({
    sheetName: '일반제작',
    headers: generalHeaders,
    groups: BASE_GROUPS,
    rows: buildBusinessCardOrderExcelRows(general, {
      includeShipping: false,
    }) as Array<Record<BusinessCardOrderHeader, string | number>>,
    centerKeys: BUSINESS_CARD_ORDER_CENTER_KEYS,
  });

  await createGroupedOrderWorkbook({
    workbook,
    sheetName: '부서제작',
    headers: deptHeaders,
    groups: [...BASE_GROUPS, SHIP_GROUP],
    rows: buildBusinessCardOrderExcelRows(dept, {
      includeShipping: true,
    }) as Array<Record<BusinessCardOrderHeader, string | number>>,
    centerKeys: BUSINESS_CARD_ORDER_CENTER_KEYS,
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return buffer as ArrayBuffer;
}
