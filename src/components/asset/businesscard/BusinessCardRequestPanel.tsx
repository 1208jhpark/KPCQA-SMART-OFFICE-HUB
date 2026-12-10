'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { getKSTDateString, getKSTNowYearMonth } from '@/utils/dateUtils';
import { resolveInterfaceEditState, isSystemLv1User } from '@/lib/permission-utils';
import {
  BUSINESS_CARD_MASTER_TABS,
  useInterfaceStepTabs,
} from '@/lib/interface-step-tabs';
import BusinessCardAdminApplyModal from '@/components/asset/businesscard/BusinessCardAdminApplyModal';
import { formatBusinessCardEnNumber, stripBusinessCardEnPlus } from '@/lib/businesscard-phone';
import { formatKrPhoneInput } from '@/lib/format-kr-phone';
import { formatBusinessCardAdminStatusLabel } from '@/lib/businesscard-status';
import { formatCompanyAddressKo } from '@/lib/businesscard-seed-addresses';
import { rowMatchesOrgUnit } from '@/lib/org-unit-match';
import WindowedPagination from '@/components/common/WindowedPagination';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';

const MENU_PATH = '/asset/businesscard/master/requests';
const DISABLED_ACTION_BTN =
  'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-70 shadow-none hover:bg-slate-100';

const FOLDER_TABS = [
  { id: 'PENDING' as const, label: '신청검토/개별발주', icon: '⏳', activeClass: 'bg-slate-900 text-white border-slate-900 border-b-white z-10 -mb-px' },
  { id: 'ACCEPTED' as const, label: '묶음취합대기', icon: '📋', activeClass: 'bg-indigo-600 text-white border-indigo-500 border-b-white z-10 -mb-px shadow-sm' },
];
const FOLDER_TAB_IDLE =
  'bg-slate-100 text-slate-400 border-slate-200 border-b-transparent hover:bg-slate-200/80 hover:text-slate-600';

/** 묶음 미지정 접수완료(=묶음발주대기 서류철) 여부 */
function isOrderWaitItem(r: { adminStatus?: string | null; orderGroupId?: string | null; batchId?: string | null }) {
  if (r.orderGroupId || r.batchId) return false;
  return r.adminStatus === '접수완료' || r.adminStatus === '발주완료';
}

interface RequestHistory {
  id: string;
  postNumber: string;
  applyDate: string;
  processDate: string | null;
  userName: string;
  userNameEn: string;
  deptHead: string;
  deptHeadEn: string;
  deptName: string;
  deptNameEn: string;
  unitId?: string | null;
  title: string;
  titleEn: string;
  mobile: string;
  mobileEn: string;
  phone: string;
  phoneEn: string;
  fax: string;
  faxEn: string;
  email: string;
  emailEn: string;
  emailExtra?: string | null;
  emailExtraEn?: string | null;
  additionalKo: string | null;
  additionalEn: string | null;
  addressId?: string | null;
  zipCode: string;
  addressKo: string;
  addressEn: string;
  adminStatus: string; // 🚀 5단계 확장을 위해 string으로 유연성 확보
  isModifiedByAdmin?: boolean; 
  adminMemo?: string | null;   
  quantity: number;
  isArchived?: boolean;
  orderGroupId?: string | null;
  batchId?: string | null;
  applicantType?: string | null;
  applicantName?: string | null;
  applicantEmail?: string | null;
}

interface AddressMaster {
  id: string;
  label: string;
  zipCode: string;
  addressKo: string;
  addressDetailKo?: string;
  addressEn: string;
  fax: string;
  faxEn: string;
  isActive: boolean;
}

interface MasterCode {
  id: string;
  label: string;
  value: string | null;
}

interface UnitItem {
  id: string;
  unit_name: string;
  unit_name_en: string;
  unit_type?: string;
  parent_id: string | null;
  sort_order?: number;
}

function isBoldOrgType(unitType?: string | null) {
  const t = String(unitType || '').trim().toUpperCase();
  return t === 'ORGANIZATION' || t === 'HQ';
}

function flattenUnitsInSortOrder(units: UnitItem[]) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const depthOf = (unit: UnitItem) => {
    let depth = 0;
    let current: UnitItem | undefined = unit;
    const seen = new Set<string>();
    while (current?.parent_id && byId.has(current.parent_id) && !seen.has(current.id)) {
      seen.add(current.id);
      depth += 1;
      current = byId.get(current.parent_id);
    }
    return depth;
  };
  return [...units]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((unit) => ({ ...unit, depth: depthOf(unit) }));
}

function displayDeptName(
  item: { unitId?: string | null; deptName?: string | null },
  units: UnitItem[]
) {
  const uid = String(item.unitId || '').trim();
  if (uid && units.length) {
    const u = units.find((x) => x.id === uid);
    if (u?.unit_name) return u.unit_name;
  }
  return String(item.deptName || '').trim();
}

function itemMatchesOrg(
  item: { unitId?: string | null; deptHead?: string | null; deptName?: string | null },
  orgId: string,
  units: UnitItem[]
) {
  return rowMatchesOrgUnit({
    selectedOrgId: orgId,
    units,
    unitId: item.unitId,
    legacyNames: [item.deptName, item.deptHead],
  });
}

function isBusinessCardHqUnit(unit: { unit_type?: string | null; unit_name?: string | null } | null | undefined) {
  const t = String(unit?.unit_type || '').trim().toUpperCase();
  if (t === 'HQ' || t.startsWith('HQ')) return true;
  const n = String(unit?.unit_name || '').trim();
  return /^hq\b/i.test(n) || /^hq[_-]/i.test(n);
}

