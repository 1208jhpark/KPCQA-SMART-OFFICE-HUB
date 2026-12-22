// src/components/asset/supplies/MasterDashboardModule.tsx
'use client';
     
import React, { useState, useEffect, useMemo, Suspense, useRef } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { getKSTDateString } from '@/utils/dateUtils';
import { resolveInterfaceEditState, isSystemLv1User, isEditSpecialOnPath } from '@/lib/permission-utils';
import { parseSupplyOwnerDepts, parseSupplyOwnerUnitIds, resolveTopOrgName } from '@/utils/orgUnits';
import { isSupplyDirectStockLocked, withSupplyStockLocked } from '@/utils/supplyStockLock';
import {
  formatSupplyIssueUnitsLabel,
  getSupplyIssueUnits,
  splitSupplyQty,
  formatSupplyQty,
} from '@/utils/supplyIssueUnits';
import LoadingState from '@/components/common/LoadingState';
import DeptAssigneeLine, { useDeptAssignees } from '@/components/common/DeptAssigneeLine';
import {
  SUPPLIES_MASTER_TABS,
  useInterfaceStepTabs,
} from '@/lib/interface-step-tabs';

const MENU_PATH = '/asset/supplies/master/dashboard';
     
function SuppliesMasterDashboardContent({ currentUser: propUser }: { currentUser?: any }) {
  const pathname = usePathname();
  const tabs = useInterfaceStepTabs(SUPPLIES_MASTER_TABS, '/asset/supplies/master');
  const { editorNames } = useDeptAssignees(MENU_PATH);
  
  const [items, setItems] = useState<any[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [pendingItemIds, setPendingItemIds] = useState<string[]>([]);
  const [currentUser, setCurrentUser] = useState<any>(propUser || null);
  const [interfaceConfig, setInterfaceConfig] = useState<any>(null);
  const [allMenus, setAllMenus] = useState<any[]>([]);
  const [permissionSummary, setPermissionSummary] = useState<{
    masterName: string;
    accessDesignate: string;
    accessOrg: string;
    accessLevel: string;
    editDesignate: string;
    editLevel: string;
  } | null>(null);
  
  const [config, setConfig] = useState<any>(null);
  const [masterData, setMasterData] = useState<any[]>([]);
  const [orgUnits, setOrgUnits] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
     
  const [editModal, setEditModal] = useState<any | null>(null);
  const [stockInModal, setStockInModal] = useState<any | null>(null);
  const [statFilter, setStatFilter] = useState<'ALL' | 'PENDING' | 'WARNING' | 'OUT'>('ALL');
  const [actionMenu, setActionMenu] = useState<{ id: string; top: number; left: number } | null>(
    null
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
     
  const fetchDashboardData = async () => {
    setLoading(true);
    try {
      const ts = Date.now();
      const [dashRes, confRes, mastRes, userRes, ifRes, summaryRes, unitsRes] = await Promise.all([
        fetch(`/api/asset/supplies/master/dashboard?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/admin/config?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/admin/master-data?t=${ts}`, { cache: 'no-store' }),
        !propUser ? fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }) : Promise.resolve(null),
        fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' }).catch(() => null),
        fetch(`/api/admin/interface/summary?path=${encodeURIComponent(MENU_PATH)}&t=${ts}`, {
          cache: 'no-store',
        }).catch(() => null),
        fetch(`/api/admin/units?active=true&t=${ts}`, { cache: 'no-store' }).catch(() => null),
      ]);
     
      if (dashRes.ok) {
        const data = await dashRes.json();
        setItems(data.items || []);
        setPendingCount(Number(data.pendingCount) || 0);
        setPendingItemIds(Array.isArray(data.pendingItemIds) ? data.pendingItemIds : []);
      } else if (dashRes.status === 401 || dashRes.status === 403) {
        const err = await dashRes.json().catch(() => ({}));
        alert(err.error || '마스터 대시보드 권한이 없습니다.');
      }

      if (confRes.ok) setConfig(await confRes.json());
      if (mastRes.ok) setMasterData(await mastRes.json());
      
      if (!propUser && userRes?.ok) {
        setCurrentUser(await userRes.json());
      }

      if (ifRes && ifRes.ok) {
        const interfaces = await ifRes.json();
        setAllMenus(Array.isArray(interfaces) ? interfaces : []);
        const menu = Array.isArray(interfaces)
          ? interfaces.find((m: any) => m.path === MENU_PATH || m.path?.includes('/supplies/master/dashboard'))
          : null;
        setInterfaceConfig(menu || null);
      } else {
        setInterfaceConfig(null);
      }

      if (summaryRes && summaryRes.ok) setPermissionSummary(await summaryRes.json());
      else setPermissionSummary(null);

      if (unitsRes && unitsRes.ok) {
        const units = await unitsRes.json();
        setOrgUnits(Array.isArray(units) ? units : []);
      } else {
        setOrgUnits([]);
      }
    } catch (e) {
      console.error("Master Dashboard Sync Error", e);
      alert('서버와 통신할 수 없습니다.');
    } finally {
      setLoading(false);
    }
  };
     
  useEffect(() => {
    fetchDashboardData();
  }, []);

  useEffect(() => {
    setActionMenu(null);
  }, [statFilter]);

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

  const canEdit = useMemo(
    () => resolveInterfaceEditState(currentUser, interfaceConfig).isEditor,
    [currentUser, interfaceConfig]
  );

  const isLv1 = useMemo(() => {
    if (!currentUser) return false;
    const roles = Array.isArray(currentUser.roles) ? currentUser.roles : [currentUser.role];
    return (roles || []).some((r: any) => {
      const m = String(r || '').match(/\d+/);
      return m ? `LV_${m[0]}` === 'LV_1' : String(r) === 'LV_1';
    });
  }, [currentUser]);

  /** 게시 후 잠긴 현재고 강제보정 — LV_1 · interface Edit Special(Master·Task Editor) */
  const canForceStock = useMemo(
    () => isLv1 || isEditSpecialOnPath(currentUser, MENU_PATH, allMenus),
    [isLv1, currentUser, allMenus]
  );

  const alertNoEditPermission = () => alert('편집 권한이 없습니다.');
  const alertNoLv1Permission = () => alert('LV_1(마스터) 권한이 필요합니다.');
  const disabledActionBtn =
    'px-2 py-1 rounded text-[11px] font-medium bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-70 whitespace-nowrap';
     
  const stats = useMemo(() => {
    const activeItems = items.filter(i => i.is_active !== false); 
    const totalItems = activeItems.length;
    
    const warningCount = activeItems.filter(item => {
      const stock = Number(item.current_stock) || 0;
      const safety = Number(item.alert_qty) || 0;
      return stock > 0 && stock <= safety;
    }).length;
    const outOfStockCount = activeItems.filter(item => Number(item.current_stock) === 0).length;
    
    return { totalItems, warningCount, outOfStockCount, pendingReqs: pendingCount };
  }, [items, pendingCount]);
     
  const filteredItems = useMemo(() => {
    let list = items.filter(i => i.is_active !== false);
    
    if (statFilter === 'WARNING') {
      list = list.filter((i) => {
        const stock = Number(i.current_stock) || 0;
        const safety = Number(i.alert_qty) || 0;
        return stock > 0 && stock <= safety;
      });
    } else if (statFilter === 'OUT') {
      list = list.filter(i => Number(i.current_stock) === 0);
    } else if (statFilter === 'PENDING') {
      const idSet = new Set(pendingItemIds);
      list = list.filter(i => idSet.has(i.id));
    }
    
    return list.sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
  }, [items, pendingItemIds, statFilter]);
  
  const supplyOptions = useMemo(() => {
    if (!config?.supply_category_group || !masterData.length) return [];
    const group = masterData.find(g => g.id === config.supply_category_group);
    return group?.codes?.filter((c: any) => c.is_active && !c.is_archived) || [];
  }, [config, masterData]);
     
  const unitOptions = useMemo(() => {
    if (!config?.unit_category_group || !masterData.length) return [];
    const group = masterData.find(g => g.id === config.unit_category_group);
    return group?.codes?.filter((c: any) => c.is_active && !c.is_archived) || [];
  }, [config, masterData]);

  /** 물품소속 — /admin/units 활성 목록 · sort_order 유지 (최상위 = 전 조직 풀) */
  const ownerDeptUnits = useMemo(() => {
    return orgUnits.filter((u: any) => String(u?.unit_name || '').trim());
  }, [orgUnits]);

  const topOrgName = useMemo(() => resolveTopOrgName(orgUnits), [orgUnits]);

  const formatOwnerDeptsLabel = (raw: unknown) => {
    const names = parseSupplyOwnerDepts(raw);
    if (!names.length) return topOrgName || '-';
    return names.join(' · ');
  };
  
  const formatNum = (num: any) => Number(num || 0).toLocaleString();

  const toggleOwnerDept = (unitName: string, unitId?: string) => {
    const name = String(unitName || '').trim();
    if (!name) return;
    setEditModal((prev: any) => {
      if (!prev) return prev;
      const cur = Array.isArray(prev.owner_depts) ? prev.owner_depts.map(String) : [];
      const curIds = Array.isArray(prev.owner_unit_ids) ? prev.owner_unit_ids.map(String) : [];
      const next = cur.includes(name) ? cur.filter((n: string) => n !== name) : [...cur, name];
      const id = String(unitId || '').trim();
      let nextIds = curIds;
      if (id) {
        nextIds = cur.includes(name)
          ? curIds.filter((x: string) => x !== id)
          : Array.from(new Set([...curIds, id]));
      } else {
        nextIds = next
          .map((n: string) =>
            String(ownerDeptUnits.find((u: any) => u.unit_name === n)?.id || '').trim()
          )
          .filter(Boolean);
      }
      return { ...prev, owner_depts: next, owner_unit_ids: nextIds };
    });
  };
  
  const handleAddNewClick = () => {
    if (!canEdit) return alertNoEditPermission();
    const defaultOwner = topOrgName || ownerDeptUnits[0]?.unit_name || '';
    const defaultId = defaultOwner
      ? String(ownerDeptUnits.find((u: any) => u.unit_name === defaultOwner)?.id || '').trim()
      : '';
    setEditModal({
      isNew: true,
      id: '',
      name: supplyOptions[0]?.label || '',
      current_stock: 0,
      alert_qty: 0,
      cs_l: '0',
      cs_s: '0',
      aq_l: '0',
      aq_s: '0',
      r_unit: unitOptions[0]?.label || 'EA',
      r_unit_2: '',
      r_unit_2_ratio: '1',
      r_unit_issue: true,
      r_unit_2_issue: true,
      owner_depts: defaultOwner ? [defaultOwner] : [],
      owner_unit_ids: defaultId ? [defaultId] : [],
      note: '',
      publish_note: '',
      image_url: '',
      canEditStock: true,
      stockLocked: false,
    });
  };

  const handleRestoreSeedItems = async () => {
    if (!canEdit) return alertNoEditPermission();
    if (
      !confirm(
        '시드 기본 품목 중 없거나 보관(비활성)된 항목만 추가/재활성합니다.\n신규 추가 시 현재고·안전재고는 0이며 게시(올리기) 전 수정에서 현재고를 설정할 수 있습니다.\n이미 활성인 품목의 단위·비고·재고는 그대로 둡니다. 계속할까요?'
      )
    ) {
      return;
    }
    try {
      const res = await fetch('/api/asset/supplies/master/dashboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore-seeds' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return alert(data.error || data.message || '시드 항목 복구 실패');
      }
      alert(data.message || '시드 항목 복구 완료');
      fetchDashboardData();
    } catch {
      alert('시드 항목 복구 중 오류가 발생했습니다.');
    }
  };
     
  const handleEditClick = (item: any) => {
    if (!canEdit) return alertNoEditPermission();
    let ext: Record<string, any> = {};
    try {
      ext = item.description ? JSON.parse(item.description) : {};
    } catch {
      ext = {};
    }
    const owners = parseSupplyOwnerDepts(item.owner_dept);
    const ownerIds = parseSupplyOwnerUnitIds(item.owner_unit_ids);
    const stockLocked = isSupplyDirectStockLocked(item);
    const issueUnits = getSupplyIssueUnits(ext);
    const alertQty = Number.isFinite(Number(item.alert_qty)) ? Number(item.alert_qty) : 0;
    const csSplit = splitSupplyQty(ext, Number(item.current_stock) || 0);
    const aqSplit = splitSupplyQty(ext, alertQty);
    setEditModal({
      isNew: false,
      id: item.id,
      name: item.name,
      current_stock: Number(item.current_stock),
      alert_qty: alertQty,
      cs_l: String(csSplit.large),
      cs_s: String(csSplit.small),
      aq_l: String(aqSplit.large),
      aq_s: String(aqSplit.small),
      r_unit: issueUnits.s_unit,
      r_unit_2: issueUnits.s_unit_2,
      r_unit_2_ratio: String(issueUnits.s_unit_2_ratio || 1),
      r_unit_issue: issueUnits.issue_s,
      r_unit_2_issue: issueUnits.s_unit_2 ? issueUnits.issue_2 : true,
      owner_depts: owners.length ? owners : (topOrgName ? [topOrgName] : []),
      owner_unit_ids: ownerIds.length
        ? ownerIds
        : (owners.length ? owners : (topOrgName ? [topOrgName] : []))
            .map((n: string) =>
              String(ownerDeptUnits.find((u: any) => u.unit_name === n)?.id || '').trim()
            )
            .filter(Boolean),
      note: ext.note || '',
      publish_note: ext.publish_note || '',
      image_url: item.image_url || '',
      // 최초 게시 전(올리기 상태)·이력 없음 → 현재고 직접 설정 허용 / 게시 후·강제보정 권한자 제외 잠금
      canEditStock: canForceStock || !stockLocked,
      stockLocked,
    });
  };
     
  /** 현재고·알람 입력 — "[소] 장 / [대] 박스" (대기준 없으면 소기준 1칸) */
  const renderSplitQtyInputs = (lKey: string, sKey: string, tone: string) => {
    if (!editModal) return null;
    const hasLarge = Boolean(String(editModal.r_unit_2 || '').trim());
    const inputCls = `w-full min-w-0 p-2.5 bg-white border rounded-xl text-xs font-black outline-none shadow-sm text-right ${tone}`;
    const numInput = (key: string) => (
      <input
        type="number"
        min="0"
        step={1}
        required
        value={editModal[key] ?? '0'}
        onChange={(e) => setEditModal({ ...editModal, [key]: e.target.value })}
        onFocus={(e) => e.target.select()}
        className={inputCls}
      />
    );
    return (
      <div className="flex items-center gap-1.5">
        <div className="flex-1 flex items-center gap-1">
          {numInput(sKey)}
          <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap">{editModal.r_unit || '소기준'}</span>
        </div>
        {hasLarge ? (
          <>
            <span className="text-slate-300 font-bold">/</span>
            <div className="flex-1 flex items-center gap-1">
              {numInput(lKey)}
              <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap">{editModal.r_unit_2}</span>
            </div>
          </>
        ) : null}
      </div>
    );
  };

  /** 대기준 변경 — 없음으로 바꾸면 대기준 입력분을 소기준 개수로 합쳐 재고 손실 방지 */
  const changeUnit2 = (value: string) => {
    if (value) return setEditModal({ ...editModal, r_unit_2: value });
    const ratio = Math.max(1, Math.floor(Number(editModal.r_unit_2_ratio) || 1));
    const fold = (l: unknown, s: unknown) =>
      String(
        Math.max(0, Math.floor(Number(s) || 0)) + Math.max(0, Math.floor(Number(l) || 0)) * ratio
      );
    setEditModal({
      ...editModal,
      r_unit_2: '',
      r_unit_2_ratio: '1',
      cs_s: fold(editModal.cs_l, editModal.cs_s),
      cs_l: '0',
      aq_s: fold(editModal.aq_l, editModal.aq_s),
      aq_l: '0',
    });
  };

  /** 지급기준 — 소기준/대기준 줄 맨 앞 체크박스 */
  const issueCheckbox = (key: 'r_unit_issue' | 'r_unit_2_issue', disabled: boolean) => (
    <input
      type="checkbox"
      disabled={disabled}
      checked={!disabled && editModal?.[key] !== false}
      onChange={(e) => setEditModal({ ...editModal, [key]: e.target.checked })}
      title={disabled ? '단위를 먼저 선택하세요' : '사용자 지급(신청) 단위로 사용'}
      className="w-4 h-4 accent-rose-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
    />
  );

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 2 * 1024 * 1024) return alert("이미지 용량은 2MB를 초과할 수 없습니다.");
      const reader = new FileReader();
      reader.onloadend = () => setEditModal((prev: any) => ({ ...prev, image_url: reader.result as string }));
      reader.readAsDataURL(file);
    }
  };
     
  const handleSaveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return alertNoEditPermission();
    if (!editModal.name.trim()) return alert('품목명을 선택/입력해주세요.');
    if (!editModal.isNew && !editModal.id.trim()) return alert('품목 정보가 올바르지 않습니다.');
     
    const ownerDepts = Array.isArray(editModal.owner_depts)
      ? editModal.owner_depts.map((n: string) => String(n).trim()).filter(Boolean)
      : [];
    if (!ownerDepts.length) return alert('물품소속(조직)을 1개 이상 선택해주세요.');
    const sUnit = String(editModal.r_unit || '').trim();
    if (!sUnit) return alert('기본 지급단위를 선택해 주세요.');
    const sUnit2 = String(editModal.r_unit_2 || '').trim();
    const ratio = Math.floor(Number(editModal.r_unit_2_ratio) || 0);
    if (sUnit2) {
      if (sUnit2 === sUnit) return alert('보조 지급단위는 기본 단위와 달라야 합니다.');
      if (ratio < 1) return alert('대기준 환산은 1 이상이어야 합니다. (예: 1박스 = 500장)');
    }
    const issueS = editModal.r_unit_issue !== false;
    const issue2 = Boolean(sUnit2) && editModal.r_unit_2_issue !== false;
    if (!issueS && !issue2) return alert('사용자 지급단위를 1개 이상 선택해 주세요.');
    // 입력은 대기준+소기준, 저장은 소기준 개수
    const toBase = (l: unknown, s: unknown) =>
      Math.max(0, Math.floor(Number(s) || 0)) +
      (sUnit2 ? Math.max(0, Math.floor(Number(l) || 0)) * ratio : 0);
    const canEditStock = Boolean(editModal.isNew || editModal.canEditStock || canForceStock);
    const payload = {
      ...(editModal.isNew ? {} : { id: editModal.id.trim() }),
      name: editModal.name,
      // 신규·최초게시 전·강제보정 권한자만 현재고 전송 (잠금 후 평소는 입고 API)
      ...(canEditStock ? { current_stock: toBase(editModal.cs_l, editModal.cs_s) } : {}),
      alert_qty: toBase(editModal.aq_l, editModal.aq_s),
      s_unit_issue: issueS,
      s_unit_2_issue: issue2,
      category: '소모품',
      owner_depts: ownerDepts,
      owner_unit_ids: Array.isArray(editModal.owner_unit_ids)
        ? editModal.owner_unit_ids.map((x: string) => String(x).trim()).filter(Boolean)
        : ownerDepts
            .map((n: string) =>
              String(ownerDeptUnits.find((u: any) => u.unit_name === n)?.id || '').trim()
            )
            .filter(Boolean),
      s_unit: sUnit,
      s_unit_2: sUnit2,
      s_unit_2_ratio: sUnit2 ? ratio : 0,
      image_url: editModal.image_url || '',
      note: editModal.note || '',
      publish_note: editModal.publish_note || '',
    };
     
    try {
      const res = await fetch('/api/asset/supplies/master/dashboard', {
        method: editModal.isNew ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      
      if (res.ok) {
        alert(editModal.isNew ? '✅ 신규 품목이 서버에 등록되었습니다.' : '✅ 정보가 서버에 성공적으로 수정되었습니다.');
        setEditModal(null);
        fetchDashboardData();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`🚨 저장 실패: ${err.error || '알 수 없는 오류'}`);
      }
    } catch (e) {
      alert('서버와 통신할 수 없습니다.');
    }
  };
     
  const stockInTotal = (m: any) => {
    if (!m) return 0;
    const ratio = Math.floor(Number(m.ratio) || 0);
    const l = m.l_unit && ratio >= 1 ? Math.max(0, Math.floor(Number(m.in_l) || 0)) : 0;
    return l * ratio + Math.max(0, Math.floor(Number(m.in_s) || 0));
  };

  // 입고 = 대기준 × 환산 + 소기준 → 재고(소기준) 반영 — 금액·구입처는 production 정산 영역
  const handleStockInSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return alertNoEditPermission();
    const sUnit = String(stockInModal.s_unit || '').trim();
    const lUnit = String(stockInModal.l_unit || '').trim();
    const ratio = Math.floor(Number(stockInModal.ratio) || 0);
    const inL = lUnit && ratio >= 1 ? Math.max(0, Math.floor(Number(stockInModal.in_l) || 0)) : 0;
    const inS = Math.max(0, Math.floor(Number(stockInModal.in_s) || 0));
    const stockQty = stockInTotal(stockInModal);

    if (stockQty <= 0) return alert('입고 수량을 1 이상 입력하세요.');

    // 입고대장 엑셀 호환 — 한 단위만 입력했으면 그 단위, 혼합이면 소기준 합계
    const onlyLarge = inL > 0 && inS === 0;
    const pQty = onlyLarge ? inL : stockQty;
    const pUnit = onlyLarge ? lUnit : sUnit;
    const linkQty = onlyLarge ? ratio : 1;

    const payload = {
      action: 'stock_in',
      item_id: stockInModal.id,
      p_qty: pQty,
      p_unit: pUnit,
      link_qty: linkQty,
      s_unit: sUnit,
      in_l: inL,
      in_s: inS,
      l_unit: lUnit || undefined,
      qty: stockQty,
      unit_price: 0,
      total_price: 0,
      extra_cost: 0,
      purchase_date: stockInModal.stock_in_date,
      note: stockInModal.note || '창고 재고 입고',
    };
     
    try {
      const res = await fetch('/api/asset/supplies/master/dashboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
     
      if (res.ok) {
        alert(`✅ 서버 입고 처리 완료!\n재고가 +${stockQty.toLocaleString()}${sUnit ? ` ${sUnit}` : ''} 증가했습니다.`);
        setStockInModal(null);
        fetchDashboardData();
      } else {
        const err = await res.json();
        alert(`입고 실패: ${err.error}`);
      }
    } catch (error) {
      alert('입고 통신 에러가 발생했습니다.');
    }
  };
     
  const handleTogglePublish = async (id: string, currentStatus: boolean) => {
    if (!canEdit) return alertNoEditPermission();
    const nextStatus = !currentStatus;
    if (!confirm(nextStatus ? '해당 물품을 사용자 앱에 [게시올리기] 하시겠습니까?' : '사용자 앱에서 [게시내리기] 처리하시겠습니까?')) return;

    // 최초 게시 올리기 → stock_locked 영구 (이후 내리기해도 현재고 직접수정 불가)
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        if (!nextStatus) return { ...item, is_published: false };
        return {
          ...item,
          is_published: true,
          description: withSupplyStockLocked(item.description),
        };
      })
    );

    try {
      const res = await fetch('/api/asset/supplies/master/dashboard', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, is_published: nextStatus }),
      });
      if (res.ok) {
        fetchDashboardData();
      } else {
        alert('상태 변경 실패. 서버 오류입니다.');
        fetchDashboardData();
      }
    } catch (e) {
      alert('상태 변경 통신 실패');
      fetchDashboardData();
    }
  };
     
  const handleArchive = async (id: string) => {
    if (!canEdit) return alertNoEditPermission();
    const reason = prompt('보관함으로 이동합니다.\n보관(폐기) 사유를 명확히 입력해주세요:');
    if (reason === null || reason.trim() === '') return alert('사유가 입력되지 않아 취소되었습니다.');
    
    try {
      const payload = {
        id,
        is_active: false,
        disposal_date: getKSTDateString(),
        disposal_reason: reason.trim(),
      };
     
      const res = await fetch('/api/asset/supplies/master/dashboard', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      
      if (res.ok) {
        alert('보관함으로 성공적으로 이동되었습니다.');
        fetchDashboardData();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.error || '아카이브 처리 실패');
      }
    } catch (e) { alert("아카이브 처리 실패"); }
  };

  /** 삭제: Edit 권한 + 신청·입고 이력 0건일 때만 (잘못 등록한 데이터 정리용) */
  const handleDeleteItem = async (item: any) => {
    if (!canEdit) return alertNoEditPermission();

    const usageCount = Number(item?._count?.requests || 0) + Number(item?._count?.purchases || 0);
    if (usageCount > 0) {
      return alert('신청·입고 이력이 있어 삭제할 수 없습니다. 보관 처리만 가능합니다.');
    }

    if (!confirm('정말 삭제하시겠습니까?\n이 작업은 되돌릴 수 없으며, 마스터에서 완전히 영구 삭제됩니다.')) return;

    try {
      const res = await fetch(`/api/asset/supplies/master/dashboard?id=${item.id}`, { method: 'DELETE' });
      if (res.ok) {
        alert('완전히 삭제되었습니다.');
        fetchDashboardData();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`삭제 불가: ${err.error || '권한을 확인하세요.'}`);
      }
    } catch (e) {
      alert('삭제 통신 실패');
    }
  };
     
  if (loading) return <LoadingState />;
     
  return (
    <div className="w-full max-w-[1750px] mx-auto space-y-6 p-8 font-sans text-slate-900 pb-24 animate-fade-in">
      
{/* client-search 배너 규격: emerald→teal · orbs · label 10px / title 2xl / desc xs */}
<div className="w-full bg-gradient-to-r from-emerald-900 to-teal-900 rounded-3xl text-white shadow-lg relative overflow-hidden px-6 md:px-8 py-6">
  <div className="absolute right-0 top-0 w-64 h-64 bg-emerald-400/15 rounded-full blur-3xl -translate-y-1/3 translate-x-1/4 pointer-events-none" />
  <div className="absolute left-1/4 bottom-0 w-48 h-48 bg-teal-800/20 rounded-full blur-3xl translate-y-1/2 pointer-events-none" />
  <div className="relative z-10">
    <h3 className="text-[10px] font-medium uppercase tracking-widest text-emerald-400 mb-2.5">
      CENTRAL SUPPLIES CONTROL TOWER
    </h3>
    <h1 className="text-2xl tracking-tight leading-none">
      <span className="text-white font-medium">소모품 마스터 관리 통제실</span>
    </h1>
    <p className="text-emerald-100/90 text-xs mt-3 leading-relaxed">
      전사 소모품의 전체 관리 및 실시간 재고 현황을 모니터링하고 관리합니다.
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
            const showPendingBadge = tab.id === 'requests' && stats.pendingReqs > 0;
            return (
              <Link
                key={tab.id}
                href={tab.path}
                className={`px-5 py-2 rounded-md text-xs font-black transition-all flex items-center gap-2 ${
                  isActive
                    ? `bg-white ${tab.activeColor || 'text-indigo-600'} shadow-sm border border-slate-200/80`
                    : 'text-slate-500 hover:text-slate-800'
                } ${showPendingBadge && !isActive ? 'ring-1 ring-red-300/80' : ''}`}
              >
                <span>{tab.label}</span>
                {showPendingBadge && (
                  <span className="inline-flex items-center justify-center min-w-[1.35rem] h-5 px-1.5 rounded-full bg-red-600 text-white text-[10px] font-black font-mono shadow-sm animate-pulse">
                    {stats.pendingReqs}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
        <p className="text-[10px] text-slate-400 font-bold px-3 hidden lg:block">
          ※ 탭을 클릭하여 대시보드·신청·입고·아카이브를 전환합니다.
        </p>
      </div>
     
      <div className="bg-white border border-slate-200 rounded-md shadow-sm overflow-hidden animate-in fade-in slide-in-from-top-4 duration-300">
        <div className="p-3 px-5 bg-slate-200/70 border-b border-slate-300 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <div className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0"></div>
            <h2 className="text-sm font-black text-slate-800 tracking-tight">
              {statFilter === 'ALL' ? '실시간 창고 재고 현황 보드' : 
               statFilter === 'PENDING' ? '신청 대기중인 물품 리스트' : 
               statFilter === 'WARNING' ? '재고부족 물품 리스트' : '품절된 물품 리스트'}
            </h2>
            <DeptAssigneeLine editorNames={editorNames} />
            <div className="flex items-center gap-1 ml-1">
              <button
                type="button"
                onClick={() => setStatFilter('ALL')}
                className={`px-2.5 py-1 rounded-md text-[10px] font-medium transition-colors ${
                  statFilter === 'ALL'
                    ? 'bg-slate-800 text-white'
                    : 'bg-white text-slate-500 border border-slate-200 hover:bg-slate-50'
                }`}
              >
                전체 {stats.totalItems}
              </button>
              <button
                type="button"
                onClick={() => setStatFilter((prev) => (prev === 'WARNING' ? 'ALL' : 'WARNING'))}
                className={`px-2.5 py-1 rounded-md text-[10px] font-medium transition-colors ${
                  statFilter === 'WARNING'
                    ? 'bg-orange-500 text-white'
                    : 'bg-orange-50 text-orange-600 border border-orange-100 hover:bg-orange-100'
                }`}
              >
                재고부족 {stats.warningCount}
              </button>
              <button
                type="button"
                onClick={() => setStatFilter((prev) => (prev === 'OUT' ? 'ALL' : 'OUT'))}
                className={`px-2.5 py-1 rounded-md text-[10px] font-medium transition-colors ${
                  statFilter === 'OUT'
                    ? 'bg-red-600 text-white'
                    : 'bg-red-50 text-red-600 border border-red-100 hover:bg-red-100'
                }`}
              >
                품절 {stats.outOfStockCount}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            <button
              type="button"
              onClick={handleRestoreSeedItems}
              title={
                canEdit
                  ? '시드 기본 품목 중 없거나 비활성인 항목만 추가/재활성 (Edit)'
                  : '편집 권한 필요'
              }
              className={
                canEdit
                  ? 'px-3 py-2 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-[11px] font-medium hover:bg-emerald-100 transition-all shadow-sm'
                  : 'px-3 py-2 bg-slate-100 text-slate-400 border border-slate-200 rounded-lg text-[11px] font-medium cursor-not-allowed opacity-70'
              }
            >
              시드 항목 복구(Edit)
            </button>
            <button
              type="button"
              onClick={handleAddNewClick}
              title={canEdit ? '신규 물품 추가' : '편집 권한 필요'}
              className={
                canEdit
                  ? 'px-5 py-2 bg-blue-600 text-white rounded-lg text-[11px] font-medium hover:bg-blue-700 transition-all shadow-sm flex items-center gap-1.5'
                  : 'px-5 py-2 bg-slate-100 text-slate-400 border border-slate-200 rounded-lg text-[11px] font-medium cursor-not-allowed opacity-70 flex items-center gap-1.5'
              }
            >
              + 신규 물품 추가(Edit)
            </button>
          </div>
        </div>
     
        <div className="overflow-hidden">
          <table className="w-full text-left border-collapse table-fixed">
            <colgroup>
              <col className="w-[3%]" />
              <col className="w-[17%]" />
              <col className="w-[13%]" />
              <col className="w-[13%]" />
              <col className="w-[13%]" />
              <col className="w-[13%]" />
              <col className="w-[9%]" />
              <col className="w-[8%]" />
              <col className="w-[11%]" />
            </colgroup>
            <thead className="bg-slate-100 text-slate-700 text-[11px] font-black uppercase tracking-widest border-b border-slate-200">
              <tr>
                <th className="h-12 pl-3 text-center">NO</th>
                <th className="h-12 px-3 text-left">품목명</th>
                <th className="h-12 px-1 text-center whitespace-nowrap text-blue-700 border-l border-slate-300 bg-blue-50/60">현재고</th>
                <th className="h-12 px-1 text-center whitespace-nowrap bg-blue-50/60">안전재고</th>
                <th className="h-12 px-1 text-center whitespace-nowrap bg-blue-50/60">재고 상태</th>
                <th className="h-12 px-2 text-left bg-blue-50/60">관리 비고</th>
                <th className="h-12 px-1 text-center whitespace-nowrap text-amber-700 border-l border-slate-300 bg-amber-50/60">지급단위</th>
                <th className="h-12 px-1 text-center break-keep leading-tight text-amber-700 bg-amber-50/60">소모품신청 물품게시(Edit)</th>
                <th className="h-12 px-1.5 text-center whitespace-nowrap border-l border-slate-300">
                  <span className="inline-flex items-center justify-center gap-0.5">
                    관리액션(Edit)
                    <span
                      className="normal-case tracking-normal font-bold text-slate-400 cursor-help"
                      title="신청·입고 이력이 있는 품목은 삭제할 수 없습니다 (보관만 가능)"
                      aria-label="신청·입고 이력이 있는 품목은 삭제할 수 없습니다 (보관만 가능)"
                    >
                      ⓘ
                    </span>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-slate-100 text-[11px] font-bold text-slate-700">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-16 text-center text-slate-400 text-[11px]">
                    조건에 맞는 데이터가 없습니다.
                  </td>
                </tr>
              ) : (
                filteredItems.map((item, idx) => {
                  const ext = item.description ? JSON.parse(item.description) : {};
                  const issueUnits = getSupplyIssueUnits(ext);
                  const baseUnit = issueUnits.s_unit;
                  const unitsLabel = formatSupplyIssueUnitsLabel(ext);
                  const note = ext.note || '-';
                  const safeStock = Number(item.alert_qty) || 0;
                  const currentStock = Number(item.current_stock || 0);
                  const isDanger = currentStock > 0 && currentStock <= safeStock;
                  const isOut = currentStock === 0;
                  const isPublished = item.is_published !== false;

                  return (
                    <tr
                      key={item.id}
                      className={`transition-colors h-12 ${
                        isOut
                          ? 'bg-red-50/30 hover:bg-red-50'
                          : isDanger
                            ? 'bg-orange-50/30 hover:bg-orange-50'
                            : 'hover:bg-slate-50/50'
                      }`}
                    >
                      <td className="pl-3 text-center font-mono text-slate-500 tabular-nums">
                        {idx + 1}
                      </td>
                      <td className="px-3 min-w-0 text-left">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg border border-slate-200 overflow-hidden flex-shrink-0 bg-slate-100 flex justify-center items-center">
                            {item.image_url ? (
                              <img src={item.image_url} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <span className="text-[11px] opacity-40">📦</span>
                            )}
                          </div>
                          <div className="min-w-0 flex flex-col">
                            <span className="text-slate-900 truncate" title={item.name}>
                              {item.name}
                            </span>
                            <span
                              className="text-[11px] font-medium text-slate-400 truncate"
                              title={`물품소속: ${formatOwnerDeptsLabel(item.owner_dept)}`}
                            >
                              {formatOwnerDeptsLabel(item.owner_dept)}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td
                        className={`px-2 py-1 text-center break-keep leading-tight tabular-nums border-l border-slate-200 bg-blue-50/20 ${
                          isOut ? 'text-red-500' : isDanger ? 'text-orange-500' : 'text-blue-600'
                        }`}
                      >
                        {formatSupplyQty(ext, currentStock)}
                      </td>
                      <td className="px-2 py-1 text-center text-slate-500 tabular-nums break-keep leading-tight bg-blue-50/20">
                        {formatSupplyQty(ext, safeStock)}
                      </td>
                      <td className="px-2 text-center bg-blue-50/20">
                        <span
                          className={`inline-block border px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${
                            isOut
                              ? 'bg-red-50 text-red-600 border-red-200'
                              : isDanger
                                ? 'bg-orange-50 text-orange-600 border-orange-200'
                                : 'bg-emerald-50 text-emerald-600 border-emerald-100'
                          }`}
                        >
                          {isOut ? '품절' : isDanger ? '재고부족' : '정상운용'}
                        </span>
                      </td>
                      <td className="px-2 text-left truncate text-slate-700 bg-blue-50/20" title={note}>
                        {note}
                      </td>
                      <td
                        className="px-2 text-center text-amber-600 border-l border-slate-200 bg-amber-50/20"
                        title={unitsLabel}
                      >
                        <span className="inline-block max-w-full truncate text-[10px] font-bold leading-tight">
                          {unitsLabel}
                        </span>
                      </td>
                      <td className="px-2 text-center bg-amber-50/20">
                        <button
                          type="button"
                          onClick={() => handleTogglePublish(item.id, isPublished)}
                          title={canEdit ? (isPublished ? '게시내리기' : '게시올리기') : '편집 권한 필요'}
                          className={
                            canEdit
                              ? `w-full max-w-[6.5rem] mx-auto py-1 px-1.5 rounded-md text-[11px] font-medium shadow-sm transition-all border whitespace-nowrap ${
                                  isPublished
                                    ? 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100'
                                    : 'bg-slate-100 border-slate-200 text-slate-500 hover:bg-indigo-100 hover:border-indigo-200 hover:text-indigo-700'
                                }`
                              : 'w-full max-w-[6.5rem] mx-auto py-1 px-1.5 rounded-md text-[11px] font-medium border bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed opacity-70 whitespace-nowrap'
                          }
                        >
                          {isPublished ? '게시내리기' : '게시올리기'}
                        </button>
                      </td>
                      <td className="px-1.5 text-center border-l border-slate-200">
                        <div className="flex w-full items-center justify-center gap-1 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              if (!canEdit) return alertNoEditPermission();
                              setStockInModal({
                                id: item.id,
                                name: item.name,
                                in_l: '',
                                in_s: '',
                                s_unit: baseUnit,
                                l_unit: issueUnits.s_unit_2,
                                ratio: issueUnits.s_unit_2_ratio,
                                stock_in_date: getKSTDateString(),
                              });
                            }}
                            title={canEdit ? '입고' : '편집 권한 필요'}
                            className={
                              canEdit
                                ? 'px-2.5 py-1 rounded text-[11px] font-medium bg-emerald-600 text-white shadow-sm hover:bg-emerald-700 transition-colors whitespace-nowrap'
                                : disabledActionBtn
                            }
                          >
                            입고
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditClick(item)}
                            title={canEdit ? '수정' : '편집 권한 필요'}
                            className={
                              canEdit
                                ? 'px-2.5 py-1 rounded text-[11px] font-medium bg-white text-blue-600 border border-blue-200 shadow-sm hover:bg-blue-50 transition-colors whitespace-nowrap'
                                : disabledActionBtn
                            }
                          >
                            수정
                          </button>
                          <button
                            type="button"
                            data-action-kebab
                            title="더보기"
                            onClick={(e) => openActionMenu(e, item.id)}
                            className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
                              actionMenu?.id === item.id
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
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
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
              const row = items.find((i) => i.id === actionMenu.id);
              if (!row) return null;
              const usageCount =
                Number(row?._count?.requests || 0) + Number(row?._count?.purchases || 0);
              const canDelete = canEdit && usageCount === 0;
              return (
                <>
                  <button
                    type="button"
                    className={`w-full px-3 py-2 text-left text-[11px] font-medium ${
                      canEdit
                        ? 'text-slate-700 hover:bg-slate-50'
                        : 'text-slate-400 cursor-not-allowed'
                    }`}
                    onClick={() => {
                      if (!canEdit) return alertNoEditPermission();
                      setActionMenu(null);
                      void handleArchive(row.id);
                    }}
                  >
                    폐기자산 아카이브 이동
                  </button>
                  <button
                    type="button"
                    disabled={!canDelete}
                    title={
                      !canEdit
                        ? '편집 권한 필요'
                        : usageCount > 0
                          ? '신청·입고 이력이 있어 삭제할 수 없습니다'
                          : '신청·입고 이력이 없는 품목만 삭제 가능'
                    }
                    className={`w-full px-3 py-2 text-left text-[11px] font-medium ${
                      canDelete
                        ? 'text-rose-600 hover:bg-rose-50'
                        : 'text-slate-400 cursor-not-allowed'
                    }`}
                    onClick={() => {
                      if (!canDelete) return;
                      setActionMenu(null);
                      void handleDeleteItem(row);
                    }}
                  >
                    삭제
                  </button>
                </>
              );
            })()}
          </div>,
          document.body
        )}
     
      {/* ✏️ 신규 등록/수정 모달 */}
      {editModal && canEdit && (
        <div className="fixed inset-0 z-[500] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white w-full max-w-5xl max-h-[94vh] flex flex-col border border-slate-200 shadow-2xl rounded-2xl overflow-hidden animate-in slide-in-from-bottom-8">
            <div className="flex items-center justify-between gap-3 px-6 pt-4 pb-3 border-b border-slate-200 bg-white shrink-0">
              <h3 className="text-base font-black text-slate-900 tracking-wide">
                {editModal.isNew ? '✨ 신규 소모품 마스터 등록' : '✏️ 소모품 정보 수정'}
              </h3>
              <button
                type="button"
                onClick={() => setEditModal(null)}
                className="text-slate-400 hover:text-slate-700 transition-colors text-xl"
              >
                ✕
              </button>
            </div>
     
            <form
              onSubmit={handleSaveSubmit}
              className="p-5 bg-slate-50 grid grid-cols-[160px_minmax(0,1fr)_minmax(0,1.15fr)] gap-5 overflow-y-auto"
            >
              <div className="flex flex-col gap-2 row-span-2">
                <label className="text-[12px] font-black text-slate-900 tracking-wide text-center">상품 이미지</label>
                <div 
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full aspect-square border-2 border-dashed border-slate-300 rounded-2xl bg-white hover:bg-slate-50 transition-colors flex items-center justify-center cursor-pointer overflow-hidden relative group"
                >
                  {editModal.image_url ? (
                    <>
                      <img src={editModal.image_url} alt="preview" className="w-full h-full object-cover" />
                      <div className="absolute inset-0 bg-black/40 hidden group-hover:flex items-center justify-center text-white text-[10px] font-black">사진 변경</div>
                    </>
                  ) : (
                    <div className="text-center text-slate-400">
                      <div className="text-3xl mb-1">📸</div>
                      <span className="text-[10px] font-bold">클릭하여 등록</span>
                    </div>
                  )}
                </div>
                <input type="file" accept="image/*" ref={fileInputRef} onChange={handleImageChange} className="hidden" />
                {editModal.image_url && (
                  <button type="button" onClick={() => setEditModal({...editModal, image_url: ''})} className="mt-1 text-[10px] text-red-500 font-bold hover:underline">사진 지우기</button>
                )}
                <p className="text-[8px] text-slate-400 text-center mt-1">최대 2MB 업로드 가능</p>
              </div>
     
              <div className="min-w-0">
                <div>
                  <label className="text-[12px] font-black text-slate-900 tracking-wide block mb-1.5">품목명 (Master)</label>
                  {supplyOptions.length > 0 ? (
                    <select required value={editModal.name} onChange={(e) => setEditModal({...editModal, name: e.target.value})} className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-black text-indigo-700 outline-none focus:border-indigo-500 shadow-sm">
                      <option value="">품목 선택</option>
                      {supplyOptions.map((opt:any) => <option key={opt.id} value={opt.label}>{opt.label}</option>)}
                    </select>
                  ) : (
                    <input type="text" required value={editModal.name} onChange={(e) => setEditModal({...editModal, name: e.target.value})} className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-xs font-black text-slate-900 outline-none shadow-sm" placeholder="직접 입력" />
                  )}
                </div>
              </div>

              <div className="min-w-0">
                <label className="text-[12px] font-black text-slate-900 tracking-wide block mb-1.5">게시물 보조문구 (필요시)</label>
                <input
                  type="text"
                  value={editModal.publish_note || ''}
                  onChange={(e) => setEditModal({ ...editModal, publish_note: e.target.value })}
                  className="w-full p-2.5 bg-white border border-indigo-100 rounded-xl text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-500 shadow-sm"
                  placeholder="비품 청구 리스트에 노출될 짧은 설명 (선택)"
                />
              </div>

              <div className="space-y-3 min-w-0">
                <div>
                  <label className="text-[12px] font-black text-slate-900 tracking-wide block mb-1.5">
                    물품소속 (신청 가능 조직 · 복수 선택)
                  </label>
                  <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 space-y-1 shadow-sm">
                    {ownerDeptUnits.length === 0 ? (
                      <p className="text-[10px] font-bold text-slate-400 px-1 py-2">조직 목록이 없습니다.</p>
                    ) : (
                      ownerDeptUnits.map((u: any) => {
                        const name = String(u.unit_name || '').trim();
                        const checked = Array.isArray(editModal.owner_depts) && editModal.owner_depts.includes(name);
                        const isTop = !!topOrgName && name === topOrgName;
                        return (
                          <label
                            key={u.id || name}
                            className={`flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer transition-colors ${
                              checked ? 'bg-indigo-50 border border-indigo-200' : 'hover:bg-slate-50 border border-transparent'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleOwnerDept(name, u.id)}
                              className="w-3.5 h-3.5 accent-indigo-600 cursor-pointer"
                            />
                            <span className="text-[11px] font-black text-slate-800 truncate">
                              {name}
                              {isTop ? (
                                <span className="ml-1 text-[9px] font-bold text-indigo-500">(최상위 · 전 조직)</span>
                              ) : null}
                            </span>
                          </label>
                        );
                      })
                    )}
                    {Array.isArray(editModal.owner_depts) &&
                      editModal.owner_depts
                        .filter(
                          (n: string) => !ownerDeptUnits.some((u: any) => u.unit_name === n)
                        )
                        .map((n: string) => (
                          <label
                            key={`orphan-${n}`}
                            className="flex items-center gap-2 px-2 py-1.5 rounded-lg cursor-pointer bg-amber-50 border border-amber-200"
                          >
                            <input
                              type="checkbox"
                              checked
                              onChange={() => toggleOwnerDept(n)}
                              className="w-3.5 h-3.5 accent-indigo-600 cursor-pointer"
                            />
                            <span className="text-[11px] font-black text-amber-800 truncate">
                              {n} <span className="text-[9px] font-bold">(목록 외)</span>
                            </span>
                          </label>
                        ))}
                  </div>
                </div>

                <div>
                  <label className="text-[12px] font-black text-slate-900 tracking-wide block mb-1.5">관리 비고 (Note)</label>
                  <input
                    type="text" value={editModal.note} onChange={(e) => setEditModal({...editModal, note: e.target.value})}
                    className="w-full p-2 bg-white border border-slate-200 rounded-xl text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-500 shadow-sm"
                    placeholder="특이사항 메모 (선택 · 마스터 관리용)"
                  />
                </div>
              </div>

              <div className="space-y-3 min-w-0">
                <div className="bg-emerald-50 p-3 rounded-xl border border-emerald-200 space-y-2">
                  <label className="text-[12px] font-black text-slate-900 tracking-wide block">
                    입고단위 설정
                    <span className="ml-1.5 normal-case tracking-normal text-emerald-600 font-bold">
                      (재고 관리 기준 · 소기준 · 대기준)
                    </span>
                  </label>
                  <div className="grid grid-cols-[4rem_4.5rem_minmax(0,1fr)] gap-x-2 items-center">
                    <span className="text-[12px] font-bold text-slate-900 whitespace-nowrap">① 소기준</span>
                    {editModal.r_unit_2 ? (
                      <input
                        type="number"
                        min={1}
                        value={editModal.r_unit_2_ratio ?? ''}
                        onChange={(e) =>
                          setEditModal({ ...editModal, r_unit_2_ratio: e.target.value })
                        }
                        onFocus={(e) => e.target.select()}
                        onBlur={() => {
                          if (Math.floor(Number(editModal.r_unit_2_ratio) || 0) < 1) {
                            setEditModal({ ...editModal, r_unit_2_ratio: '1' });
                          }
                        }}
                        title={`1${editModal.r_unit_2} 안의 ${editModal.r_unit || '소기준'} 수량`}
                        className="w-full p-2 bg-white border border-emerald-300 rounded-lg text-[12px] font-black text-slate-900 outline-none text-right focus:border-emerald-500 shadow-sm"
                      />
                    ) : (
                      <span />
                    )}
                    {unitOptions.length > 0 ? (
                      <select
                        required
                        value={editModal.r_unit}
                        onChange={(e) => setEditModal({ ...editModal, r_unit: e.target.value })}
                        className="w-full min-w-0 p-2 bg-white border border-emerald-300 rounded-lg text-[11px] font-black text-slate-700 outline-none focus:border-emerald-500 shadow-sm"
                      >
                        {unitOptions.map((opt: any) => (
                          <option key={opt.id} value={opt.label}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        required
                        value={editModal.r_unit}
                        onChange={(e) => setEditModal({ ...editModal, r_unit: e.target.value })}
                        className="w-full min-w-0 p-2 bg-white border border-emerald-300 rounded-lg text-[11px] font-black text-slate-900 outline-none shadow-sm"
                        placeholder="예: 장, EA"
                      />
                    )}
                  </div>
                  <div className="grid grid-cols-[4rem_4.5rem_minmax(0,1fr)] gap-x-2 items-center">
                    <span className="text-[12px] font-bold text-slate-900 whitespace-nowrap">② 대기준</span>
                    {editModal.r_unit_2 ? (
                      <div className="w-full p-2 bg-slate-100 border border-slate-200 rounded-lg text-[12px] font-black text-slate-500 text-right select-none">
                        1
                      </div>
                    ) : (
                      <span />
                    )}
                    <div
                      className={`grid gap-1.5 items-center min-w-0 ${
                        editModal.r_unit_2
                          ? 'grid-cols-[minmax(0,1fr)_auto]'
                          : 'grid-cols-[minmax(0,1fr)]'
                      }`}
                    >
                      {unitOptions.length > 0 ? (
                        <select
                          value={editModal.r_unit_2 || ''}
                          onChange={(e) => changeUnit2(e.target.value)}
                          className="w-full min-w-0 p-2 bg-white border border-emerald-300 rounded-lg text-[11px] font-black text-slate-700 outline-none focus:border-emerald-500 shadow-sm"
                        >
                          <option value="">없음</option>
                          {unitOptions
                            .filter((opt: any) => opt.label !== editModal.r_unit)
                            .map((opt: any) => (
                              <option key={opt.id} value={opt.label}>
                                {opt.label}
                              </option>
                            ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={editModal.r_unit_2 || ''}
                          onChange={(e) => changeUnit2(e.target.value)}
                          className="w-full min-w-0 p-2 bg-white border border-emerald-300 rounded-lg text-[11px] font-black text-slate-900 outline-none shadow-sm"
                          placeholder="예: 박스"
                        />
                      )}
                      {editModal.r_unit_2 ? (
                        <button
                          type="button"
                          onClick={() => changeUnit2('')}
                          title="대기준 제거"
                          className="w-6 h-6 rounded-md text-[11px] font-black text-slate-400 hover:text-emerald-700 hover:bg-emerald-100"
                        >
                          ✕
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div className="bg-rose-50 px-3 py-2.5 rounded-xl border border-rose-200 flex items-center gap-4 flex-wrap">
                  <label className="text-[12px] font-black text-slate-900 tracking-wide">
                    지급단위 설정
                    <span className="ml-1.5 normal-case tracking-normal text-rose-500/90 font-bold">(사용자 신청 단위)</span>
                  </label>
                  {[
                    { key: 'r_unit_issue' as const, unit: editModal.r_unit },
                    { key: 'r_unit_2_issue' as const, unit: editModal.r_unit_2 },
                  ].map((opt) => (
                    <label
                      key={opt.key}
                      className={`inline-flex items-center gap-1.5 text-[12px] font-bold ${
                        opt.unit ? 'text-slate-900 cursor-pointer' : 'text-slate-300'
                      }`}
                    >
                      {issueCheckbox(opt.key, !opt.unit)}
                      {opt.unit || (opt.key === 'r_unit_issue' ? '소기준' : '대기준 없음')}
                    </label>
                  ))}
                </div>
     
                <div className="space-y-3">
                  <div>
                    <label className="text-[12px] font-black text-slate-900 tracking-wide block mb-1.5">
                      현재고
                      {!editModal.isNew && canForceStock && editModal.stockLocked && (
                        <span className="ml-1 text-amber-600 normal-case tracking-normal">(강제보정)</span>
                      )}
                      {!editModal.isNew && editModal.canEditStock && !editModal.stockLocked && (
                        <span className="ml-1 text-emerald-600 normal-case tracking-normal">(게시 전 초기설정)</span>
                      )}
                    </label>
                    {editModal.isNew || editModal.canEditStock || canForceStock ? (
                      <>
                        {renderSplitQtyInputs('cs_l', 'cs_s', 'border-blue-200 text-blue-600 focus:border-blue-500')}
                        {!editModal.isNew && canForceStock && editModal.stockLocked && (
                          <p className="text-[9px] text-amber-700/90 font-bold mt-1.5 leading-tight">
                            배포 초기재고·보정용 · 평소 재고는 입고 / 신청 선차감으로만 변경하세요.
                          </p>
                        )}
                        {!editModal.isNew && editModal.canEditStock && !editModal.stockLocked && (
                          <p className="text-[9px] text-emerald-700/90 font-bold mt-1.5 leading-tight">
                            최초 게시(올리기) 전 · 초기 현재고를 설정할 수 있습니다. 게시 후에는 입고로만 채워집니다.
                          </p>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="w-full p-2.5 bg-slate-100 border border-slate-200 rounded-xl text-xs font-black text-blue-600 text-right tabular-nums">
                          {formatSupplyQty(
                            {
                              s_unit: editModal.r_unit,
                              s_unit_2: editModal.r_unit_2,
                              s_unit_2_ratio: Number(editModal.r_unit_2_ratio) || 0,
                            },
                            Number(editModal.current_stock || 0)
                          )}
                        </div>
                        <p className="text-[9px] text-slate-500 font-bold mt-1.5 leading-tight">
                          수정 불가 · 재고는 <span className="text-emerald-600">입고</span> / <span className="text-indigo-600">신청 선차감·반려 복구</span>로만 변경됩니다.
                        </p>
                      </>
                    )}
                  </div>
                  <div>
                    <label className="text-[12px] font-black text-slate-900 tracking-wide block mb-1.5">
                      재고알람 기준설정
                      <span className="ml-1 text-slate-400 normal-case tracking-normal">(이하로 남으면 알람)</span>
                    </label>
                    {renderSplitQtyInputs('aq_l', 'aq_s', 'border-orange-200 text-orange-600 focus:border-orange-400')}
                  </div>
                </div>
              </div>

              <div className="col-start-2 min-w-0 pt-1">
                <button type="button" onClick={() => setEditModal(null)} className="w-full py-3 bg-white border border-slate-200 rounded-xl text-[12px] font-black text-slate-600 hover:bg-slate-100 transition-colors shadow-sm">
                  취소
                </button>
              </div>
              <div className="col-start-3 min-w-0 pt-1">
                <button type="submit" className="w-full py-3 bg-blue-600 text-white rounded-xl text-[12px] font-black hover:bg-blue-700 transition-colors shadow-md">
                  {editModal.isNew ? '신규 데이터 DB 등록' : '저장'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
     
      {/* 📦 입고 처리 모달 */}
      {stockInModal && canEdit && (
        <div className="fixed inset-0 z-[600] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-[760px] max-w-[95vw] border border-slate-200 shadow-2xl p-6 rounded-2xl">
            <div className="flex items-center justify-between gap-3 mb-4 border-b border-slate-200 pb-3">
              <h4 className="text-base font-black text-slate-900 tracking-wide">
                📦 소모품 창고 입고
              </h4>
              <span className="font-black text-indigo-700 text-sm truncate max-w-[55%] text-right">{stockInModal.name}</span>
            </div>
            
            <form onSubmit={handleStockInSubmit} className="space-y-3.5">
              <div>
                <label className="text-xs font-black text-slate-500 block mb-1">창고 입고 일자</label>
                <input 
                  type="date" required value={stockInModal.stock_in_date} onChange={e => setStockInModal({...stockInModal, stock_in_date: e.target.value})}
                  className="w-full py-2.5 px-3 bg-white border border-slate-300 rounded-lg text-sm font-bold outline-none focus:border-emerald-500 text-slate-800" 
                />
              </div>
     
              <div className="bg-emerald-50/50 p-3.5 rounded-xl border border-emerald-100 space-y-3">
                <p className="text-xs font-bold text-emerald-700/80 leading-relaxed">
                  금액·구입처는 제작물 정산에서 관리합니다. 여기서는 창고 재고만 반영합니다.
                </p>
                {(() => {
                  const hasL = Boolean(stockInModal.l_unit) && Number(stockInModal.ratio) >= 1;
                  const inputCls =
                    'w-full py-2.5 px-3 bg-white border-2 border-emerald-400 rounded-lg text-sm font-black text-emerald-700 outline-none focus:ring-1 focus:ring-emerald-200 text-right';
                  const unitCls = 'text-sm font-black text-slate-700 whitespace-nowrap';
                  const total = stockInTotal(stockInModal);
                  return (
                    <>
                      <div>
                        <label className="text-xs font-black text-emerald-700 block mb-1">
                          입고 수량 (+)
                          {hasL ? (
                            <span className="ml-1.5 font-bold text-emerald-600/80">
                              {stockInModal.ratio}{stockInModal.s_unit} = 1{stockInModal.l_unit}
                            </span>
                          ) : null}
                        </label>
                        <div className="flex items-center gap-2">
                          <div className="flex-1 flex items-center gap-1.5">
                            <input
                              type="number"
                              min="0"
                              value={stockInModal.in_s}
                              onChange={(e) => setStockInModal({ ...stockInModal, in_s: e.target.value })}
                              onFocus={(e) => e.target.select()}
                              className={inputCls}
                              placeholder="0"
                            />
                            <span className={unitCls}>{stockInModal.s_unit || 'EA'}</span>
                          </div>
                          {hasL ? (
                            <>
                              <span className="text-slate-400 font-black">+</span>
                              <div className="flex-1 flex items-center gap-1.5">
                                <input
                                  type="number"
                                  min="0"
                                  value={stockInModal.in_l}
                                  onChange={(e) => setStockInModal({ ...stockInModal, in_l: e.target.value })}
                                  onFocus={(e) => e.target.select()}
                                  className={inputCls}
                                  placeholder="0"
                                />
                                <span className={unitCls}>{stockInModal.l_unit}</span>
                              </div>
                            </>
                          ) : null}
                        </div>
                        <p className="text-[11px] text-slate-500 font-bold mt-1 leading-tight">
                          입고단위는 수정 팝업의 입고단위 설정을 따릅니다.
                        </p>
                      </div>

                      <div className="flex justify-between items-center bg-white/80 border border-emerald-200 rounded-lg px-3.5 py-2.5">
                        <span className="text-xs font-black text-slate-500 tracking-wider">재고 반영 예정</span>
                        <span className="text-base font-black text-emerald-700 tabular-nums">
                          +{formatNum(total)}
                          <span className="text-sm ml-1">{stockInModal.s_unit || ''}</span>
                        </span>
                      </div>
                    </>
                  );
                })()}
              </div>
     
              <div className="flex gap-3 pt-1">
                <button type="button" onClick={() => setStockInModal(null)} className="flex-1 py-2.5 bg-slate-100 text-slate-500 rounded-lg font-bold text-sm hover:bg-slate-200">취소</button>
                <button type="submit" className="flex-[2] py-2.5 bg-emerald-600 text-white rounded-lg font-black text-sm shadow-sm hover:bg-emerald-700 flex justify-center items-center gap-1.5">
                  <span>📥</span> 입고 확인/승인
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
     
    </div>
  );
}
     
export default function MasterDashboardModule(props: any) {
  return (
    <Suspense fallback={<LoadingState />}>
      <SuppliesMasterDashboardContent {...props} />
    </Suspense>
  );
}