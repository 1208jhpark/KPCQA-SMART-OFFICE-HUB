'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  getSupplyIssueUnits,
  listSupplyIssueUnitOptions,
  toBaseIssueQty,
} from '@/utils/supplyIssueUnits';

type UnitOpt = { id: string; name: string };
type MemberOpt = { id: string; name: string; emailLocal?: string; unitName: string };
type CatalogItem = {
  id: string;
  name: string;
  category?: string | null;
  current_stock: number;
  description?: string | null;
};
type Step = 'landing' | 'dept' | 'name' | 'items' | 'form' | 'done';

/** inventory와 동일 — description JSON의 기본 지급단위 */
function supplyItemUnit(item: { description?: string | null } | null | undefined) {
  return getSupplyIssueUnits(item?.description).s_unit;
}

export default function SuppliesOnsiteModule() {
  const [step, setStep] = useState<Step>('landing');
  const [units, setUnits] = useState<UnitOpt[]>([]);
  const [members, setMembers] = useState<MemberOpt[]>([]);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [unitId, setUnitId] = useState('');
  const [unitName, setUnitName] = useState('');
  const [member, setMember] = useState<MemberOpt | null>(null);
  const [selectedItem, setSelectedItem] = useState<CatalogItem | null>(null);
  const [qty, setQty] = useState('1');
  const [issueUnit, setIssueUnit] = useState('');
  const [note, setNote] = useState('');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [doneMsg, setDoneMsg] = useState('');

  const filteredItems = items.filter((item) => {
    const needle = q.trim().toLowerCase();
    if (!needle) return true;
    return (
      String(item.name || '')
        .toLowerCase()
        .includes(needle) ||
      String(item.category || '')
        .toLowerCase()
        .includes(needle)
    );
  });

  const loadUnits = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/asset/supplies/onsite', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '부서 목록을 불러오지 못했습니다.');
      setUnits(Array.isArray(data.units) ? data.units : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : '부서 목록을 불러오지 못했습니다.');
      setUnits([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMembers = useCallback(async (id: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/asset/supplies/onsite?unitId=${encodeURIComponent(id)}&list=members`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '직원 목록을 불러오지 못했습니다.');
      setMembers(Array.isArray(data.members) ? data.members : []);
      setStep('name');
    } catch (e) {
      setError(e instanceof Error ? e.message : '직원 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadItems = useCallback(async (id: string, uid: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/asset/supplies/onsite?unitId=${encodeURIComponent(id)}&userId=${encodeURIComponent(uid)}&list=items`,
        { cache: 'no-store' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '소모품 목록을 불러오지 못했습니다.');
      setItems(Array.isArray(data.items) ? data.items : []);
      setStep('items');
    } catch (e) {
      setError(e instanceof Error ? e.message : '소모품 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  const reset = () => {
    setStep('landing');
    setUnitId('');
    setUnitName('');
    setMember(null);
    setMembers([]);
    setItems([]);
    setSelectedItem(null);
    setQty('1');
    setNote('');
    setQ('');
    setDoneMsg('');
    setError('');
  };

  const startFlow = () => {
    setError('');
    setStep('dept');
    void loadUnits();
  };

  const selectUnit = (id: string, name: string) => {
    setUnitId(id);
    setUnitName(name);
    setMember(null);
    setMembers([]);
    setItems([]);
    setSelectedItem(null);
    setError('');
    void loadMembers(id);
  };

  const selectMember = (m: MemberOpt) => {
    setMember(m);
    setSelectedItem(null);
    setError('');
    void loadItems(unitId, m.id);
  };

  const openForm = (item: CatalogItem) => {
    if (Number(item.current_stock) <= 0) {
      setError('품절 상태입니다.');
      return;
    }
    const units = getSupplyIssueUnits(item.description);
    setSelectedItem(item);
    setQty('1');
    setIssueUnit(units.s_unit);
    setNote('');
    setError('');
    setStep('form');
  };

  const submit = async () => {
    if (!member || !selectedItem) return;
    const n = Math.round(Number(qty));
    if (!Number.isInteger(n) || n <= 0) return setError('신청 수량은 1 이상의 정수여야 합니다.');
    const units = getSupplyIssueUnits(selectedItem.description);
    const unit = issueUnit || units.s_unit;
    const converted = toBaseIssueQty(selectedItem.description, unit, n);
    if (converted.error) return setError(converted.error);
    if (converted.baseQty > Number(selectedItem.current_stock)) {
      return setError(
        `재고가 부족합니다. (현재고 ${selectedItem.current_stock}${units.s_unit})`
      );
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/asset/supplies/onsite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unitId,
          userId: member.id,
          item_id: selectedItem.id,
          qty: n,
          issue_unit: unit,
          note: note.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || '신청에 실패했습니다.');
      setDoneMsg(String(data.message || '소모품 지급요청이 접수되었습니다.'));
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : '신청에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = '현장 소모품 지급요청';
    }
  }, []);

  return (
    <div className="min-h-[100dvh] bg-slate-100 text-slate-900 font-sans">
      <div className="mx-auto max-w-md px-4 py-8 pb-16">
        <p className="text-[10px] font-medium uppercase tracking-widest text-blue-600 mb-2">
          GENERAL OFFICE SUPPLIES · On-site
        </p>

        {error ? (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        ) : null}

        {step === 'landing' ? (
          <div className="mt-6 flex flex-col items-center text-center gap-6 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-5 py-10">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-700 to-indigo-800 flex items-center justify-center text-2xl text-white shadow-sm">
              ▦
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight leading-snug text-slate-900">
                현장 소모품 지급요청
              </h1>
              <p className="text-xs text-slate-500 mt-3 leading-relaxed px-1">
                로그인 없이 현장에서 소모품을 신청합니다.
                <br />
                신청 건은 부서·마스터 대장에 표시됩니다.
              </p>
            </div>
            <button
              type="button"
              onClick={startFlow}
              className="w-full rounded-2xl bg-blue-600 text-white font-semibold text-sm py-4 active:scale-[0.99] transition shadow-sm hover:bg-blue-700"
            >
              시작하기
            </button>
          </div>
        ) : null}

        {step === 'dept' ? (
          <div className="mt-2 space-y-2">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-medium text-slate-800">부서 선택</h2>
              <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                처음
              </button>
            </div>
            {loading ? (
              <p className="text-xs text-slate-400 py-10 text-center">불러오는 중…</p>
            ) : units.length === 0 ? (
              <p className="text-xs text-slate-400 py-10 text-center">선택 가능한 부서가 없습니다.</p>
            ) : (
              <div className="max-h-[60vh] overflow-y-auto space-y-2 pr-0.5">
                {units.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => selectUnit(u.id, u.name)}
                    className="w-full text-left rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-sm text-slate-800 shadow-sm hover:border-indigo-300 active:scale-[0.99] transition"
                  >
                    {u.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {step === 'name' ? (
          <div className="mt-2 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">신청자 선택</h2>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                  처음
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('dept');
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
                  부서 변경
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs text-indigo-900">
              {unitName} · 소모품 지급요청
            </div>
            <p className="text-[11px] text-slate-500">목록에서 본인 이름을 선택해 주세요.</p>
            {loading ? (
              <p className="text-xs text-slate-400 py-10 text-center">불러오는 중…</p>
            ) : members.length === 0 ? (
              <p className="text-xs text-slate-400 py-10 text-center">등록된 직원이 없습니다.</p>
            ) : (
              <div className="max-h-[55vh] overflow-y-auto space-y-1.5 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
                {members.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => selectMember(m)}
                    className="w-full text-left rounded-xl border border-transparent px-3 py-3 text-sm text-slate-800 hover:bg-indigo-50 hover:border-indigo-100 active:scale-[0.99] transition"
                  >
                    <div className="font-medium">
                      {m.name}
                      {m.emailLocal ? (
                        <span className="font-normal text-slate-400"> ({m.emailLocal})</span>
                      ) : null}
                    </div>
                    {m.unitName && m.unitName !== unitName ? (
                      <div className="text-[10px] text-slate-400 mt-0.5">{m.unitName}</div>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {step === 'items' && member ? (
          <div className="mt-2 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">소모품 선택</h2>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <button type="button" onClick={reset} className="text-[11px] text-slate-500 underline">
                  처음
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStep('name');
                    setError('');
                  }}
                  className="text-[11px] text-slate-500 underline"
                >
                  이름 변경
                </button>
              </div>
            </div>
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs text-indigo-900">
              {unitName} · {member.name}
            </div>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="품목·분류 검색"
              className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs outline-none focus:border-indigo-500"
            />
            {loading ? (
              <p className="text-xs text-slate-400 py-10 text-center">불러오는 중…</p>
            ) : filteredItems.length === 0 ? (
              <p className="text-xs text-slate-400 py-10 text-center">신청 가능한 소모품이 없습니다.</p>
            ) : (
              <div className="max-h-[55vh] overflow-y-auto space-y-2 pr-0.5">
                {filteredItems.map((item) => {
                  const stock = Number(item.current_stock) || 0;
                  const out = stock <= 0;
                  const sUnit = supplyItemUnit(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={out}
                      onClick={() => openForm(item)}
                      className="w-full text-left rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-sm hover:border-indigo-300 active:scale-[0.99] transition disabled:opacity-45 disabled:hover:border-slate-200"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-800 truncate">{item.name}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {item.category || '미분류'} ·{' '}
                            <span className={out ? 'text-slate-400' : 'text-indigo-600 font-medium'}>
                              재고 {stock}
                              {sUnit ? (
                                <span className="font-normal text-slate-500 ml-0.5">{sUnit}</span>
                              ) : null}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                            out
                              ? 'border border-red-100 bg-red-50 text-red-500'
                              : 'border border-blue-200 bg-blue-50 text-blue-700'
                          }`}
                        >
                          {out ? '품절' : '신청'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {step === 'form' && member && selectedItem ? (
          (() => {
            const units = getSupplyIssueUnits(selectedItem.description);
            const unitOpts = listSupplyIssueUnitOptions(selectedItem.description);
            const selected = issueUnit || units.s_unit;
            const stock = Number(selectedItem.current_stock) || 0;
            const maxByUnit =
              selected === units.s_unit_2 && units.s_unit_2_ratio >= 1
                ? Math.floor(stock / units.s_unit_2_ratio)
                : Math.max(0, stock);
            return (
          <div className="mt-2 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-medium text-slate-800">지급요청</h2>
              <button
                type="button"
                onClick={() => {
                  setStep('items');
                  setError('');
                }}
                className="text-[11px] text-slate-500 underline"
              >
                품목 변경
              </button>
            </div>
            <div className="rounded-2xl border border-indigo-200 bg-gradient-to-r from-blue-700 to-indigo-800 px-4 py-3 text-xs text-white space-y-1 shadow-sm">
              <div className="text-blue-200">
                {unitName} · {member.name}
              </div>
              <div className="font-medium text-white">{selectedItem.name}</div>
              <div className="text-blue-100">
                현재고 {stock.toLocaleString()}
                <span className="ml-1 text-blue-200">{units.s_unit}</span>
              </div>
            </div>
            {unitOpts.length > 1 ? (
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-slate-600">지급단위 *</span>
                <div className="flex flex-wrap gap-1.5">
                  {unitOpts.map((u) => {
                    const on = selected === u;
                    return (
                      <button
                        key={u}
                        type="button"
                        onClick={() => {
                          setIssueUnit(u);
                          setQty('1');
                        }}
                        className={`inline-flex items-baseline gap-0.5 px-2.5 py-2 rounded-xl border text-[13px] font-medium transition-colors ${
                          on
                            ? 'border-indigo-400 bg-indigo-50 text-indigo-800'
                            : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        <span>{u}</span>
                        {u === units.s_unit_2 ? (
                          <span className="font-normal text-slate-400">
                            ({units.s_unit_2_ratio}
                            {units.s_unit})
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-slate-600">
                신청 수량 * ({selected})
              </span>
              <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 focus-within:border-indigo-500 transition-colors">
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, maxByUnit)}
                  value={qty}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === '') {
                      setQty('');
                      return;
                    }
                    const n = Math.floor(Number(raw));
                    if (!Number.isFinite(n)) return;
                    if (maxByUnit < 1) {
                      setQty('1');
                      return;
                    }
                    setQty(String(Math.min(Math.max(1, n), maxByUnit)));
                  }}
                  className="flex-1 h-11 bg-transparent text-sm font-medium text-indigo-600 outline-none"
                />
                <span className="shrink-0 text-[12px] font-medium text-slate-500">{selected}</span>
              </div>
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-slate-600">요청사항</span>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="특이 요청사항이 있으면 적어 주세요."
                className="w-full min-h-[88px] rounded-xl border border-slate-200 bg-slate-50/50 px-3 py-2.5 text-sm outline-none focus:border-indigo-500 resize-none"
              />
            </label>
            <button
              type="button"
              disabled={submitting || maxByUnit < 1}
              onClick={() => void submit()}
              className="w-full rounded-2xl bg-blue-600 text-white font-medium text-sm py-3.5 active:scale-[0.99] transition shadow-lg shadow-blue-200 hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? '접수 중…' : maxByUnit < 1 ? '재고 부족' : '지급요청 접수'}
            </button>
          </div>
            );
          })()
        ) : null}

        {step === 'done' ? (
          <div className="mt-6 flex flex-col items-center text-center gap-5 bg-white rounded-[1.75rem] border border-slate-200 shadow-sm px-5 py-10">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-700 to-indigo-800 flex items-center justify-center text-white text-xl shadow-sm">
              ✓
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">접수 완료</h2>
              <p className="text-xs text-slate-500 mt-3 leading-relaxed px-1">{doneMsg}</p>
            </div>
            <button
              type="button"
              onClick={reset}
              className="w-full rounded-2xl bg-blue-600 text-white font-medium text-sm py-3.5 hover:bg-blue-700"
            >
              처음으로
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
