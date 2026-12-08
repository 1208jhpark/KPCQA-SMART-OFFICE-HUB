import {
  createGroupedOrderWorkbook,
  writeGroupedOrderExcelBuffer,
  type OrderExcelGroup,
} from '@/lib/production-sign-excel';
import { COMPANY_EMAIL_SUFFIX } from '@/utils/companyEmail';
import type { UserJobOption } from '@/lib/user-job-options';

/** 명함 외주 발주서와 동일한 3톤 그룹 헤더 */
const BASIC_COLORS = {
  groupFill: 'FF546E7A',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;
const ORG_COLORS = {
  groupFill: 'FF3949AB',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;
const ACCOUNT_COLORS = {
  groupFill: 'FF673AB7',
  headerFill: 'FFF1F3F5',
  dataFill: 'FFFFFFFF',
  dataAlt: 'FFFFFFFF',
} as const;

function dash(v: unknown): string {
  const s = v == null ? '' : String(v).trim();
  return s || '-';
}

/** 목록 다운로드 — PW 컬럼 포함 (조회용) */
export const ADMIN_USER_LIST_HEADERS = [
  'NO',
  '이메일',
  '성명(한글)',
  '성명(영문)',
  '사번',
  '내선번호',
  '소속',
  '직책(한글)',
  '직책(영문)',
  '직급(한글)',
  '직급(영문)',
  '권한',
  '상태',
  '임시PW상태',
] as const;

export type AdminUserListHeader = (typeof ADMIN_USER_LIST_HEADERS)[number];

const ADMIN_USER_LIST_GROUPS: OrderExcelGroup<AdminUserListHeader>[] = [
  {
    label: '기본정보',
    keys: ['이메일', '성명(한글)', '성명(영문)', '사번', '내선번호'],
    ...BASIC_COLORS,
  },
  {
    label: '소속·직책',
    keys: ['소속', '직책(한글)', '직책(영문)', '직급(한글)', '직급(영문)'],
    ...ORG_COLORS,
  },
  {
    label: '계정상태',
    keys: ['권한', '상태', '임시PW상태'],
    ...ACCOUNT_COLORS,
  },
];

const ADMIN_USER_LIST_CENTER = new Set<AdminUserListHeader>([
  'NO',
  '사번',
  '내선번호',
  '권한',
  '상태',
  '임시PW상태',
]);

export type AdminUserExcelSource = {
  email?: string | null;
  name?: string | null;
  name_en?: string | null;
  employee_no?: string | null;
  extension?: string | null;
  unitLabel?: string | null;
  duty?: string | null;
  duty_en?: string | null;
  grade?: string | null;
  grade_en?: string | null;
  rolesLabel?: string | null;
  status?: string | null;
  mustResetPassword?: boolean;
};

export function buildAdminUserListExcelRows(
  items: AdminUserExcelSource[]
): Array<Record<AdminUserListHeader, string | number>> {
  return items.map((u, idx) => ({
    NO: idx + 1,
    이메일: dash(u.email),
    '성명(한글)': dash(u.name),
    '성명(영문)': dash(u.name_en),
    사번: dash(u.employee_no),
    내선번호: dash(u.extension),
    소속: dash(u.unitLabel),
    '직책(한글)': dash(u.duty),
    '직책(영문)': dash(u.duty_en),
    '직급(한글)': dash(u.grade),
    '직급(영문)': dash(u.grade_en),
    권한: dash(u.rolesLabel),
    상태: dash(u.status),
    임시PW상태: u.mustResetPassword ? 'Y' : 'N',
  }));
}

/** 계정자 목록 — 명함 외주 발주서와 같은 그룹행·3톤 스타일 */
export async function writeAdminUserListExcelBuffer(
  items: AdminUserExcelSource[],
  opts?: { sheetName?: string }
): Promise<ArrayBuffer> {
  const rows = buildAdminUserListExcelRows(items);
  if (rows.length === 0) throw new Error('NO_DATA');
  return writeGroupedOrderExcelBuffer({
    sheetName: opts?.sheetName || '계정자목록',
    headers: ADMIN_USER_LIST_HEADERS,
    groups: ADMIN_USER_LIST_GROUPS,
    rows,
    centerKeys: ADMIN_USER_LIST_CENTER,
  });
}

export function downloadAdminUserListExcel(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * 신규등록·업로드 공통 양식 — 계정자 엑셀 다운과 동일 컬럼
 * (임시PW상태 · PW초기화요청만 제외)
 */
export const ADMIN_USER_UPLOAD_HEADERS = [
  'NO',
  '이메일',
  '성명(한글)',
  '성명(영문)',
  '사번',
  '내선번호',
  '소속',
  '직책(한글)',
  '직책(영문)',
  '직급(한글)',
  '직급(영문)',
  '권한',
  '상태',
] as const;

export type AdminUserUploadHeader = (typeof ADMIN_USER_UPLOAD_HEADERS)[number];

const ADMIN_USER_UPLOAD_GROUPS: OrderExcelGroup<AdminUserUploadHeader>[] = [
  {
    label: '기본정보',
    keys: ['이메일', '성명(한글)', '성명(영문)', '사번', '내선번호'],
    ...BASIC_COLORS,
  },
  {
    label: '소속·직책',
    keys: ['소속', '직책(한글)', '직책(영문)', '직급(한글)', '직급(영문)'],
    ...ORG_COLORS,
  },
  {
    label: '계정상태',
    keys: ['권한', '상태'],
    ...ACCOUNT_COLORS,
  },
];

const ADMIN_USER_UPLOAD_CENTER = new Set<AdminUserUploadHeader>([
  'NO',
  '사번',
  '내선번호',
  '권한',
  '상태',
]);

const ADMIN_USER_UPLOAD_DATA_ROWS = 200;
const UNIT_NONE_LABEL = '조직 미지정';
const DUTY_NONE_LABEL = '직책 없음';
const GRADE_NONE_LABEL = '직급 미지정';
const ROLE_OPTIONS = ['LV_3', 'LV_2', 'LV_1'] as const;
const STATUS_OPTIONS = ['Active', 'Suspended'] as const;

function applyListValidation(
  sheet: import('exceljs').Worksheet,
  colIndex: number,
  listSheetName: string,
  listEnd: number,
  title: string,
  allowBlank: boolean
) {
  const dataStart = 3;
  const dataEnd = 2 + ADMIN_USER_UPLOAD_DATA_ROWS;
  const formula = `'${listSheetName}'!$A$1:$A$${Math.max(listEnd, 1)}`;
  for (let r = dataStart; r <= dataEnd; r += 1) {
    sheet.getCell(r, colIndex).dataValidation = {
      type: 'list',
      allowBlank,
      formulae: [formula],
      showErrorMessage: true,
      errorStyle: 'warning',
      errorTitle: title,
      error: `${title} 목록에서 선택해 주세요. 목록에 없으면 비워 두면 됩니다.`,
      showInputMessage: true,
      promptTitle: title,
      prompt: '드롭다운에서 선택 (없으면 비움)',
    };
  }
}

function addHiddenListSheet(
  workbook: import('exceljs').Workbook,
  name: string,
  values: string[]
) {
  const listSheet = workbook.addWorksheet(name);
  const vals = values.map((v) => String(v || '').trim()).filter(Boolean);
  if (vals.length === 0) vals.push('-');
  vals.forEach((v, i) => {
    listSheet.getCell(i + 1, 1).value = v;
  });
  listSheet.getColumn(1).width = 28;
  listSheet.state = 'hidden';
  return vals.length;
}

/** 엑셀 셀 정리: trim, '-'·플레이스홀더 → 빈값 */
export function normalizeExcelCell(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s || s === '-') return '';
  return s;
}

/** 공백·띄어쓰기 무시 비교키 */
export function compactMatchKey(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function normalizeAdminUserUploadUnitName(raw: string): string {
  const s = normalizeExcelCell(raw);
  if (!s || s === UNIT_NONE_LABEL) return '';
  return s;
}

export function normalizeAdminUserUploadDuty(raw: string): string {
  const s = normalizeExcelCell(raw);
  if (!s || s === DUTY_NONE_LABEL) return '';
  return s;
}

export function normalizeAdminUserUploadGrade(raw: string): string {
  const s = normalizeExcelCell(raw);
  if (!s || s === GRADE_NONE_LABEL) return '';
  return s;
}

/**
 * 직책/직급: 마스터 드롭다운과 매칭될 때만 채움.
 * 한글·영문 어느 쪽이든 compact 매칭, 실패 시 둘 다 비움(강제 저장 금지).
 */
export function matchUploadJobOption(
  koRaw: string,
  enRaw: string,
  options: UserJobOption[]
): { label: string; value: string } {
  const ko = normalizeAdminUserUploadDuty(koRaw) || normalizeAdminUserUploadGrade(koRaw);
  const en = normalizeExcelCell(enRaw);
  if (!ko && !en) return { label: '', value: '' };

  if (ko) {
    const byKo = options.find((o) => compactMatchKey(o.label) === compactMatchKey(ko));
    if (byKo) return { label: byKo.label, value: String(byKo.value || '').trim() };
  }
  if (en) {
    const byEn = options.filter((o) => compactMatchKey(o.value) === compactMatchKey(en));
    if (byEn.length === 1) {
      return { label: byEn[0].label, value: String(byEn[0].value || '').trim() };
    }
  }
  return { label: '', value: '' };
}

/** 소속명 → 유닛 id (공백 무시 매칭). 없으면 null */
export function matchUploadUnitId(
  unitNameRaw: string,
  units: Array<{ id: string; unit_name?: string | null }>
): string | null {
  const name = normalizeAdminUserUploadUnitName(unitNameRaw);
  if (!name) return null;
  const key = compactMatchKey(name);
  const hit = units.find((u) => compactMatchKey(u.unit_name) === key);
  return hit?.id || null;
}

/** 권한 셀 → LV_1|LV_2|LV_3 (못 맞추면 LV_3) */
export function normalizeUploadRole(raw: string): string {
  const s = normalizeExcelCell(raw).toUpperCase().replace(/\s+/g, '');
  if (!s || s === '-') return 'LV_3';
  // "LV_1, LV_2" 형태면 첫 토큰
  const first = s.split(/[,;/|]/)[0]?.trim() || s;
  if (first === 'LV_1' || first === 'LV1' || first === '1') return 'LV_1';
  if (first === 'LV_2' || first === 'LV2' || first === '2') return 'LV_2';
  if (first === 'LV_3' || first === 'LV3' || first === '3') return 'LV_3';
  return 'LV_3';
}

/** 신규 인원 업로드 양식 — 계정자 다운과 동일 양식(PW 컬럼 제외) + 드롭다운 */
export async function writeAdminUserUploadTemplateBuffer(opts: {
  unitNames: string[];
  dutyLabels: string[];
  dutyEnValues?: string[];
  gradeLabels: string[];
  gradeEnValues?: string[];
}): Promise<ArrayBuffer> {
  const unitChoices = [UNIT_NONE_LABEL, ...opts.unitNames.filter(Boolean)];
  const dutyChoices = [DUTY_NONE_LABEL, ...opts.dutyLabels.filter(Boolean)];
  const gradeChoices = [GRADE_NONE_LABEL, ...opts.gradeLabels.filter(Boolean)];
  const dutyEnChoices = [
    ...new Set((opts.dutyEnValues || []).map((v) => String(v || '').trim()).filter(Boolean)),
  ];
  const gradeEnChoices = [
    ...new Set((opts.gradeEnValues || []).map((v) => String(v || '').trim()).filter(Boolean)),
  ];

  const sampleRow: Record<AdminUserUploadHeader, string | number> = {
    NO: 1,
    이메일: `honggd${COMPANY_EMAIL_SUFFIX}`,
    '성명(한글)': '홍길동',
    '성명(영문)': 'Gil-dong Hong',
    사번: '',
    내선번호: '02-6973-0000',
    소속: UNIT_NONE_LABEL,
    '직책(한글)': dutyChoices[1] || DUTY_NONE_LABEL,
    '직책(영문)': '',
    '직급(한글)': gradeChoices[1] || GRADE_NONE_LABEL,
    '직급(영문)': '',
    권한: 'LV_3',
    상태: 'Active',
  };

  const { workbook, sheet } = await createGroupedOrderWorkbook({
    sheetName: '계정자등록',
    headers: ADMIN_USER_UPLOAD_HEADERS,
    groups: ADMIN_USER_UPLOAD_GROUPS,
    rows: [sampleRow],
    centerKeys: ADMIN_USER_UPLOAD_CENTER,
    emptyCell: '',
    extraEmptyRows: ADMIN_USER_UPLOAD_DATA_ROWS - 1,
  });
  workbook.creator = 'KPCQA WISE';

  const unitEnd = addHiddenListSheet(workbook, '소속목록', unitChoices);
  const roleEnd = addHiddenListSheet(workbook, '권한목록', [...ROLE_OPTIONS]);
  const dutyEnd = addHiddenListSheet(workbook, '직책목록', dutyChoices);
  const gradeEnd = addHiddenListSheet(workbook, '직급목록', gradeChoices);
  const statusEnd = addHiddenListSheet(workbook, '상태목록', [...STATUS_OPTIONS]);
  const dutyEnEnd =
    dutyEnChoices.length > 0 ? addHiddenListSheet(workbook, '직책영문목록', dutyEnChoices) : 0;
  const gradeEnEnd =
    gradeEnChoices.length > 0 ? addHiddenListSheet(workbook, '직급영문목록', gradeEnChoices) : 0;

  applyListValidation(
    sheet,
    ADMIN_USER_UPLOAD_HEADERS.indexOf('소속') + 1,
    '소속목록',
    unitEnd,
    '소속',
    true
  );
  applyListValidation(
    sheet,
    ADMIN_USER_UPLOAD_HEADERS.indexOf('직책(한글)') + 1,
    '직책목록',
    dutyEnd,
    '직책(한글)',
    true
  );
  if (dutyEnEnd > 0) {
    applyListValidation(
      sheet,
      ADMIN_USER_UPLOAD_HEADERS.indexOf('직책(영문)') + 1,
      '직책영문목록',
      dutyEnEnd,
      '직책(영문)',
      true
    );
  }
  applyListValidation(
    sheet,
    ADMIN_USER_UPLOAD_HEADERS.indexOf('직급(한글)') + 1,
    '직급목록',
    gradeEnd,
    '직급(한글)',
    true
  );
  if (gradeEnEnd > 0) {
    applyListValidation(
      sheet,
      ADMIN_USER_UPLOAD_HEADERS.indexOf('직급(영문)') + 1,
      '직급영문목록',
      gradeEnEnd,
      '직급(영문)',
      true
    );
  }
  applyListValidation(
    sheet,
    ADMIN_USER_UPLOAD_HEADERS.indexOf('권한') + 1,
    '권한목록',
    roleEnd,
    '권한',
    false
  );
  applyListValidation(
    sheet,
    ADMIN_USER_UPLOAD_HEADERS.indexOf('상태') + 1,
    '상태목록',
    statusEnd,
    '상태',
    false
  );

  const guide = workbook.addWorksheet('작성안내');
  guide.getCell(1, 1).value = '계정자 엑셀 등록 안내';
  guide.getCell(1, 1).font = { bold: true, size: 13 };
  guide.getCell(3, 1).value =
    '1) 「계정자등록」시트 양식은 「계정자 엑셀 다운」과 동일합니다. (임시PW상태 컬럼만 없음)';
  guide.getCell(4, 1).value = `2) 이메일은 전체(${COMPANY_EMAIL_SUFFIX}) 또는 앞자리만 입력해도 됩니다.`;
  guide.getCell(5, 1).value =
    '3) 소속·직책(한글)·직급(한글)·권한·상태는 드롭다운에서 선택하세요. 목록에 없는 직책/직급은 비워 두면 페이지에서 맞출 수 있습니다.';
  guide.getCell(6, 1).value =
    '4) 직책/직급은 마스터 옵션과 매칭될 때만 저장됩니다. (공백·띄어쓰기 차이는 자동 인식, 강제 입력 없음)';
  guide.getCell(7, 1).value =
    '5) 3행 예시는 업로드되지 않습니다. 4행부터 실제 데이터를 입력하세요. 빈칸·「-」는 비움으로 처리합니다.';
  guide.getCell(8, 1).value =
    '6) 이미 등록된 이메일·엑셀 안 중복 이메일은 자동으로 걸러집니다. 사번이 있으면 사번이 임시 비밀번호가 됩니다.';
  guide.getColumn(1).width = 96;

  const buffer = await workbook.xlsx.writeBuffer();
  return buffer as ArrayBuffer;
}

export type AdminUserUploadRow = {
  name: string;
  name_en: string;
  emailLocal: string;
  employee_no: string;
  extension: string;
  unitName: string;
  role: string;
  duty: string;
  duty_en: string;
  grade: string;
  grade_en: string;
  status: string;
};
