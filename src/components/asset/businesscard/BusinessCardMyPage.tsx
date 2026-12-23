'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import LoadingState from '@/components/common/LoadingState';
import WindowedPagination from '@/components/common/WindowedPagination';
import { resolveInterfaceEditState } from '@/lib/permission-utils';
import { formatBusinessCardEnNumber, stripBusinessCardEnPlus } from '@/lib/businesscard-phone';
import { formatKrPhoneInput } from '@/lib/format-kr-phone';
import { formatBusinessCardUserStatusLabel } from '@/lib/businesscard-status';
import { formatCompanyAddressKo } from '@/lib/businesscard-seed-addresses';
import { writeBusinessCardOrderExcelBuffer } from '@/lib/businesscard-order-excel';
import { getKSTDateString, getKSTNowYearMonth, formatKSTDateTime } from '@/utils/dateUtils';
import type { UserJobOption } from '@/lib/user-job-options';
import {
  BUSINESS_CARD_DEPT_TITLE_MANUAL,
  BUSINESS_CARD_DEPT_TITLE_OPTIONS,
} from '@/lib/businesscard-dept-titles';
import {
  BUSINESS_CARD_DEPT_DESIGN_DEFAULT,
  BUSINESS_CARD_DEPT_DESIGNS,
  resolveBusinessCardDeptDesign,
} from '@/lib/businesscard-dept-designs';
import { DEFAULT_BC_DEPT_GROUPWARE_URL } from '@/lib/businesscard-dept-groupware';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';
import {
  applyBcMailTemplate,
  formatBcMailApplicants,
  sumBcMailPacks,
  DEFAULT_BC_DEPT_MAIL_BODY,
  DEFAULT_BC_MAIL_SUBJECT,
  resolveBcDeptMailBodyTemplate,
  resolveBcMailSubjectTemplate,
} from '@/lib/businesscard-mail-template';
import {
  DEFAULT_GROUPWARE_MAIL_SHORTCUT_URL,
  buildGroupwareMailOpenUrl,
  sanitizeGroupwareMailShortcutUrl,
} from '@/lib/groupware-mail-shortcut';

function formatBcBatchNo(id: string) {
  return String(id || '').replace(/^BATCH-/, 'PO-BC-');
}

type BcVendor = {
  id: string;
  companyName: string;
  managerName: string;
  email: string;
  isActive?: boolean;
};

const MENU_PATH_PERSONAL = '/asset/businesscard/my-page';
const MENU_PATH_DEPT = '/asset/businesscard/dept';
const API_PATH_PERSONAL = '/api/asset/businesscard/my-page';
const API_PATH_DEPT = '/api/asset/businesscard/dept';
const DISABLED_ACTION_BTN =
  'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-70 shadow-none';
/** 공정 보관함 테이블 — 버튼형 액션 높이·정렬 통일 */
const TABLE_ACTION_BTN =
  'h-7 box-border inline-flex items-center justify-center px-2.5 text-[11px] font-medium rounded-lg whitespace-nowrap transition-colors';

export type BusinessCardPortalVariant = 'personal' | 'dept';

interface CurrentUserProps {
  /** personal=개인 명함(계정연동) · dept=부서용/외부 심사원(수동입력) */
  variant?: BusinessCardPortalVariant;
  currentUser?: {
    name: string;
    email: string;
    dept?: string;
  };
}

interface UnitItem {
  id: string;
  unit_name: string;
  unit_name_en: string;
  unit_type?: string;
  parent_id: string | null;
}

/** 명함: 본부=HQ, 소속=Center */
function isBusinessCardHqUnit(unit: { unit_type?: string | null; unit_name?: string | null } | null | undefined) {
  const t = String(unit?.unit_type || '').trim().toUpperCase();
  if (t === 'HQ' || t.startsWith('HQ')) return true;
  // 레거시·표기 변형: 이름이 HQ로 시작하는 경우
  const n = String(unit?.unit_name || '').trim();
  return /^hq\b/i.test(n) || /^hq[_-]/i.test(n);
}

/** 직책/직급 옵션 (/admin/users SystemConfig) — UI용 id 포함 */
type JobOption = UserJobOption & { id: string };

function toJobOptions(list: UserJobOption[] | undefined, prefix: string): JobOption[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((o) => o && String(o.label || '').trim())
    .map((o, i) => ({
      id: `${prefix}-${i}-${String(o.label).trim()}`,
      label: String(o.label).trim(),
      value: String(o.value ?? '').trim(),
    }));
}

interface RequestHistory {
  id: string;
  postNumber: string;
  applyDate: string;
  processDate: string; 
  userName: string;
  userNameEn?: string;
  deptHead?: string;
  deptHeadEn?: string;
  deptName: string;
  deptNameEn?: string;
  title: string;
  titleEn?: string;
  mobile?: string;
  mobileEn?: string;
  phone?: string;
  phoneEn?: string;
  fax?: string;
  faxEn?: string;
  email?: string;
  emailEn?: string;
  emailExtra?: string | null;
  emailExtraEn?: string | null;
  additionalKo?: string;
  additionalEn?: string;
  addressId: string;
  zipCode: string;
  addressKo: string;
  addressEn: string;
  adminStatus: '대기중' | '접수완료' | '발주완료' | '지급완료' | string; // 🚀 '수령' 제거 완료
  isModifiedByAdmin?: boolean;
  adminMemo?: string | null;
  applicantType?: string | null;
  applicantName?: string | null;
  applicantEmail?: string | null;
  adminModifierName?: string | null;
  adminModifiedAt?: string | null;
  orderGroupId?: string | null;
  quantity?: number;
  designType?: string | null;
  receiverName?: string | null;
  receiverPhone?: string | null;
  shippingZipCode?: string | null;
  shippingAddressRoad?: string | null;
  shippingAddressDetail?: string | null;
  hasProof?: boolean;
  hasMailReview?: boolean;
  proofFileName?: string | null;
  proofMailReviewedAt?: string | null;
  proofConfirmed?: boolean;
  proofConfirmedAt?: string | null;
  proofConfirmedBy?: string | null;
  /** 묶음 발주확정(dispatchedDate) 여부 */
  orderDispatched?: boolean;
}

const MANUAL_QUAL_PREFIX = '__MANUAL__:';
const MANUAL_QUAL_OPTION = '__MANUAL__';

function isManualQualValue(value: string, masterNames: string[]) {
  const v = String(value || '');
  if (!v) return false;
  if (v.startsWith(MANUAL_QUAL_PREFIX) || v === MANUAL_QUAL_OPTION) return true;
  return !masterNames.includes(v);
}

function qualDisplayKo(value: string) {
  const v = String(value || '');
  if (v.startsWith(MANUAL_QUAL_PREFIX)) return v.slice(MANUAL_QUAL_PREFIX.length);
  if (v === MANUAL_QUAL_OPTION) return '';
  return v;
}

function toManualQualValue(text: string) {
  return `${MANUAL_QUAL_PREFIX}${text}`;
}

