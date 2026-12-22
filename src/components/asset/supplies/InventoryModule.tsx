// src/components/asset/supplies/InventoryModule.tsx
'use client';
     
import React, { useState, useEffect, useMemo } from 'react';
import LoadingState from '@/components/common/LoadingState';
import LocalQrImage from '@/components/common/LocalQrImage';
import { resolveInterfaceEditState } from '@/lib/permission-utils';
import { getSuppliesOnsiteUrl } from '@/utils/equipmentQr';
import {
  getSupplyIssueUnits,
  listSupplyIssueUnitOptions,
  toBaseIssueQty,
  defaultSupplyIssueUnit,
  supplyIssueQtyLines,
} from '@/utils/supplyIssueUnits';

const MENU_PATH = '/asset/supplies/inventory';
     
export default function InventoryModule() {
  const [items, setItems] = useState<any[]>([]);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [interfaceConfig, setInterfaceConfig] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  
  const [searchQuery, setSearchQuery] = useState('');
  
  const [selectedItem, setSelectedItem] = useState<any>(null);
  const [reqForm, setReqForm] = useState<{ qty: number | ''; note: string; issue_unit: string }>({
    qty: 1,
    note: '',
    issue_unit: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [onsiteUrl, setOnsiteUrl] = useState('');

  useEffect(() => {
    setOnsiteUrl(getSuppliesOnsiteUrl());
  }, []);

  const printPayload = useMemo(() => onsiteUrl || '', [onsiteUrl]);

  const handleQrPrint = async () => {
    if (!printPayload) return;
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) {
      alert('팝업이 차단되었습니다. 이 사이트 팝업을 허용한 뒤 다시 인쇄해 주세요.');
      return;
    }
    let src =
      (document.getElementById('supplies-inventory-qr-img') as HTMLImageElement | null)?.src || '';
    if (!src) {
      try {
        const { generateQrDataUrl } = await import('@/utils/equipmentQr');
        src = await generateQrDataUrl(printPayload, 280);
      } catch {
        src = '';
      }
    }
    w.document.write(`<!DOCTYPE html><html><head><title>소모품 지급요청 QR</title>
<style>
  body{font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box;}
  h1{font-size:16px;font-weight:600;margin:0 0 8px;}
  p{font-size:12px;color:#475569;margin:0 0 16px;text-align:center;word-break:break-all;max-width:360px;}
  img{width:280px;height:280px;}
</style></head><body>
  <h1>소모품 지급요청</h1>
  <p>${printPayload.replace(/</g, '&lt;')}</p>
  ${src ? `<img src="${src}" alt="QR" />` : '<p>QR 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.</p>'}
</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => {
      try {
        w.print();
      } catch {
        /* ignore */
      }
    }, 300);
  };

  const editState = useMemo(
    () => resolveInterfaceEditState(currentUser, interfaceConfig),
    [currentUser, interfaceConfig]
  );
  const canApply = editState.isEditor;
     
  useEffect(() => { 
    const initLoad = async () => {
      setLoading(true);
      await Promise.all([fetchAuthContext(), syncItemsOnly()]);
      setLoading(false);
    };
    initLoad();
  }, []);
     
  const fetchAuthContext = async () => {
    const ts = Date.now();
    try {
      const [userRes, ifRes] = await Promise.all([
        fetch(`/api/auth/me?t=${ts}`, { cache: 'no-store' }),
        fetch(`/api/admin/interface?t=${ts}`, { cache: 'no-store' }).catch(() => null),
      ]);
      if (userRes.ok) setCurrentUser(await userRes.json());
      if (ifRes && ifRes.ok) {
        const interfaces = await ifRes.json();
        const menu = Array.isArray(interfaces)
          ? interfaces.find((m: any) => m.path === MENU_PATH || m.path?.includes('/supplies/inventory'))
          : null;
        setInterfaceConfig(menu || null);
      } else {
        setInterfaceConfig(null);
      }
    } catch (e) {
      console.error("유저/권한 정보 로드 실패:", e);
    }
  };

  const syncItemsOnly = async (): Promise<any[]> => {
    try {
      const itemRes = await fetch(`/api/asset/supplies/inventory?t=${Date.now()}`, { cache: 'no-store' });
      if (itemRes.ok) {
        const itemData = await itemRes.json();
        const nextItems = itemData.items || [];
        setItems(nextItems);
        return nextItems;
      } else if (itemRes.status === 401 || itemRes.status === 403) {
        const err = await itemRes.json().catch(() => ({}));
        alert(err.error || '소모품 목록을 볼 권한이 없습니다.');
      }
    } catch (e) {
      console.error("실시간 재고 동기화 실패:", e);
    }
    return [];
  };
     
  const openPopup = (item: any) => {
    if (!canApply) {
      return alert('신청 권한이 없습니다.\nadmin/interface에서 해당 메뉴 Edit 권한을 확인하세요.');
    }
    setSelectedItem(item);
    setReqForm({ qty: 1, note: '', issue_unit: defaultSupplyIssueUnit(item.description) });
  };
     
  const handleRequestSubmit = async () => {
    if (submitting) return;
    if (!canApply) return alert('신청 권한이 없습니다. (Edit 필요)');
    if (!currentUser?.id) return alert('로그인 정보가 없습니다. 새로고침 후 다시 시도해 주세요.');

    const qty = typeof reqForm.qty === 'number' ? reqForm.qty : NaN;
    if (!Number.isInteger(qty) || qty <= 0) return alert('신청 수량은 1 이상의 정수만 가능합니다.');
    const issueUnit =
      String(reqForm.issue_unit || '').trim() || defaultSupplyIssueUnit(selectedItem.description);
    const converted = toBaseIssueQty(selectedItem.description, issueUnit, qty);
    if (converted.error) return alert(converted.error);
    const baseQty = converted.baseQty;
    if (baseQty > Number(selectedItem.current_stock)) {
      return alert('현재고보다 많이 신청할 수 없습니다.');
    }
    
    setSubmitting(true);

    const itemId = selectedItem.id;

    setItems(prevItems => prevItems.map(item =>
      item.id === itemId
        ? { ...item, current_stock: Math.max(0, Number(item.current_stock) - baseQty) }
        : item
    ));
    setSelectedItem((prev: any) =>
      prev?.id === itemId
        ? { ...prev, current_stock: Math.max(0, Number(prev.current_stock) - baseQty) }
        : prev
    );

    const syncModalStock = (freshItems: any[]) => {
      if (!freshItems.length) return;
      const fresh = freshItems.find((i) => i.id === itemId);
      if (!fresh) {
        setSelectedItem(null);
        return;
      }
      setSelectedItem((prev: any) =>
        prev?.id === itemId ? { ...prev, current_stock: fresh.current_stock } : prev
      );
      {
        const units = getSupplyIssueUnits(fresh.description);
        const stockNow = Number(fresh.current_stock) || 0;
        setReqForm((f) => {
          const unit = String(f.issue_unit || '').trim() || defaultSupplyIssueUnit(fresh.description);
          const max =
            unit === units.s_unit_2 && units.s_unit_2_ratio >= 1
              ? Math.floor(stockNow / units.s_unit_2_ratio)
              : Math.max(0, stockNow);
          if (max < 1) return { ...f, qty: 1 };
          return { ...f, qty: Math.min(Number(f.qty) || 1, max) };
        });
      }
    };

    try {
      const payload = {
        item_id: itemId,
        qty,
        issue_unit: issueUnit,
        note: reqForm.note,
      };

      const res = await fetch('/api/asset/supplies/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        alert('✅ 정상적으로 신청이 완료되었습니다.\n(신청 수량만큼 재고가 우선 차감되었습니다.)');
        setSelectedItem(null);
        await syncItemsOnly();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`🚨 서버에서 신청을 거부했습니다.\n${err.error || '알 수 없는 오류'}`);
        const freshItems = await syncItemsOnly();
        syncModalStock(freshItems);
      }
    } catch (e) {
      alert('서버와 통신할 수 없습니다.');
      const freshItems = await syncItemsOnly();
      syncModalStock(freshItems);
    } finally {
      setSubmitting(false);
    }
  };
     
  const filteredItems = useMemo(() => {
    return items.filter(item => {
      if (item.is_active === false) return false;
      if (item.is_published === false) return false;
      if (searchQuery && !item.name?.toLowerCase().includes(searchQuery.toLowerCase())) return false;
      return true;
    });
  }, [items, searchQuery]);
     
  if (loading) return <LoadingState />;
     
  return (
    <div className="w-full max-w-[1600px] mx-auto space-y-6 p-8 font-sans text-slate-900 pb-24 animate-fade-in">
      
      <div className="w-full bg-gradient-to-r from-blue-700 to-indigo-800 rounded-3xl text-white shadow-lg relative overflow-hidden px-6 md:px-8 py-6">
        <div className="absolute right-0 top-0 w-64 h-64 bg-sky-400/15 rounded-full blur-3xl -translate-y-1/3 translate-x-1/4 pointer-events-none" />
        <div className="absolute left-1/4 bottom-0 w-48 h-48 bg-indigo-900/20 rounded-full blur-3xl translate-y-1/2 pointer-events-none" />
        <div className="relative z-10 flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-[10px] font-medium uppercase tracking-widest text-blue-200 mb-2.5">
              GENERAL OFFICE SUPPLIES
            </h3>
            <h1 className="text-2xl tracking-tight leading-none">
              <span className="text-white font-medium">소모품 조회 및 신청 대장</span>
            </h1>
            <p className="text-white/70 text-xs mt-3 leading-relaxed">
              센터 단위로 소모품을 신청합니다.
            </p>
          </div>
          <div className="shrink-0 flex items-center gap-2.5 self-center">
            <p className="max-w-[8.5rem] text-right text-xs leading-snug text-blue-100/90 font-medium">
              비품 보관 위치에
              <br />
              QR을 부착하여
              <br />
              바로 신청하세요!
            </p>
            <button
              type="button"
              onClick={() => setQrOpen(true)}
              title="지급요청 QR — 클릭하면 크게 보기·인쇄"
              aria-label="지급요청 QR 열기"
              className="rounded-lg border border-white/40 bg-white p-1.5 shadow-sm hover:ring-2 hover:ring-white/50 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {printPayload ? (
                <LocalQrImage
                  payload={printPayload}
                  size={72}
                  alt="소모품 지급요청 QR"
                  className="block rounded-sm"
                />
              ) : (
                <span className="block w-[72px] h-[72px] rounded-sm bg-slate-100 animate-pulse" />
              )}
            </button>
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg shadow-sm overflow-hidden mt-6">
        <div className="p-4 px-6 bg-slate-200/70 border-b border-slate-300 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="w-2.5 h-2.5 rounded-full bg-blue-600"></div>
            <h2 className="text-sm font-medium text-slate-800 tracking-tight">소모품 품목</h2>
            <span className="text-[11px] font-bold bg-slate-300/80 text-slate-700 px-2 py-0.5 rounded-md">{filteredItems.length}개 품목</span>
          </div>
     
          <div className="relative w-full sm:w-64">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs">🔍</span>
            <input type="text" placeholder="물품명 검색..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-300 rounded-xl text-xs font-bold outline-none focus:border-indigo-500 transition-colors shadow-sm" />
          </div>
        </div>
  
        <div className="p-6 bg-slate-50/50">
          {filteredItems.length === 0 ? (
            <div className="py-20 text-center text-slate-400 text-xs font-bold">{searchQuery ? '검색된 품목이 없습니다.' : '현재 게시된 소모품이 없습니다.'}</div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-4">
              {filteredItems.map(item => {
                const issueUnits = getSupplyIssueUnits(item.description);
                let publishNote = '';
                try {
                  const ext = item.description ? JSON.parse(item.description) : {};
                  publishNote = String(ext.publish_note || '').trim();
                } catch (e) {}
     
                const currentStock = Number(item.current_stock) || 0;
                // 대기준만 지급하는 품목은 1대기준 미만이면 신청 불가
                const isOut = issueUnits.issue_s
                  ? currentStock <= 0
                  : currentStock < Math.max(1, issueUnits.s_unit_2_ratio);
                const applyDisabled = isOut || !canApply;
          
                return (
                  <div key={item.id} className="bg-white rounded-lg border border-slate-200 overflow-hidden shadow-sm hover:shadow-lg transition-all group flex flex-col h-full">
                    <div className={`relative w-full aspect-square bg-slate-100 border-b border-slate-100 overflow-hidden ${isOut ? 'grayscale opacity-70' : ''}`}>
                      {item.image_url ? (
                        <img
                          src={item.image_url}
                          alt={item.name}
                          className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className="text-4xl opacity-15">📦</span>
                        </div>
                      )}
                      <div className="absolute top-2 right-2 z-10">
                        {isOut ? <span className="px-2 py-0.5 bg-red-50 text-red-500 border border-red-100 rounded-md text-[9px] font-black shadow-sm tracking-widest">품절</span>
                               : <span className="px-2 py-0.5 bg-emerald-50 text-emerald-600 border border-emerald-100 rounded-md text-[9px] font-black shadow-sm tracking-widest">정상</span>}
                      </div>
                    </div>
                    
                    <div className="p-3 flex flex-col flex-1">
                      <h3 className={`text-[12px] font-medium leading-tight mb-1 line-clamp-2 h-[34px] ${isOut ? 'text-slate-400' : 'text-slate-800'}`} title={item.name}>{item.name}</h3>
                      <span
                        className="text-[9px] text-slate-400 font-bold mb-3 truncate normal-case tracking-normal"
                        title={publishNote || undefined}
                      >
                        {publishNote || '\u00A0'}
                      </span>
                      
                      <div className="mt-auto flex flex-col gap-2 pt-3 border-t border-slate-50">
                        <div className="flex justify-between items-start gap-2">
                          <span className="shrink-0 whitespace-nowrap text-[11px] font-medium text-slate-500">현재고</span>
                          <span
                            className={`flex flex-col items-end gap-0.5 text-[12px] font-medium leading-tight tabular-nums ${
                              isOut ? 'text-slate-400' : 'text-slate-900'
                            }`}
                          >
                            {supplyIssueQtyLines(item.description, currentStock).map((line) => (
                              <span key={line}>{line}</span>
                            ))}
                          </span>
                        </div>
                        <button 
                          onClick={() => openPopup(item)} disabled={applyDisabled}
                          title={!canApply ? 'Edit 권한 필요' : isOut ? '품절' : '센터로 지급요청'}
                          className={`w-full py-2 rounded-lg text-[13px] font-medium tracking-wide transition-all shadow-sm ${
                            applyDisabled ? 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200' : 'bg-blue-600 text-white hover:bg-blue-700 active:scale-95'
                          }`}
                        >
                          {isOut ? '품절' : !canApply ? '권한없음' : '센터로 지급요청'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
     
      {selectedItem && canApply && (() => {
        const issueUnits = getSupplyIssueUnits(selectedItem.description);
        const unitOpts = listSupplyIssueUnitOptions(selectedItem.description);
        const selectedUnit = reqForm.issue_unit || unitOpts[0];
        const stock = Number(selectedItem.current_stock) || 0;
        // 보조단위: 환산비보다 재고가 적으면 0 (1로 올리면 서버에서만 거절됨)
        const maxByUnit =
          selectedUnit === issueUnits.s_unit_2 && issueUnits.s_unit_2_ratio >= 1
            ? Math.floor(stock / issueUnits.s_unit_2_ratio)
            : Math.max(0, stock);
        const previewBase =
          typeof reqForm.qty === 'number'
            ? toBaseIssueQty(selectedItem.description, selectedUnit, reqForm.qty).baseQty
            : 0;
     
        return (
          <div className="fixed inset-0 z-[500] bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-300">
            <div className="bg-white w-full max-w-md rounded-lg shadow-2xl overflow-hidden animate-in slide-in-from-bottom-12 duration-500">
              <div className="bg-gradient-to-r from-blue-700 to-indigo-800 px-6 py-5 flex justify-between items-center text-white shadow-md">
                <div>
                  <p className="text-[10px] font-normal uppercase tracking-widest text-blue-200 mb-1">SUPPLY REQUEST</p>
                  <h3 className="text-base font-semibold tracking-tight text-white">소모품 지급요청서</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedItem(null)}
                  className="w-8 h-8 flex items-center justify-center rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors font-medium"
                  aria-label="닫기"
                >
                  ✕
                </button>
              </div>
              <div className="p-8 space-y-6 font-normal text-[#333333]">
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold text-indigo-500 mb-3 tracking-widest">신청자 정보</p>
                  <div className="grid grid-cols-[90px_1fr] gap-2 py-2 border-b border-slate-100 items-center">
                    <span className="text-[12px] font-normal text-[#666666]">신청 부서</span>
                    <span className="text-[13px] font-medium text-[#222222]">{currentUser?.unit?.unit_name || currentUser?.dept_name || '정보 없음'}</span>
                  </div>
                  <div className="grid grid-cols-[90px_1fr] gap-2 py-2 border-b border-slate-100 items-center">
                    <span className="text-[12px] font-normal text-[#666666]">신청인</span>
                    <span className="text-[13px] font-medium text-[#222222]">{currentUser?.name} {currentUser?.email ? `(${currentUser.email.split('@')[0]})` : ''}</span>
                  </div>
                </div>
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold text-indigo-500 mb-3 mt-2 tracking-widest">물품 정보</p>
                  <div className="grid grid-cols-[90px_1fr] gap-2 py-2 border-b border-slate-100 items-center">
                    <span className="text-[12px] font-normal text-[#666666]">물품명</span>
                    <span className="text-[13px] font-medium text-[#222222] leading-tight">{selectedItem.name}</span>
                  </div>
                  <div className="grid grid-cols-[90px_1fr] gap-2 py-2 border-b border-slate-100 items-start">
                    <span className="text-[12px] font-normal text-[#666666]">현재고</span>
                    <span className="flex flex-col gap-0.5 text-[13px] font-medium text-slate-900 leading-tight tabular-nums">
                      {supplyIssueQtyLines(selectedItem.description, stock).map((line) => (
                        <span key={line}>{line}</span>
                      ))}
                    </span>
                  </div>
                  {unitOpts.length > 1 ? (
                    <div className="grid grid-cols-[90px_1fr] items-center gap-2 py-2 border-b border-slate-100">
                      <span className="text-[12px] font-normal text-[#666666]">지급단위</span>
                      <div className="flex flex-wrap gap-1.5">
                        {unitOpts.map((u) => {
                          const on = selectedUnit === u;
                          return (
                            <button
                              key={u}
                              type="button"
                              onClick={() =>
                                setReqForm({ ...reqForm, issue_unit: u, qty: 1 })
                              }
                              className={`inline-flex items-baseline gap-0.5 px-2.5 py-1.5 rounded-lg border text-[12px] font-medium transition-colors ${
                                on
                                  ? 'border-indigo-400 bg-indigo-50 text-indigo-800'
                                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300'
                              }`}
                            >
                              <span>{u}</span>
                              {u === issueUnits.s_unit_2 ? (
                                <span className="font-normal text-slate-400">
                                  ({issueUnits.s_unit_2_ratio}
                                  {issueUnits.s_unit})
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-[90px_1fr] items-center gap-2 py-3 border-b border-slate-100">
                    <span className="text-[12px] font-normal text-[#666666]">신청 수량</span>
                    <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 focus-within:border-indigo-400 transition-colors">
                      <input
                        type="number"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        step={1}
                        min={1}
                        max={maxByUnit}
                        value={reqForm.qty}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === '') {
                            setReqForm({ ...reqForm, qty: '' });
                            return;
                          }
                          const digits = raw.replace(/[^\d]/g, '');
                          if (!digits) {
                            setReqForm({ ...reqForm, qty: '' });
                            return;
                          }
                          const n = parseInt(digits, 10);
                          const capped = maxByUnit < 1 ? 1 : Math.min(Math.max(1, n), maxByUnit);
                          setReqForm({ ...reqForm, qty: capped });
                        }}
                        onBlur={() => {
                          if (reqForm.qty === '' || !Number.isInteger(reqForm.qty) || reqForm.qty < 1) {
                            setReqForm({ ...reqForm, qty: 1 });
                          } else if (maxByUnit >= 1 && reqForm.qty > maxByUnit) {
                            setReqForm({ ...reqForm, qty: maxByUnit });
                          }
                        }}
                        onKeyDown={(e) => {
                          if (['.', ',', 'e', 'E', '+', '-'].includes(e.key)) e.preventDefault();
                        }}
                        className="w-full bg-transparent text-sm font-medium text-indigo-600 outline-none"
                      />
                      <span className="text-[11px] font-normal text-[#666666] shrink-0">{selectedUnit}</span>
                    </div>
                  </div>
                  {selectedUnit !== issueUnits.s_unit && previewBase > 0 ? (
                    <p className="text-[11px] text-indigo-600 font-medium pt-1">
                      재고 차감 예정 {previewBase.toLocaleString()}
                      {issueUnits.s_unit}
                    </p>
                  ) : null}
                  <div className="flex flex-col gap-2 pt-3">
                    <span className="text-[12px] font-normal text-[#666666]">비고 및 전달사항</span>
                    <textarea value={reqForm.note} onChange={(e) => setReqForm({...reqForm, note: e.target.value})} placeholder="특이 요청사항이 있을 경우 적어주세요." className="w-full p-4 border border-slate-200 rounded-2xl text-[13px] font-normal text-[#222222] placeholder:font-light placeholder:text-slate-400 outline-none focus:border-indigo-500 bg-slate-50/50 h-24 resize-none transition-colors shadow-inner" />
                  </div>
                </div>
                <div className="flex gap-3 pt-2">
                  <button type="button" disabled={submitting} onClick={() => setSelectedItem(null)} className="flex-1 py-4 bg-slate-100 rounded-2xl text-[13px] font-medium text-slate-500 hover:bg-slate-200 transition-colors disabled:opacity-50">취소</button>
                  <button
                    type="button"
                    disabled={submitting || maxByUnit < 1 || previewBase > stock}
                    onClick={handleRequestSubmit}
                    className="flex-1 py-4 bg-blue-600 text-white rounded-2xl text-[13px] font-medium hover:bg-blue-700 shadow-lg shadow-blue-200 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {submitting ? '신청 중…' : maxByUnit < 1 ? '재고 부족' : '신청 완료'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {qrOpen ? (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setQrOpen(false)}
          role="presentation"
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="소모품 지급요청 QR"
          >
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-medium text-slate-800">지급요청 QR</h3>
              <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                인쇄해 현장·창고 등 필요한 위치에 붙여 두면, 스캔만으로 로그인 없이 소모품 지급요청이 가능합니다.
              </p>
            </div>
            <div className="px-5 py-6 flex flex-col items-center gap-3">
              {printPayload ? (
                <LocalQrImage
                  payload={printPayload}
                  size={220}
                  alt="소모품 지급요청 QR"
                  className="rounded-lg border border-slate-100"
                />
              ) : (
                <div className="w-[220px] h-[220px] bg-slate-50 animate-pulse rounded-lg" />
              )}
              <SuppliesInventoryQrPrintBridge payload={printPayload} />
              <p className="text-[10px] text-slate-400 text-center break-all px-2">{printPayload}</p>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-slate-600 hover:bg-slate-200/60"
              >
                닫기
              </button>
              <button
                type="button"
                onClick={() => void handleQrPrint()}
                disabled={!printPayload}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40"
              >
                인쇄
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SuppliesInventoryQrPrintBridge({ payload }: { payload: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let cancelled = false;
    if (!payload) {
      setSrc('');
      return;
    }
    import('@/utils/equipmentQr').then(({ generateQrDataUrl }) =>
      generateQrDataUrl(payload, 280).then((url) => {
        if (!cancelled) setSrc(url);
      })
    );
    return () => {
      cancelled = true;
    };
  }, [payload]);
  if (!src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img id="supplies-inventory-qr-img" src={src} alt="" className="hidden" width={280} height={280} />
  );
}