export default function BusinessCardRequestPanel() {
  const pathname = usePathname();
  const router = useRouter();
  const tabs = useInterfaceStepTabs(BUSINESS_CARD_MASTER_TABS, '/asset/businesscard/master');
  const [requests, setRequests] = useState<RequestHistory[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [interfaceConfig, setInterfaceConfig] = useState<any>(null);
  const [permissionSummary, setPermissionSummary] = useState<{
    masterName: string;
    accessDesignate: string;
    accessOrg: string;
    accessLevel: string;
    editDesignate: string;
    editLevel: string;
  } | null>(null);

  // 서류철: 신청검수 | 묶음발주대기
  const [activeFolder, setActiveFolder] = useState<'PENDING' | 'ACCEPTED'>('PENDING');
  const [creatingBatch, setCreatingBatch] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;
  const [selectedYear, setSelectedYear] = useState(() => String(getKSTNowYearMonth().year));
  const [selectedMonth, setSelectedMonth] = useState('ALL');
  const [selectedOrg, setSelectedOrg] = useState('ALL');
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const orgMenuRef = useRef<HTMLDivElement>(null);
  const [searchUserQuery, setSearchUserQuery] = useState('');

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [detailTarget, setDetailTarget] = useState<RequestHistory | null>(null);

  const [isRequestEditing, setIsRequestEditing] = useState(false);
  const [requestEditForm, setRequestEditForm] = useState<RequestHistory | null>(null);
  const [adminMemoInput, setAdminMemoInput] = useState('');
  const [rejectTarget, setRejectTarget] = useState<RequestHistory | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [savingReject, setSavingReject] = useState(false);
  const [actionMenu, setActionMenu] = useState<{ id: string; top: number; left: number } | null>(
    null
  );
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  /** 사용안내 팝오버 */
  const [guideOpen, setGuideOpen] = useState(false);
  const guideRef = useRef<HTMLDivElement | null>(null);

  const [isAddressModalOpen, setIsAddressModalOpen] = useState(false);
  const [addresses, setAddresses] = useState<AddressMaster[]>([]); 
  const [newAddress, setNewAddress] = useState<Partial<AddressMaster>>({});
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [editAddressForm, setEditAddressForm] = useState<Partial<AddressMaster>>({});

  const [isQualModalOpen, setIsQualModalOpen] = useState(false);
  const [qualifications, setQualifications] = useState<any[]>([]);
  const [newQual, setNewQual] = useState({ nameKo: '', nameEn: '' });
  const [editingQualId, setEditingQualId] = useState<string | null>(null);
  const [editQualForm, setEditQualForm] = useState({ nameKo: '', nameEn: '' });

  const [sheetsPerPack, setSheetsPerPack] = useState(200);
  const [savingSheets, setSavingSheets] = useState(false);
  const [duties, setDuties] = useState<MasterCode[]>([]);
  const [grades, setGrades] = useState<MasterCode[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [isAdminApplyOpen, setIsAdminApplyOpen] = useState(false);

  const canEditMaster = useMemo(
    () => resolveInterfaceEditState(currentUser, interfaceConfig).isEditor,
    [currentUser, interfaceConfig]
  );
  const { editorNames } = useDeptAssignees(MENU_PATH);
  /** 신청 영구삭제(LV_1) — 시스템 역할만 (메뉴 Master 제외) */
  const isLV1 = useMemo(() => isSystemLv1User(currentUser), [currentUser]);
  const alertNoEditPermission = () => alert('편집 권한이 없습니다.');
  const [deletingBulk, setDeletingBulk] = useState(false);
  /** 명함 my-page와 동일: 직책 '팀원' / 직급 '원장'·'부원장' 숨김 */
  const visibleDuties = useMemo(
    () =>
      duties.filter((d) => {
        const label = String(d.label || '').trim();
        if (label === '팀원') return false;
        return true;
      }),
    [duties]
  );
  const visibleGrades = useMemo(
    () =>
      grades.filter((g) => {
        const label = String(g.label || '').trim();
        if (label === '원장' || label === '부원장') return false;
        return true;
      }),
    [grades]
  );

  const fetchAddresses = async () => {
    try {
      const res = await fetch(`/api/asset/businesscard/master/addresses?t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setAddresses(Array.isArray(data) ? data : []);
        return;
      }
      setAddresses([]);
    } catch {
      setAddresses([]);
    }
  };

  const fetchQualifications = async () => {
    try {
      const res = await fetch(`/api/asset/businesscard/master/qualifications?t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setQualifications(Array.isArray(data) ? data : []);
        return;
      }
      setQualifications([]);
    } catch {
      setQualifications([]);
    }
  };

  const openQualModal = async () => {
    await fetchQualifications();
    setIsQualModalOpen(true);
  };

  const openAddressModal = async () => {
    await fetchAddresses();
    setIsAddressModalOpen(true);
  };

  const handleRestoreSeedQualifications = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (
      !confirm(
        '시드 기본 자격사항 중 없거나 미사용인 항목만 다시 채웁니다.\n이미 있는 항목의 국문·영문명은 변경되지 않습니다. 계속할까요?'
      )
    ) {
      return;
    }
    try {
      const res = await fetch('/api/asset/businesscard/master/qualifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore-seeds' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return alert(data.message || '시드 자격사항 복구 실패');
      alert(data.message || '시드 자격사항 복구 완료');
      await fetchQualifications();
    } catch {
      alert('시드 자격사항 복구 중 오류가 발생했습니다.');
    }
  };

  const handleRestoreSeedAddresses = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (
      !confirm(
        '시드 기본 주소/팩스 중 없거나 미사용인 항목만 다시 채웁니다.\n이미 있는 항목의 주소·팩스는 변경되지 않습니다. 계속할까요?'
      )
    ) {
      return;
    }
    try {
      const res = await fetch('/api/asset/businesscard/master/addresses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore-seeds' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return alert(data.message || '시드 주소 복구 실패');
      alert(data.message || '시드 주소 복구 완료');
      await fetchAddresses();
    } catch {
      alert('시드 주소 복구 중 오류가 발생했습니다.');
    }
  };

  const fetchSheetsPerPack = async () => {
    const res = await fetch(`/api/asset/businesscard/master/settings?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      const n = Number(data?.sheetsPerPack);
      if (Number.isFinite(n) && n > 0) setSheetsPerPack(Math.round(n));
      // 직책·직급: /admin/users SystemConfig 옵션
      if (Array.isArray(data?.duties)) {
        setDuties(
          data.duties
            .filter((o: any) => o?.label)
            .map((o: any, i: number) => ({
              id: `duty-${i}-${o.label}`,
              label: String(o.label),
              value: String(o.value ?? ''),
            }))
        );
      }
      if (Array.isArray(data?.grades)) {
        setGrades(
          data.grades
            .filter((o: any) => o?.label)
            .map((o: any, i: number) => ({
              id: `grade-${i}-${o.label}`,
              label: String(o.label),
              value: String(o.value ?? ''),
            }))
        );
      }
    }
  };

  const fetchUnits = async () => {
    const res = await fetch(`/api/admin/units?active=true&t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) setUnits(await res.json());
  };

  const saveSheetsPerPack = async () => {
    if (!canEditMaster) return alert('1통당 장수 수정 권한이 없습니다.');
    const n = Math.max(1, Math.min(9999, Math.round(Number(sheetsPerPack) || 200)));
    setSavingSheets(true);
    try {
      const res = await fetch('/api/asset/businesscard/master/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sheetsPerPack: n }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || data.error || data.detail || '1통당 장수 저장에 실패했습니다.');
        return;
      }
      setSheetsPerPack(Number(data.sheetsPerPack) || n);
      alert(`저장했습니다. 신청 화면에 1통=${data.sheetsPerPack || n}장으로 표시됩니다.`);
    } finally {
      setSavingSheets(false);
    }
  };

  const fetchRequests = async () => {
    try {
      setLoading(true);
      const ts = Date.now();
      const [reqRes, meRes, ifRes, summaryRes] = await Promise.all([
        fetch(`/api/asset/businesscard/master/requests?t=${ts}`, { cache: 'no-store' }).catch(
          () => null
        ),
        fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }).catch(() => null),
        fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' }).catch(() => null),
        fetch(`/api/admin/interface/summary?path=${encodeURIComponent(MENU_PATH)}&t=${ts}`, {
          cache: 'no-store',
        }).catch(() => null),
      ]);

      let meUser: any = null;
      if (meRes && meRes.ok) {
        meUser = await meRes.json();
        setCurrentUser(meUser);
      }

      let nextInterface: any = null;
      if (ifRes && ifRes.ok) {
        const interfaces = await ifRes.json();
        nextInterface = Array.isArray(interfaces)
          ? interfaces.find(
              (m: any) =>
                m.path === MENU_PATH || m.path?.includes('/businesscard/master/requests')
            )
          : null;
        setInterfaceConfig(nextInterface || null);
      } else {
        setInterfaceConfig(null);
      }

      const canHealOrphans = resolveInterfaceEditState(meUser, nextInterface).isEditor;

      if (reqRes && reqRes.ok) {
        const data = await reqRes.json();
        // 부서용은 master/order 전용 — requests 목록에서 제외
        const list = (Array.isArray(data) ? data : []).filter(
          (r: any) => String(r.applicantType || '').trim() !== '부서'
        );
        const orphans = list.filter((r: any) => r.adminStatus === '발주완료' && !r.orderGroupId);
        if (canHealOrphans && orphans.length > 0) {
          await Promise.all(
            orphans.map((r: any) =>
              fetch('/api/asset/businesscard/master/requests', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: r.id, adminStatus: '접수완료' }),
              }).catch(() => null)
            )
          );
          setRequests(
            list.map((r: any) =>
              orphans.some((o: any) => o.id === r.id) ? { ...r, adminStatus: '접수완료' } : r
            )
          );
        } else {
          setRequests(list);
        }
      }
      if (summaryRes && summaryRes.ok) setPermissionSummary(await summaryRes.json());
      else setPermissionSummary(null);
    } catch (error) {
      // HMR·이탈 중 TypeError("Failed to fetch")는 Next 오버레이로 올리지 않음
      const msg = error instanceof Error ? error.message : String(error);
      if (msg !== 'Failed to fetch' && msg !== 'network error') {
        console.error('데이터 로드 실패:', error);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRequests();
    fetchAddresses(); 
    fetchQualifications();
    fetchSheetsPerPack();
    fetchUnits();
  }, []);

  // 🚀 [핵심] 보관함으로 간 데이터(isArchived)는 메인 리스트에서 원천 차단!
  const activeRequests = requests.filter(r => !r.isArchived);

  const availableYears = useMemo(() => {
    const kstYear = String(getKSTNowYearMonth().year);
    const years = activeRequests
      .map((r) => String(r.applyDate || '').substring(0, 4))
      .filter((y) => y.length === 4);
    return Array.from(new Set([kstYear, ...years])).sort((a, b) => b.localeCompare(a));
  }, [activeRequests]);

  const afterYearList = useMemo(() => {
    if (selectedYear === 'ALL') return activeRequests;
    return activeRequests.filter((r) => String(r.applyDate || '').startsWith(selectedYear));
  }, [activeRequests, selectedYear]);

  const availableMonths = useMemo(() => {
    const months = afterYearList
      .map((r) => String(r.applyDate || '').substring(5, 7))
      .filter(Boolean);
    return Array.from(new Set(months)).sort((a, b) => a.localeCompare(b));
  }, [afterYearList]);

  const afterPeriodList = useMemo(() => {
    if (selectedMonth === 'ALL') return afterYearList;
    return afterYearList.filter((r) => String(r.applyDate || '').substring(5, 7) === selectedMonth);
  }, [afterYearList, selectedMonth]);

  const orgOptions = useMemo(() => flattenUnitsInSortOrder(units), [units]);
  const organizationUnit = useMemo(
    () => orgOptions.find((u) => String(u.unit_type || '').trim().toUpperCase() === 'ORGANIZATION') || null,
    [orgOptions]
  );
  const selectedOrgUnit =
    orgOptions.find((u) => u.id === selectedOrg) || (selectedOrg === 'ALL' ? organizationUnit : null) || null;

  useEffect(() => {
    if (selectedOrg !== 'ALL' || !organizationUnit) return;
    setSelectedOrg(organizationUnit.id);
  }, [selectedOrg, organizationUnit]);

  useEffect(() => {
    if (!orgMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (orgMenuRef.current && !orgMenuRef.current.contains(e.target as Node)) setOrgMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOrgMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [orgMenuOpen]);

  // 서류철 배지 카운트 — 제작물 dept-master/order와 동일: 신청검수=대기중, 묶음발주대기=접수완료(미묶음)
  const folderCounts = {
    pending: activeRequests.filter((r) => r.adminStatus === '대기중').length,
    accepted: activeRequests.filter((r) => isOrderWaitItem(r)).length,
  };

  const statusFiltered = afterPeriodList.filter((r) => {
    if (activeFolder === 'ACCEPTED') return isOrderWaitItem(r);
    return r.adminStatus === '대기중';
  });

  const q = searchUserQuery.trim().toLowerCase();
  const filteredRequests = statusFiltered.filter((r) => {
    if (!itemMatchesOrg(r, selectedOrg, units)) return false;
    if (q && !String(r.userName || '').toLowerCase().includes(q)) return false;
    return true;
  });

  useEffect(() => {
    setCurrentPage(1);
    setSelectedIds(new Set());
    setActionMenu(null);
  }, [activeFolder, selectedYear, selectedMonth, selectedOrg, searchUserQuery]);

  useEffect(() => {
    if (!actionMenu) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (actionMenuRef.current?.contains(t)) return;
      if ((e.target as HTMLElement | null)?.closest?.('[data-action-kebab]')) return;
      setActionMenu(null);
    };
    const onWin = () => setActionMenu(null);
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('scroll', onWin, true);
    window.addEventListener('resize', onWin);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('scroll', onWin, true);
      window.removeEventListener('resize', onWin);
    };
  }, [actionMenu]);

  useEffect(() => {
    setActionMenu(null);
  }, [currentPage]);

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
    if (!canEditMaster) return alertNoEditPermission();
    const width = 220;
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
  
  const totalPages = Math.ceil(filteredRequests.length / itemsPerPage) || 1;
  const paginatedRequests = filteredRequests.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      const allPageIds = paginatedRequests.map(r => r.id);
      setSelectedIds(new Set([...selectedIds, ...allPageIds]));
    } else {
      const nextSet = new Set(selectedIds);
      paginatedRequests.forEach(r => nextSet.delete(r.id));
      setSelectedIds(nextSet);
    }
  };

  const handleSelectRow = (id: string) => {
    const nextSet = new Set(selectedIds);
    if (nextSet.has(id)) nextSet.delete(id);
    else nextSet.add(id);
    setSelectedIds(nextSet);
  };

  const handleApprove = async (id: string, postNumber: string) => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!confirm(`[${postNumber}] 묶음취합으로 이동할까요?`)) return;
    const todayStr = getKSTDateString();
    try {
      const res = await fetch(`/api/asset/businesscard/master/requests`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, adminStatus: '접수완료', processDate: todayStr })
      });
      if (res.ok) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setActiveFolder('ACCEPTED');
        fetchRequests();
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.message || '묶음취합대기 이동에 실패했습니다.');
      }
    } catch (err) {
      alert("서버 연결 실패");
    }
  };

  const handleCancelAccept = async (id: string, postNumber: string) => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!confirm(`[${postNumber}] 묶음발주 대기열에서 제외하고 신청검토로 되돌릴까요?`)) return;
    try {
      const res = await fetch('/api/asset/businesscard/master/requests', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, adminStatus: '대기중', processDate: null, batchId: null }),
      });
      if (res.ok) {
        alert('신청검토 서류철로 되돌렸습니다.');
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        fetchRequests();
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.message || '신청검토 복귀에 실패했습니다.');
      }
    } catch {
      alert('서버 연결 실패');
    }
  };

  const createOrderBatch = async (targets: RequestHistory[]) => {
    if (targets.length === 0) throw new Error('발주 처리할 명함이 없습니다.');
    const dayKey = getKSTDateString().replace(/-/g, '');
    const idPrefix = `PO-BC-${dayKey}-`;
    const ts = Date.now();
    // 미보관 + 보관함 모두 조회 — 같은 날 발주번호 충돌 방지 (보관 이관 시 번호는 그대로 유지됨)
    const [activeRes, archivedRes] = await Promise.all([
      fetch(`/api/asset/businesscard/master/order?t=${ts}`, { cache: 'no-store' }),
      fetch(`/api/asset/businesscard/master/order?isArchived=true&t=${ts}`, { cache: 'no-store' }),
    ]);
    const [activeData, archivedData] = await Promise.all([
      activeRes.ok ? activeRes.json() : [],
      archivedRes.ok ? archivedRes.json() : [],
    ]);
    const allBatches = [
      ...(Array.isArray(activeData) ? activeData : []),
      ...(Array.isArray(archivedData) ? archivedData : []),
    ];
    let maxSeq = 0;
    for (const b of allBatches) {
      const id = String(b?.id || '');
      if (!id.includes(dayKey)) continue;
      const m = id.match(/-(\d+)$/);
      if (!m) continue;
      maxSeq = Math.max(maxSeq, parseInt(m[1], 10) || 0);
    }
    const batchId = `${idPrefix}${String(maxSeq + 1).padStart(2, '0')}`;
    const distinctDepts = Array.from(new Set(targets.map((t) => t.deptHead))).join(', ');

    const res = await fetch('/api/asset/businesscard/master/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: batchId,
        orderDate: getKSTDateString(),
        totalCount: targets.length,
        deptHeadGroup: distinctDepts || '전사종합',
        status: '발주완료',
        itemIds: targets.map((t) => t.id),
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || errData.message || 'DB 묶음 생성 실패');
    }
    return batchId;
  };

  const handleCreateBatch = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (selectedIds.size === 0) return alert('⚠️ 발주 처리할 명함을 선택해 주세요.');
    const targets = requests.filter((r) => selectedIds.has(r.id) && isOrderWaitItem(r));
    if (targets.length === 0) return alert('⚠️ 발주 처리할 명함을 선택해 주세요.');

    setCreatingBatch(true);
    try {
      await createOrderBatch(targets);
      setSelectedIds(new Set());
      alert('🚀 발주 묶음이 생성되었습니다. 외주발주 탭으로 이동합니다.');
      router.push('/asset/businesscard/master/order');
    } catch (error: any) {
      console.error(error);
      alert(`❌ 발주 처리 실패: ${error.message}`);
    } finally {
      setCreatingBatch(false);
    }
  };

  /** 신청검수(대기중) → 접수완료 후 바로 개별발주(외주발주 탭) */
  const handleDirectSingleOrder = async (row: RequestHistory) => {
    if (!canEditMaster) return alertNoEditPermission();
    if (row.adminStatus !== '대기중') return;
    if (
      !confirm(
        `[${row.postNumber}] 개별발주 처리할까요?\n확인 후 발주진행/명세서 검수로 이관됩니다.`
      )
    ) {
      return;
    }

    setActionBusyId(row.id);
    setCreatingBatch(true);
    try {
      const todayStr = getKSTDateString();
      const approveRes = await fetch('/api/asset/businesscard/master/requests', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, adminStatus: '접수완료', processDate: todayStr }),
      });
      if (!approveRes.ok) {
        const data = await approveRes.json().catch(() => ({}));
        alert(data.message || '검수 확정에 실패했습니다.');
        return;
      }
      await createOrderBatch([{ ...row, adminStatus: '접수완료' }]);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
      router.push('/asset/businesscard/master/order');
    } catch (error: any) {
      console.error(error);
      alert(`❌ 개별발주 실패: ${error.message}`);
    } finally {
      setActionBusyId(null);
      setCreatingBatch(false);
    }
  };

  const handleRejectSubmit = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!rejectTarget) return;
    const reason = rejectReason.trim();
    if (!reason) return alert('반려 사유를 입력해 주세요.');
    setSavingReject(true);
    try {
      const res = await fetch('/api/asset/businesscard/master/requests', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: rejectTarget.id,
          adminStatus: '반려',
          processDate: getKSTDateString(),
          adminMemo: reason,
          isModifiedByAdmin: true,
          adminModifierName: currentUser?.name || currentUser?.email || '',
          adminModifiedAt: new Date().toISOString(),
        }),
      });
      if (res.ok) {
        alert(`[${rejectTarget.postNumber}] 반려 처리했습니다.`);
        setRejectTarget(null);
        setRejectReason('');
        fetchRequests();
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.message || '반려 처리에 실패했습니다.');
      }
    } catch {
      alert('서버 연결 실패');
    } finally {
      setSavingReject(false);
    }
  };

  const handleCancelProxy = async (row: RequestHistory) => {
    if (!canEditMaster) return alertNoEditPermission();
    if (row.applicantType !== '관리자대행') return;
    if (!confirm(`[${row.postNumber}] ${row.userName} 님 대행 신청을 취소하시겠습니까?\n대장과 대상자 마이페이지에서 삭제됩니다.`)) return;
    try {
      const res = await fetch(`/api/asset/businesscard/master/requests?id=${encodeURIComponent(row.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        alert(`[${row.postNumber}] 대행 신청을 취소했습니다.`);
        fetchRequests();
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.message || '취소 처리에 실패했습니다.');
      }
    } catch {
      alert('서버 연결 실패');
    }
  };

  const handleBulkDeleteLv1 = async () => {
    if (!isLV1) return alert('삭제는 LV_1만 가능합니다.');
    if (deletingBulk) return;
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return alert('삭제할 신청을 체크박스로 선택해 주세요.');
    const folderLabel = activeFolder === 'PENDING' ? '신청검토/개별발주' : '묶음취합대기';
    if (
      !confirm(
        `경고: 선택한 ${ids.length}건(${folderLabel})을 영구 삭제하시겠습니까?\n대상자 마이페이지 내역에서도 함께 삭제됩니다.`
      )
    ) {
      return;
    }

    setDeletingBulk(true);
    let ok = 0;
    let fail = 0;
    try {
      for (const id of ids) {
        const res = await fetch(
          `/api/asset/businesscard/master/requests?id=${encodeURIComponent(id)}&purge=1`,
          { method: 'DELETE' }
        );
        if (res.ok) ok += 1;
        else fail += 1;
      }
      alert(
        fail > 0
          ? `삭제 완료 ${ok}건 / 실패 ${fail}건`
          : `🗑️ ${ok}건 삭제되었습니다.`
      );
      setSelectedIds(new Set());
      await fetchRequests();
    } catch {
      alert('일괄 삭제 중 오류가 발생했습니다.');
    } finally {
      setDeletingBulk(false);
    }
  };

  const handleSaveRequestPayload = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!requestEditForm) return;
    if (!adminMemoInput.trim()) return alert('⚠️ 변경 이력 관리를 위해 하단에 [수정 사유]를 반드시 입력해 주세요.');

    try {
      const res = await fetch('/api/asset/businesscard/master/requests', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...requestEditForm,
          mobileEn:
            formatBusinessCardEnNumber('mobile', requestEditForm.mobile) ||
            stripBusinessCardEnPlus(requestEditForm.mobileEn),
          phoneEn:
            formatBusinessCardEnNumber('phone', requestEditForm.phone) ||
            stripBusinessCardEnPlus(requestEditForm.phoneEn),
          faxEn: stripBusinessCardEnPlus(requestEditForm.faxEn),
          isModifiedByAdmin: true,
          adminMemo: adminMemoInput,
          adminModifierName: currentUser?.name || currentUser?.email || '',
          adminModifiedAt: new Date().toISOString(),
          isFormPayload: true
        })
      });

      if (res.ok) {
        alert("💾 원문 정보가 수정되었으며 변경 이력이 등록되었습니다.");
        setIsRequestEditing(false);
        setDetailTarget(null);
        setAdminMemoInput(''); 
        fetchRequests(); 
      } else {
        const errorText = await res.text();
        alert(`❌ 서버 처리 실패: ${errorText}`);
      }
    } catch (err) {
      alert("📡 수정 데이터 전송 중 네트워크 오류가 발생했습니다.");
    }
  };

  const handleEditKoField = (field: 'userName' | 'additionalKo' | 'mobile' | 'phone' | 'email' | 'emailExtra', value: string) => {
    setRequestEditForm((prev) => {
      if (!prev) return prev;
      const nextValue = field === 'mobile' ? formatKrPhoneInput(value) : value;
      const updated = { ...prev, [field]: nextValue };
      if (field === 'email') updated.emailEn = nextValue;
      if (field === 'emailExtra') updated.emailExtraEn = nextValue;
      if (field === 'mobile') updated.mobileEn = formatBusinessCardEnNumber('mobile', nextValue);
      if (field === 'phone') updated.phoneEn = formatBusinessCardEnNumber('phone', nextValue);
      return updated;
    });
  };

  const handleEditTitleChange = (value: string) => {
    setRequestEditForm((prev) => {
      if (!prev) return prev;
      const duty = duties.find((d) => d.label === value);
      const grade = grades.find((g) => g.label === value);
      return {
        ...prev,
        title: value,
        titleEn: duty?.value || grade?.value || (value === prev.title ? prev.titleEn : ''),
      };
    });
  };

  const handleEditAddressChange = (addrId: string) => {
    const target = addresses.find((a) => a.id === addrId);
    if (!target) return;
    setRequestEditForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        addressId: addrId,
        zipCode: target.zipCode,
        addressKo: formatCompanyAddressKo(target),
        addressEn: target.addressEn,
        fax: target.fax,
        faxEn: target.faxEn,
      };
    });
  };

  const handleEditHeadChange = (unitName: string) => {
    const selected = units.find((u) => u.unit_name === unitName);
    const childNames = new Set(
      selected ? units.filter((u) => u.parent_id === selected.id).map((u) => u.unit_name) : []
    );
    setRequestEditForm((prev) => {
      if (!prev) return prev;
      const keepCenter = !!prev.deptName && childNames.has(prev.deptName);
      return {
        ...prev,
        deptHead: unitName,
        deptHeadEn: selected?.unit_name_en || '',
        deptName: keepCenter ? prev.deptName : '',
        deptNameEn: keepCenter ? prev.deptNameEn : '',
        unitId: keepCenter ? prev.unitId : null,
      };
    });
  };

  const handleEditSubChange = (unitName: string) => {
    const selected = units.find((u) => u.unit_name === unitName);
    setRequestEditForm((prev) => {
      if (!prev) return prev;
      if (!selected) return { ...prev, deptName: '', deptNameEn: '', unitId: null };
      let headKo = prev.deptHead;
      let headEn = prev.deptHeadEn;
      if (selected.parent_id) {
        const parent = units.find((u) => u.id === selected.parent_id);
        if (parent) {
          headKo = parent.unit_name;
          headEn = parent.unit_name_en || '';
        }
      }
      return {
        ...prev,
        deptName: selected.unit_name,
        deptNameEn: selected.unit_name_en || '',
        unitId: selected.id,
        deptHead: headKo,
        deptHeadEn: headEn,
      };
    });
  };

  const toggleAddressActive = async (id: string) => {
    if (!canEditMaster) return alertNoEditPermission();
    const target = addresses.find(a => a.id === id);
    if (!target) return;
    await fetch('/api/asset/businesscard/master/addresses', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, isActive: !target.isActive })
    });
    fetchAddresses(); 
  };

  const saveNewAddress = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!newAddress.label || !newAddress.addressKo) return alert('필수 정보(선택지명, 주소)를 입력하세요.');
    await fetch('/api/asset/businesscard/master/addresses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...newAddress, isActive: true })
    });
    setNewAddress({});
    fetchAddresses(); 
    alert("✅ 공통 주소지가 등록되었습니다.");
  };

  const executeUpdateAddress = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!editAddressForm.label || !editAddressForm.addressKo) return alert('필수 입력 누락');
    const res = await fetch('/api/asset/businesscard/master/addresses', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(editAddressForm)
    });
    if (res.ok) {
      setEditingAddressId(null);
      fetchAddresses();
    }
  };

  const executeDeleteAddress = async (id: string, label: string) => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!confirm(`⚠️ [${label}] 주소 설정을 영구 삭제하시겠습니까?`)) return;
    const res = await fetch(`/api/asset/businesscard/master/addresses?id=${id}`, { method: 'DELETE' });
    if (res.ok) fetchAddresses();
  };

  const toggleQualActive = async (id: string) => {
    if (!canEditMaster) return alertNoEditPermission();
    const target = qualifications.find(q => q.id === id);
    if (!target) return;
    await fetch('/api/asset/businesscard/master/qualifications', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, isActive: !target.isActive })
    });
    fetchQualifications();
  };

  const saveNewQual = async () => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!newQual.nameKo || !newQual.nameEn) return alert('국문과 영문 명칭을 모두 입력하세요.');
    await fetch('/api/asset/businesscard/master/qualifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nameKo: newQual.nameKo, nameEn: newQual.nameEn, isActive: true })
    });
    setNewQual({ nameKo: '', nameEn: '' });
    fetchQualifications();
    alert("✅ 신규 자격사항이 등록되었습니다.");
  };

  const executeUpdateQual = async (id: string) => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!editQualForm.nameKo || !editQualForm.nameEn) return alert('필수 명칭 누락');
    const res = await fetch('/api/asset/businesscard/master/qualifications', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...editQualForm })
    });
    if (res.ok) {
      setEditingQualId(null);
      fetchQualifications();
    }
  };

  const executeDeleteQual = async (id: string, nameKo: string) => {
    if (!canEditMaster) return alertNoEditPermission();
    if (!confirm(`⚠️ [${nameKo}] 자격 단어를 영구 삭제하시겠습니까?`)) return;
    const res = await fetch(`/api/asset/businesscard/master/qualifications?id=${id}`, { method: 'DELETE' });
    if (res.ok) fetchQualifications();
  };

  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6 p-8 font-sans text-slate-900 pb-24 animate-fade-in">
      
{/* client-search 배너 규격: emerald→teal · orbs · permission chips */}
<div className="w-full bg-gradient-to-r from-emerald-900 to-teal-900 rounded-3xl text-white shadow-lg relative overflow-hidden px-6 md:px-8 py-6">
  <div className="absolute right-0 top-0 w-64 h-64 bg-emerald-400/15 rounded-full blur-3xl -translate-y-1/3 translate-x-1/4 pointer-events-none" />
  <div className="absolute left-1/4 bottom-0 w-48 h-48 bg-teal-800/20 rounded-full blur-3xl translate-y-1/2 pointer-events-none" />
  <div className="relative z-10">
    <h3 className="text-[10px] font-medium uppercase tracking-widest text-emerald-400 mb-2.5">
      BUSINESS CARD TOTAL GOVERNANCE
    </h3>
    <h1 className="text-2xl tracking-tight leading-none">
      <span className="text-white font-medium">전사 임직원 명함 통합 관리 대장</span>
    </h1>
    <p className="text-emerald-100/90 text-xs mt-3 leading-relaxed">
      [신청검토/개별발주] 신청 건의 원문을 검수하고, [묶음취합대기] 상태의 건들을 묶음으로 취합하여 외주 발주합니다.
    </p>
    {permissionSummary && isSystemLv1User(currentUser) && (
      <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-white/15">
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-white/10 border-white/25 text-emerald-50 shadow-sm">
          <span>👑 Master 책임자:</span>
          <span>{permissionSummary.masterName}</span>
        </div>
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-purple-500/20 border-purple-300/40 text-purple-100 shadow-sm">
          <span>👁️ Access:</span>
          <span>{permissionSummary.accessDesignate}</span>
          <span className="opacity-50">|</span>
          <span className="truncate max-w-[160px]">Org: {permissionSummary.accessOrg}</span>
          <span className="opacity-50">|</span>
          <span>Level: {permissionSummary.accessLevel}</span>
        </div>
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[10px] font-medium border tracking-tight bg-emerald-400/20 border-emerald-300/40 text-emerald-100 shadow-sm">
          <span>✍️ Edit:</span>
          <span>{permissionSummary.editDesignate}</span>
          <span className="opacity-50">|</span>
          <span>Level: {permissionSummary.editLevel}</span>
        </div>
      </div>
    )}
  </div>
</div>

{/* 탭 네비게이션 — client-search / distribution 스위처 규격 */}
<div className="flex items-center justify-between bg-white p-2 rounded-xl border border-slate-200 shadow-sm">
  <div className="flex items-center gap-1.5 bg-slate-100/80 p-1 rounded-lg flex-wrap">
    {tabs.map((tab) => {
      const isActive = pathname.startsWith(tab.path);
      return (
        <Link
          key={tab.id}
          href={tab.path}
          className={`px-5 py-2 rounded-md text-xs font-black transition-all flex items-center gap-2 ${
            isActive
              ? `bg-white ${tab.activeColor || 'text-indigo-600'} shadow-sm border border-slate-200/80`
              : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          <span>{tab.label}</span>
        </Link>
      );
    })}
  </div>
  <p className="text-[10px] text-slate-400 font-bold px-3 hidden sm:block">
    ※ 탭을 클릭하여 신청현황·외주발주·보관함을 전환합니다.
  </p>