export default function BusinessCardMyPage({
  currentUser,
  variant = 'personal',
}: CurrentUserProps) {
  const isDept = variant === 'dept';
  const MENU_PATH = isDept ? MENU_PATH_DEPT : MENU_PATH_PERSONAL;
  const API_PATH = isDept ? API_PATH_DEPT : API_PATH_PERSONAL;

  const [loginUser, setLoginUser] = useState({
    name: '',
    nameEn: '',
    email: '',
    deptName: '',
  });
  /** /api/auth/me + unit — personal에서 계정연동 출처 */
  const [profile, setProfile] = useState<any>(null);
  const [interfaceConfig, setInterfaceConfig] = useState<any>(null);
  /** 배너 아래 작성 폼: 기본 접힘 */
  const [isFormOpen, setIsFormOpen] = useState(false);

  const activeUser = {
    name: currentUser?.name || loginUser.name,
    nameEn: loginUser.nameEn,
    email: currentUser?.email || loginUser.email,
    dept: currentUser?.dept || loginUser.deptName
  };

  const pickNameEn = (me: any) =>
    String(me?.name_en ?? me?.nameEn ?? '').trim();

  const [formMode, setFormMode] = useState<'NEW' | 'VIEW' | 'EDIT'>('NEW');
  /** 부서용 직함: 목록 선택 vs 직접입력 */
  const [deptTitleManualMode, setDeptTitleManualMode] = useState(false);
  /** 부서용 시안 미리보기 모달 */
  const [designPreviewId, setDesignPreviewId] = useState<string | null>(null);
  /** 배송지 — 전사 공통주소 선택 모달 */
  const [showShipAddrPicker, setShowShipAddrPicker] = useState(false);
  const [shipCommonAddrId, setShipCommonAddrId] = useState('');
  /** 부서 — master/order와 동일 발주확정일 모달 */
  const [dispatchModalRow, setDispatchModalRow] = useState<RequestHistory | null>(null);
  const [dispatchDateInput, setDispatchDateInput] = useState(() => getKSTDateString());
  const [dispatchSubmitting, setDispatchSubmitting] = useState(false);
  /** 부서 — master/order와 동일 메일 바로가기 */
  const [isEmailModalOpen, setIsEmailModalOpen] = useState(false);
  const [emailModalItems, setEmailModalItems] = useState<RequestHistory[]>([]);
  const [emailModalBatchNo, setEmailModalBatchNo] = useState('');
  const [vendors, setVendors] = useState<BcVendor[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [mailShortcutUrl, setMailShortcutUrl] = useState(DEFAULT_GROUPWARE_MAIL_SHORTCUT_URL);
  const [mailSubjectTemplate, setMailSubjectTemplate] = useState(DEFAULT_BC_MAIL_SUBJECT);
  const [mailBodyTemplate, setMailBodyTemplate] = useState(DEFAULT_BC_DEPT_MAIL_BODY);
  const [mailShortcutEditor, setMailShortcutEditor] = useState<string | null>(null);
  const [mailTemplateEditor, setMailTemplateEditor] = useState<{
    subjectTemplate: string;
    bodyTemplate: string;
  } | null>(null);
  const [isVendorListOpen, setIsVendorListOpen] = useState(false);
  /** 공정 보관함 관리액션 케밥 */
  const [actionMenu, setActionMenu] = useState<{
    id: string;
    top: number;
    left: number;
  } | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [duties, setDuties] = useState<JobOption[]>([]);
  const [grades, setGrades] = useState<JobOption[]>([]);
  const [history, setHistory] = useState<RequestHistory[]>([]);
  
  const [historyPage, setHistoryPage] = useState(1);
  const [isHistoryOpen, setIsHistoryOpen] = useState(true);
  /** 사용안내 팝오버 (dept / my-page) */
  const [guideOpen, setGuideOpen] = useState(false);
  const guideRef = useRef<HTMLDivElement | null>(null);
  const itemsPerPage = 10;

  // 연도: KST 접속 연도 기본, 월: 전체
  const [yearFilter, setYearFilter] = useState<string>(() => String(getKSTNowYearMonth().year));
  const [monthFilter, setMonthFilter] = useState<string>('ALL');
  const [nameSearch, setNameSearch] = useState('');

  const [addresses, setAddresses] = useState<any[]>([]);
  const [qualifications, setQualifications] = useState<any[]>([]); 
  const [memoPopupTarget, setMemoPopupTarget] = useState<RequestHistory | null>(null);
  /** 부서 — 대상자 이름으로 최근 신청정보 불러오기 */
  const [showLoadRecentModal, setShowLoadRecentModal] = useState(false);
  const [loadRecentNameQuery, setLoadRecentNameQuery] = useState('');
  const [sheetsPerPack, setSheetsPerPack] = useState(200); 

  const canEdit = useMemo(
    () => resolveInterfaceEditState(profile || { email: activeUser.email }, interfaceConfig).isEditor,
    [profile, interfaceConfig, activeUser.email]
  );
  const { editorNames } = useDeptAssignees(isDept ? MENU_PATH : '');
  const alertNoEditPermission = () => alert('편집 권한이 없습니다.');

  const [form, setForm] = useState({
    id: '', 
    userName: '', userNameEn: '',
    deptHead: '', deptHeadEn: '',
    deptName: '', deptNameEn: '',
    unitId: '' as string,
    dutyName: '', dutyEn: '',
    gradeName: '', gradeEn: '',
    title: '', titleEn: '',
    additionalQuals: [] as string[],
    additionalQualsEn: [] as string[],
    mobile: '', mobileEn: '',
    phone: '', phoneEn: '',
    fax: '', faxEn: '', 
    email: '', emailEn: '',
    emailExtra: '', emailExtraEn: '',
    addressId: '', 
    zipCode: '',
    addressKo: '',
    addressEn: '',
    adminStatus: '대기중' as '대기중' | '접수완료' | '발주완료' | '지급완료' | string,
    isModifiedByAdmin: false,
    adminMemo: '',
    adminModifierName: '',
    adminModifiedAt: '',
    processDate: '',
    quantity: 1,
    designType: BUSINESS_CARD_DEPT_DESIGN_DEFAULT,
    receiverName: '',
    receiverPhone: '',
    shippingZipCode: '',
    shippingAddressRoad: '',
    shippingAddressDetail: '',
  });

  const [backupForm, setBackupForm] = useState<typeof form | null>(null);

  const emptyFormBase = (addr?: any) => ({
    id: '',
    userName: '',
    userNameEn: '',
    deptHead: '',
    deptHeadEn: '',
    deptName: '',
    deptNameEn: '',
    unitId: '',
    dutyName: '',
    dutyEn: '',
    gradeName: '',
    gradeEn: '',
    title: '',
    titleEn: '',
    additionalQuals: [] as string[],
    additionalQualsEn: [] as string[],
    mobile: '',
    mobileEn: '',
    phone: '',
    phoneEn: '',
    fax: addr?.fax || '',
    faxEn: stripBusinessCardEnPlus(addr?.faxEn || ''),
    email: '',
    emailEn: '',
    emailExtra: '',
    emailExtraEn: '',
    addressId: addr?.id || '',
    zipCode: addr?.zipCode || '',
    addressKo: formatCompanyAddressKo(addr || {}),
    addressEn: addr?.addressEn || '',
    adminStatus: '대기중' as const,
    isModifiedByAdmin: false,
    adminMemo: '',
    adminModifierName: '',
    adminModifiedAt: '',
    processDate: '',
    quantity: 1,
    designType: BUSINESS_CARD_DEPT_DESIGN_DEFAULT,
    receiverName: '',
    receiverPhone: '',
    shippingZipCode: '',
    shippingAddressRoad: '',
    shippingAddressDetail: '',
  });

  /** admin/user(+소속 unit)에서 채울 수 있는 항목 동기화 — 없는 칸만 비워 둠 */
  const applyProfileSync = (
    me: any,
    unitList: UnitItem[],
    dutyList: JobOption[],
    gradeList: JobOption[],
    addrList: any[]
  ) => {
    const addr = addrList[0];
    const base = emptyFormBase(addr);
    if (!me) {
      return {
        ...base,
        userName: activeUser.name,
        userNameEn: activeUser.nameEn || '',
        email: activeUser.email,
        emailEn: activeUser.email,
        deptName: activeUser.dept,
      };
    }

    const unit = me.unit;
    const parent = unit?.parent;
    const unitName = String(unit?.unit_name || '').trim();
    const unitNameEn = String(unit?.unit_name_en || '').trim();

    let deptHead = '';
    let deptHeadEn = '';
    let deptName = '';
    let deptNameEn = '';

    // 명함 규칙: 소속=Center, 본부=HQ
    // - Center 소속 → 소속(센터)+본부(상위 HQ) 모두
    // - HQ 소속 → 본부에만 기입, 소속(센터)은 비움
    if (unit && isBusinessCardHqUnit(unit)) {
      deptHead = unitName;
      deptHeadEn = unitNameEn;
      deptName = '';
      deptNameEn = '';
    } else if (unit) {
      deptName = unitName;
      deptNameEn = unitNameEn;
      deptHead = String(parent?.unit_name || '').trim();
      deptHeadEn = String(parent?.unit_name_en || '').trim();
    }

    if (deptHead && !unitList.some((u) => u.unit_name === deptHead)) deptHead = '';
    if (deptName && !unitList.some((u) => u.unit_name === deptName)) {
      /* keep for display */
    }

    const dutyRaw = String(me.duty || '').trim();
    const dutyEnRaw = String(me.duty_en || '').trim();
    // '팀원'은 명함 직책이 아님 → 직책 없음으로 보고 직급 사용
    const isMemberDuty =
      dutyRaw === '팀원' || String(me.duty_code || '').trim().toUpperCase() === 'DUTY_MEMBER';
    const dutyMatch = isMemberDuty
      ? undefined
      : dutyList.find((d) => d.label === dutyRaw && d.label !== '팀원') ||
        (dutyEnRaw
          ? dutyList.find((d) => String(d.value || '') === dutyEnRaw && d.label !== '팀원')
          : undefined);
    const gradeRaw = String(me.grade || '').trim();
    const gradeEnRaw = String(me.grade_en || '').trim();
    const gradeMatch =
      gradeList.find((g) => g.label === gradeRaw) ||
      (gradeEnRaw ? gradeList.find((g) => String(g.value || '') === gradeEnRaw) : undefined);

    // 직책 목록과 일치하면 직책, 아니면(팀원·미지정) 직급
    const dutyName = dutyMatch?.label || '';
    const dutyEn = dutyMatch ? dutyEnRaw || dutyMatch.value || '' : '';
    const gradeName = gradeMatch?.label || gradeRaw;
    const gradeEn = gradeEnRaw || gradeMatch?.value || '';
    const useDuty = !!dutyName;

    // User.extension → 명함 내선(phone)
    const phone = formatKrPhoneInput(String(me.extension || '').trim());
    const phoneEn = phone ? formatBusinessCardEnNumber('phone', phone) : '';

    return {
      ...base,
      userName: String(me.name || activeUser.name || '').trim(),
      userNameEn: pickNameEn(me) || activeUser.nameEn || '',
      email: String(me.email || activeUser.email || '').trim(),
      emailEn: String(me.email || activeUser.email || '').trim(),
      deptHead,
      deptHeadEn,
      deptName,
      deptNameEn,
      dutyName: useDuty ? dutyName : '',
      dutyEn: useDuty ? dutyEn : '',
      gradeName: useDuty ? '' : gradeName,
      gradeEn: useDuty ? '' : gradeEn,
      title: useDuty ? dutyName : gradeName,
      titleEn: useDuty ? dutyEn : gradeEn,
      phone,
      phoneEn,
      // mobile / 추가자격 등은 User에 없음 → 직접 입력
    };
  };

  /** 로그인 소속 → 본부/센터 기본값 (명함 대상자 성명·이메일은 채우지 않음) */
  const resolveLoginOrgDefaults = (me: any, unitList: UnitItem[]) => {
    const unit = me?.unit;
    const parent = unit?.parent;
    const unitName = String(unit?.unit_name || '').trim();
    const unitNameEn = String(unit?.unit_name_en || '').trim();
    const unitId = String(unit?.id || '').trim();

    let deptHead = '';
    let deptHeadEn = '';
    let deptName = '';
    let deptNameEn = '';
    let resolvedUnitId = '';

    if (unit && isBusinessCardHqUnit(unit)) {
      deptHead = unitName;
      deptHeadEn = unitNameEn;
    } else if (unit) {
      deptName = unitName;
      deptNameEn = unitNameEn;
      deptHead = String(parent?.unit_name || '').trim();
      deptHeadEn = String(parent?.unit_name_en || '').trim();
      resolvedUnitId = unitId;
    }

    if (deptHead && !unitList.some((u) => u.unit_name === deptHead)) {
      // 유닛 목록에 본부가 없으면 비움
      deptHead = '';
      deptHeadEn = '';
    }
    if (deptName) {
      const center = unitList.find((u) => u.unit_name === deptName);
      if (center) {
        resolvedUnitId = center.id;
        if (!deptNameEn) deptNameEn = String(center.unit_name_en || '').trim();
      }
    }
    if (deptHead && !deptHeadEn) {
      deptHeadEn = String(unitList.find((u) => u.unit_name === deptHead)?.unit_name_en || '').trim();
    }

    return { deptHead, deptHeadEn, deptName, deptNameEn, unitId: resolvedUnitId };
  };

  const openNewApplication = async (opts?: {
    me?: any;
    unitList?: UnitItem[];
    dutyList?: JobOption[];
    gradeList?: JobOption[];
    addrList?: any[];
  }) => {
    if (!canEdit) return alertNoEditPermission();

    let me = opts?.me ?? profile;
    // 동기화 직전 /api/auth/me 재조회 — name_en·소속 등 최신 계정값 반영
    if (!opts?.me) {
      try {
        const meRes = await fetch(`/api/auth/me?t=${Date.now()}`, { cache: 'no-store' });
        if (meRes.ok) {
          me = await meRes.json();
          setProfile(me);
          setLoginUser((prev) => ({
            ...prev,
            name: me.name || prev.name,
            nameEn: pickNameEn(me) || prev.nameEn,
            email: me.email || prev.email,
            deptName: me.unit?.unit_name || prev.deptName,
          }));
        }
      } catch {
        /* keep cached profile */
      }
    }

    // 부서용: 성명·이메일 등 미연동, 본부·센터만 로그인 소속으로 기본 세팅
    if (isDept) {
      const addrList = opts?.addrList ?? addresses;
      const unitList = opts?.unitList ?? units;
      const org = resolveLoginOrgDefaults(me, unitList);
      setDeptTitleManualMode(false);
      setShipCommonAddrId('');
      setForm({
        ...emptyFormBase(addrList[0]),
        ...org,
      });
      setFormMode('NEW');
      setBackupForm(null);
      setIsFormOpen(true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const synced = applyProfileSync(
      me,
      opts?.unitList ?? units,
      opts?.dutyList ?? duties,
      opts?.gradeList ?? grades,
      opts?.addrList ?? addresses
    );
    setShipCommonAddrId('');
    setForm(synced);
    setFormMode('NEW');
    setBackupForm(null);
    setIsFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const initPortalData = async () => {
    try {
      setLoading(true);
      const ts = Date.now();
      
      const meRes = await fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' });
      let sessionEmail = '';
      let mePayload: any = null;
      
      if (meRes.ok) {
        mePayload = await meRes.json();
        setProfile(mePayload);
        const resolvedDept =
          mePayload.unit?.unit_name ||
          mePayload.dept_name ||
          mePayload.unit_name ||
          '소속 미지정';
        setLoginUser({
          name: mePayload.name || '',
          nameEn: pickNameEn(mePayload),
          email: mePayload.email || '',
          deptName: resolvedDept
        });
        sessionEmail = mePayload.email;
      }

      if (!sessionEmail && !currentUser?.email) {
        setLoading(false);
        return;
      }

      const [unitsRes, historyRes, addrMasterRes, qualRes, settingsRes, ifRes, vendorRes] =
        await Promise.all([
          fetch(`/api/admin/units?active=true&t=${ts}`, { cache: 'no-store' }),
          fetch(`${API_PATH}?t=${ts}`, { cache: 'no-store' }),
          fetch(`/api/asset/businesscard/master/addresses?t=${ts}`, { cache: 'no-store' }),
          fetch(`/api/asset/businesscard/master/qualifications?t=${ts}`, { cache: 'no-store' }),
          fetch(`/api/asset/businesscard/master/settings?t=${ts}`, { cache: 'no-store' }),
          fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' }).catch(() => null),
          isDept
            ? fetch(`/api/asset/businesscard/master/vendors?t=${ts}`, { cache: 'no-store' }).catch(
                () => null
              )
            : Promise.resolve(null),
        ]);

      if (ifRes && ifRes.ok) {
        const interfaces = await ifRes.json();
        const menu = Array.isArray(interfaces)
          ? interfaces.find(
              (m: any) =>
                m.path === MENU_PATH ||
                (isDept
                  ? m.path?.includes('/businesscard/dept')
                  : m.path?.includes('/businesscard/my-page'))
            )
          : null;
        setInterfaceConfig(menu || null);
      } else {
        setInterfaceConfig(null);
      }

      let nextDuties: JobOption[] = [];
      let nextGrades: JobOption[] = [];
      if (settingsRes.ok) {
        const settings = await settingsRes.json();
        const n = Number(settings?.sheetsPerPack);
        if (Number.isFinite(n) && n > 0) setSheetsPerPack(Math.round(n));
        nextDuties = toJobOptions(settings?.duties, 'duty');
        nextGrades = toJobOptions(settings?.grades, 'grade');
        setDuties(nextDuties);
        setGrades(nextGrades);
        if (isDept) {
          setMailShortcutUrl(sanitizeGroupwareMailShortcutUrl(settings?.mailShortcutUrl));
          setMailSubjectTemplate(resolveBcMailSubjectTemplate(settings?.mailSubjectTemplate));
          setMailBodyTemplate(resolveBcDeptMailBodyTemplate(settings?.mailBodyTemplate));
        }
      }
      if (isDept && vendorRes && vendorRes.ok) {
        const list = (await vendorRes.json().catch(() => [])) as BcVendor[];
        const active = Array.isArray(list)
          ? list.filter((v) => v && (v.isActive === undefined || v.isActive))
          : [];
        setVendors(active);
        if (active.length > 0) {
          setSelectedVendorId((prev) =>
            prev && active.some((v) => v.id === prev) ? prev : active[0].id
          );
        }
      }

      let nextUnits: UnitItem[] = [];
      if (unitsRes.ok) {
        nextUnits = await unitsRes.json();
        setUnits(nextUnits);
      }
      if (historyRes.ok) setHistory(await historyRes.json());

      let nextAddrs: any[] = [];
      if (addrMasterRes.ok) {
        const addrData = await addrMasterRes.json();
        nextAddrs = addrData.filter((a: any) => a.isActive);
        setAddresses(nextAddrs);
      }

      if (qualRes.ok) {
        const qualData = await qualRes.json();
        setQualifications(qualData.filter((q: any) => q.isActive));
      }
      
    } catch (error) {
      console.error("데이터 인프라 동기화 실패:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    initPortalData();
  }, [currentUser]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const scriptId = 'kakao-postcode-script-businesscard';
    if (document.getElementById(scriptId)) return;
    const script = document.createElement('script');
    script.id = scriptId;
    script.src = '//t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
    script.async = true;
    document.head.appendChild(script);
  }, []);

  const applyShippingCompanyAddress = (addrId: string) => {
    const target = addresses.find((a) => a.id === addrId);
    if (!target) return;
    setShipCommonAddrId(addrId);
    setForm((p) => ({
      ...p,
      shippingZipCode: String(target.zipCode || '').trim(),
      shippingAddressRoad: String(target.addressKo || '').trim(),
      shippingAddressDetail: String(target.addressDetailKo || '').trim(),
    }));
    setShowShipAddrPicker(false);
  };

  const openShippingPostcode = () => {
    if (typeof window !== 'undefined' && (window as any).daum?.Postcode) {
      new (window as any).daum.Postcode({
        oncomplete: (data: any) => {
          setShipCommonAddrId('');
          setForm((p) => ({
            ...p,
            shippingZipCode: data.zonecode || '',
            shippingAddressRoad: data.roadAddress || data.address || '',
            shippingAddressDetail: '',
          }));
        },
      }).open();
      return;
    }
    alert('주소 검색 엔진을 로드 중입니다. 잠시 후 다시 클릭해 주세요.');
  };

  useEffect(() => {
    if (formMode !== 'VIEW') {
      const titleKo = form.dutyName || form.gradeName || '';
      const titleEn = form.dutyEn || form.gradeEn || '';
      setForm(p => (p.title === titleKo && p.titleEn === titleEn ? p : { ...p, title: titleKo, titleEn }));
    }
  }, [form.dutyName, form.gradeName, form.dutyEn, form.gradeEn, formMode]);

  const roleSelectValue = form.dutyName || form.gradeName || '';
  /** 명함 my-page: admin 직책 중 '팀원'은 목록에서 숨김 */
  const visibleDuties = useMemo(
    () =>
      duties.filter((d) => {
        const label = String(d.label || '').trim();
        const code = String((d as any).code || '').trim().toUpperCase();
        if (label === '팀원') return false;
        if (code === 'DUTY_MEMBER') return false;
        return true;
      }),
    [duties]
  );
  /** 명함 my-page: admin 직급 중 '원장'·'부원장'은 목록에서 숨김 */
  const visibleGrades = useMemo(
    () =>
      grades.filter((g) => {
        const label = String(g.label || '').trim();
        if (label === '원장' || label === '부원장') return false;
        return true;
      }),
    [grades]
  );
  const deptTitleOptions = BUSINESS_CARD_DEPT_TITLE_OPTIONS;
  const isDeptTitleManual = isDept && deptTitleManualMode;
  const deptRoleSelectValue = isDeptTitleManual
    ? BUSINESS_CARD_DEPT_TITLE_MANUAL
    : roleSelectValue;

  const handleRoleSelect = (value: string) => {
    if (!value) {
      if (isDept) setDeptTitleManualMode(false);
      setForm((p) => ({
        ...p,
        dutyName: '',
        dutyEn: '',
        gradeName: '',
        gradeEn: '',
        title: '',
        titleEn: '',
      }));
      return;
    }

    // 부서용: admin 직책·직급과 분리된 전용 리스트
    if (isDept) {
      if (value === BUSINESS_CARD_DEPT_TITLE_MANUAL) {
        setDeptTitleManualMode(true);
        setForm((p) => ({
          ...p,
          dutyName: '',
          dutyEn: '',
          gradeName: '',
          gradeEn: '',
          title: '',
          titleEn: '',
        }));
        return;
      }
      const hit = deptTitleOptions.find((o) => o.label === value);
      if (!hit) return;
      setDeptTitleManualMode(false);
      setForm((p) => ({
        ...p,
        dutyName: hit.label,
        dutyEn: hit.value || '',
        gradeName: '',
        gradeEn: '',
        title: hit.label,
        titleEn: hit.value || '', // 국문 선택 → 영문 직함 자동
      }));
      return;
    }

    const duty = duties.find((d) => d.label === value);
    if (duty) {
      setForm((p) => ({
        ...p,
        dutyName: duty.label,
        dutyEn: duty.value || '',
        gradeName: '',
        gradeEn: '',
        title: duty.label,
        titleEn: duty.value || '',
      }));
      return;
    }
    const grade = grades.find((g) => g.label === value);
    if (grade) {
      setForm((p) => ({
        ...p,
        dutyName: '',
        dutyEn: '',
        gradeName: grade.label,
        gradeEn: grade.value || '',
        title: grade.label,
        titleEn: grade.value || '',
      }));
    }
  };

  const handleResetToNew = () => {
    if (!canEdit) return alertNoEditPermission();
    openNewApplication();
  };

  /** 신청 내역 1건 → 신규 작성 폼에 반영 (부서: 대상자 정보 포함 / 개인: 연락처·주소 위주) */
  const applyApplicationInfoFromRow = (
    latest: RequestHistory,
    opts?: { includeIdentity?: boolean }
  ) => {
    const includeIdentity = Boolean(opts?.includeIdentity);
    const parsedQuals = latest.additionalKo
      ? latest.additionalKo.split(',').map((s) => s.trim()).filter(Boolean).map((ko) => {
          const inMaster = qualifications.some((q) => q.nameKo === ko);
          return inMaster ? ko : toManualQualValue(ko);
        })
      : [];
    const parsedEnList = latest.additionalEn
      ? latest.additionalEn.split(',').map((s) => s.trim())
      : [];
    const masterNames = qualifications.map((x) => x.nameKo);
    const parsedQualsEn = parsedQuals.map((q, i) => {
      if (isManualQualValue(q, masterNames)) {
        return String(parsedEnList[i] || '').replace(/\s*\(수동 기재\)\s*$/, '').trim();
      }
      return qualifications.find((x) => x.nameKo === q)?.nameEn || parsedEnList[i] || '';
    });

    const addrFromMaster = addresses.find((a) => a.id === latest.addressId);
    const mobile = formatKrPhoneInput(latest.mobile || '');
    const phone = formatKrPhoneInput(latest.phone || '');

    let identityPatch: Partial<typeof form> = {};
    if (includeIdentity) {
      const matchedDeptTitle = isDept
        ? deptTitleOptions.find((o) => latest.title === o.label || latest.title.includes(o.label))
        : null;
      if (isDept) {
        setDeptTitleManualMode(!matchedDeptTitle && Boolean(String(latest.title || '').trim()));
      }
      const matchedDuty = matchedDeptTitle
        ? matchedDeptTitle.label
        : isDept
          ? String(latest.title || '').trim()
          : duties.find((d) => latest.title.includes(d.label))?.label || '';
      const matchedGrade =
        matchedDeptTitle || isDept
          ? ''
          : grades.find((g) => latest.title.includes(g.label))?.label || '';
      const useDuty = !!matchedDuty;
      identityPatch = {
        userName: latest.userName || '',
        userNameEn: latest.userNameEn || '',
        deptHead: latest.deptHead || '',
        deptHeadEn: latest.deptHeadEn || '',
        deptName: latest.deptName || '',
        deptNameEn: latest.deptNameEn || '',
        unitId: String((latest as { unitId?: string }).unitId || '').trim(),
        dutyName: useDuty ? matchedDuty : '',
        dutyEn: useDuty
          ? matchedDeptTitle?.value ||
            duties.find((d) => d.label === matchedDuty)?.value ||
            latest.titleEn ||
            ''
          : '',
        gradeName: useDuty ? '' : matchedGrade,
        gradeEn: useDuty ? '' : grades.find((g) => g.label === matchedGrade)?.value || '',
        title: latest.title || '',
        titleEn: latest.titleEn || matchedDeptTitle?.value || '',
        email: latest.email || '',
        emailEn: latest.emailEn || '',
        emailExtra: latest.emailExtra || '',
        emailExtraEn: latest.emailExtraEn || '',
        designType: latest.designType || BUSINESS_CARD_DEPT_DESIGN_DEFAULT,
      };
    }

    setForm((p) => ({
      ...p,
      ...identityPatch,
      id: '',
      adminStatus: '대기중',
      isModifiedByAdmin: false,
      adminMemo: '',
      adminModifierName: '',
      adminModifiedAt: '',
      processDate: '',
      mobile,
      mobileEn:
        formatBusinessCardEnNumber('mobile', mobile) ||
        stripBusinessCardEnPlus(latest.mobileEn || ''),
      phone,
      phoneEn:
        formatBusinessCardEnNumber('phone', phone) ||
        stripBusinessCardEnPlus(latest.phoneEn || ''),
      additionalQuals: parsedQuals,
      additionalQualsEn: parsedQualsEn,
      quantity: latest.quantity || p.quantity || 1,
      receiverName: latest.receiverName || '',
      receiverPhone: formatKrPhoneInput(latest.receiverPhone || ''),
      shippingZipCode: latest.shippingZipCode || '',
      shippingAddressRoad: latest.shippingAddressRoad || '',
      shippingAddressDetail: latest.shippingAddressDetail || '',
      ...(addrFromMaster
        ? {
            addressId: addrFromMaster.id,
            zipCode: addrFromMaster.zipCode,
            addressKo: formatCompanyAddressKo(addrFromMaster),
            addressEn: addrFromMaster.addressEn,
            fax: addrFromMaster.fax,
            faxEn: stripBusinessCardEnPlus(addrFromMaster.faxEn || ''),
          }
        : {
            addressId: latest.addressId || p.addressId,
            zipCode: latest.zipCode || p.zipCode,
            addressKo: latest.addressKo || p.addressKo,
            addressEn: latest.addressEn || p.addressEn,
            fax: latest.fax || p.fax,
            faxEn: stripBusinessCardEnPlus(latest.faxEn || p.faxEn || ''),
          }),
    }));
  };

  const openLoadRecentModal = () => {
    if (!canEdit) return alertNoEditPermission();
    if (history.length === 0) {
      alert('불러올 신청 내역이 없습니다.');
      return;
    }
    setLoadRecentNameQuery('');
    setShowLoadRecentModal(true);
  };

  /** 부서: 대상자 이름 → 해당 인원 최근 신청 / 개인: 가장 최근 1건 */
  const loadLatestApplicationInfo = () => {
    if (!canEdit) return alertNoEditPermission();
    if (isDept) {
      openLoadRecentModal();
      return;
    }
    const latest = history[0];
    if (!latest) {
      alert('불러올 신청 내역이 없습니다.');
      return;
    }
    const ok = window.confirm(
      '최근 신청 내역의 연락처·주소·추가자격을 현재 작성 중인 폼에 불러옵니다.\n' +
        '이름·소속·직책·이메일 등 계정 연동 항목은 유지됩니다.\n계속하시겠습니까?'
    );
    if (!ok) return;
    applyApplicationInfoFromRow(latest, { includeIdentity: false });
  };

  /** 공란·띄어쓰기 제거 후 비교용 (부분일치 없음) */
  const normalizePersonNameKey = (name: string) =>
    String(name || '')
      .replace(/\s+/g, '')
      .toLowerCase();

  const confirmLoadRecentByName = () => {
    if (!canEdit) return alertNoEditPermission();
    const q = loadRecentNameQuery.trim();
    if (!q) {
      alert('대상자 이름을 입력해 주세요.');
      return;
    }
    const qKey = normalizePersonNameKey(q);
    if (!qKey) {
      alert('대상자 이름을 입력해 주세요.');
      return;
    }
    // 공란/띄어쓰기만 무시 · 이름은 완전 일치만 (예: '상훈' ≠ '박상훈'/'이상훈')
    const latest = history.find(
      (h) => normalizePersonNameKey(h.userName) === qKey
    );
    if (!latest) {
      alert(
        `‘${q}’ 과(와) 이름이 완전히 일치하는 신청 내역이 없습니다.\n띄어쓰기만 달라도 동일하게 인식하며, 일부 글자 검색은 지원하지 않습니다.`
      );
      return;
    }
    applyApplicationInfoFromRow(latest, { includeIdentity: true });
    setShowLoadRecentModal(false);
    setLoadRecentNameQuery('');
  };

  const handleDetailView = (row: RequestHistory) => {
    const matchedDeptTitle = isDept
      ? deptTitleOptions.find((o) => row.title === o.label || row.title.includes(o.label))
      : null;
    if (isDept) {
      setDeptTitleManualMode(!matchedDeptTitle && Boolean(String(row.title || '').trim()));
    }
    const matchedDuty = matchedDeptTitle
      ? matchedDeptTitle.label
      : isDept
        ? String(row.title || '').trim()
        : duties.find((d) => row.title.includes(d.label))?.label || '';
    const matchedGrade = matchedDeptTitle || isDept
      ? ''
      : grades.find((g) => row.title.includes(g.label))?.label || '';
    const useDuty = !!matchedDuty;

    const parsedQuals = row.additionalKo
      ? row.additionalKo.split(',').map(s => s.trim()).filter(Boolean).map((ko) => {
          const inMaster = qualifications.some((q) => q.nameKo === ko);
          return inMaster ? ko : toManualQualValue(ko);
        })
      : [];
    const parsedEnList = row.additionalEn
      ? row.additionalEn.split(',').map(s => s.trim())
      : [];
    const parsedQualsEn = parsedQuals.map((q, i) => {
      const masterNames = qualifications.map((x) => x.nameKo);
      if (isManualQualValue(q, masterNames)) {
        // 영문 쪽 "(수동 기재)" 접미 제거
        return String(parsedEnList[i] || '').replace(/\s*\(수동 기재\)\s*$/, '').trim();
      }
      return qualifications.find((x) => x.nameKo === q)?.nameEn || parsedEnList[i] || '';
    });

    const targetData = {
      id: row.id,
      userName: row.userName,
      userNameEn: row.userNameEn || '',
      deptHead: row.deptHead || '',
      deptHeadEn: row.deptHeadEn || '',
      deptName: row.deptName,
      deptNameEn: row.deptNameEn || '',
      unitId: String((row as any).unitId || '').trim(),
      dutyName: useDuty ? matchedDuty : '',
      dutyEn: useDuty
        ? matchedDeptTitle?.value ||
          duties.find((d) => d.label === matchedDuty)?.value ||
          row.titleEn ||
          ''
        : '',
      gradeName: useDuty ? '' : matchedGrade,
      gradeEn: useDuty ? '' : (grades.find((g) => g.label === matchedGrade)?.value || ''),
      title: row.title,
      titleEn: row.titleEn || matchedDeptTitle?.value || '',
      additionalQuals: parsedQuals,
      additionalQualsEn: parsedQualsEn,
      mobile: formatKrPhoneInput(row.mobile || ''),
      mobileEn: formatBusinessCardEnNumber('mobile', row.mobile || '') || stripBusinessCardEnPlus(row.mobileEn || ''),
      phone: formatKrPhoneInput(row.phone || ''),
      phoneEn: formatBusinessCardEnNumber('phone', row.phone || '') || stripBusinessCardEnPlus(row.phoneEn || ''),
      fax: row.fax || '',
      faxEn: stripBusinessCardEnPlus(row.faxEn || ''),
      email: row.email || '',
      emailEn: row.emailEn || '',
      emailExtra: row.emailExtra || '',
      emailExtraEn: row.emailExtraEn || '',
      addressId: row.addressId || '',
      zipCode: row.zipCode || '',
      addressKo: row.addressKo || '',
      addressEn: row.addressEn || '',
      adminStatus: row.adminStatus,
      isModifiedByAdmin: row.isModifiedByAdmin || false, 
      adminMemo: row.adminMemo || '',
      adminModifierName: row.adminModifierName || '',
      adminModifiedAt: row.adminModifiedAt || '',
      processDate: row.processDate || '',
      quantity: row.quantity || 1,
      designType: row.designType || BUSINESS_CARD_DEPT_DESIGN_DEFAULT,
      receiverName: row.receiverName || '',
      receiverPhone: formatKrPhoneInput(row.receiverPhone || ''),
      shippingZipCode: row.shippingZipCode || '',
      shippingAddressRoad: row.shippingAddressRoad || '',
      shippingAddressDetail: row.shippingAddressDetail || '',
    };

    setShipCommonAddrId('');
    setForm(targetData);
    // 부서: 시안·발주확정 전 / 개인: 대기중·반려 → 「확인 · 수정」 클릭 시 바로 수정 모드
    const canOpenEdit = isDept
      ? !String(row.processDate || '').trim()
      : row.adminStatus === '대기중' || row.adminStatus === '반려';
    if (canOpenEdit && canEdit) {
      setBackupForm({ ...targetData });
      setFormMode('EDIT');
    } else {
      setBackupForm(null);
      setFormMode('VIEW');
    }
    setIsFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleEnableEdit = () => {
    if (!canEdit) return alertNoEditPermission();
    if (isDept && String(form.processDate || '').trim()) {
      return alert('확정완료된 건은 수정할 수 없습니다.');
    }
    setBackupForm({ ...form });
    setFormMode('EDIT');
  };

  const handleCancelEdit = () => {
    if (backupForm) setForm(backupForm);
    setFormMode('VIEW');
  };

  const handleHeadChange = (unitName: string) => {
    const selected = units.find((u) => u.unit_name === unitName);
    const childNames = new Set(
      selected ? units.filter((u) => u.parent_id === selected.id).map((u) => u.unit_name) : []
    );
    setForm((p) => {
      const keepCenter = !!p.deptName && childNames.has(p.deptName);
      return {
        ...p,
        deptHead: unitName,
        deptHeadEn: selected?.unit_name_en || '',
        deptName: keepCenter ? p.deptName : '',
        deptNameEn: keepCenter ? p.deptNameEn : '',
        unitId: keepCenter ? p.unitId : '',
      };
    });
  };

  const handleSubChange = (unitName: string) => {
    const selected = units.find(u => u.unit_name === unitName);
    if (!selected) {
      setForm(p => ({ ...p, deptName: '', deptNameEn: '', unitId: '' }));
      return;
    }
    let headKo = form.deptHead;
    let headEn = form.deptHeadEn;
    if (selected.parent_id) {
      const parent = units.find(u => u.id === selected.parent_id);
      if (parent) {
        headKo = parent.unit_name;
        headEn = parent.unit_name_en || '';
      }
    }
    setForm(p => ({
      ...p,
      deptName: selected.unit_name,
      deptNameEn: selected.unit_name_en || '',
      unitId: selected.id,
      deptHead: headKo,
      deptHeadEn: headEn,
    }));
  };

  const handleAddressChange = (addrId: string) => {
    const target = addresses.find(a => a.id === addrId);
    if (target) {
      setForm(p => ({ 
        ...p, 
        addressId: addrId, 
        zipCode: target.zipCode, 
        addressKo: formatCompanyAddressKo(target), 
        addressEn: target.addressEn,
        fax: target.fax,
        faxEn: target.faxEn
      }));
    }
  };

  const formatEnNumber = (type: 'mobile' | 'phone' | 'fax', value: string) =>
    formatBusinessCardEnNumber(type, value);

  const handleTextChange = (field: string, value: string) => {
    setForm(prev => {
      const nextValue =
        field === 'mobile' || field === 'phone' ? formatKrPhoneInput(value) : value;
      const updated = { ...prev, [field]: nextValue };
      // 성명/영문성명은 계정 연동 독립 필드 — 국문 수정 시 영문을 지우지 않음
      if (field === 'email') updated.emailEn = nextValue;
      if (field === 'emailExtra') updated.emailExtraEn = nextValue;
      if (field === 'mobile') updated.mobileEn = formatEnNumber('mobile', nextValue);
      if (field === 'phone') updated.phoneEn = formatEnNumber('phone', nextValue);
      return updated;
    });
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return alertNoEditPermission();
    if (!form.userName || !form.deptHead || !form.title || !form.mobile || !form.phone) {
      alert('⚠️ 필수 필드 항목들이 누락되었습니다.');
      return;
    }
    if (isDept && !String(form.designType || '').trim()) {
      alert('⚠️ 명함 시안을 선택해 주세요.');
      return;
    }
    if (
      isDept &&
      (!String(form.receiverName || '').trim() || !String(form.receiverPhone || '').trim())
    ) {
      alert('⚠️ 수령인 성명과 연락처를 입력해 주세요.');
      return;
    }
    if (
      isDept &&
      (!String(form.shippingZipCode || '').trim() ||
        !String(form.shippingAddressRoad || '').trim())
    ) {
      alert('⚠️ 배송지를 전사 공통주소 또는 신규 검색으로 입력해 주세요.');
      return;
    }

    const isEdit = formMode === 'EDIT';

    const masterNames = qualifications.map((q) => q.nameKo);
    const paired = form.additionalQuals
      .map((q, i) => {
        const ko = qualDisplayKo(q).trim();
        if (!ko) return null;
        const en = isManualQualValue(q, masterNames)
          ? String(form.additionalQualsEn[i] || '').trim()
          : qualifications.find((x) => x.nameKo === ko)?.nameEn || '';
        return { ko, en };
      })
      .filter(Boolean) as Array<{ ko: string; en: string }>;
    const finalKo = paired.map((p) => p.ko).join(', ');
    const finalEn = paired.map((p) => p.en).filter(Boolean).join(', ');

    const payload = {
      id: isEdit ? form.id : undefined,
      userName: form.userName, userNameEn: form.userNameEn,
      deptName: form.deptName, deptNameEn: form.deptNameEn,
      unitId: form.unitId || undefined,
      deptHead: form.deptHead, deptHeadEn: form.deptHeadEn,
      title: form.title, titleEn: form.titleEn,
      additionalKo: finalKo, additionalEn: finalEn,
      mobile: form.mobile,
      mobileEn: formatBusinessCardEnNumber('mobile', form.mobile) || stripBusinessCardEnPlus(form.mobileEn),
      phone: form.phone,
      phoneEn: formatBusinessCardEnNumber('phone', form.phone) || stripBusinessCardEnPlus(form.phoneEn),
      fax: form.fax, faxEn: stripBusinessCardEnPlus(form.faxEn),
      addressId: form.addressId, zipCode: form.zipCode, addressKo: form.addressKo, addressEn: form.addressEn,
      email: form.email, emailEn: form.emailEn,
      emailExtra: form.emailExtra || '',
      emailExtraEn: form.emailExtraEn || form.emailExtra || '',
      quantity: form.quantity,
      ...(isDept
        ? {
            receiverName: form.receiverName || '',
            receiverPhone: form.receiverPhone || '',
            shippingZipCode: form.shippingZipCode || '',
            shippingAddressRoad: form.shippingAddressRoad || '',
            shippingAddressDetail: form.shippingAddressDetail || '',
            designType: form.designType || BUSINESS_CARD_DEPT_DESIGN_DEFAULT,
          }
        : {}),
    };

    try {
      const res = await fetch(API_PATH, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        alert(isEdit ? '💾 명함 정보 변경사항이 정상적으로 저장되었습니다.' : '🚀 신규 명함 발급 신청이 완료되었습니다.');
        setFormMode('NEW');
        setBackupForm(null);
        setIsFormOpen(false);
        initPortalData(); 
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.message || err.error || '처리 중 오류가 발생했습니다.');
      }
    } catch (err) {
      alert('데이터베이스 트랜잭션 처리 중 오류가 발생했습니다.');
    }
  };

  const handleCancelRequest = async (id: string, postNo: string) => {
    if (!canEdit) return alert('편집 권한이 없습니다.');
    if (!confirm(`⚠️ [${postNo}] 명함 발급 신청을 취소하시겠습니까?\n취소 후에는 복구할 수 없습니다.`)) return;
    try {
      const res = await fetch(`${API_PATH}?id=${id}`, { method: 'DELETE' });
      if (res.ok) {
        alert("🚀 신청이 정상적으로 취소되었습니다.");
        setFormMode('NEW');
        setBackupForm(null);
        setIsFormOpen(false);
        initPortalData();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.message || err.error || '신청 취소에 실패했습니다.');
      }
    } catch (err) {
      alert("서버 통신 오류가 발생했습니다.");
    }
  };

  const handleProofDownload = (row: RequestHistory) => {
    if (!row.hasProof && !row.proofFileName) {
      alert('업로드된 시안이 없습니다.');
      return;
    }
    const a = document.createElement('a');
    a.href = `/api/asset/businesscard/proof?id=${encodeURIComponent(row.id)}&download=1`;
    a.download = row.proofFileName || '시안';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const isProofReadyForUser = (row: RequestHistory) =>
    Boolean(
      row.hasProof ||
        row.proofFileName ||
        row.hasMailReview ||
        row.proofMailReviewedAt
    );

  const handleProofConfirm = async (row: RequestHistory) => {
    if (!canEdit) return alertNoEditPermission();
    if (!isProofReadyForUser(row)) {
      alert('시안 파일 또는 메일확인요청이 도착한 뒤 확정해 주세요.');
      return;
    }
    if (row.proofConfirmed || row.proofConfirmedAt) {
      alert('이미 시안이 확정되었습니다.');
      return;
    }
    const viaMail = !row.hasProof && !row.proofFileName;
    if (
      !confirm(
        viaMail
          ? `[${row.postNumber || row.id}] 메일로 받은 시안을 확인하셨나요?\n확정 후에는 인쇄·제작이 진행됩니다.`
          : `[${row.postNumber || row.id}] 시안을 확정할까요?\n확정 후에는 인쇄·제작이 진행됩니다.`
      )
    ) {
      return;
    }
    try {
      const res = await fetch('/api/asset/businesscard/proof', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '시안 확정에 실패했습니다.');
        return;
      }
      setHistory((prev) =>
        prev.map((h) =>
          h.id === row.id
            ? {
                ...h,
                hasProof: Boolean(data.hasProof ?? h.hasProof),
                hasMailReview: Boolean(data.hasMailReview ?? h.hasMailReview),
                proofConfirmed: true,
                proofConfirmedAt: data.proofConfirmedAt || new Date().toISOString(),
                proofConfirmedBy: data.proofConfirmedBy || null,
              }
            : h
        )
      );
      alert(data.message || '시안이 확정되었습니다.');
    } catch {
      alert('시안 확정 중 오류가 발생했습니다.');
    }
  };

  // KST 접속 연도는 내역이 없어도 목록에 포함
  const currentYear = String(getKSTNowYearMonth().year);
  const availableYears = useMemo(
    () =>
      Array.from(new Set([currentYear, ...history.map((h) => h.applyDate?.substring(0, 4) || '')]))
        .filter(Boolean)
        .sort((a, b) => b.localeCompare(a)),
    [history, currentYear]
  );
  const availableMonths = useMemo(() => {
    const inYear = history.filter(
      (h) => yearFilter === 'ALL' || h.applyDate?.startsWith(yearFilter)
    );
    return Array.from(new Set(inYear.map((h) => h.applyDate?.substring(5, 7) || '')))
      .filter(Boolean)
      .sort();
  }, [history, yearFilter]);

  // 🚀 조건부 필터 적용
  const filteredHistory = history.filter(h => {
    const matchYear = yearFilter === 'ALL' || h.applyDate?.startsWith(yearFilter);
    const matchMonth = monthFilter === 'ALL' || h.applyDate?.substring(5, 7) === monthFilter;
    const q = nameSearch.trim().toLowerCase();
    const matchName =
      !q || String(h.userName || '').toLowerCase().includes(q);
    return matchYear && matchMonth && matchName;
  });

  const handleExportExcel = async () => {
    if (!canEdit) return alertNoEditPermission();
    if (filteredHistory.length === 0) return alert('다운로드할 데이터가 없습니다.');

    try {
      const buffer = await writeBusinessCardOrderExcelBuffer(filteredHistory, {
        sheetName: '명함신청데이터',
        includeShipping: isDept,
        // 보관함 일괄 EXCEL — 시안디자인(2시트) 제외 (행별 발주서 다운만 포함)
        includeDesignSheet: false,
      });
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `명함발주데이터_${getKSTDateString()}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      alert('엑셀 다운로드에 실패했습니다.');
    }
  };

  const openDeptDispatchModal = (row: RequestHistory) => {
    if (!isDept) return;
    if (!canEdit) return alertNoEditPermission();
    if (String(row.processDate || '').trim()) {
      return alert('이미 처리일자가 기록된 건입니다.');
    }
    setDispatchModalRow(row);
    setDispatchDateInput(getKSTDateString());
  };

  const handleDeptConfirmDispatch = async () => {
    if (!dispatchModalRow) return;
    if (!canEdit) return alertNoEditPermission();
    const dateVal = dispatchDateInput.trim();
    if (!dateVal) return alert('발주완료일을 선택해주세요.');

    const requestId = String(dispatchModalRow.id || '').trim();
    const batchId = String(dispatchModalRow.orderGroupId || '').trim();
    if (!requestId) return alert('신청 ID가 없습니다.');

    setDispatchSubmitting(true);
    try {
      const res = await fetch(API_PATH_DEPT, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm-dispatch',
          requestId,
          batchId: batchId || undefined,
          processDate: dateVal,
          dispatchedDate: dateVal,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || '처리일자 기록에 실패했습니다.');
        return;
      }
      alert(data.message || '처리일자가 기록되었습니다.');
      setDispatchModalRow(null);
      setHistory((prev) =>
        prev.map((h) => {
          const sameBatch = batchId && String(h.orderGroupId || '').trim() === batchId;
          const sameRow = h.id === requestId;
          if (!sameBatch && !sameRow) return h;
          return {
            ...h,
            processDate: dateVal,
            orderDispatched: batchId ? true : h.orderDispatched,
          };
        })
      );
    } catch {
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setDispatchSubmitting(false);
    }
  };

  /** master/order 「발주서 다운」과 동일 엑셀 — 부서 목록 관리자의견 칼럼 */
  const handleDeptOrderExcelDownload = async (row: RequestHistory) => {
    if (!isDept) return;
    if (!canEdit) return alertNoEditPermission();
    const batchId = String(row.orderGroupId || '').trim();

    try {
      let items: RequestHistory[] = [row];
      let fileTag = String(row.postNumber || row.id || getKSTDateString()).trim();

      if (batchId) {
        const res = await fetch(
          `${API_PATH_DEPT}?batchId=${encodeURIComponent(batchId)}&t=${Date.now()}`,
          { cache: 'no-store' }
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          return alert(err.message || '발주 묶음 조회에 실패했습니다.');
        }
        const data = await res.json();
        const batchItems = Array.isArray(data?.items) ? data.items : [];
        if (batchItems.length === 0) return alert('다운로드할 명함 데이터가 없습니다.');
        items = batchItems;
        fileTag = batchId.replace(/^BATCH-/, 'PO-BC-');
      }

      const buffer = await writeBusinessCardOrderExcelBuffer(items, {
        sheetName: '명함발주서',
        includeShipping: true,
      });
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `명함발주서_${fileTag}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      alert('명함 발주서 다운로드에 실패했습니다.');
    }
  };

  const activeVendor = vendors.find((v) => v.id === selectedVendorId) || vendors[0];

  const deptMailDeptName =
    String(activeUser?.dept || loginUser.deptName || '').trim() || '소속';

  const getDeptMailPreviewSubject = () => {
    if (emailModalItems.length === 0) return '';
    return applyBcMailTemplate(mailSubjectTemplate, {
      batchNo: emailModalBatchNo,
      count: emailModalItems.length,
      packs: sumBcMailPacks(emailModalItems),
      vendorName: activeVendor?.companyName,
      vendorManager: activeVendor?.managerName,
      applicants: formatBcMailApplicants(emailModalItems),
      deptName: deptMailDeptName,
    });
  };

  const getDeptMailPreviewBody = () => {
    if (emailModalItems.length === 0) return '';
    if (!activeVendor) {
      return '등록된 외주 업체가 없습니다. 경영기획센터(명함 마스터)에서 협력사를 먼저 등록해 주세요.';
    }
    return applyBcMailTemplate(mailBodyTemplate, {
      batchNo: emailModalBatchNo,
      count: emailModalItems.length,
      packs: sumBcMailPacks(emailModalItems),
      vendorName: activeVendor.companyName,
      vendorManager: activeVendor.managerName,
      applicants: formatBcMailApplicants(emailModalItems),
      deptName: deptMailDeptName,
    });
  };

  const openDeptEmailModal = (row: RequestHistory) => {
    if (!isDept) return;
    const batchId = String(row.orderGroupId || '').trim();
    // 목록에 이미 스코프된 건만 사용 (batchId API는 발주서용 Edit 전용)
    const items = batchId
      ? history.filter((h) => String(h.orderGroupId || '').trim() === batchId)
      : [row];
    const resolved = items.length > 0 ? items : [row];
    setEmailModalItems(resolved);
    setEmailModalBatchNo(
      batchId
        ? formatBcBatchNo(batchId)
        : String(row.postNumber || row.id || '').trim() || getKSTDateString()
    );
    setIsEmailModalOpen(true);
  };

  const handleDeptCopyMailClipboard = async () => {
    try {
      const vendorEmail = activeVendor?.email?.trim() || '';
      const copyText = [
        vendorEmail ? `수신 메일: ${vendorEmail}` : '수신 메일: (업체 이메일 없음)',
        `제목: ${getDeptMailPreviewSubject()}`,
        '',
        getDeptMailPreviewBody(),
      ].join('\n');
      await navigator.clipboard.writeText(copyText);
      alert(
        '✅ 수신 메일·제목·본문이 복사되었습니다.\n사내 그룹웨어 메일 창에 붙여넣기(Ctrl+V) 해주세요.'
      );
    } catch {
      alert('복사에 실패했습니다. 내용을 직접 드래그해서 복사해 주세요.');
    }
  };

  const handleDeptOpenMailShortcut = () => {
    const url = buildGroupwareMailOpenUrl(
      mailShortcutUrl,
      profile?.email || activeUser.email || ''
    );
    if (!url) {
      alert('메일 바로가기 경로가 비어 있습니다.');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleDeptSaveMailTemplates = async () => {
    if (!canEdit) return alertNoEditPermission();
    if (!mailTemplateEditor) return;
    const nextSubject = resolveBcMailSubjectTemplate(mailTemplateEditor.subjectTemplate);
    const nextBody = resolveBcDeptMailBodyTemplate(mailTemplateEditor.bodyTemplate);
    try {
      const res = await fetch('/api/asset/businesscard/master/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mailSubjectTemplate: nextSubject,
          mailBodyTemplate: nextBody,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || data.error || '서버 저장 실패');
      }
      const data = await res.json().catch(() => null);
      setMailSubjectTemplate(
        resolveBcMailSubjectTemplate(data?.mailSubjectTemplate ?? nextSubject)
      );
      setMailBodyTemplate(resolveBcDeptMailBodyTemplate(data?.mailBodyTemplate ?? nextBody));
      setMailTemplateEditor(null);
    } catch (error: any) {
      alert(`메일 양식 저장에 실패했습니다.\n${error.message || ''}`);
    }
  };

  const handleDeptSaveMailShortcut = async () => {
    if (!canEdit) return alertNoEditPermission();
    if (mailShortcutEditor == null) return;
    const next = sanitizeGroupwareMailShortcutUrl(
      mailShortcutEditor.trim() || DEFAULT_GROUPWARE_MAIL_SHORTCUT_URL
    );
    setMailShortcutUrl(next);
    try {
      const res = await fetch('/api/asset/businesscard/master/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mailShortcutUrl: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || data.error || '서버 저장 실패');
      }
    } catch (error: any) {
      alert(`서버 저장에 실패했습니다.\n${error.message || ''}`);
      return;
    }
    setMailShortcutEditor(null);
  };

  const refreshDeptVendors = async () => {
    try {
      const res = await fetch(
        `/api/asset/businesscard/master/vendors?t=${Date.now()}`,
        { cache: 'no-store' }
      );
      if (!res.ok) return;
      const list = (await res.json().catch(() => [])) as BcVendor[];
      const active = Array.isArray(list)
        ? list.filter((v) => v && (v.isActive === undefined || v.isActive))
        : [];
      setVendors(active);
      if (active.length > 0) {
        setSelectedVendorId((prev) =>
          prev && active.some((v) => v.id === prev) ? prev : active[0].id
        );
      }
    } catch {
      /* ignore */
    }
  };

  // 🚀 필터 변경 시 페이지 리셋
  useEffect(() => {
    setHistoryPage(1);
  }, [yearFilter, monthFilter, nameSearch]);

  useEffect(() => {
    setActionMenu(null);
  }, [historyPage, yearFilter, monthFilter, nameSearch, isHistoryOpen]);

  useEffect(() => {
    if (!actionMenu) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (actionMenuRef.current?.contains(t)) return;
      if (t?.closest?.('[data-action-kebab]')) return;
      setActionMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActionMenu(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [actionMenu]);

  useEffect(() => {
    if (!guideOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (guideRef.current?.contains(t)) return;
      setGuideOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGuideOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [guideOpen]);

  const openActionMenu = (e: React.MouseEvent<HTMLButtonElement>, id: string) => {
    const width = 180;
    const r = e.currentTarget.getBoundingClientRect();
    setActionMenu((prev) =>
      prev?.id === id
        ? null
        : {
            id,
            top: r.bottom + 4,
            left: Math.min(Math.max(12, r.right - width), window.innerWidth - width - 12),
          }
    );
  };

  useEffect(() => {
    if (monthFilter === 'ALL') return;
    if (!availableMonths.includes(monthFilter)) setMonthFilter('ALL');
  }, [availableMonths, monthFilter]);

  const totalHistoryPages = Math.ceil(filteredHistory.length / itemsPerPage) || 1;
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages);
  const paginatedHistory = filteredHistory.slice(
    (safeHistoryPage - 1) * itemsPerPage,
    safeHistoryPage * itemsPerPage
  );
  
  const isReadOnly = formMode === 'VIEW';
  const hqUnits = useMemo(() => {
    const hqs = units.filter((u) => isBusinessCardHqUnit(u) || !u.parent_id);
    if (form.deptHead && !hqs.some((u) => u.unit_name === form.deptHead)) {
      const extra = units.find((u) => u.unit_name === form.deptHead);
      if (extra) return [...hqs, extra];
    }
    return hqs;
  }, [units, form.deptHead]);
  const selectedHeadUnit = units.find((u) => u.unit_name === form.deptHead);
  const childCenterUnits = useMemo(() => {
    const children = selectedHeadUnit
      ? units.filter((u) => u.parent_id === selectedHeadUnit.id && !isBusinessCardHqUnit(u))
      : [];
    if (form.deptName && !children.some((u) => u.unit_name === form.deptName)) {
      const extra = units.find((u) => u.unit_name === form.deptName);
      if (extra) return [...children, extra];
    }
    return children;
  }, [units, selectedHeadUnit, form.deptName]);
  /** 계정 연동 칸(수정 가능하되 회색 바탕) — 라운딩은 lg↔none 중간(md) */
  const syncedFieldCls =
    'w-full p-2 border border-slate-200 rounded-md text-xs font-medium bg-slate-50 text-slate-800 disabled:opacity-60 outline-slate-400';
  /** 직접 입력 칸(로즈 바탕 — 연동 회색과 구분) */
  const manualFieldCls =
    'w-full p-2 border border-rose-300 rounded-md text-xs font-medium bg-rose-50 text-slate-800 disabled:bg-slate-50 disabled:text-slate-400 disabled:border-slate-200 outline-rose-400';
  /** 부서용은 계정연동 없음 → 연동칸도 수동 입력 스타일 */
  const profileFieldCls = isDept ? manualFieldCls : syncedFieldCls;
  const manualLabelCls = 'block text-[10px] font-medium text-rose-700 mb-1';
  /** 연동·수정 불가 (영문 잠금칸과 동일) */
  const lockedLabelCls = 'block text-[10px] font-medium text-slate-400 mb-1';
  const lockedFieldCls =
    'w-full p-2 bg-slate-50 text-slate-500 border border-slate-100 rounded-md text-xs font-medium cursor-not-allowed';

  if (loading) return <LoadingState />;

  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6 p-8 font-sans text-slate-900 pb-24 animate-fade-in">
 
      {/* register 배너 규격 · catalog 색상(blue→indigo) — my-page / dept 동일 높이 */}
      <div className="w-full bg-gradient-to-r from-blue-700 to-indigo-800 rounded-3xl text-white shadow-lg relative overflow-hidden px-6 md:px-8 py-8 min-h-[132px]">
        <div className="absolute right-0 top-0 w-64 h-64 bg-sky-400/15 rounded-full blur-3xl -translate-y-1/3 translate-x-1/4 pointer-events-none" />
        <div className="absolute left-1/4 bottom-0 w-48 h-48 bg-indigo-900/20 rounded-full blur-3xl translate-y-1/2 pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-end md:justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-[10px] font-medium uppercase tracking-widest text-blue-200 mb-2.5">
              BUSINESS CARD PROCESS CENTER
            </h3>
            <h1 className="text-2xl tracking-tight leading-none">
              {isDept ? (
                <>
                  <span className="text-blue-200 font-normal">
                    {activeUser?.dept || loginUser.deptName || '소속 미지정'}
                  </span>
                  <span className="text-white/30 font-normal mx-2.5">|</span>
                  <span className="text-white font-medium">비상근 · 외부 심사원/프로젝트 명함 신청</span>
                </>
              ) : (
                <>
                  <span className="text-blue-200 font-normal">{activeUser?.name || '임직원'} 님</span>
                  <span className="text-white/30 font-normal mx-2.5">|</span>
                  <span className="text-white font-medium">명함 발급 신청 허브</span>
                </>
              )}
            </h1>
            {isDept ? (
              <p className="text-white/70 text-xs mt-3 leading-relaxed max-w-xl">
                부서에서 대행하는 비상근·외부 심사원/프로젝트 명함입니다. 그룹웨어 결재 후 신청해 주세요.
              </p>
            ) : (
              <p className="text-white/70 text-xs mt-3 leading-relaxed max-w-xl">
                WISE 계정정보(성명·소속·직책·직급·이메일)를 불러와 명함 신청에 맞춥니다.
              </p>
            )}
          </div>
          <div className="shrink-0 self-start md:self-end flex flex-wrap items-center justify-end gap-2">
            {isDept && (
              <a
                href={DEFAULT_BC_DEPT_GROUPWARE_URL}
                target="_blank"
                rel="noopener noreferrer"
                title="신청 전 그룹웨어 결재가 필수입니다"
                className="inline-flex items-center gap-1 rounded-xl bg-white/15 border border-white/25 px-3.5 py-2.5 text-[11px] font-medium text-white hover:bg-white/25 hover:border-white/40"
              >
                그룹웨어 결재 바로가기
                <span aria-hidden>↗</span>
              </a>
            )}
            {!isFormOpen ? (
              <button
                type="button"
                disabled={!canEdit}
                title={!canEdit ? '편집 권한 필요' : undefined}
                onClick={() => openNewApplication()}
                className={`group inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl font-medium text-[12px] transition-all duration-200 ${
                  canEdit
                    ? 'bg-amber-200 text-indigo-950 shadow-lg shadow-indigo-950/30 ring-1 ring-amber-100/80 hover:bg-amber-300 hover:text-indigo-950 hover:shadow-xl hover:-translate-y-0.5 active:translate-y-0'
                    : DISABLED_ACTION_BTN
                }`}
              >
                <span className="text-amber-700 group-hover:text-indigo-900 transition-colors">+</span>
                명함신청하기
              </button>
            ) : formMode !== 'NEW' ? (
              <button
                type="button"
                disabled={!canEdit}
                title={!canEdit ? '편집 권한 필요' : undefined}
                onClick={handleResetToNew}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[10px] font-medium tracking-tight border shadow-sm transition-colors ${
                  canEdit
                    ? 'bg-white/15 border-white/25 text-white hover:bg-white/25 hover:border-white/40'
                    : DISABLED_ACTION_BTN
                }`}
              >
                <span>+</span>
                <span>{isDept ? '신규 신청' : '신규 신청 / 정보 동기화'}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {isFormOpen && (
      <form onSubmit={handleFormSubmit} className="bg-white border border-slate-200 rounded-lg p-6 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-100">
          <p className="text-[11px] font-medium text-slate-600">
            현재 모드:{' '}
            <span
              className={
                formMode === 'NEW'
                  ? 'text-indigo-600'
                  : formMode === 'VIEW'
                    ? 'text-slate-800'
                    : 'text-amber-600'
              }
            >
              {formMode === 'NEW' &&
                (isDept ? '신규 발급 신청 (수동 입력)' : '신규 발급 신청 (계정정보 동기화됨)')}
              {formMode === 'VIEW' && '신청 내역 상세 보기 (읽기 전용)'}
              {formMode === 'EDIT' && '신청 내역 정보 수정 중'}
            </span>
          </p>
          <div className="flex items-center gap-2">
            {formMode === 'NEW' && (
              <>
                <button
                  type="button"
                  disabled={history.length === 0}
                  onClick={loadLatestApplicationInfo}
                  title={
                    history.length === 0
                      ? '신청 내역이 없습니다'
                      : isDept
                        ? '대상자 이름으로 최근 신청정보 불러오기'
                        : '최근 신청의 연락처·주소·추가자격 불러오기'
                  }
                  className="text-[10px] font-medium px-3 py-1.5 rounded-md bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-600 hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-rose-50 disabled:hover:text-rose-800"
                >
                  최근 신청정보 불러오기
                </button>
                {!isDept && (
                  <button
                    type="button"
                    onClick={() => openNewApplication()}
                    className="text-[10px] font-medium px-3 py-1.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-600 hover:text-white transition-colors"
                  >
                    🔄 계정정보 다시 동기화
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setIsFormOpen(false);
                setFormMode('NEW');
                setBackupForm(null);
              }}
              className="text-[10px] font-medium px-3 py-1.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 hover:bg-slate-200 transition-colors"
            >
              작성창 접기 ▲
            </button>
          </div>
        </div>

        {isDept && (
          <div className="space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h4 className="text-xs font-medium text-indigo-900 uppercase tracking-widest">
                  시안 선택
                </h4>
                <p className="text-[10px] text-indigo-700/80 mt-0.5">
                  이미지를 클릭하면 크게 볼 수 있습니다. 아래 원형 버튼으로 시안을 선택하세요.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 max-w-xl">
              {BUSINESS_CARD_DEPT_DESIGNS.map((design) => {
                const selected = form.designType === design.id;
                return (
                  <div
                    key={design.id}
                    className={`rounded-lg border bg-white p-2 transition-shadow ${
                      selected
                        ? 'border-indigo-500 ring-2 ring-indigo-500/20 shadow-sm'
                        : 'border-slate-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setDesignPreviewId(design.id)}
                      className="block w-full overflow-hidden rounded-md border border-slate-100 bg-slate-50 hover:border-indigo-200 focus:outline-none focus:ring-2 focus:ring-indigo-400/40"
                      title="클릭하면 앞·뒤 시안을 봅니다"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={design.thumbSrc}
                        alt={`${design.label} 앞면`}
                        className="w-full h-24 object-contain bg-white"
                      />
                    </button>
                    <label
                      className={`mt-2 flex flex-col items-center gap-1 ${
                        isReadOnly ? 'cursor-default' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="radio"
                        name="bc-dept-design"
                        className="h-3.5 w-3.5 accent-indigo-600"
                        checked={selected}
                        disabled={isReadOnly}
                        onChange={() =>
                          setForm((p) => ({ ...p, designType: design.id }))
                        }
                      />
                      <span className="text-[10px] font-medium text-slate-800 text-center leading-tight">
                        {design.label}
                      </span>
                      <span className="text-[9px] text-slate-400 text-center">앞면 · 클릭 시 앞·뒤</span>
                    </label>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        
        {formMode === 'VIEW' && form.adminStatus === '반려' && (
          <div className="p-4 bg-rose-50 border border-rose-200 rounded-lg flex items-start gap-3">
            <span className="text-lg leading-none mt-0.5">⛔</span>
            <div>
              <p className="text-rose-900 text-xs font-medium mb-1">신청이 반려되었습니다. 사유를 확인한 뒤 수정하여 다시 신청해 주세요.</p>
              <p className="text-[11px] font-medium text-rose-700/90">반려 사유: {form.adminMemo || '-'}</p>
            </div>
          </div>
        )}

        {/* 관리자 직접 수정 이력 감지 배너 */}
        {formMode === 'VIEW' && form.isModifiedByAdmin && form.adminStatus !== '반려' && (
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-3">
            <span className="text-lg leading-none mt-0.5">⚠️</span>
            <div>
              <p className="text-amber-900 text-xs font-medium mb-1">관리자 검수 과정에서 정보가 일부 수정되었습니다.</p>
              <p className="text-[11px] font-medium text-amber-700/90">변경 사유: {form.adminMemo}</p>
            </div>
          </div>
        )}

        {/* ── 1. 국문 정보 섹션 ── */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2 border-b-[3px] border-slate-600 pb-1.5">
            <h4 className="text-xs font-medium text-slate-800 uppercase tracking-widest">1. 국문 정보 (Korean Info)</h4>
            <p className="text-[9px] font-medium text-slate-400">
              {isDept ? (
                <>
                  <span className="inline-block w-2.5 h-2.5 rounded-sm bg-rose-50 border border-rose-300 align-middle mr-1" />
                  로즈 = 직접 입력 (계정 연동 없음)
                </>
              ) : (
                <>
                  <span className="inline-block w-2.5 h-2.5 rounded-sm bg-slate-200 border border-slate-300 align-middle mr-1" />
                  회색 = 계정 연동
                  <span className="mx-1.5 text-slate-300">·</span>
                  <span className="inline-block w-2.5 h-2.5 rounded-sm bg-rose-50 border border-rose-300 align-middle mr-1" />
                  로즈 = 직접 입력
                </>
              )}
            </p>
          </div>
          <div className="space-y-3">
            {/* 1행: 이름 > 본부 > 소속(센터) > 직책/직급 */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-x-4 gap-y-3">
              <div>
                <label className="block text-[10px] font-medium text-blue-600 mb-1">성명 *</label>
                <input type="text" required disabled={isReadOnly} value={form.userName} onChange={(e) => handleTextChange('userName', e.target.value)} className={profileFieldCls} />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-blue-600 mb-1">본부 (상위 조직) *</label>
                <select required disabled={isReadOnly} value={form.deptHead} onChange={(e) => handleHeadChange(e.target.value)} className={profileFieldCls}>
                  <option value="">선택</option>
                  {hqUnits.map(u => <option key={`h-${u.id}`} value={u.unit_name}>{u.unit_name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-blue-600 mb-1">센터 (하위 조직)</label>
                <select disabled={isReadOnly || !form.deptHead} value={form.deptName} onChange={(e) => handleSubChange(e.target.value)} className={profileFieldCls}>
                  <option value="">(본부의 하위 센터만 선택)</option>
                  {childCenterUnits.map(u => <option key={`s-${u.id}`} value={u.unit_name}>{u.unit_name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-medium text-blue-600 mb-1">
                  {isDept ? '직함 *' : '직책 / 직급 *'}
                </label>
                <select
                  required={!isDept || !isDeptTitleManual}
                  disabled={isReadOnly}
                  value={isDept ? deptRoleSelectValue : roleSelectValue}
                  onChange={(e) => handleRoleSelect(e.target.value)}
                  className={profileFieldCls}
                >
                  <option value="">선택</option>
                  {isDept ? (
                    <>
                      {deptTitleOptions.map((o) => (
                        <option key={`dept-title-${o.label}`} value={o.label}>
                          {o.label}
                        </option>
                      ))}
                      <option value={BUSINESS_CARD_DEPT_TITLE_MANUAL}>직접 입력</option>
                    </>
                  ) : (
                    <>
                      {visibleDuties.length > 0 && (
                        <optgroup label="직책">
                          {visibleDuties.map((d) => (
                            <option key={`duty-${d.id}`} value={d.label}>{d.label}</option>
                          ))}
                        </optgroup>
                      )}
                      {visibleGrades.length > 0 && (
                        <optgroup label="직급 (직책 없을 때)">
                          {visibleGrades.map((g) => (
                            <option key={`grade-${g.id}`} value={g.label}>{g.label}</option>
                          ))}
                        </optgroup>
                      )}
                    </>
                  )}
                </select>
                {isDept && isDeptTitleManual && !isReadOnly && (
                  <input
                    type="text"
                    required
                    value={form.dutyName}
                    onChange={(e) => {
                      const v = e.target.value;
                      setForm((p) => ({
                        ...p,
                        dutyName: v,
                        gradeName: '',
                        gradeEn: '',
                        title: v,
                      }));
                    }}
                    placeholder="국문 직함 직접 입력"
                    className={`mt-1.5 ${manualFieldCls}`}
                  />
                )}
                <p className="text-[9px] text-slate-400 font-medium mt-1">
                  {isDept
                    ? isDeptTitleManual
                      ? '국문 직함 직접 입력 · 영문 직함은 아래 영문란에 입력'
                      : '선택 시 영문 직함 자동 반영 · 목록에 없으면 직접 입력'
                    : 'Hub 사용자 직책·직급 기준 (직책 우선)'}
                </p>
              </div>
            </div>

            {/* 2행: 추가사항(자격증) — 직접 입력 */}
            <div className="space-y-2 border border-rose-200 rounded-lg p-3 bg-rose-50/50">
              <div className="flex items-center justify-between">
                <label className="block text-[10px] font-medium text-rose-700">추가사항 (자격증 선택)</label>
                {!isReadOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      setForm((p) => ({
                        ...p,
                        additionalQuals: [...p.additionalQuals, ''],
                        additionalQualsEn: [...(p.additionalQualsEn || []), ''],
                      }))
                    }
                    className="px-2.5 py-1 bg-white hover:bg-rose-100 text-rose-800 text-[10px] font-medium rounded-md border border-rose-300 transition-colors"
                  >
                    + 자격증 추가
                  </button>
                )}
              </div>
              {form.additionalQuals.length === 0 && (
                <p className="text-[11px] text-slate-400 italic py-1">추가할 자격사항이 없습니다.</p>
              )}
              {form.additionalQuals.map((qualKo, idx) => {
                const masterNames = qualifications.map((q) => q.nameKo);
                const manualMode = isManualQualValue(qualKo, masterNames);
                const selectValue = manualMode ? MANUAL_QUAL_OPTION : qualKo;
                const manualText = manualMode ? qualDisplayKo(qualKo) : '';
                return (
                <div key={idx} className="flex gap-2 items-center animate-fade-in">
                  {manualMode ? (
                    <input
                      type="text"
                      disabled={isReadOnly}
                      autoFocus={!manualText}
                      value={manualText}
                      onChange={(e) => {
                        const newQuals = [...form.additionalQuals];
                        newQuals[idx] = toManualQualValue(e.target.value);
                        setForm(p => ({ ...p, additionalQuals: newQuals }));
                      }}
                      placeholder="자격증·추가사항을 직접 입력하세요 (목록에 없을 때)"
                      className={`flex-1 min-w-0 ${manualFieldCls}`}
                    />
                  ) : (
                    <select
                      disabled={isReadOnly}
                      value={selectValue}
                      onChange={(e) => {
                        const v = e.target.value;
                        const newQuals = [...form.additionalQuals];
                        const newEns = [...(form.additionalQualsEn || [])];
                        while (newEns.length < newQuals.length) newEns.push('');
                        if (v === MANUAL_QUAL_OPTION) {
                          newQuals[idx] = toManualQualValue('');
                          newEns[idx] = '';
                        } else {
                          newQuals[idx] = v;
                          newEns[idx] = qualifications.find((q) => q.nameKo === v)?.nameEn || '';
                        }
                        setForm(p => ({ ...p, additionalQuals: newQuals, additionalQualsEn: newEns }));
                      }}
                      className={`flex-1 min-w-0 ${manualFieldCls}`}
                    >
                      <option value="">(마스터 표준 자격증 선택)</option>
                      {qualifications.map(q => (
                        <option
                          key={q.id}
                          value={q.nameKo}
                          disabled={form.additionalQuals.some((x, i) => i !== idx && x === q.nameKo)}
                        >
                          {q.nameKo}
                        </option>
                      ))}
                      <option value={MANUAL_QUAL_OPTION}>상단 리스트에 없을때 수동 기재</option>
                    </select>
                  )}
                  {!isReadOnly && (
                    <>
                      {manualMode && (
                        <button
                          type="button"
                          title="목록 선택으로 돌아가기"
                          onClick={() => {
                            const newQuals = [...form.additionalQuals];
                            const newEns = [...(form.additionalQualsEn || [])];
                            while (newEns.length < newQuals.length) newEns.push('');
                            newQuals[idx] = '';
                            newEns[idx] = '';
                            setForm(p => ({ ...p, additionalQuals: newQuals, additionalQualsEn: newEns }));
                          }}
                          className="px-2.5 py-2 bg-slate-100 text-slate-600 rounded-md font-medium text-[10px] hover:bg-slate-200 border border-slate-200 shrink-0 whitespace-nowrap"
                        >
                          목록
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setForm(p => ({
                            ...p,
                            additionalQuals: p.additionalQuals.filter((_, i) => i !== idx),
                            additionalQualsEn: (p.additionalQualsEn || []).filter((_, i) => i !== idx),
                          }));
                        }}
                        className="px-3 py-2 bg-rose-50 text-rose-600 rounded-md font-medium text-xs hover:bg-rose-100 border border-rose-200 shrink-0"
                      >
                        삭제
                      </button>
                    </>
                  )}
                </div>
                );
              })}
            </div>

            {/* 3행: 주소지 ~ 이메일·추가이메일 (주소 칸 축소로 9열) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-9 gap-x-2 gap-y-3">
              <div className="min-w-0">
                <label className={manualLabelCls} title="주소지 선택(국문주소/팩스번호 연동)">
                  주소지 선택(팩스연동) *
                </label>
                <select disabled={isReadOnly} value={form.addressId} onChange={(e) => handleAddressChange(e.target.value)} className={manualFieldCls}>
                  {addresses.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </div>
              <div className="min-w-0">
                <label className={lockedLabelCls} title="우편번호(주소지 선택 연동)">
                  우편번호🔒
                </label>
                <input type="text" readOnly value={form.zipCode} className={lockedFieldCls} />
              </div>
              <div className="min-w-0 sm:col-span-2 xl:col-span-2">
                <label className={lockedLabelCls} title="국문 주소(주소지 선택 연동)">
                  국문 주소🔒
                </label>
                <input type="text" readOnly value={form.addressKo} className={lockedFieldCls} title={form.addressKo} />
              </div>
              <div className="min-w-0">
                <label className={manualLabelCls}>휴대전화 *</label>
                <input
                  type="text"
                  required
                  disabled={isReadOnly}
                  value={form.mobile}
                  onChange={(e) => handleTextChange('mobile', e.target.value)}
                  placeholder="ex.010-0000-0000"
                  className={manualFieldCls}
                />
              </div>
              <div className="min-w-0">
                <label className="block text-[10px] font-medium text-blue-600 mb-1">내선번호 *</label>
                <input type="text" required disabled={isReadOnly} value={form.phone} onChange={(e) => handleTextChange('phone', e.target.value)} placeholder="ex. 02-6973-0000" className={profileFieldCls} />
              </div>
              <div className="min-w-0">
                <label className={lockedLabelCls} title="팩스 번호(주소지 선택 연동)">
                  팩스🔒
                </label>
                <input type="text" readOnly value={form.fax} className={`${lockedFieldCls} font-mono`} />
              </div>
              <div className="min-w-0">
                <label className="block text-[10px] font-medium text-blue-600 mb-1">이메일 *</label>
                <input type="email" required disabled={isReadOnly} value={form.email} onChange={(e) => handleTextChange('email', e.target.value)} className={profileFieldCls} />
              </div>
              <div className="min-w-0">
                <label className="block text-[10px] font-medium text-slate-500 mb-1">추가 이메일</label>
                <input type="email" disabled={isReadOnly} value={form.emailExtra} onChange={(e) => handleTextChange('emailExtra', e.target.value)} placeholder="선택" className={manualFieldCls} />
              </div>
            </div>
          </div>
        </div>

        {/* ── 2. 영문 정보 섹션 ── */}
        <div className="space-y-3 pt-2">
          <h4 className="text-xs font-medium text-slate-800 uppercase tracking-widest border-b-[3px] border-slate-600 pb-1.5 flex items-center justify-between">
            <span>2. 영문 정보 (English Info)</span>
            <span className="text-[9px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md font-medium">국문 연동 · 국제번호 변환 ⚡</span>
          </h4>
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-x-4 gap-y-3">
              <div>
                <label className="block text-[10px] font-medium text-blue-600 mb-1">영문 성명</label>
                <input type="text" disabled={isReadOnly} value={form.userNameEn} onChange={(e) => setForm({ ...form, userNameEn: e.target.value })} className={profileFieldCls} />
              </div>
              <div>
                <label className={lockedLabelCls}>영문 본부 (상위 조직)🔒</label>
                <input type="text" readOnly value={form.deptHeadEn} className={lockedFieldCls} />
              </div>
              <div>
                <label className={lockedLabelCls}>영문 센터 (하위 조직)🔒</label>
                <input type="text" readOnly value={form.deptNameEn} className={lockedFieldCls} />
              </div>
              <div>
                {isDept && isDeptTitleManual ? (
                  <>
                    <label className={manualLabelCls}>영문 직함 *</label>
                    <input
                      type="text"
                      required
                      disabled={isReadOnly}
                      value={form.titleEn || form.dutyEn || ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        setForm((p) => ({
                          ...p,
                          dutyEn: v,
                          titleEn: v,
                        }));
                      }}
                      placeholder="영문 직함 직접 입력"
                      className={manualFieldCls}
                    />
                    <p className="text-[9px] text-slate-400 font-medium mt-1">국문 직접입력에 대응하는 영문</p>
                  </>
                ) : (
                  <>
                    <label className={lockedLabelCls}>
                      {isDept ? '영문 직함🔒' : '영문 직책/직급🔒'}
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={form.titleEn || form.dutyEn || form.gradeEn}
                      className={lockedFieldCls}
                    />
                    <p className="text-[9px] text-slate-400 font-medium mt-1">
                      {isDept ? '국문 직함 선택 시 자동 반영' : '사용자 계정정보 영문값'}
                    </p>
                  </>
                )}
              </div>
            </div>

            <div className="space-y-2 border border-slate-200 rounded-lg p-3 bg-slate-50/60">
              <label className="block text-[10px] font-medium text-slate-500">
                영문 추가사항{' '}
                <span className="font-medium text-slate-400">(마스터 자동 연동 · 국문 수동 기재 시에만 입력)</span>
              </label>
              {form.additionalQuals.length === 0 && (
                <p className="text-[11px] text-slate-400 italic py-1">추가된 영문 자격사항이 없습니다.</p>
              )}
              {form.additionalQuals.map((qualKo, idx) => {
                const masterNames = qualifications.map((q) => q.nameKo);
                const manualMode = isManualQualValue(qualKo, masterNames);
                const masterEn = qualifications.find(q => q.nameKo === qualKo)?.nameEn || '';
                const enValue = manualMode
                  ? String(form.additionalQualsEn?.[idx] || '')
                  : masterEn;
                return (
                  <div key={idx} className="flex gap-2 animate-fade-in">
                    <input
                      type="text"
                      readOnly={!manualMode || isReadOnly}
                      disabled={!manualMode ? true : isReadOnly}
                      value={enValue}
                      onChange={(e) => {
                        if (!manualMode) return;
                        const newEns = [...(form.additionalQualsEn || [])];
                        while (newEns.length < form.additionalQuals.length) newEns.push('');
                        newEns[idx] = e.target.value;
                        setForm((p) => ({ ...p, additionalQualsEn: newEns }));
                      }}
                      placeholder={
                        manualMode
                          ? '영문 자격증명을 직접 입력하세요'
                          : '(국문 마스터 선택 시 자동 연동)'
                      }
                      className={
                        manualMode && !isReadOnly
                          ? manualFieldCls
                          : lockedFieldCls
                      }
                    />
                  </div>
                );
              })}
            </div>

            {/* 영문 주소 ~ 영문 이메일·추가이메일 (국문 3행과 동일 밀도) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-9 gap-x-2 gap-y-3">
              <div className="min-w-0 sm:col-span-2 xl:col-span-4">
                <label className={lockedLabelCls}>영문 주소🔒</label>
                <input type="text" readOnly value={form.addressEn} className={`${lockedFieldCls} font-mono`} title={form.addressEn} />
              </div>
              <div className="min-w-0">
                <label className={lockedLabelCls}>영문 휴대전화🔒</label>
                <input
                  type="text"
                  readOnly
                  value={formatBusinessCardEnNumber('mobile', form.mobile) || stripBusinessCardEnPlus(form.mobileEn) || ''}
                  className={`${lockedFieldCls} font-mono`}
                />
              </div>
              <div className="min-w-0">
                <label className={lockedLabelCls}>영문 전화🔒</label>
                <input
                  type="text"
                  readOnly
                  value={formatBusinessCardEnNumber('phone', form.phone) || stripBusinessCardEnPlus(form.phoneEn) || ''}
                  className={`${lockedFieldCls} font-mono`}
                />
              </div>
              <div className="min-w-0">
                <label className={lockedLabelCls}>영문 팩스🔒</label>
                <input type="text" readOnly value={stripBusinessCardEnPlus(form.faxEn)} className={`${lockedFieldCls} font-mono`} />
              </div>
              <div className="min-w-0">
                <label className={lockedLabelCls}>영문 이메일🔒</label>
                <input type="text" readOnly value={form.emailEn} className={`${lockedFieldCls} font-mono`} />
              </div>
              <div className="min-w-0">
                <label className={lockedLabelCls}>영문 추가 이메일🔒</label>
                <input type="text" readOnly value={form.emailExtraEn || form.emailExtra || ''} className={`${lockedFieldCls} font-mono`} />
              </div>
            </div>
          </div>
        </div>

        {/* 배송지 (제작물 신청과 동일: 전사공통 + 신규검색) — 부서 창구만 */}
        <div className="pt-3 mt-1 border-t-[3px] border-slate-600 space-y-2.5">
          {isDept ? (
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-medium text-slate-600 tracking-widest shrink-0">
                배송지
              </span>
              <button
                type="button"
                disabled={isReadOnly}
                onClick={() => {
                  const active = addresses.filter((a) => a.isActive !== false);
                  if (active.length === 0) {
                    return alert('명함에 등록된 전사 공통 주소가 없습니다.');
                  }
                  if (active.length === 1) {
                    applyShippingCompanyAddress(active[0].id);
                    return;
                  }
                  setShowShipAddrPicker(true);
                }}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[10px] font-medium text-slate-700 hover:border-blue-400 hover:bg-blue-50 transition-colors shadow-sm disabled:opacity-40"
                title="명함 등록 주소"
              >
                전사 공통주소
              </button>
              <button
                type="button"
                disabled={isReadOnly}
                onClick={openShippingPostcode}
                className="px-2.5 py-1.5 bg-slate-900 text-white rounded-lg text-[10px] font-medium hover:bg-slate-800 transition-colors shadow-sm disabled:opacity-40"
                title="우편번호 검색"
              >
                신규 검색
              </button>
              {shipCommonAddrId ? (
                <span className="text-[9px] text-blue-600 font-medium">
                  선택됨: {addresses.find((a) => a.id === shipCommonAddrId)?.label || '-'}
                </span>
              ) : null}
            </div>
            <div className="rounded-xl border border-slate-200 bg-white/80 p-2.5 space-y-2">
              <div className="flex flex-wrap xl:flex-nowrap items-stretch gap-2">
                <div className="flex items-center gap-1.5 shrink-0 w-full sm:w-auto sm:min-w-[7.5rem] bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                  <span className="text-[9px] font-medium text-slate-400 shrink-0">
                    수령인 <span className="text-red-500">*</span>
                  </span>
                  <input
                    type="text"
                    disabled={isReadOnly}
                    placeholder="성명"
                    value={form.receiverName}
                    onChange={(e) => setForm((p) => ({ ...p, receiverName: e.target.value }))}
                    className="min-w-0 w-20 sm:w-24 text-xs font-medium outline-none bg-transparent disabled:opacity-60"
                  />
                </div>
                <div className="flex items-center gap-1.5 shrink-0 w-full sm:w-auto sm:min-w-[9.5rem] bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                  <span className="text-[9px] font-medium text-slate-400 shrink-0">
                    연락처 <span className="text-red-500">*</span>
                  </span>
                  <input
                    type="text"
                    disabled={isReadOnly}
                    placeholder="연락처"
                    value={form.receiverPhone}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        receiverPhone: formatKrPhoneInput(e.target.value),
                      }))
                    }
                    inputMode="numeric"
                    maxLength={13}
                    className="min-w-0 w-28 text-xs font-medium outline-none bg-transparent disabled:opacity-60"
                  />
                </div>
                <div className="flex items-center gap-1.5 shrink-0 bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                  <span className="text-[9px] font-medium text-slate-400">
                    우편 <span className="text-red-500">*</span>
                  </span>
                  <input
                    type="text"
                    readOnly
                    value={form.shippingZipCode}
                    placeholder="자동"
                    className="w-14 font-mono text-center text-xs font-medium text-blue-600 bg-transparent outline-none"
                  />
                </div>
                <div className="flex-[2] min-w-[10rem] h-10 px-3 border border-slate-200 rounded-xl bg-white flex items-center gap-1.5">
                  <span className="text-[9px] font-medium text-slate-400 shrink-0 whitespace-nowrap">
                    도로명 <span className="text-red-500">*</span>
                  </span>
                  <input
                    type="text"
                    disabled={isReadOnly}
                    value={form.shippingAddressRoad}
                    onChange={(e) => {
                      setShipCommonAddrId('');
                      setForm((p) => ({ ...p, shippingAddressRoad: e.target.value }));
                    }}
                    placeholder="불러오기·검색 후 수정 가능"
                    className="min-w-0 flex-1 text-slate-700 text-xs font-medium outline-none bg-transparent disabled:opacity-60"
                  />
                </div>
                <div className="flex items-center gap-1.5 flex-1 min-w-[8rem] max-w-[18rem] bg-white border border-slate-200 rounded-xl px-2.5 h-10">
                  <span className="text-[9px] font-medium text-blue-600 shrink-0">상세</span>
                  <input
                    type="text"
                    disabled={isReadOnly}
                    value={form.shippingAddressDetail}
                    onChange={(e) => {
                      setShipCommonAddrId('');
                      setForm((p) => ({ ...p, shippingAddressDetail: e.target.value }));
                    }}
                    placeholder="동·호수 등"
                    className="min-w-0 flex-1 text-xs font-medium text-slate-800 outline-none bg-transparent disabled:opacity-60"
                  />
                </div>
              </div>
              {(form.receiverName ||
                form.receiverPhone ||
                form.shippingZipCode ||
                form.shippingAddressRoad ||
                form.shippingAddressDetail) && (
                <p className="text-[10px] text-slate-500 font-medium px-0.5 mt-2">
                  미리보기:{' '}
                  {[
                    form.receiverName,
                    form.receiverPhone,
                    form.shippingZipCode ? `(${form.shippingZipCode})` : '',
                    form.shippingAddressRoad,
                    form.shippingAddressDetail,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </p>
              )}
            </div>
          </div>
          ) : null}

          {/* 발주: 수량 + 신청 버튼 반반 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 items-stretch">
            <div
              className={`flex items-center justify-between gap-2.5 px-3 py-1.5 rounded-md border border-indigo-200 bg-indigo-50/60 min-w-0 ${
                isReadOnly ? 'opacity-70' : ''
              }`}
            >
              <p className="text-[10px] font-medium text-indigo-900 whitespace-nowrap">
                발주 수량
                <span className="ml-1.5 font-medium text-indigo-400">1통={sheetsPerPack}장</span>
              </p>
              <div className="flex items-center gap-1 bg-white px-1 py-0.5 rounded-md border border-indigo-200">
                <button
                  type="button"
                  disabled={isReadOnly}
                  onClick={() => setForm({ ...form, quantity: Math.max(1, (form.quantity || 1) - 1) })}
                  className="w-7 h-7 flex items-center justify-center bg-slate-50 border border-slate-200 text-slate-700 text-sm font-medium rounded-md hover:bg-indigo-100 hover:border-indigo-300 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  −
                </button>
                <span className="w-7 text-center font-medium text-indigo-700 text-sm tabular-nums">
                  {form.quantity || 1}
                </span>
                <button
                  type="button"
                  disabled={isReadOnly}
                  onClick={() => setForm({ ...form, quantity: (form.quantity || 1) + 1 })}
                  className="w-7 h-7 flex items-center justify-center bg-slate-50 border border-slate-200 text-slate-700 text-sm font-medium rounded-md hover:bg-indigo-100 hover:border-indigo-300 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  +
                </button>
                <span className="text-[10px] font-medium text-indigo-700 pl-0.5 pr-1">통</span>
              </div>
            </div>

            <div className="min-w-0 flex flex-col justify-center gap-2">
              {formMode === 'NEW' && (
                <button
                  type="submit"
                  disabled={!canEdit}
                  title={!canEdit ? '편집 권한 필요' : undefined}
                  className={`w-full py-2.5 font-medium text-[11px] rounded-md shadow-sm transition-all tracking-widest uppercase ${
                    canEdit
                      ? 'bg-gradient-to-r from-blue-500 to-indigo-600 text-white hover:from-blue-600 hover:to-indigo-700'
                      : DISABLED_ACTION_BTN
                  }`}
                >
                  🚀 명함 원본 데이터 발주 신청
                </button>
              )}

              {formMode === 'VIEW' &&
                (isDept
                  ? !String(form.processDate || '').trim()
                  : form.adminStatus === '대기중' || form.adminStatus === '반려') && (
                <button
                  type="button"
                  disabled={!canEdit}
                  title={!canEdit ? '편집 권한 필요' : undefined}
                  onClick={handleEnableEdit}
                  className={`w-full py-2.5 font-medium text-[11px] rounded-md shadow-sm transition-colors tracking-widest uppercase ${
                    canEdit
                      ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                      : DISABLED_ACTION_BTN
                  }`}
                >
                  📝 신청 정보 수정하기
                </button>
              )}

              {formMode === 'VIEW' &&
                (isDept
                  ? Boolean(String(form.processDate || '').trim())
                  : form.adminStatus !== '대기중' && form.adminStatus !== '반려') && (
                <button
                  type="button"
                  disabled
                  className="w-full py-2.5 bg-slate-200 text-slate-500 font-medium text-[11px] rounded-md shadow-inner cursor-not-allowed tracking-widest uppercase"
                >
                  정보 확인
                </button>
              )}

              {formMode === 'EDIT' && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleCancelEdit}
                    className="py-2.5 bg-slate-200 text-slate-700 font-medium text-[11px] rounded-md shadow-sm hover:bg-slate-300 transition-colors tracking-widest uppercase"
                  >
                    ❌ 변경 취소하기
                  </button>
                  <button
                    type="submit"
                    disabled={!canEdit}
                    title={!canEdit ? '편집 권한 필요' : undefined}
                    className={`py-2.5 font-medium text-[11px] rounded-md shadow-sm transition-colors tracking-widest uppercase ${
                      canEdit
                        ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                        : DISABLED_ACTION_BTN
                    }`}
                  >
                    💾 변경사항 저장하기
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </form>
      )}

      {/* 내역 보관함 테이블 — supplies/dept 동일 접기·펼치기 헤더 */}
      <div className="space-y-2 animate-in fade-in duration-300 slide-in-from-top-4">
        <div className="flex justify-end relative z-[60]" ref={guideRef}>
          <button
            type="button"
            aria-expanded={guideOpen}
            aria-haspopup="dialog"
            onClick={() => setGuideOpen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border shadow-sm transition-colors whitespace-nowrap ${
              guideOpen
                ? 'bg-amber-100 border-amber-300 text-amber-900'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-amber-50 hover:border-amber-200 hover:text-amber-900'
            }`}
          >
            <span aria-hidden>💡</span>
            사용안내
          </button>
          {guideOpen ? (
            <div
              role="dialog"
              aria-label={isDept ? '부서 명함 사용안내' : '명함 신청 사용안내'}
              className="absolute right-0 top-full mt-1.5 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-900 leading-relaxed shadow-lg"
            >
              <p className="text-[10px] font-black text-amber-800 mb-1.5 tracking-tight">
                {isDept ? '부서용 명함 · 사용방법' : '명함 신청 · 사용방법'}
              </p>
              {isDept ? (
                <div className="space-y-3 text-amber-900/95">
                  <ol className="list-decimal pl-3.5 space-y-1.5">
                    <li>별도제작 명함 제작을 위해 그룹웨어 결재부터 진행합니다.</li>
                    <li>
                      <span className="font-black">[명함신청하기]</span> 버튼을 클릭하여 발주 정보를
                      입력합니다.
                    </li>
                    <li>
                      신청내역의 <span className="font-black">[발주서 다운]</span> 정보로 외주사에 발주를
                      요청합니다.
                    </li>
                    <li>
                      발주확정 전 신청내역 수정 및 신청취소(
                      <svg
                        viewBox="0 0 20 20"
                        className="inline-block w-3.5 h-3.5 align-[-2px] text-slate-600"
                        fill="currentColor"
                        aria-label="케밥 메뉴"
                      >
                        <circle cx="10" cy="4.5" r="1.6" />
                        <circle cx="10" cy="10" r="1.6" />
                        <circle cx="10" cy="15.5" r="1.6" />
                      </svg>
                      ) 가 가능합니다.
                    </li>
                    <li>
                      시안확정 및 발주완료시{' '}
                      <span className="font-black">[→시안 · 발주확정하기]</span> 버튼을 클릭합니다.
                    </li>
                    <li>경영기획센터 화면에 해당 기록정보는 공유됩니다.</li>
                  </ol>
                  <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                    <p className="text-[10px] font-black text-amber-800 tracking-tight">*공정상태</p>
                    <ol className="list-decimal pl-3.5 space-y-1">
                      <li>
                        <span className="font-black">발주대기</span>: 부서에서 신청내역 기재 후 시안,
                        발주확정 전 상태
                      </li>
                      <li>
                        <span className="font-black">완료</span>:{' '}
                        <span className="font-black">[→시안 · 발주확정하기]</span> 후 처리일자가 기록된
                        상태
                      </li>
                    </ol>
                  </div>
                  <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                    <p className="text-[10px] font-black text-amber-800 tracking-tight">*권한</p>
                    <ul className="space-y-1 pl-0 list-none">
                      <li>
                        - <span className="font-black">권한부여자</span>:{' '}
                        <span className="inline-flex items-center gap-0.5 text-blue-600 font-medium align-middle">
                          <svg
                            viewBox="0 0 20 20"
                            fill="currentColor"
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden
                          >
                            <path d="M10 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" />
                            <path d="M3.5 16.2c.7-2.4 3.2-4 6.5-4s5.8 1.6 6.5 4a.75.75 0 0 1-.73.95H4.23a.75.75 0 0 1-.73-.95Z" />
                          </svg>
                          부서 담당자
                        </span>
                        를 클릭하여 확인하세요.
                      </li>
                      <li>- 비활성화 버튼은 권한부여자만 클릭 가능합니다.</li>
                      <li>- 권한부여는 시스템 관리자에게 요청바랍니다.</li>
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 text-amber-900/95">
                  <ol className="list-none space-y-1.5 pl-0">
                    <li>
                      <span className="font-black tabular-nums">1.</span>{' '}
                      <span className="font-black">[명함신청하기]</span> 버튼을 클릭하여 신청 정보를
                      입력합니다.
                    </li>
                    <li>
                      <span className="font-black tabular-nums">2.</span> 대기중·반려 상태에서는
                      신청내역 수정 및 신청취소(
                      <svg
                        viewBox="0 0 20 20"
                        className="inline-block w-3.5 h-3.5 align-[-2px] text-slate-600"
                        fill="currentColor"
                        aria-label="케밥 메뉴"
                      >
                        <circle cx="10" cy="4.5" r="1.6" />
                        <circle cx="10" cy="10" r="1.6" />
                        <circle cx="10" cy="15.5" r="1.6" />
                      </svg>
                      ) 가 가능합니다.
                    </li>
                    <li>
                      <span className="font-black tabular-nums">3.</span>{' '}
                      <span className="font-black">[관리자의견]</span> 신청내역에 관리자가 변경한 경우
                      내용을 확인할 수 있습니다.
                    </li>
                    <li>
                      <span className="font-black tabular-nums">4-1.</span>{' '}
                      <span className="font-black">[시안확정]</span> 메일확인요청: 메일로 시안을 확인 후{' '}
                      <span className="font-black">[시안확정]</span>을 최종 확정합니다.
                    </li>
                    <li>
                      <span className="font-black tabular-nums">4-2.</span>{' '}
                      <span className="font-black">[시안확정]</span> 다운로드: 파일을 다운받아 시안을
                      확인 후 <span className="font-black">[시안확정]</span>을 최종 확정합니다.
                    </li>
                  </ol>
                  <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                    <p className="text-[10px] font-black text-amber-800 tracking-tight">*공정상태</p>
                    <ol className="list-decimal pl-3.5 space-y-1">
                      <li>
                        <span className="font-black">신청대기</span>: 관리자의 원문 검수 중 상태
                      </li>
                      <li>
                        <span className="font-black">발주대기</span>: 관리자의 원문 검수완료 및 외주사
                        시안 요청 대기 상태
                      </li>
                      <li>
                        <span className="font-black">시안 검수요청</span>: 외주사로부터 받은 시안의
                        검수를 요청한 상태
                      </li>
                      <li>
                        <span className="font-black">발주완료</span>: 시안 검수 완료 후 최종 발주요청된
                        상태
                      </li>
                      <li>
                        <span className="font-black">수령대기</span>: 명함 배송 후 물품 검수단계
                      </li>
                      <li>
                        <span className="font-black">수령완료</span>: 신청자 명함 수령 완료
                      </li>
                    </ol>
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>

      <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden">
        <div
          className={`p-4 px-6 bg-slate-200/70 flex flex-wrap items-center justify-between gap-4 ${
            isHistoryOpen ? 'border-b border-slate-300' : ''
          }`}
        >
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <button
              type="button"
              onClick={() => setIsHistoryOpen((v) => !v)}
              className="inline-flex items-center gap-2 min-w-0 rounded-lg hover:bg-white/50 px-1.5 py-1 -ml-1.5 transition-colors"
              aria-expanded={isHistoryOpen}
              title={isHistoryOpen ? '내역 접기' : '내역 펼치기'}
            >
              <span
                className={`text-slate-500 text-[10px] font-black transition-transform ${
                  isHistoryOpen ? 'rotate-90' : ''
                }`}
                aria-hidden
              >
                ▶
              </span>
              <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0" />
              <h2 className="text-sm font-black text-slate-800 tracking-tight">
                {isDept
                  ? '부서용 명함 신청 내역 및 실시간 공정 보관함'
                  : '나의 명함 신청 내역 및 실시간 공정 보관함'}
              </h2>
            </button>
            {isDept ? <DeptAssigneeLine editorNames={editorNames} /> : null}
            <span className="inline-flex items-center h-6 text-[10px] font-black px-2.5 rounded-md bg-slate-300/80 text-slate-700 border border-transparent leading-none">
              {filteredHistory.length}건
            </span>
            {!isHistoryOpen && (
              <button
                type="button"
                onClick={() => setIsHistoryOpen(true)}
                className="text-[10px] font-bold text-indigo-600 hover:underline"
              >
                펼치기
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap ml-auto">
            <div className="relative group/filter flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200 shadow-sm">
              <span
                role="tooltip"
                className="pointer-events-none absolute right-0 top-full mt-1.5 z-50 hidden group-hover/filter:block whitespace-nowrap rounded-lg bg-slate-800 px-2.5 py-1.5 text-[10px] font-bold text-white shadow-lg"
              >
                연도 → 월 · 연계필터
              </span>
              <span className="text-[10px] font-medium text-slate-400 uppercase">연도</span>
              <select
                value={yearFilter}
                onChange={(e) => {
                  setYearFilter(e.target.value);
                  setMonthFilter('ALL');
                }}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent"
              >
                <option value="ALL">전체</option>
                {availableYears.map((y) => (
                  <option key={y} value={y}>{y}년</option>
                ))}
              </select>
              <div className="w-px h-3.5 bg-slate-300 mx-0.5" />
              <span className="text-[10px] font-medium text-slate-400 uppercase">월별</span>
              <select
                value={monthFilter}
                onChange={(e) => setMonthFilter(e.target.value)}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent"
              >
                <option value="ALL">전체</option>
                {availableMonths.map((m) => (
                  <option key={m} value={m}>{parseInt(m)}월</option>
                ))}
              </select>
            </div>
            <div className="relative w-36">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[10px] leading-none pointer-events-none">
                👤
              </span>
              <input
                type="text"
                placeholder="대상자 검색..."
                value={nameSearch}
                onChange={(e) => setNameSearch(e.target.value)}
                className="w-full h-[34px] box-border pl-7 pr-3 py-0 bg-white border border-slate-200 rounded-lg text-[11px] font-medium outline-none focus:border-indigo-500 shadow-sm transition-colors placeholder:font-medium"
              />
            </div>
            <button
              type="button"
              disabled={!canEdit}
              title={!canEdit ? '편집 권한 필요' : undefined}
              onClick={() => void handleExportExcel()}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-medium shadow-sm transition-all whitespace-nowrap ${
                canEdit
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : DISABLED_ACTION_BTN
              }`}
            >
              EXCEL 다운로드
            </button>
          </div>
        </div>

        {isHistoryOpen && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse table-fixed">
                <colgroup>
                  <col className="w-12" />
                  {isDept ? (
                    <>
                      {/* 관리번호~처리일자 + 메일바로가기 */}
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col style={{ width: '8.5%' }} />
                      <col className="w-11" />
                    </>
                  ) : (
                    <>
                      <col /><col /><col /><col /><col /><col /><col /><col /><col />
                      <col className="w-11" />
                    </>
                  )}
                </colgroup>
                <thead className="bg-slate-100 text-slate-700 text-[11px] font-medium border-b border-slate-200">
                  <tr>
                    <th className="h-12 px-2 text-center">NO</th>
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      관리번호
                    </th>
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      신청일자
                    </th>
                    {isDept ? (
                      <th className="h-12 px-1.5 text-left leading-tight">신청자</th>
                    ) : null}
                    <th className={`h-12 px-1.5 text-left ${isDept ? 'leading-tight' : ''}`}>
                      {isDept ? '대상자 부서/이름' : '부서 / 이름'}
                    </th>
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      신청내역
                    </th>
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      수량(통)
                    </th>
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      {isDept ? '발주서 다운' : '관리자의견'}
                    </th>
                    {isDept ? (
                      <th className="h-12 px-1.5 text-center leading-tight">메일 바로가기</th>
                    ) : null}
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      {isDept ? '시안 · 발주 확정하기' : '시안확인'}
                    </th>
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      처리일자
                    </th>
                    <th className={`h-12 px-1.5 text-center ${isDept ? 'leading-tight' : 'whitespace-nowrap'}`}>
                      공정상태
                    </th>
                    <th className="h-12 px-0.5 text-center w-11" title="관리액션">
                      <span className="sr-only">관리액션</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-slate-100 text-[11px] font-medium text-slate-700">
                  {paginatedHistory.length === 0 ? (
                    <tr>
                      <td
                        colSpan={isDept ? 13 : 11}
                        className="p-16 text-center text-slate-400 text-[11px]"
                      >
                        조건에 일치하는 신청 내역이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    paginatedHistory.map((row, index) => {
                      const rowNo = filteredHistory.length - ((safeHistoryPage - 1) * itemsPerPage + index);
                      const deptConfirmed = Boolean(
                        isDept && String(row.processDate || '').trim()
                      );
                      /** 부서: 시안·발주확정 전=수정 가능, 확정완료 후=신청정보 확인만 */
                      const isModifiable = isDept
                        ? !deptConfirmed
                        : row.adminStatus === '대기중' || row.adminStatus === '반려';
                      const deptLabel =
                        String(row.deptName || '').trim() ||
                        String(row.deptHead || '').trim() ||
                        '-';
                      const hasProof = Boolean(row.hasProof || row.proofFileName);
                      const hasMailReview = Boolean(
                        row.hasMailReview || row.proofMailReviewedAt
                      );
                      const proofConfirmed = Boolean(row.proofConfirmed || row.proofConfirmedAt);
                      const userStatusLabel = isDept
                        ? deptConfirmed
                          ? '완료'
                          : '발주대기'
                        : formatBusinessCardUserStatusLabel(row.adminStatus, {
                            hasProof,
                            hasMailReview,
                            proofConfirmed,
                            dispatched: Boolean(row.orderDispatched),
                          });
                      const statusClass =
                        userStatusLabel === '완료'
                          ? 'text-slate-800'
                          : row.adminStatus === '지급완료'
                          ? 'text-slate-800'
                          : row.adminStatus === '수령완료'
                            ? 'text-emerald-600'
                            : userStatusLabel === '시안 검수요청'
                              ? 'text-amber-600'
                              : userStatusLabel === '발주완료'
                                ? 'text-indigo-600'
                                : userStatusLabel === '발주대기'
                                  ? 'text-blue-600'
                                  : row.adminStatus === '반려'
                                    ? 'text-red-600'
                                    : 'text-orange-600';

                      return (
                        <tr key={row.id} className="hover:bg-slate-50/50 h-12 transition-colors">
                          <td className="px-2 text-center font-mono text-slate-500 tabular-nums">{rowNo}</td>
                          <td
                            className="px-2 text-center font-mono text-[11px] text-slate-700 tabular-nums whitespace-nowrap"
                            title={row.postNumber || undefined}
                          >
                            {row.postNumber || '-'}
                          </td>
                          <td className="px-2 text-center whitespace-nowrap tabular-nums text-slate-800">{row.applyDate}</td>
                          {isDept ? (
                            <td
                              className="px-2 text-left whitespace-nowrap text-slate-800"
                              title={row.applicantEmail || undefined}
                            >
                              {String(row.applicantName || '').trim() || '-'}
                            </td>
                          ) : null}
                          <td className="px-2 text-left min-w-0" title={[row.deptHead, row.deptName].filter(Boolean).join(' · ')}>
                            <span className="text-[11px] text-slate-500 block truncate">{deptLabel}</span>
                            <span className="text-slate-800 block truncate">{row.userName || '-'}</span>
                          </td>
                          <td className="px-2 text-center">
                            <button
                              type="button"
                              disabled={!canEdit}
                              title={
                                !canEdit
                                  ? '편집 권한 필요'
                                  : isModifiable
                                    ? '신청정보 확인 · 수정'
                                    : '신청정보 확인'
                              }
                              onClick={() => {
                                if (!canEdit) return alertNoEditPermission();
                                handleDetailView(row);
                              }}
                              className={`${TABLE_ACTION_BTN} ${
                                !canEdit
                                  ? DISABLED_ACTION_BTN
                                  : isModifiable
                                    ? 'bg-blue-600 text-white hover:bg-blue-700 border border-transparent'
                                    : 'bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300'
                              }`}
                            >
                              {isModifiable ? '신청정보 확인 · 수정' : '신청정보 확인'}
                            </button>
                          </td>
                          <td className="px-2 text-center font-mono tabular-nums text-slate-900">{row.quantity || 1}</td>
                          <td className="px-2 text-center">
                            <div className="inline-flex flex-col items-center justify-center gap-1 min-w-[6.5rem]">
                              {isDept ? (
                                <button
                                  type="button"
                                  disabled={!canEdit}
                                  title={
                                    !canEdit
                                      ? '편집 권한 필요'
                                      : deptConfirmed
                                        ? '발주완료 후에도 다시 받을 수 있습니다'
                                        : String(row.orderGroupId || '').trim()
                                          ? '발주 묶음 발주서 엑셀 (master/order와 동일)'
                                          : '해당 건 발주서 엑셀 (master/order와 동일 양식)'
                                  }
                                  onClick={() => void handleDeptOrderExcelDownload(row)}
                                  className={`${TABLE_ACTION_BTN} ${
                                    !canEdit
                                      ? 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200'
                                      : deptConfirmed
                                        ? 'bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300'
                                        : 'bg-indigo-600 text-white hover:bg-indigo-700 border border-transparent'
                                  }`}
                                >
                                  📥 발주서 다운
                                </button>
                              ) : null}
                              {row.adminMemo ? (
                                <button
                                  type="button"
                                  onClick={() => setMemoPopupTarget(row)}
                                  className="text-[11px] font-bold text-blue-600 underline hover:text-blue-800"
                                >
                                  내용 확인
                                </button>
                              ) : isDept ? null : (
                                <span className="text-slate-300">-</span>
                              )}
                            </div>
                          </td>
                          {isDept ? (
                            <td className="px-2 text-center">
                              <button
                                type="button"
                                title={
                                  deptConfirmed
                                    ? '발주완료 후에도 메일 양식을 다시 열 수 있습니다'
                                    : '그룹웨어 발송용 메일 양식 열기'
                                }
                                onClick={() => openDeptEmailModal(row)}
                                className={`${TABLE_ACTION_BTN} ${
                                  deptConfirmed
                                    ? 'bg-slate-100 hover:bg-slate-200/80 text-slate-400 border border-slate-200'
                                    : 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-200'
                                }`}
                              >
                                메일 바로가기
                              </button>
                            </td>
                          ) : null}
                          <td className="px-2 text-center">
                            <div className="inline-flex flex-col items-center gap-1">
                              {row.proofConfirmed || row.proofConfirmedAt ? (
                                <span
                                  className="text-[11px] font-medium text-slate-700 whitespace-nowrap"
                                  title={
                                    row.proofConfirmedBy
                                      ? `확정: ${row.proofConfirmedBy}`
                                      : undefined
                                  }
                                >
                                  확정
                                  <span className="text-slate-400 mx-0.5">·</span>
                                  {String(row.proofConfirmedBy || '').startsWith('관리자')
                                    ? '관리자'
                                    : '본인'}
                                </span>
                              ) : hasProof ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleProofDownload(row)}
                                    className={`${TABLE_ACTION_BTN} bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200`}
                                    title={row.proofFileName || '시안 다운로드'}
                                  >
                                    다운로드
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!canEdit}
                                    title={!canEdit ? '편집 권한 필요' : '시안 확정'}
                                    onClick={() => handleProofConfirm(row)}
                                    className={`${TABLE_ACTION_BTN} ${
                                      canEdit
                                        ? 'bg-amber-500 text-white hover:bg-amber-600 border border-transparent'
                                        : DISABLED_ACTION_BTN
                                    }`}
                                  >
                                    시안확정
                                  </button>
                                </>
                              ) : hasMailReview ? (
                                <>
                                  <span
                                    className="text-[11px] font-medium text-amber-700 whitespace-nowrap"
                                    title="관리자가 외주사 시안 메일을 전송했습니다. 메일 확인 후 확정해 주세요."
                                  >
                                    메일확인요청
                                  </span>
                                  <button
                                    type="button"
                                    disabled={!canEdit}
                                    title={!canEdit ? '편집 권한 필요' : '메일 시안 확인 후 확정'}
                                    onClick={() => handleProofConfirm(row)}
                                    className={`${TABLE_ACTION_BTN} ${
                                      canEdit
                                        ? 'bg-amber-500 text-white hover:bg-amber-600 border border-transparent'
                                        : DISABLED_ACTION_BTN
                                    }`}
                                  >
                                    시안확정
                                  </button>
                                </>
                              ) : isDept ? null : (
                                <span className="text-[11px] text-slate-300 font-medium">-</span>
                              )}
                              {isDept ? (
                                String(row.processDate || '').trim() ? (
                                  <span className="inline-flex h-7 items-center text-[11px] font-medium text-slate-800 whitespace-nowrap">
                                    확정완료
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!canEdit}
                                    title={
                                      !canEdit
                                        ? '편집 권한 필요'
                                        : '날짜 선택 후 처리일자에 기록'
                                    }
                                    onClick={() => openDeptDispatchModal(row)}
                                    className={`${TABLE_ACTION_BTN} ${
                                      canEdit
                                        ? 'bg-blue-600 hover:bg-blue-700 text-white border border-transparent'
                                        : DISABLED_ACTION_BTN
                                    }`}
                                  >
                                    →시안 · 발주확정하기
                                  </button>
                                )
                              ) : null}
                            </div>
                          </td>
                          <td className="px-2 text-center whitespace-nowrap tabular-nums text-slate-800">
                            {row.processDate || <span className="text-slate-300">-</span>}
                          </td>
                          <td className="px-2 text-center">
                            <span className={`text-[11px] font-medium whitespace-nowrap ${statusClass}`}>
                              {userStatusLabel}
                            </span>
                            {row.applicantType === '관리자대행' && (
                              <span className="ml-1 text-[11px] font-medium whitespace-nowrap text-slate-900">
                                관리자대행
                              </span>
                            )}
                          </td>
                          <td className="px-0.5 text-center whitespace-nowrap">
                            <button
                              type="button"
                              data-action-kebab
                              title="관리액션"
                              onClick={(e) => {
                                e.stopPropagation();
                                openActionMenu(e, row.id);
                              }}
                              className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                                actionMenu?.id === row.id
                                  ? 'bg-slate-200 text-slate-800'
                                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                              }`}
                            >
                              <svg viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor" aria-hidden>
                                <circle cx="10" cy="4.5" r="1.6" />
                                <circle cx="10" cy="10" r="1.6" />
                                <circle cx="10" cy="15.5" r="1.6" />
                              </svg>
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {filteredHistory.length > 0 && (
              <WindowedPagination
                currentPage={safeHistoryPage}
                totalPages={totalHistoryPages}
                onPageChange={setHistoryPage}
              />
            )}
          </>
        )}
      </div>
      </div>

      {actionMenu &&
        createPortal(
          <div
            ref={actionMenuRef}
            style={{ top: actionMenu.top, left: actionMenu.left }}
            className="fixed z-[500] w-[180px] rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-left"
          >
            {(() => {
              const menuRow = history.find((r) => r.id === actionMenu.id);
              if (!menuRow) return null;
              const canCancel =
                !(isDept && String(menuRow.processDate || '').trim()) &&
                (isDept
                  ? true
                  : menuRow.adminStatus === '대기중' || menuRow.adminStatus === '반려');
              return (
                <button
                  type="button"
                  disabled={!canEdit || !canCancel}
                  className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40 disabled:hover:bg-white whitespace-nowrap"
                  onClick={() => {
                    setActionMenu(null);
                    if (!canEdit) return alertNoEditPermission();
                    if (!canCancel) return;
                    void handleCancelRequest(menuRow.id, menuRow.postNumber);
                  }}
                >
                  신청취소
                </button>
              );
            })()}
          </div>,
          document.body
        )}

      {/* 부서 — 대상자 이름으로 최근 신청정보 불러오기 */}
      {showLoadRecentModal && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-lg shadow-xl w-full max-w-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 className="text-sm font-black text-slate-800 tracking-tight">
                최근 신청정보 불러오기
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowLoadRecentModal(false);
                  setLoadRecentNameQuery('');
                }}
                className="text-slate-400 hover:text-slate-600 font-black text-sm"
              >
                ✕
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-[11px] font-medium text-slate-600 leading-relaxed">
                대상자 이름과 <span className="font-black text-slate-800">완전히 일치</span>하는 신청만
                불러옵니다. (띄어쓰기·공란만 무시 · 부분 검색 없음)
                <br />
                일치하면 해당 인원의 <span className="font-black text-slate-800">가장 최근 신청</span>을
                폼에 채웁니다.
              </p>
              <label className="block space-y-1.5">
                <span className="text-[10px] font-black text-slate-500 uppercase tracking-wide">
                  대상자 이름
                </span>
                <input
                  type="text"
                  autoFocus
                  value={loadRecentNameQuery}
                  onChange={(e) => setLoadRecentNameQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      confirmLoadRecentByName();
                    }
                  }}
                  placeholder="예: 홍길동"
                  className="w-full px-3 py-2.5 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-800 outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-100"
                />
              </label>
            </div>
            <div className="p-3 bg-slate-50 border-t border-slate-100 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowLoadRecentModal(false);
                  setLoadRecentNameQuery('');
                }}
                className="flex-1 py-2.5 bg-white border border-slate-200 text-slate-700 text-xs font-black rounded-lg hover:bg-slate-100 transition-colors"
              >
                취소
              </button>
              <button
                type="button"
                onClick={confirmLoadRecentByName}
                className="flex-1 py-2.5 bg-rose-600 text-white text-xs font-black rounded-lg hover:bg-rose-700 transition-colors"
              >
                불러오기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 관리자 의견(메모) 확인 심플 팝업 컴포넌트 */}
      {memoPopupTarget && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-lg shadow-xl w-full max-w-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 className="text-sm font-black text-slate-800 tracking-tight">📝 관리자 의견</h3>
              <button onClick={() => setMemoPopupTarget(null)} className="text-slate-400 hover:text-slate-600 font-black text-sm">✕</button>
            </div>
            
            <div className="p-5">
              <p className="text-xs text-slate-700 font-bold leading-relaxed bg-slate-50 p-3 rounded-lg border border-slate-100 break-words">
                {memoPopupTarget.adminMemo}
              </p>
              
              <div className="mt-4 pt-3 border-t border-slate-100 flex justify-between items-center text-[10px] text-slate-500 font-black">
                <span>수정자: {memoPopupTarget.adminModifierName || '-'}</span>
                <span>
                  {memoPopupTarget.adminModifiedAt
                    ? formatKSTDateTime(memoPopupTarget.adminModifiedAt)
                    : '-'}
                </span>
              </div>
            </div>

            <div className="p-3 bg-slate-50 border-t border-slate-100">
               <button onClick={() => setMemoPopupTarget(null)} className="w-full py-2.5 bg-slate-800 text-white text-xs font-black rounded-lg hover:bg-slate-900 transition-colors">
                 닫기
               </button>
            </div>
          </div>
        </div>
      )}

      {/* 부서 — master/order와 동일 발주확정일 모달 → 처리일자 반영 */}
      {dispatchModalRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-fade-in backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="border-b border-slate-100 pb-3 space-y-2.5">
              <h3 className="text-base font-medium text-slate-800 flex items-center gap-2">
                <span>📅</span>
                <span>시안확정 · 발주완료일을 기록합니다.</span>
              </h3>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-gradient-to-r from-blue-700 to-indigo-800 px-3.5 py-2.5 shadow-sm">
                <p className="text-[11px] font-medium text-white/90 leading-snug">
                  발주완료 전 결재는 필수입니다
                </p>
                <a
                  href={DEFAULT_BC_DEPT_GROUPWARE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="발주완료 전 그룹웨어 결재가 필수입니다"
                  className="inline-flex items-center gap-1 rounded-xl bg-white/15 border border-white/25 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-white/25 hover:border-white/40 shrink-0"
                >
                  그룹웨어 결재 바로가기
                  <span aria-hidden>↗</span>
                </a>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 p-3.5 border border-slate-200/80 space-y-2">
              {(() => {
                const batchNo = String(dispatchModalRow.orderGroupId || '')
                  .replace(/^BATCH-/, 'PO-BC-')
                  .trim();
                return batchNo ? (
                  <div className="font-mono font-medium text-indigo-700 text-xs sm:text-[13px] break-all leading-snug tracking-tight">
                    {batchNo}
                  </div>
                ) : null;
              })()}
              <div
                className={`flex items-center justify-between text-xs text-slate-600 ${
                  String(dispatchModalRow.orderGroupId || '').trim()
                    ? 'pt-2 border-t border-slate-200/70'
                    : ''
                }`}
              >
                <span className="font-medium text-slate-500">대상:</span>
                <span className="font-medium text-slate-800 truncate max-w-[14rem]" title={dispatchModalRow.userName || ''}>
                  {dispatchModalRow.postNumber || '-'} · {dispatchModalRow.userName || '-'}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-700 leading-snug">
                  날짜(외주업체로 메일 송부한 발주완료일)
                </label>
                <button
                  type="button"
                  onClick={() => setDispatchDateInput(getKSTDateString())}
                  className="text-[11px] font-medium text-blue-600 hover:text-blue-800 hover:underline shrink-0"
                >
                  오늘(Today)로 설정
                </button>
              </div>
              <input
                type="date"
                value={dispatchDateInput}
                onChange={(e) => setDispatchDateInput(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono font-medium text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 shadow-sm"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDispatchModalRow(null)}
                disabled={dispatchSubmitting}
                className="rounded-xl bg-slate-100 hover:bg-slate-200 px-4 py-2 text-xs font-medium text-slate-600 transition-colors"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleDeptConfirmDispatch()}
                disabled={dispatchSubmitting}
                className="rounded-xl bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-medium text-white transition-colors disabled:opacity-50"
              >
                {dispatchSubmitting ? '처리중…' : '처리일자 확정'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 부서 — master/order와 동일 그룹웨어 발송용 메일 양식 */}
      {isDept && isEmailModalOpen && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-[2.5rem] shadow-2xl max-w-4xl w-full p-8 space-y-6">
            <div className="border-b border-slate-100 pb-5 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
              <div className="flex-1">
                <h2 className="text-lg font-medium text-slate-900 flex items-center gap-2">
                  📋 그룹웨어 발송용 메일 양식 미리보기
                </h2>
                <p className="text-xs text-slate-500 font-medium mt-2 leading-relaxed">
                  수신 업체를 선택하면 본문이 자동으로 변경됩니다.
                  <br />
                  복사 후 그룹웨어에 붙여넣으세요. 제목·본문 양식은 설정에서 수정할 수 있습니다.
                  <br />
                  업체 목록은{' '}
                  <span className="text-slate-700">외주발주(master/order)에 등록된 정보</span>와
                  연동됩니다.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                <select
                  value={selectedVendorId}
                  onChange={(e) => setSelectedVendorId(e.target.value)}
                  className="bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-medium py-2.5 px-3 rounded-xl outline-none focus:ring-2 focus:ring-indigo-300 w-48 cursor-pointer"
                >
                  {vendors.map((vendor) => (
                    <option key={vendor.id} value={vendor.id}>
                      {vendor.companyName} ({vendor.managerName})
                    </option>
                  ))}
                  {vendors.length === 0 && <option value="">등록된 업체 없음</option>}
                </select>
                <button
                  type="button"
                  disabled={!canEdit}
                  title={!canEdit ? '편집 권한 필요' : undefined}
                  onClick={() => {
                    if (!canEdit) return alertNoEditPermission();
                    setMailTemplateEditor({
                      subjectTemplate: mailSubjectTemplate,
                      bodyTemplate: mailBodyTemplate,
                    });
                  }}
                  className={`px-4 py-2.5 font-medium text-xs rounded-xl transition-colors whitespace-nowrap shadow-sm ${
                    canEdit
                      ? 'bg-slate-800 text-white hover:bg-slate-900'
                      : DISABLED_ACTION_BTN
                  }`}
                >
                  ⚙️ 양식 설정(Edit)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void refreshDeptVendors();
                    setIsVendorListOpen(true);
                  }}
                  className="px-4 py-2.5 font-medium text-xs rounded-xl transition-colors whitespace-nowrap shadow-sm bg-slate-800 text-white hover:bg-slate-900"
                >
                  ⚙️ 업체 관리
                </button>
              </div>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1.5 ml-1">
                  담당자 이메일
                </label>
                <div className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium text-slate-800 select-all cursor-text">
                  {activeVendor?.email?.trim() || (
                    <span className="text-slate-400">선택한 업체 이메일이 없습니다.</span>
                  )}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1.5 ml-1">
                  메일 제목 (클릭 시 자동 선택)
                </label>
                <div className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium text-slate-800 select-all cursor-text">
                  {getDeptMailPreviewSubject()}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1.5 ml-1">
                  메일 본문 (클릭 시 자동 선택)
                </label>
                <textarea
                  readOnly
                  rows={8}
                  value={getDeptMailPreviewBody()}
                  className="w-full p-4 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium text-slate-700 whitespace-pre-wrap resize-none focus:outline-none select-all cursor-text"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 mt-2 flex-wrap">
              <button
                type="button"
                onClick={() => setIsEmailModalOpen(false)}
                className="px-5 py-2.5 bg-slate-100 font-medium text-xs rounded-xl hover:bg-slate-200 text-slate-700 transition-colors"
              >
                닫기
              </button>
              <button
                type="button"
                onClick={() => void handleDeptCopyMailClipboard()}
                className="px-6 py-2.5 bg-indigo-600 text-white font-medium text-xs rounded-xl hover:bg-indigo-700 shadow-md transition-colors"
              >
                📝 메일·제목·본문 전체 복사하기
              </button>
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={handleDeptOpenMailShortcut}
                  className="px-6 py-2.5 bg-slate-800 text-white font-medium text-xs rounded-l-xl hover:bg-slate-900 shadow-md transition-colors"
                >
                  그룹웨어 메일로 바로가기 ↗
                </button>
                <button
                  type="button"
                  disabled={!canEdit}
                  title={!canEdit ? '편집 권한 필요' : undefined}
                  onClick={() => {
                    if (!canEdit) return alertNoEditPermission();
                    setMailShortcutEditor(mailShortcutUrl || DEFAULT_GROUPWARE_MAIL_SHORTCUT_URL);
                  }}
                  className={`px-3 py-2.5 font-medium text-xs rounded-r-xl shadow-md border-l border-slate-600 ${
                    canEdit
                      ? 'bg-slate-700 text-white hover:bg-slate-600'
                      : DISABLED_ACTION_BTN
                  }`}
                >
                  ⚙ 설정(Edit)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {isDept && mailTemplateEditor && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl space-y-4">
            <div>
              <h3 className="text-base font-medium text-slate-900">명함 메일 양식 설정</h3>
              <p className="mt-2 text-[11px] font-medium leading-relaxed text-slate-500">
                플레이스홀더: {'{{BATCH_NO}}'}(묶음번호), {'{{APPLICANTS}}'}(신청인 이름·통수),{' '}
                {'{{COUNT}}'}(건수), {'{{PACKS}}'}(통수), {'{{VENDOR_NAME}}'}(업체명),{' '}
                {'{{VENDOR_MANAGER}}'}(담당자), {'{{DEPT_NAME}}'}(내 부서명)
              </p>
            </div>
            <div>
              <label className="block text-[10px] font-medium text-slate-500 mb-1">제목 양식</label>
              <input
                type="text"
                value={mailTemplateEditor.subjectTemplate}
                onChange={(e) =>
                  setMailTemplateEditor({
                    ...mailTemplateEditor,
                    subjectTemplate: e.target.value,
                  })
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-indigo-400"
              />
            </div>
            <div>
              <label className="block text-[10px] font-medium text-slate-500 mb-1">본문 양식</label>
              <textarea
                rows={12}
                value={mailTemplateEditor.bodyTemplate}
                onChange={(e) =>
                  setMailTemplateEditor({
                    ...mailTemplateEditor,
                    bodyTemplate: e.target.value,
                  })
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-indigo-400 whitespace-pre-wrap"
              />
            </div>
            <div className="flex justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  setMailTemplateEditor({
                    subjectTemplate: DEFAULT_BC_MAIL_SUBJECT,
                    bodyTemplate: DEFAULT_BC_DEPT_MAIL_BODY,
                  })
                }
                className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-medium text-slate-600"
              >
                기본값 불러오기(Edit)
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setMailTemplateEditor(null)}
                  className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-medium text-slate-600"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeptSaveMailTemplates()}
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white"
                >
                  저장
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {isDept && mailShortcutEditor != null && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 className="text-base font-medium text-slate-900">메일 바로가기 경로 설정</h3>
            <p className="mt-2 text-[11px] font-medium leading-relaxed text-slate-500">
              기본 경로는 그룹웨어 메일 작성 메뉴입니다. 전체 URL을 붙여넣어도{' '}
              <span className="text-slate-700">token·currentemail 등 세션/개인 값은 저장 시 자동 제거</span>
              되고, 메일 작성에 필요한 메뉴 쿼리만 남깁니다.
            </p>
            <input
              type="text"
              value={mailShortcutEditor}
              onChange={(e) => setMailShortcutEditor(e.target.value)}
              className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 outline-none focus:border-indigo-400"
              placeholder={DEFAULT_GROUPWARE_MAIL_SHORTCUT_URL}
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMailShortcutEditor(null)}
                className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-medium text-slate-600"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleDeptSaveMailShortcut()}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white"
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}

      {isDept && isVendorListOpen && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center z-[60] p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-[2.5rem] shadow-2xl max-w-5xl w-full p-8 space-y-6">
            <div className="border-b border-slate-100 pb-4 flex justify-between items-start gap-4">
              <div>
                <h2 className="text-lg font-medium text-slate-900 flex items-center gap-2">
                  ⚙️ 외주업체 연동 목록
                </h2>
                <p className="text-xs text-slate-500 font-medium mt-1 leading-relaxed">
                  <span className="text-slate-700">/asset/businesscard/master/order</span>에서 등록한
                  업체 정보를 그대로 불러옵니다. 신규 등록·수정·삭제는 외주발주 화면에서 진행하세요.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void refreshDeptVendors()}
                className="h-8 px-3 rounded-lg border border-slate-200 bg-white text-[11px] font-medium text-slate-700 hover:bg-slate-50 shrink-0"
              >
                새로고침
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto border border-slate-200 rounded-2xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 text-slate-600 font-medium tracking-widest sticky top-0">
                  <tr>
                    <th className="p-3 pl-4">업체명</th>
                    <th className="p-3">담당자</th>
                    <th className="p-3">이메일</th>
                    <th className="p-3 text-center pr-4">선택</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {vendors.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-8 text-center text-slate-400">
                        등록된 업체가 없습니다. 외주발주에서 먼저 등록해 주세요.
                      </td>
                    </tr>
                  ) : (
                    vendors.map((v) => (
                      <tr
                        key={v.id}
                        className={`hover:bg-slate-50 ${
                          selectedVendorId === v.id ? 'bg-indigo-50/50' : ''
                        }`}
                      >
                        <td className="p-3 pl-4 font-medium text-slate-900">{v.companyName}</td>
                        <td className="p-3">{v.managerName}</td>
                        <td className="p-3 font-mono text-slate-500">{v.email}</td>
                        <td className="p-3 pr-4 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedVendorId(v.id);
                              setIsVendorListOpen(false);
                            }}
                            className="px-2.5 py-1 rounded-md text-[10px] border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                          >
                            이 업체 사용
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setIsVendorListOpen(false)}
                className="px-5 py-2.5 bg-slate-100 font-medium text-xs rounded-xl hover:bg-slate-200 text-slate-700"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

      {showShipAddrPicker && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[80] flex items-center justify-center p-4"
          onClick={() => setShowShipAddrPicker(false)}
        >
          <div
            className="bg-white w-full max-w-lg rounded-2xl border border-slate-200 shadow-2xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-slate-800">전사 공통주소 선택</h3>
              <button
                type="button"
                onClick={() => setShowShipAddrPicker(false)}
                className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 font-medium text-sm hover:bg-slate-200"
              >
                ✕
              </button>
            </div>
            <p className="text-[10px] text-slate-400 font-medium mb-3">(명함 등록 주소)</p>
            <div className="max-h-[50vh] overflow-y-auto space-y-2">
              {addresses
                .filter((a) => a.isActive !== false)
                .map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => applyShippingCompanyAddress(a.id)}
                    className="w-full text-left px-3 py-2.5 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50 transition-colors"
                  >
                    <div className="text-[12px] font-medium text-slate-800">🏢 {a.label}</div>
                    <div className="text-[10px] font-medium text-slate-500 mt-0.5">
                      [{a.zipCode}] {formatCompanyAddressKo(a)}
                    </div>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {designPreviewId && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/55 backdrop-blur-sm p-3 sm:p-4 animate-fade-in"
          onClick={() => setDesignPreviewId(null)}
        >
          <div
            className="relative w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-800 truncate">
                  {resolveBusinessCardDeptDesign(designPreviewId).label}
                </p>
                <p className="text-[10px] text-slate-500">앞면(위) · 뒷면(아래)</p>
              </div>
              <button
                type="button"
                onClick={() => setDesignPreviewId(null)}
                className="shrink-0 rounded-lg px-2 py-1 text-sm font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
              >
                ✕
              </button>
            </div>
            <div className="max-h-[70vh] overflow-auto bg-slate-100 p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={resolveBusinessCardDeptDesign(designPreviewId).previewSrc}
                alt={`${resolveBusinessCardDeptDesign(designPreviewId).label} 앞·뒤`}
                className="mx-auto w-full max-w-md object-contain bg-white rounded-lg shadow-sm"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white px-3 py-2.5">
              <button
                type="button"
                disabled={isReadOnly}
                onClick={() => {
                  if (isReadOnly) return;
                  setForm((p) => ({ ...p, designType: designPreviewId }));
                  setDesignPreviewId(null);
                }}
                className={`rounded-xl px-4 py-2 text-xs font-medium ${
                  isReadOnly
                    ? DISABLED_ACTION_BTN
                    : 'bg-indigo-600 text-white hover:bg-indigo-700'
                }`}
              >
                이 시안 선택
              </button>
              <button
                type="button"
                onClick={() => setDesignPreviewId(null)}
                className="rounded-xl px-4 py-2 text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200"
              >
                닫기
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}