</div>

      {/* 신청검수 / 묶음발주대기 서류철 + 설정 칩 */}
      <div className="w-full space-y-2">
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
              aria-label="신청현황 사용안내"
              className="absolute right-0 top-full mt-1.5 z-50 w-[min(26rem,calc(100vw-2rem))] max-h-[min(70vh,32rem)] overflow-y-auto rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-medium text-amber-900 leading-relaxed shadow-lg"
            >
              <p className="text-[10px] font-black text-amber-800 mb-1.5 tracking-tight">
                신청현황 · 사용방법
              </p>
              <div className="space-y-3 text-amber-900/95">
                <ol className="list-decimal pl-3.5 space-y-1.5">
                  <li>
                    <span className="font-black">[신청검토/개별발주]</span>에서 원문을 검토합니다.
                  </li>
                  <li>
                    원문 검토 후 <span className="font-black">[개별발주]</span> 처리시 발주진행 보드로
                    이관됩니다.
                  </li>
                  <li>
                    원문 검토 후 <span className="font-black">[묶음취합]</span> 묶음취합대기로 이관 후
                    대기됩니다.
                  </li>
                  <li>
                    <span className="font-black">[묶음취합대기]</span>에서 건을 선택·묶음발주하면 하나의
                    발주서로 작성되어 발주진행 보드로 이관됩니다.
                  </li>
                </ol>
                <div className="border-t border-amber-200/80 pt-2.5 space-y-1.5">
                  <p className="text-[10px] font-black text-amber-800 tracking-tight">*공정상태</p>
                  <ol className="list-decimal pl-3.5 space-y-1">
                    <li>
                      <span className="font-black">신청검토</span>: 대기중 · 원문 검수 중 상태
                    </li>
                    <li>
                      <span className="font-black">묶음취합대기</span>: 원문검수 완료 · 묶음발주 전 대기
                      상태
                    </li>
                  </ol>
                </div>
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-end gap-1 border-b border-slate-200">
          <div
            className="flex flex-wrap items-end gap-1 min-w-0"
            role="tablist"
            aria-label="명함 신청검토/개별발주·묶음발주 서류철"
          >
            {FOLDER_TABS.map((tab) => {
              const active = activeFolder === tab.id;
              const badgeCount = tab.id === 'PENDING' ? folderCounts.pending : folderCounts.accepted;
              const isReception = tab.id === 'PENDING';
              const isOrderWait = tab.id === 'ACCEPTED';
              const tabTone = active ? tab.activeClass : FOLDER_TAB_IDLE;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveFolder(tab.id)}
                  title={
                    isOrderWait ? '묶음취합대기 · 묶음발주 후 검수 탭으로 이관' : undefined
                  }
                  className={
                    isReception
                      ? `group relative flex items-center gap-1.5 pl-4 pr-5 py-2.5 mr-3 text-xs font-medium tracking-tight transition-colors rounded-tl-lg border border-r-0 ${tabTone}`
                      : `group relative flex items-center gap-1.5 pl-4 pr-4 py-2.5 text-xs font-medium tracking-tight transition-colors rounded-tl-lg border border-r-0 ${tabTone}`
                  }
                >
                  <span className="text-sm leading-none">{tab.icon}</span>
                  <span className="flex items-center gap-1">
                    <span>{tab.label}</span>
                    {badgeCount > 0 ? (
                      <span className={`tabular-nums ${active ? 'opacity-95' : 'text-indigo-600'}`}>
                        ({badgeCount})
                      </span>
                    ) : null}
                  </span>
                  {/* 신청검수 → 묶음발주대기 (강한 화살표) */}
                  {isReception ? (
                    <>
                      <span
                        aria-hidden
                        className={`pointer-events-none absolute -right-[12px] -top-px -bottom-px z-[11] w-[13px] ${
                          active
                            ? 'bg-slate-900'
                            : 'bg-slate-200 group-hover:bg-slate-300'
                        }`}
                        style={{ clipPath: 'polygon(0 0, 100% 50%, 0 100%)' }}
                      />
                      <span
                        aria-hidden
                        className={`pointer-events-none absolute -right-[11px] inset-y-0 z-[12] w-[12px] ${
                          active
                            ? 'bg-slate-900'
                            : 'bg-slate-100 group-hover:bg-slate-200/80'
                        }`}
                        style={{ clipPath: 'polygon(0 0, 100% 50%, 0 100%)' }}
                      />
                    </>
                  ) : null}
                  {/* 묶음발주대기 → 검수 탭 (약한 화살표) */}
                  {isOrderWait ? (
                    <>
                      <span
                        aria-hidden
                        className={`pointer-events-none absolute -right-[8px] -top-px -bottom-px z-[11] w-[9px] opacity-80 ${
                          active
                            ? 'bg-indigo-600'
                            : 'bg-slate-200 group-hover:bg-slate-300'
                        }`}
                        style={{ clipPath: 'polygon(0 0, 100% 50%, 0 100%)' }}
                      />
                      <span
                        aria-hidden
                        className={`pointer-events-none absolute -right-[7px] inset-y-0 z-[12] w-[8px] opacity-80 ${
                          active
                            ? 'bg-indigo-600'
                            : 'bg-slate-100 group-hover:bg-slate-200/80'
                        }`}
                        style={{ clipPath: 'polygon(0 0, 100% 50%, 0 100%)' }}
                      />
                    </>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div
            className="flex flex-wrap items-center gap-1.5 ml-auto mb-1.5 shrink-0"
            aria-label="명함 마스터 설정"
          >
            <button
              type="button"
              onClick={() => void openQualModal()}
              title="자격사항 표준단어 (국/영문) 관리"
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[10px] font-medium whitespace-nowrap leading-none bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200/80 transition-colors"
            >
              <span className="text-[11px] leading-none">🎓</span>
              <span>자격단어</span>
            </button>
            <button
              type="button"
              onClick={() => void openAddressModal()}
              title="시스템 공통선택지 (주소/팩스) 관리"
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[10px] font-medium whitespace-nowrap leading-none bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200/80 transition-colors"
            >
              <span className="text-[11px] leading-none">⚙️</span>
              <span>주소·팩스</span>
            </button>
            <div className="flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-slate-100 border border-slate-200 box-border">
              <span className="text-[10px] font-medium text-slate-500 leading-none whitespace-nowrap">
                1통=
              </span>
              <input
                type="number"
                min={1}
                max={9999}
                disabled={!canEditMaster || savingSheets}
                value={sheetsPerPack}
                onChange={(e) =>
                  setSheetsPerPack(Math.max(1, parseInt(e.target.value, 10) || 1))
                }
                className="w-11 h-4 box-border px-0 py-0 bg-transparent border-0 text-[11px] font-medium text-slate-800 text-center outline-none disabled:opacity-50"
              />
              <span className="text-[10px] font-medium text-slate-500 leading-none">장</span>
              <button
                type="button"
                disabled={!canEditMaster || savingSheets}
                title={!canEditMaster ? '편집 권한 필요' : '1통당 장수 저장'}
                onClick={saveSheetsPerPack}
                className={`text-[10px] font-medium leading-none underline underline-offset-2 transition-colors ${
                  canEditMaster
                    ? 'text-indigo-600 hover:text-indigo-800 disabled:opacity-40'
                    : 'text-slate-400 cursor-not-allowed'
                }`}
              >
                {savingSheets ? '…' : '저장'}
              </button>
            </div>
          </div>
        </div>

      <div className={`bg-white border border-t-0 border-slate-200 rounded-b-lg rounded-tr-lg shadow-sm animate-in fade-in duration-300 ${orgMenuOpen ? 'overflow-visible' : 'overflow-hidden'}`}>
        <div className={`p-4 px-6 bg-slate-200/70 border-b border-slate-300 flex flex-wrap items-center justify-between gap-4 relative ${orgMenuOpen ? 'z-[80] overflow-visible' : ''}`}>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="w-2.5 h-2.5 rounded-full bg-blue-600" />
            <h2 className="text-sm font-medium text-slate-800 tracking-tight">
              {activeFolder === 'ACCEPTED'
                ? '묶음취합대기 서류철 (접수완료 · 묶음발주)'
                : '신청검토/개별발주 서류철 (원문검토 · 개별/묶음 이동)'}
            </h2>
            <DeptAssigneeLine editorNames={editorNames} />
            <span className="text-[11px] font-medium bg-slate-300/80 text-slate-700 px-2 py-0.5 rounded-md">{filteredRequests.length}건</span>
            {selectedIds.size > 0 && (
              <span className="text-[10px] font-medium text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200">
                {selectedIds.size}개 선택
              </span>
            )}
          </div>

          <div className={`soh-filter-bar flex items-center gap-2 flex-wrap ml-auto ${orgMenuOpen ? 'relative z-[90] overflow-visible' : ''}`}>
            {isLV1 && (
              <button
                type="button"
                disabled={selectedIds.size === 0 || deletingBulk}
                onClick={handleBulkDeleteLv1}
                title="체크한 신청을 영구 삭제 (LV_1 전용 · 신청검수/묶음취합대기)"
                className="h-7 px-2.5 rounded-lg text-[10px] font-medium border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {deletingBulk
                  ? '삭제중…'
                  : selectedIds.size > 0
                    ? `삭제(LV_1) ${selectedIds.size}`
                    : '삭제(LV_1)'}
              </button>
            )}
            <div className={`relative group/filter flex items-center gap-1.5 bg-white px-2.5 rounded-lg border border-slate-200 shadow-sm h-7 box-border ${orgMenuOpen ? 'relative z-[90]' : ''}`}>
              <span
                role="tooltip"
                className={`pointer-events-none absolute left-0 top-full mt-1.5 z-50 hidden whitespace-nowrap rounded-lg bg-slate-800 px-2.5 py-1.5 text-[10px] font-medium text-white shadow-lg ${orgMenuOpen ? '' : 'group-hover/filter:block'}`}
              >
                연도 → 월 · 연계필터 / 조직은 마스터 정렬
              </span>
              <span className="text-[10px] font-medium text-slate-400 uppercase leading-none">연도</span>
              <select
                value={selectedYear}
                onChange={(e) => {
                  setSelectedYear(e.target.value);
                  setSelectedMonth('ALL');
                }}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-4 leading-none py-0"
              >
                <option value="ALL">전체</option>
                {availableYears.map((year) => (
                  <option key={year} value={year}>{year}년</option>
                ))}
              </select>
              <div className="w-px h-3 bg-slate-300 shrink-0" />
              <span className="text-[10px] font-medium text-slate-400 uppercase leading-none">월별</span>
              <select
                value={selectedMonth}
                onChange={(e) => {
                  setSelectedMonth(e.target.value);
                }}
                className="text-[11px] font-medium text-slate-800 outline-none cursor-pointer bg-transparent h-4 leading-none py-0"
              >
                <option value="ALL">전체</option>
                {availableMonths.map((month) => (
                  <option key={month} value={month}>{parseInt(month, 10)}월</option>
                ))}
              </select>
              <div className="w-px h-3 bg-slate-300 shrink-0" />
              <span className="text-[10px] font-medium text-slate-400 uppercase leading-none">조직</span>
              <div className="relative inline-flex items-center" ref={orgMenuRef}>
                <button
                  type="button"
                  onClick={() => setOrgMenuOpen((open) => !open)}
                  className={`max-w-[220px] truncate text-left text-[11px] font-medium leading-none py-0 px-0 m-0 h-4 inline-flex items-center border-0 appearance-none outline-none cursor-pointer bg-transparent text-slate-800 ${
                    selectedOrgUnit && isBoldOrgType(selectedOrgUnit.unit_type) ? 'text-slate-900' : ''
                  }`}
                >
                  {selectedOrgUnit ? selectedOrgUnit.unit_name : organizationUnit?.unit_name || '조직 선택'}
                </button>
                {orgMenuOpen && (
                  <div className="absolute right-0 top-full mt-1.5 z-[100] min-w-[240px] max-h-72 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-xl py-1">
                    {orgOptions.map((dept) => {
                      const bold = isBoldOrgType(dept.unit_type);
                      return (
                        <button
                          key={dept.id}
                          type="button"
                          onClick={() => {
                            setSelectedOrg(dept.id);
                            setOrgMenuOpen(false);
                          }}
                          className={`w-full text-left pr-3 py-1.5 text-[11px] ${
                            bold ? 'font-medium text-slate-900' : 'font-medium text-slate-600'
                          } ${selectedOrg === dept.id ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
                          style={{ paddingLeft: `${12 + dept.depth * 12}px` }}
                        >
                          {dept.unit_name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
            <div className="relative w-32 h-7">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[10px] leading-none pointer-events-none">👤</span>
              <input
                type="text"
                placeholder="대상자 검색..."
                value={searchUserQuery}
                onChange={(e) => setSearchUserQuery(e.target.value)}
                className="w-full h-7 box-border pl-7 pr-3 py-0 bg-white border border-slate-200 rounded-lg text-[11px] font-medium outline-none focus:border-indigo-500 shadow-sm transition-colors placeholder:font-medium"
              />
            </div>
            {activeFolder === 'PENDING' ? (
              <button
                type="button"
                disabled={!canEditMaster}
                title={!canEditMaster ? '편집 권한 필요' : undefined}
                onClick={() => {
                  if (!canEditMaster) return alertNoEditPermission();
                  void fetchSheetsPerPack();
                  setIsAdminApplyOpen(true);
                }}
                className={`h-7 px-3 rounded-lg text-[10px] font-medium shadow-sm transition-all whitespace-nowrap leading-none ${
                  canEditMaster
                    ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                    : DISABLED_ACTION_BTN
                }`}
              >
                + 관리자 직접 명함 신청(Edit)
              </button>
            ) : (
              <button
                type="button"
                onClick={handleCreateBatch}
                disabled={!canEditMaster || creatingBatch || selectedIds.size === 0}
                title={!canEditMaster ? '편집 권한 필요' : undefined}
                className={`inline-flex items-center gap-1 h-7 px-3 text-[10px] font-medium rounded-lg transition-colors shadow-sm whitespace-nowrap ${
                  canEditMaster
                    ? 'bg-indigo-600 text-white border border-indigo-600 hover:bg-indigo-700 disabled:opacity-50'
                    : DISABLED_ACTION_BTN
                }`}
              >
                <span>→</span>
                <span>
                  {creatingBatch
                    ? '발주 처리 중…'
                    : `선택된 ${selectedIds.size}건 묶음발주 이동 🚀`}
                </span>
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left border-collapse">
            <colgroup>
              <col style={{ width: '2.5rem' }} />
              {/* 관리번호 ~ 관리액션: 잔여 폭 8등분 */}
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
              <col />
            </colgroup>
            <thead className="bg-slate-100 text-slate-700 text-[10px] font-medium border-b border-slate-200">
              <tr>
                <th className="h-12 px-2 text-center">NO</th>
                <th className="h-12 px-2 text-center whitespace-nowrap">관리번호</th>
                <th className="h-12 px-2 text-center whitespace-nowrap">신청일</th>
                <th className="h-12 px-2 text-center whitespace-nowrap">신청주체</th>
                <th className="h-12 px-2 text-left">부서 / 이름</th>
                <th className="h-12 px-2 text-center whitespace-nowrap">수량(통)</th>
                <th className="h-12 px-2 text-center whitespace-nowrap">공정상태</th>
                <th className="h-12 px-2 text-center whitespace-nowrap border-l border-r border-slate-300 bg-amber-50 text-amber-800">
                  <div className="flex flex-col items-center gap-1 px-1">
                    <span>신청내역</span>
                    <div
                      className="flex w-full max-w-[4.5rem] items-center"
                      title="신청내역 확인"
                      aria-hidden
                    >
                      <div className="h-2.5 flex-1 rounded-l-full bg-amber-500/80" />
                      <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-amber-500/80" />
                    </div>
                  </div>
                </th>
                <th className="h-12 px-2 text-center whitespace-nowrap bg-indigo-50 text-indigo-700">
                  {activeFolder === 'PENDING' ? (
                    <div className="flex flex-col items-center gap-1 px-1">
                      <span>관리액션</span>
                      <div
                        className="flex w-full max-w-full items-center"
                        title="관리 액션 진행"
                        aria-hidden
                      >
                        <div className="h-2.5 flex-1 rounded-l-full bg-indigo-500/80" />
                        <div className="h-0 w-0 shrink-0 border-y-[10px] border-y-transparent border-l-[16px] border-l-indigo-500/80" />
                      </div>
                    </div>
                  ) : (
                    <div className="flex w-full flex-col items-center gap-0.5 px-1">
                      <div
                        className="flex flex-col items-center"
                        title="위쪽 묶음발주(취합) 버튼으로 이동"
                        aria-hidden
                      >
                        <div className="h-0 w-0 border-x-[7px] border-x-transparent border-b-[10px] border-b-indigo-500/80" />
                        <div className="h-2.5 w-2 rounded-b-full bg-indigo-500/80" />
                      </div>
                      <span>관리액션</span>
                      {/* 행과 동일: 체크 + 케밥(w-7) 자리 → 체크박스 세로 정렬 */}
                      <div className="flex w-full items-center justify-center gap-1">
                        <input
                          type="checkbox"
                          className="w-3 h-3 accent-indigo-600 rounded cursor-pointer"
                          onChange={handleSelectAll}
                          checked={
                            paginatedRequests.length > 0 &&
                            paginatedRequests.every((r) => selectedIds.has(r.id))
                          }
                          title="묶음발주(취합)할 건 선택"
                        />
                        <span className="inline-block w-7 h-7 shrink-0" aria-hidden />
                      </div>
                    </div>
                  )}
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-slate-100 text-[11px] font-medium text-slate-700">
              {paginatedRequests.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-16 text-center text-slate-400 text-[11px] font-medium">
                    표시할 명함 데이터가 존재하지 않습니다.
                  </td>
                </tr>
              ) : (
                paginatedRequests.map((row, index) => {
                  const rowNo = filteredRequests.length - ((currentPage - 1) * itemsPerPage + index);
                  const isPending = row.adminStatus === '대기중';
                  const isSelected = selectedIds.has(row.id);
                  const deptLabel =
                    displayDeptName(row, units) ||
                    String(row.deptHead || '').trim() ||
                    '-';
                  const statusClass =
                    row.adminStatus === '지급완료'
                      ? 'text-purple-700'
                      : row.adminStatus === '수령완료'
                        ? 'text-teal-700'
                        : row.adminStatus === '발주완료'
                          ? 'text-emerald-600'
                          : row.adminStatus === '접수완료'
                            ? 'text-blue-600'
                            : row.adminStatus === '반려'
                              ? 'text-red-600'
                              : 'text-orange-600';

                  return (
                    <tr key={row.id} className={`hover:bg-slate-50/50 h-12 transition-colors ${isSelected ? 'bg-indigo-50/50' : ''}`}>
                      <td className="px-2 text-center font-mono text-slate-500 tabular-nums">{rowNo}</td>
                      <td className="px-2 text-center font-mono text-slate-900 tabular-nums truncate" title={row.postNumber}>{row.postNumber}</td>
                      <td className="px-2 text-center whitespace-nowrap tabular-nums text-slate-800">{row.applyDate}</td>
                      <td className="px-2 text-center">
                        {row.applicantType === '관리자대행' ? (
                          <span className="text-[10px] font-medium whitespace-nowrap text-indigo-700" title={row.applicantName || ''}>
                            대행
                          </span>
                        ) : row.applicantType === '부서' ? (
                          <span className="text-[10px] font-medium whitespace-nowrap text-violet-700" title={row.applicantName || ''}>
                            부서
                          </span>
                        ) : (
                          <span className="text-[10px] font-medium whitespace-nowrap text-slate-600">
                            본인
                          </span>
                        )}
                      </td>
                      <td
                        className="px-2 text-left min-w-0"
                        title={[row.deptHead, displayDeptName(row, units)].filter(Boolean).join(' · ')}
                      >
                        <span className="text-[10px] text-slate-500 block truncate">{deptLabel}</span>
                        <span className="text-slate-800 block truncate">{row.userName || '-'}</span>
                      </td>
                      <td className="px-2 text-center font-mono tabular-nums text-slate-900">{row.quantity || 1}</td>
                      <td className="px-2 text-center">
                        <span className={`text-[10px] font-medium whitespace-nowrap ${statusClass}`}>
                          {formatBusinessCardAdminStatusLabel(row.adminStatus)}
                        </span>
                      </td>
                      <td className="px-2 text-center border-l border-r border-slate-300">
                        {isPending ? (
                          <button
                            type="button"
                            disabled={!canEditMaster}
                            title={!canEditMaster ? '편집 권한 필요' : undefined}
                            onClick={() => {
                              if (!canEditMaster) return alertNoEditPermission();
                              setDetailTarget(row);
                            }}
                            className={`h-7 box-border inline-flex items-center justify-center px-2.5 text-[11px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                              canEditMaster
                                ? 'bg-rose-600 text-white hover:bg-rose-700'
                                : DISABLED_ACTION_BTN
                            }`}
                          >
                            원문검토 · 수정가능
                          </button>
                        ) : activeFolder === 'ACCEPTED' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setIsRequestEditing(false);
                              setDetailTarget(row);
                            }}
                            className="h-7 box-border inline-flex items-center justify-center px-2.5 text-[11px] font-medium rounded-lg transition-colors bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300 whitespace-nowrap"
                          >
                            원문확인
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!canEditMaster}
                            title={!canEditMaster ? '편집 권한 필요' : undefined}
                            onClick={() => {
                              if (!canEditMaster) return alertNoEditPermission();
                              setDetailTarget(row);
                            }}
                            className={`h-7 box-border inline-flex items-center justify-center px-2.5 text-[11px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                              canEditMaster
                                ? 'bg-slate-200 text-slate-600 hover:bg-slate-300 border border-slate-300'
                                : DISABLED_ACTION_BTN
                            }`}
                          >
                            원문확인
                          </button>
                        )}
                      </td>
                      <td className="px-1 text-center align-middle">
                        {isPending ? (
                          <div className="flex w-full items-center justify-end gap-1 whitespace-nowrap">
                            <button
                              type="button"
                              disabled={!canEditMaster || creatingBatch || actionBusyId === row.id}
                              title={!canEditMaster ? '편집 권한 필요' : '검수 후 바로 개별발주(외주발주 탭)'}
                              onClick={() => handleDirectSingleOrder(row)}
                              className={`h-7 box-border inline-flex items-center justify-center gap-1 px-2 text-[10px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                                canEditMaster
                                  ? 'bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50'
                                  : DISABLED_ACTION_BTN
                              }`}
                            >
                              <span>→</span>
                              <span>
                                {creatingBatch || actionBusyId === row.id ? '처리중' : '개별발주'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={!canEditMaster || creatingBatch || actionBusyId === row.id}
                              title={!canEditMaster ? '편집 권한 필요' : '묶음취합으로 이동'}
                              onClick={() => handleApprove(row.id, row.postNumber)}
                              className={`h-7 box-border inline-flex items-center justify-center gap-1 px-2 text-[10px] font-medium rounded-lg transition-colors whitespace-nowrap ${
                                canEditMaster
                                  ? 'bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50'
                                  : DISABLED_ACTION_BTN
                              }`}
                            >
                              <span>→</span>
                              <span>{actionBusyId === row.id ? '처리중' : '묶음취합'}</span>
                            </button>
                            <button
                              type="button"
                              data-action-kebab
                              disabled={!canEditMaster || creatingBatch || actionBusyId === row.id}
                              title={!canEditMaster ? '편집 권한 필요' : '더보기'}
                              onClick={(e) => openActionMenu(e, row.id)}
                              className={`inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-lg transition-colors ${
                                canEditMaster
                                  ? actionMenu?.id === row.id
                                    ? 'bg-slate-200 text-slate-800'
                                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                                  : 'text-slate-300 cursor-not-allowed'
                              }`}
                            >
                              <svg viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor" aria-hidden>
                                <circle cx="10" cy="4.5" r="1.6" />
                                <circle cx="10" cy="10" r="1.6" />
                                <circle cx="10" cy="15.5" r="1.6" />
                              </svg>
                            </button>
                          </div>
                        ) : activeFolder === 'ACCEPTED' ? (
                          <div className="flex w-full items-center justify-center gap-1">
                            <input
                              type="checkbox"
                              className="w-3 h-3 accent-indigo-600 rounded cursor-pointer"
                              checked={isSelected}
                              onChange={() => handleSelectRow(row.id)}
                              title="묶음발주(취합) 대상"
                            />
                            <button
                              type="button"
                              data-action-kebab
                              disabled={!canEditMaster || creatingBatch || actionBusyId === row.id}
                              title={!canEditMaster ? '편집 권한 필요' : '더보기'}
                              onClick={(e) => openActionMenu(e, row.id)}
                              className={`inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-lg transition-colors ${
                                canEditMaster
                                  ? actionMenu?.id === row.id
                                    ? 'bg-slate-200 text-slate-800'
                                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                                  : 'text-slate-300 cursor-not-allowed'
                              }`}
                            >
                              <svg viewBox="0 0 20 20" className="w-4 h-4" fill="currentColor" aria-hidden>
                                <circle cx="10" cy="4.5" r="1.6" />
                                <circle cx="10" cy="10" r="1.6" />
                                <circle cx="10" cy="15.5" r="1.6" />
                              </svg>
                            </button>
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-500 font-medium whitespace-nowrap">
                            {row.adminStatus === '발주완료'
                              ? '수령 검수 대기'
                              : row.adminStatus === '수령완료'
                                ? '지급 대기'
                                : row.adminStatus === '지급완료'
                                  ? '명세표 검수 대기'
                                  : row.adminStatus === '반려'
                                    ? '반려됨'
                                    : '-'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filteredRequests.length > 0 && (
          <WindowedPagination
            currentPage={currentPage}
            totalPages={totalPages}
            onPageChange={setCurrentPage}
          />
        )}
      </div>
      </div>

{actionMenu &&
  createPortal(
    <div
      ref={actionMenuRef}
      style={{ top: actionMenu.top, left: actionMenu.left }}
      className="fixed z-[500] w-[220px] rounded-xl border border-slate-200 bg-white shadow-lg py-1 text-left"
    >
      {(() => {
        const menuRow = requests.find((r) => r.id === actionMenu.id);
        if (!menuRow) return null;
        if (isOrderWaitItem(menuRow) || activeFolder === 'ACCEPTED') {
          return (
            <button
              type="button"
              disabled={!canEditMaster || creatingBatch || actionBusyId === actionMenu.id}
              className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 whitespace-nowrap"
              onClick={() => {
                setActionMenu(null);
                void handleCancelAccept(menuRow.id, menuRow.postNumber);
              }}
            >
              ↺ 신청검토 복구 · 묶음발주 취소
            </button>
          );
        }
        if (menuRow.applicantType === '관리자대행') {
          return (
            <button
              type="button"
              disabled={!canEditMaster}
              className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
              onClick={() => {
                setActionMenu(null);
                void handleCancelProxy(menuRow);
              }}
            >
              취소
            </button>
          );
        }
        return (
          <button
            type="button"
            disabled={!canEditMaster}
            className="w-full px-3 py-2 text-left text-[11px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
            onClick={() => {
              setActionMenu(null);
              if (!canEditMaster) return alertNoEditPermission();
              setRejectTarget(menuRow);
              setRejectReason('');
            }}
          >
            신청반려
          </button>
        );
      })()}
    </div>,
    document.body
  )}

{/* 반려 사유 입력 */}
{rejectTarget && (
  <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
    <div className="bg-white border border-slate-200 rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
      <div className="p-4 border-b border-slate-100 flex justify-between items-center bg-rose-50">
        <h3 className="text-sm font-black text-rose-800 tracking-tight">반려 사유 입력</h3>
        <button
          type="button"
          onClick={() => { setRejectTarget(null); setRejectReason(''); }}
          className="text-slate-400 hover:text-slate-600 font-black text-sm"
        >
          ✕
        </button>
      </div>
      <div className="p-5 space-y-3">
        <p className="text-[11px] font-bold text-slate-500">
          [{rejectTarget.postNumber}] {rejectTarget.userName} 님 신청을 반려합니다. 사유는 신청자 마이페이지에 표시됩니다.
        </p>
        <textarea
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          rows={4}
          placeholder="예: 영문 성명 오기재, 내선번호 확인 필요 등"
          className="w-full p-3 text-xs font-bold text-slate-800 border border-rose-200 rounded-xl outline-none focus:border-rose-400 bg-white resize-none"
        />
      </div>
      <div className="p-3 bg-slate-50 border-t border-slate-100 flex gap-2">
        <button
          type="button"
          onClick={() => { setRejectTarget(null); setRejectReason(''); }}
          className="flex-1 py-2.5 bg-slate-200 text-slate-700 text-xs font-black rounded-lg hover:bg-slate-300"
        >
          취소
        </button>
        <button
          type="button"
          disabled={!canEditMaster || savingReject}
          title={!canEditMaster ? '편집 권한 필요' : undefined}
          onClick={handleRejectSubmit}
          className={`flex-1 py-2.5 text-xs font-black rounded-lg ${
            canEditMaster
              ? 'bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50'
              : DISABLED_ACTION_BTN
          }`}
        >
          {savingReject ? '전송중' : '반려 전송'}
        </button>
      </div>
    </div>
  </div>
)}

{/* 🚀 상세 뷰 모달 (관리자 직접 인라인 수정 및 이력 컴포넌트 탑재) */}
{detailTarget && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-[2.5rem] shadow-2xl max-w-5xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            
            {/* 헤더 구역 */}
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black text-blue-600 font-mono tracking-widest">
                  {isRequestEditing
                    ? '⚡ 원문 편집 모드 활성화'
                    : detailTarget.adminStatus === '접수완료'
                      ? '🔎 원문 확인'
                      : '🔎 원문 검수 모드'}
                </span>
                <h2 className="text-base font-black text-slate-900 mt-1">
                  명함 신청 데이터 세부 검수창 ({detailTarget.userName} 님)
                </h2>
              </div>
              <button onClick={() => { setDetailTarget(null); setIsRequestEditing(false); }} className="w-8 h-8 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 font-black text-sm transition-colors">✕</button>
            </div>

            {/* 경고 배너 */}
            {detailTarget.isModifiedByAdmin && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 font-bold">
                ⚠️ 주의: 이 신청서는 관리자에 의해 이미 한 번 수정된 이력이 있습니다. (사유: {detailTarget.adminMemo})
              </div>
            )}

            {/* 1. 국/영문 조판 데이터 2단 그리드 구역 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 bg-slate-50 p-5 rounded-2xl border border-slate-100">
              {(() => {
                const preview = isRequestEditing && requestEditForm ? requestEditForm : detailTarget;
                const titleInMaster =
                  duties.some((d) => d.label === preview.title) ||
                  grades.some((g) => g.label === preview.title);
                const matchedAddress =
                  addresses.find((a) => a.id === preview.addressId) ||
                  addresses.find(
                    (a) =>
                      a.zipCode === preview.zipCode &&
                      formatCompanyAddressKo(a) === preview.addressKo
                  );
                const addressSelectValue = matchedAddress?.id || preview.addressId || '';
                const addressOptions = [
                  ...addresses.filter((a) => a.isActive || a.id === addressSelectValue),
                ];
                if (addressSelectValue && !addressOptions.some((a) => a.id === addressSelectValue)) {
                  addressOptions.unshift({
                    id: addressSelectValue,
                    label: '현재 주소',
                    zipCode: preview.zipCode,
                    addressKo: preview.addressKo,
                    addressEn: preview.addressEn,
                    fax: preview.fax,
                    faxEn: preview.faxEn,
                    isActive: false,
                  });
                }
                const syncedCls = 'w-full p-1.5 border border-slate-200 rounded bg-slate-50 text-xs font-black text-slate-500 cursor-not-allowed';
                const previewMobileEn =
                  formatBusinessCardEnNumber('mobile', preview.mobile || '') ||
                  stripBusinessCardEnPlus(preview.mobileEn) ||
                  '';
                const previewPhoneEn =
                  formatBusinessCardEnNumber('phone', preview.phone || '') ||
                  stripBusinessCardEnPlus(preview.phoneEn) ||
                  '';
                const hqUnits = (() => {
                  const hqs = units.filter((u) => isBusinessCardHqUnit(u) || !u.parent_id);
                  if (preview.deptHead && !hqs.some((u) => u.unit_name === preview.deptHead)) {
                    const extra = units.find((u) => u.unit_name === preview.deptHead);
                    if (extra) return [...hqs, extra];
                    return [...hqs, { id: `current-hq`, unit_name: preview.deptHead, unit_name_en: preview.deptHeadEn || '', parent_id: null }];
                  }
                  return hqs;
                })();
                const selectedHeadUnit = units.find((u) => u.unit_name === preview.deptHead);
                const childCenterUnits = (() => {
                  const children = selectedHeadUnit
                    ? units.filter((u) => u.parent_id === selectedHeadUnit.id && !isBusinessCardHqUnit(u))
                    : [];
                  if (preview.deptName && !children.some((u) => u.unit_name === preview.deptName)) {
                    const extra = units.find((u) => u.unit_name === preview.deptName);
                    if (extra) return [...children, extra];
                    return [...children, { id: `current-center`, unit_name: preview.deptName, unit_name_en: preview.deptNameEn || '', parent_id: selectedHeadUnit?.id || null }];
                  }
                  return children;
                })();
                return (
              <>
              {/* 국문 영역 (좌측) */}
              <div className="space-y-2 border-r border-slate-200 pr-5 flex flex-col">
                <h3 className="text-xs font-black text-slate-800 border-b pb-1.5">1. 국문 조판 데이터</h3>
                <div className="space-y-1.5 text-xs font-bold text-slate-600 flex-1">
                  <label className="block text-[10px] text-slate-400 mt-1">성명</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.userName || ''} onChange={e => handleEditKoField('userName', e.target.value)} className="w-full p-1.5 border border-blue-300 rounded bg-white text-xs font-black" /> : <p className="text-slate-900 font-black">{detailTarget.userName}</p>}
                  <label className="block text-[10px] text-slate-400 mt-1">본부 (상위 조직)</label>
                  {isRequestEditing ? (
                    <select
                      value={preview.deptHead || ''}
                      onChange={(e) => handleEditHeadChange(e.target.value)}
                      className="w-full p-1.5 border border-blue-300 rounded bg-white text-slate-900 text-xs font-black"
                    >
                      <option value="">선택</option>
                      {hqUnits.map((u) => (
                        <option key={`h-${u.id}`} value={u.unit_name}>{u.unit_name}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-slate-900 font-black">{detailTarget.deptHead || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">센터 (하위 조직)</label>
                  {isRequestEditing ? (
                    <select
                      value={preview.deptName || ''}
                      disabled={!preview.deptHead}
                      onChange={(e) => handleEditSubChange(e.target.value)}
                      className="w-full p-1.5 border border-blue-300 rounded bg-white text-slate-900 text-xs font-black disabled:bg-slate-50 disabled:text-slate-400"
                    >
                      <option value="">(본부의 하위 센터만 선택)</option>
                      {childCenterUnits.map((u) => (
                        <option key={`s-${u.id}`} value={u.unit_name}>{u.unit_name}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-slate-900 font-black">{detailTarget.deptName || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">직책/직급</label>
                  {isRequestEditing ? (
                    <select
                      value={preview.title}
                      onChange={(e) => handleEditTitleChange(e.target.value)}
                      className="w-full p-1.5 border border-blue-300 rounded bg-white text-slate-900 text-xs font-black"
                    >
                      <option value="">선택</option>
                      {!titleInMaster && preview.title ? (
                        <option value={preview.title}>{preview.title} (현재값)</option>
                      ) : null}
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
                    </select>
                  ) : (
                    <p className="text-slate-900 font-black">{detailTarget.title}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">자격사항</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.additionalKo || ''} onChange={e => handleEditKoField('additionalKo', e.target.value)} className="w-full p-1.5 border border-blue-300 rounded bg-white text-slate-900 text-xs font-black" /> : <p className="text-slate-900 font-black">{detailTarget.additionalKo || '-'}</p>}
                  <label className="block text-[10px] text-slate-400 mt-1">휴대전화</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.mobile || ''} onChange={e => handleEditKoField('mobile', e.target.value)} className="w-full p-1.5 border border-blue-300 rounded bg-white font-mono text-xs font-black" /> : <p className="text-slate-900 font-mono font-black">{detailTarget.mobile}</p>}
                  <label className="block text-[10px] text-slate-400 mt-1">내선전화</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.phone || ''} onChange={e => handleEditKoField('phone', e.target.value)} className="w-full p-1.5 border border-blue-300 rounded bg-white font-mono text-xs font-black" /> : <p className="text-slate-900 font-mono">{detailTarget.phone || '-'}</p>}
                  <label className="block text-[10px] text-slate-400 mt-1">이메일</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.email || ''} onChange={e => handleEditKoField('email', e.target.value)} className="w-full p-1.5 border border-blue-300 rounded bg-white font-mono text-xs font-black" /> : <p className="text-slate-900 font-mono">{detailTarget.email}</p>}
                  <label className="block text-[10px] text-slate-400 mt-1">추가 이메일</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.emailExtra || ''} onChange={e => handleEditKoField('emailExtra', e.target.value)} className="w-full p-1.5 border border-blue-300 rounded bg-white font-mono text-xs font-black" placeholder="선택" /> : <p className="text-slate-900 font-mono">{detailTarget.emailExtra || '-'}</p>}
                </div>
                <div className="mt-4 p-3 bg-white rounded-xl border border-slate-200 space-y-1.5">
                  {isRequestEditing ? (
                    <>
                      <label className="block text-[10px] text-slate-400">주소지 선택</label>
                      <select
                        value={addressSelectValue}
                        onChange={(e) => handleEditAddressChange(e.target.value)}
                        className="w-full p-1.5 border border-blue-300 rounded bg-white text-slate-900 text-xs font-black"
                      >
                        <option value="">선택</option>
                        {addressOptions.map((a) => (
                          <option key={a.id} value={a.id}>{a.label}</option>
                        ))}
                      </select>
                      <p className="text-[11px] font-bold text-slate-500">팩스: <span className="font-mono text-slate-800">{preview.fax || '-'}</span></p>
                      <p className="text-[11px] font-bold text-slate-500 leading-relaxed">주소: <span className="text-slate-800">[{preview.zipCode}] {preview.addressKo}</span></p>
                    </>
                  ) : (
                    <>
                      <p className="text-[11px] font-bold text-slate-600 mb-1">팩스: <span className="font-mono text-slate-900">{detailTarget.fax || '-'}</span></p>
                      <p className="text-[11px] font-bold text-slate-600 leading-relaxed">주소: <span className="text-slate-900">[{detailTarget.zipCode}] {detailTarget.addressKo}</span></p>
                    </>
                  )}
                </div>
              </div>

              {/* 영문 영역 (우측) */}
              <div className="space-y-2 pl-1 flex flex-col">
                <h3 className="text-xs font-black text-indigo-800 border-b border-indigo-100 pb-1.5">2. 영문 조판 데이터</h3>
                <div className="space-y-1.5 text-xs font-bold text-slate-600 flex-1">
                  <label className="block text-[10px] text-slate-400 mt-1">영문 성명</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.userNameEn || ''} onChange={e => setRequestEditForm({...requestEditForm!, userNameEn: e.target.value})} className="w-full p-1.5 border border-blue-300 rounded bg-white text-indigo-950 text-xs font-black" /> : <p className="text-indigo-900 font-black">{detailTarget.userNameEn || '-'}</p>}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 본부 (상위 조직) (조직 연동)🔒</label>
                  {isRequestEditing ? (
                    <input type="text" readOnly value={preview.deptHeadEn || '-'} className={syncedCls} />
                  ) : (
                    <p className="text-indigo-900 font-black">{detailTarget.deptHeadEn || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 센터 (하위 조직) (조직 연동)🔒</label>
                  {isRequestEditing ? (
                    <input type="text" readOnly value={preview.deptNameEn || '-'} className={syncedCls} />
                  ) : (
                    <p className="text-indigo-900 font-black">{detailTarget.deptNameEn || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 직책/직급🔒</label>
                  {isRequestEditing ? (
                    <input type="text" readOnly value={preview.titleEn || '-'} className={syncedCls} />
                  ) : (
                    <p className="text-indigo-900 font-black">{detailTarget.titleEn || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 자격사항</label>
                  {isRequestEditing ? <input type="text" value={requestEditForm?.additionalEn || ''} onChange={e => setRequestEditForm({...requestEditForm!, additionalEn: e.target.value})} className="w-full p-1.5 border border-blue-300 rounded bg-white text-indigo-950 text-xs font-black" /> : <p className="text-indigo-900 font-black">{detailTarget.additionalEn || '-'}</p>}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 휴대전화 (국문 연동)🔒</label>
                  {isRequestEditing ? (
                    <input type="text" readOnly value={previewMobileEn || '-'} className={`${syncedCls} font-mono`} />
                  ) : (
                    <p className="text-indigo-900 font-mono font-black">{previewMobileEn || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 내선전화 (국문 연동)🔒</label>
                  {isRequestEditing ? (
                    <input type="text" readOnly value={previewPhoneEn || '-'} className={`${syncedCls} font-mono`} />
                  ) : (
                    <p className="text-indigo-900 font-mono">{previewPhoneEn || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 이메일 (국문 연동)🔒</label>
                  {isRequestEditing ? (
                    <input type="text" readOnly value={preview.emailEn || '-'} className={`${syncedCls} font-mono`} />
                  ) : (
                    <p className="text-indigo-900 font-mono">{detailTarget.emailEn || '-'}</p>
                  )}
                  <label className="block text-[10px] text-slate-400 mt-1">영문 추가 이메일 (국문 연동)🔒</label>
                  {isRequestEditing ? (
                    <input type="text" readOnly value={preview.emailExtraEn || preview.emailExtra || '-'} className={`${syncedCls} font-mono`} />
                  ) : (
                    <p className="text-indigo-900 font-mono">{detailTarget.emailExtraEn || detailTarget.emailExtra || '-'}</p>
                  )}
                </div>
                <div className="mt-4 p-3 bg-white rounded-xl border border-indigo-100">
                  <p className="text-[11px] font-bold text-slate-600 mb-1">영문 팩스: <span className="font-mono text-indigo-900">{stripBusinessCardEnPlus(preview.faxEn) || '-'}</span></p>
                  <p className="text-[11px] font-bold text-slate-600 leading-relaxed">영문 주소: <span className="text-indigo-900">{preview.addressEn || '-'}</span></p>
                </div>
              </div>
              </>
                );
              })()}
            </div> 

            {/* 2. 발주 수량 컨트롤러 구역 */}
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex items-center justify-between shadow-inner">
              <div>
                <label className="block text-sm font-black text-rose-900 mb-0.5">📦 명함 발주 최종 수량 (통)</label>
                <p className="text-[10px] text-rose-700 font-bold">인쇄소에 전달될 최종 제작 수량입니다. 수정이 필요할 경우 우측 폼에서 조정하세요.</p>
              </div>
              <div className="w-32">
                {isRequestEditing ? (
                  <input type="number" min="1" value={requestEditForm?.quantity || 1} onChange={e => setRequestEditForm({...requestEditForm!, quantity: parseInt(e.target.value)})} className="w-full p-2.5 border-2 border-rose-400 rounded-xl bg-white text-rose-700 font-black text-base text-center outline-none focus:border-rose-600" />
                ) : (
                  <div className="w-full p-2.5 bg-white border-2 border-rose-200 rounded-xl text-rose-600 font-black text-base text-center shadow-sm">{detailTarget.quantity || 1} 통</div>
                )}
              </div>
            </div>

            {/* 정보 수정 모드 관리자 메모 */}
            {isRequestEditing && (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl">
                <label className="block text-xs font-black text-amber-900 mb-2">📝 수정 사유 (임직원 마이페이지에 표시됩니다) *</label>
                <input type="text" value={adminMemoInput} onChange={(e) => setAdminMemoInput(e.target.value)} placeholder="예: 직급 오기재 수정, 영문 성명 스펠링 수정 등" className="w-full p-2.5 text-xs font-bold text-slate-800 border border-amber-300 rounded-lg outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-200" />
              </div>
            )}

            {/* 하단 버튼 구역 */}
            <div className="flex gap-2 justify-end pt-3 border-t border-slate-100 mt-2">
              {isRequestEditing ? (
                <>
                  <button
                    type="button"
                    onClick={() => { setIsRequestEditing(false); setAdminMemoInput(''); }}
                    className="px-5 py-2.5 bg-slate-200 text-slate-700 rounded-xl font-black text-xs hover:bg-slate-300 transition-colors"
                  >
                    수정 취소
                  </button>
                  <button
                    type="button"
                    disabled={!canEditMaster}
                    title={!canEditMaster ? '편집 권한 필요' : undefined}
                    onClick={handleSaveRequestPayload}
                    className={`px-6 py-2.5 rounded-xl font-black text-xs transition-colors shadow-md ${
                      canEditMaster
                        ? 'bg-blue-600 text-white hover:bg-blue-700'
                        : DISABLED_ACTION_BTN
                    }`}
                  >
                    변경사항 DB 저장
                  </button>
                </>
              ) : (
                <>
                  <button onClick={() => setDetailTarget(null)} className="px-5 py-2.5 bg-slate-100 text-slate-700 rounded-xl font-black text-xs hover:bg-slate-200 transition-colors">닫기</button>
                  {detailTarget.adminStatus === '대기중' && (
                    <button
                      type="button"
                      disabled={!canEditMaster}
                      title={!canEditMaster ? '편집 권한 필요' : undefined}
                      onClick={() => {
                      if (!canEditMaster) return alertNoEditPermission();
                      const matched =
                        addresses.find((a) => a.id === detailTarget.addressId) ||
                        addresses.find(
                          (a) =>
                            a.zipCode === detailTarget.zipCode &&
                            formatCompanyAddressKo(a) === detailTarget.addressKo
                        );
                      setIsRequestEditing(true);
                      setRequestEditForm({
                        ...detailTarget,
                        addressId: matched?.id || detailTarget.addressId || '',
                      });
                      setAdminMemoInput('');
                    }}
                      className={`px-5 py-2.5 rounded-xl font-black text-xs transition-colors shadow-sm ${
                        canEditMaster
                          ? 'bg-amber-500 text-white hover:bg-amber-600'
                          : DISABLED_ACTION_BTN
                      }`}
                    >
                      ✏️ 정보 직접 수정하기
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 🚀 자격사항 및 주소 마스터 모달 (기존 동일 유지) */}
      {isQualModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-[2.5rem] shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-slate-50 gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-black text-slate-900">🎓 명함 전용 자격사항 (국/영문) 단어장 관리</h2>
                <p className="text-[10px] text-slate-400 mt-1">
                  {canEditMaster
                    ? '※ 「시드 항목 복구(Edit)」는 누락·미사용분만 다시 채우며 기존 국문·영문명은 유지합니다.'
                    : '※ 조회 전용입니다. 수정·등록은 Edit 권한이 필요합니다.'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {canEditMaster && (
                  <button
                    type="button"
                    title="시드 기본 자격사항 중 없거나 미사용인 항목만 추가/재활성"
                    onClick={handleRestoreSeedQualifications}
                    className="text-[10px] font-black px-3 py-2 rounded-xl border transition-all bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                  >
                    시드 항목 복구(Edit)
                  </button>
                )}
                <button onClick={() => setIsQualModalOpen(false)} className="w-8 h-8 rounded-full bg-slate-200 text-slate-600 hover:bg-slate-300 font-black text-sm">✕</button>
              </div>
            </div>
            
            <div className="p-6 overflow-y-auto space-y-6">
              <div>
                <h3 className="text-xs font-black text-slate-800 mb-3 tracking-widest uppercase">
                  등록된 자격사항 매핑 목록
                  <span className="ml-2 text-[10px] font-bold text-slate-400 normal-case tracking-normal">
                    ({qualifications.length}건)
                  </span>
                </h3>
                <div className="space-y-2">
                  {qualifications.map(q => (
                    <div key={q.id} className={`p-3 border rounded-xl flex flex-col md:flex-row justify-between items-start md:items-center gap-2 transition-colors ${q.isActive ? 'border-indigo-200 bg-white' : 'border-slate-100 bg-slate-50 opacity-60'}`}>
                      {editingQualId === q.id && canEditMaster ? (
                        <div className="flex flex-1 gap-2 w-full">
                          <input type="text" value={editQualForm.nameKo} onChange={e => setEditQualForm({...editQualForm, nameKo: e.target.value})} className="border p-1 text-xs rounded font-bold w-1/2" placeholder="국문명" />
                          <input type="text" value={editQualForm.nameEn} onChange={e => setEditQualForm({...editQualForm, nameEn: e.target.value})} className="border p-1 text-xs rounded font-bold w-1/2" placeholder="영문명" />
                        </div>
                      ) : (
                        <div className="flex gap-4 items-center flex-1 min-w-0">
                          <span className={`text-xs font-black w-32 shrink-0 ${q.isActive ? 'text-indigo-700' : 'text-slate-400'}`}>{q.nameKo}</span>
                          <span className="text-slate-300 font-light shrink-0">|</span>
                          <span className={`text-[11px] font-bold truncate ${q.isActive ? 'text-slate-700' : 'text-slate-400'}`}>{q.nameEn}</span>
                          {!q.isActive && <span className="ml-2 shrink-0 text-[9px] font-bold bg-slate-200 text-slate-500 px-2 py-0.5 rounded">미사용</span>}
                        </div>
                      )}
                      {canEditMaster && (
                      <div className="flex items-center gap-1 w-full md:w-auto justify-end">
                        {editingQualId === q.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => executeUpdateQual(q.id)}
                              className="px-2 py-1 font-black text-[10px] rounded bg-emerald-600 text-white hover:bg-emerald-700"
                            >
                              저장
                            </button>
                            <button onClick={() => setEditingQualId(null)} className="px-2 py-1 bg-slate-200 text-slate-600 font-black text-[10px] rounded hover:bg-slate-300">취소</button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingQualId(q.id);
                                setEditQualForm({ nameKo: q.nameKo, nameEn: q.nameEn });
                              }}
                              className="px-2 py-1 font-black text-[10px] rounded bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                            >
                              수정(Edit)
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleQualActive(q.id)}
                              className={`px-2 py-1 text-[10px] font-black rounded ${
                                  q.isActive
                                    ? 'bg-white border border-slate-300 text-slate-600 hover:bg-slate-50'
                                    : 'bg-slate-800 border border-slate-800 text-white hover:bg-slate-700'
                              }`}
                            >
                              {q.isActive ? '중단(Edit)' : '사용(Edit)'}
                            </button>
                            <button
                              type="button"
                              onClick={() => executeDeleteQual(q.id, q.nameKo)}
                              className="px-2 py-1 font-black text-[10px] rounded bg-rose-50 border border-rose-200 text-rose-600 hover:bg-rose-100"
                            >
                              삭제(Edit)
                            </button>
                          </>
                        )}
                      </div>
                      )}
                    </div>
                  ))}
                  {qualifications.length === 0 && <p className="text-xs text-slate-400 text-center py-4">등록된 자격사항 단어가 없습니다.</p>}
                </div>
              </div>

              {canEditMaster && (
              <div className="p-5 bg-indigo-50/50 rounded-2xl border border-indigo-100 space-y-4">
                <h3 className="text-xs font-black text-indigo-900 tracking-widest uppercase">➕ 신규 자격사항(국/영문 대칭) 등록</h3>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">국문 자격명</label>
                    <input type="text" value={newQual.nameKo} onChange={e => setNewQual({...newQual, nameKo: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">영문 자격명</label>
                    <input type="text" value={newQual.nameEn} onChange={e => setNewQual({...newQual, nameEn: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs" />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={saveNewQual}
                  className="w-full py-3 font-black text-xs rounded-xl shadow-sm transition-colors bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  위 설정으로 단어장에 등록하기
                </button>
              </div>
              )}
            </div>
          </div>
        </div>
      )}

      {isAddressModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in">
          <div className="bg-white border border-slate-200 rounded-[2.5rem] shadow-2xl max-w-3xl w-full max-h-[90vh] overflow-hidden flex flex-col">
            <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-slate-50 gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-black text-slate-900">⚙️ 전사 공통 주소지 및 팩스번호 설정</h2>
                <p className="text-[10px] text-slate-400 mt-1">
                  {canEditMaster
                    ? '※ 「시드 항목 복구(Edit)」는 누락·미사용분만 다시 채우며 기존 주소·팩스는 유지합니다.'
                    : '※ 조회 전용입니다. 수정·등록은 Edit 권한이 필요합니다.'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {canEditMaster && (
                  <button
                    type="button"
                    title="시드 기본 주소 중 없거나 미사용인 항목만 추가/재활성"
                    onClick={handleRestoreSeedAddresses}
                    className="text-[10px] font-black px-3 py-2 rounded-xl border transition-all bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                  >
                    시드 항목 복구(Edit)
                  </button>
                )}
                <button onClick={() => setIsAddressModalOpen(false)} className="w-8 h-8 rounded-full bg-slate-200 text-slate-600 hover:bg-slate-300 font-black text-sm">✕</button>
              </div>
            </div>
            
            <div className="p-6 overflow-y-auto space-y-6">
              <div>
                <h3 className="text-xs font-black text-slate-800 mb-3 tracking-widest uppercase">
                  등록된 공통 선택지 목록
                  <span className="ml-2 text-[10px] font-bold text-slate-400 normal-case tracking-normal">
                    ({addresses.length}건)
                  </span>
                </h3>
                <div className="space-y-3">
                  {addresses.map(a => (
                    <div key={a.id} className={`p-4 border rounded-2xl flex flex-col md:flex-row justify-between items-stretch md:items-center gap-4 transition-colors ${a.isActive ? 'border-slate-300 bg-white' : 'border-slate-100 bg-slate-50 opacity-60'}`}>
                      {editingAddressId === a.id && canEditMaster ? (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 flex-1">
                          <input type="text" value={editAddressForm.label || ''} onChange={e => setEditAddressForm({...editAddressForm, label: e.target.value})} className="border p-1 text-xs rounded font-bold" placeholder="선택지명" />
                          <input type="text" value={editAddressForm.zipCode || ''} onChange={e => setEditAddressForm({...editAddressForm, zipCode: e.target.value})} className="border p-1 text-xs rounded font-mono" placeholder="우편번호" />
                          <input type="text" value={editAddressForm.addressKo || ''} onChange={e => setEditAddressForm({...editAddressForm, addressKo: e.target.value})} className="border p-1 text-xs rounded md:col-span-2" placeholder="국문 기본 주소 (도로명)" />
                          <input type="text" value={editAddressForm.addressDetailKo || ''} onChange={e => setEditAddressForm({...editAddressForm, addressDetailKo: e.target.value})} className="border p-1 text-xs rounded md:col-span-2" placeholder="국문 상세 주소 (건물·층)" />
                          <input type="text" value={editAddressForm.addressEn || ''} onChange={e => setEditAddressForm({...editAddressForm, addressEn: e.target.value})} className="border p-1 text-xs rounded md:col-span-2" placeholder="영문 주소" />
                          <input type="text" value={editAddressForm.fax || ''} onChange={e => setEditAddressForm({...editAddressForm, fax: e.target.value})} className="border p-1 text-xs rounded font-mono" placeholder="국문 팩스" />
                          <input type="text" value={editAddressForm.faxEn || ''} onChange={e => setEditAddressForm({...editAddressForm, faxEn: e.target.value})} className="border p-1 text-xs rounded font-mono" placeholder="영문 팩스" />
                        </div>
                      ) : (
                        <div className="space-y-1 flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className={`text-xs font-black ${a.isActive ? 'text-blue-700' : 'text-slate-400'}`}>{a.label}</span>
                            {!a.isActive && <span className="text-[10px] font-bold bg-slate-200 text-slate-500 px-2 py-0.5 rounded">미사용</span>}
                          </div>
                          <p className="text-[11px] text-slate-600 font-bold">[{a.zipCode}] {formatCompanyAddressKo(a)}</p>
                          <p className="text-[11px] text-slate-400 leading-normal">{a.addressEn}</p>
                          <p className="text-[11px] font-mono text-slate-500">Fax: {a.fax} / En Fax: {a.faxEn}</p>
                        </div>
                      )}
                      {canEditMaster && (
                      <div className="flex items-center gap-1 md:flex-col justify-end min-w-[80px]">
                        {editingAddressId === a.id ? (
                          <>
                            <button
                              type="button"
                              onClick={executeUpdateAddress}
                              className="w-full py-1 font-black text-[10px] rounded bg-emerald-600 text-white hover:bg-emerald-700"
                            >
                              저장
                            </button>
                            <button onClick={() => setEditingAddressId(null)} className="w-full py-1 bg-slate-200 text-slate-600 font-black text-[10px] rounded hover:bg-slate-300">취소</button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingAddressId(a.id);
                                setEditAddressForm(a);
                              }}
                              className="w-full py-1 font-black text-[10px] rounded bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                            >
                              수정(Edit)
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleAddressActive(a.id)}
                              className={`w-full py-1 text-[10px] font-black rounded ${
                                  a.isActive
                                    ? 'bg-white border border-slate-300 text-slate-600 hover:bg-slate-50'
                                    : 'bg-slate-800 border border-slate-800 text-white hover:bg-slate-700'
                              }`}
                            >
                              {a.isActive ? '중단(Edit)' : '사용(Edit)'}
                            </button>
                            <button
                              type="button"
                              onClick={() => executeDeleteAddress(a.id, a.label)}
                              className="w-full py-1 font-black text-[10px] rounded bg-rose-50 border border-rose-200 text-rose-600 hover:bg-rose-100"
                            >
                              삭제(Edit)
                            </button>
                          </>
                        )}
                      </div>
                      )}
                    </div>
                  ))}
                  {addresses.length === 0 && (
                    <p className="text-xs text-slate-400 text-center py-4">등록된 공통 선택지가 없습니다.</p>
                  )}
                </div>
              </div>

              {canEditMaster && (
              <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-4">
                <h3 className="text-xs font-black text-slate-800 tracking-widest uppercase">➕ 신규 선택지(주소/팩스) 등록</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">선택지명 (예: 12F 경영기획본부)</label>
                    <input type="text" value={newAddress.label || ''} onChange={e => setNewAddress({...newAddress, label: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">우편번호</label>
                    <input type="text" value={newAddress.zipCode || ''} onChange={e => setNewAddress({...newAddress, zipCode: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs font-mono" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">국문 기본 주소 (도로명)</label>
                    <input type="text" value={newAddress.addressKo || ''} onChange={e => setNewAddress({...newAddress, addressKo: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs" placeholder="예: 서울특별시 중구 세종대로 39" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">국문 상세 주소 (건물·층)</label>
                    <input type="text" value={newAddress.addressDetailKo || ''} onChange={e => setNewAddress({...newAddress, addressDetailKo: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs" placeholder="예: 대한상공회의소빌딩 12층" />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">영문 주소</label>
                    <input type="text" value={newAddress.addressEn || ''} onChange={e => setNewAddress({...newAddress, addressEn: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">팩스 번호 (국문)</label>
                    <input type="text" value={newAddress.fax || ''} onChange={e => setNewAddress({...newAddress, fax: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">팩스 번호 (영문)</label>
                    <input type="text" value={newAddress.faxEn || ''} onChange={e => setNewAddress({...newAddress, faxEn: e.target.value})} className="w-full p-2 border border-slate-200 rounded text-xs font-mono" />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={saveNewAddress}
                  className="w-full mt-2 py-3 font-black text-xs rounded-xl shadow-sm transition-colors bg-blue-600 text-white hover:bg-blue-700"
                >
                  위 설정으로 공통 주소지 등록하기
                </button>
              </div>
              )}
            </div>
          </div>
        </div>
      )}

      <BusinessCardAdminApplyModal
        open={isAdminApplyOpen}
        onClose={() => setIsAdminApplyOpen(false)}
        onSaved={fetchRequests}
        units={units}
        duties={visibleDuties}
        grades={visibleGrades}
        addresses={addresses}
        qualifications={qualifications}
        sheetsPerPack={sheetsPerPack}
      />
    </div>
  );
}