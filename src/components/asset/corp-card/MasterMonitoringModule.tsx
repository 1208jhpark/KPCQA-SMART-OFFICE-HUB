'use client';

import { useEffect, useMemo, useState } from 'react';
import CorpCardScaffold from '@/components/asset/corp-card/CorpCardScaffold';
import { BoardPanel } from '@/components/asset/corp-card/DeptBoardModule';
import LocalQrImage from '@/components/common/LocalQrImage';
import { CORP_CARD_MASTER_TABS } from '@/lib/interface-step-tabs';
import { getCorpCardOnsiteUrl } from '@/utils/equipmentQr';

export default function MasterMonitoringModule() {
  const [qrOpen, setQrOpen] = useState(false);
  const [onsiteUrl, setOnsiteUrl] = useState('');

  useEffect(() => {
    setOnsiteUrl(getCorpCardOnsiteUrl());
  }, []);

  const printPayload = useMemo(() => onsiteUrl || '', [onsiteUrl]);

  const handlePrint = async () => {
    if (!printPayload) return;
    // noopener 를 넣으면 Chrome 등에서 window.open 이 null 을 반환해 인쇄가 안 됨
    const w = window.open('', '_blank', 'width=480,height=640');
    if (!w) {
      alert('팝업이 차단되었습니다. 이 사이트 팝업을 허용한 뒤 다시 인쇄해 주세요.');
      return;
    }
    let src =
      (document.getElementById('corp-card-onsite-qr-img') as HTMLImageElement | null)?.src || '';
    if (!src) {
      try {
        const { generateQrDataUrl } = await import('@/utils/equipmentQr');
        src = await generateQrDataUrl(printPayload, 280);
      } catch {
        src = '';
      }
    }
    w.document.write(`<!DOCTYPE html><html><head><title>법인카드 현장수령 QR</title>
<style>
  body{font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box;}
  h1{font-size:16px;font-weight:600;margin:0 0 8px;}
  p{font-size:12px;color:#475569;margin:0 0 16px;text-align:center;word-break:break-all;max-width:360px;}
  img{width:280px;height:280px;}
</style></head><body>
  <h1>현장 부서카드 수령 신청</h1>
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

  return (
    <>
      <CorpCardScaffold
        titleEn="CORPORATE CARD · MASTER MONITORING"
        title="전사 부서 반출 법인카드 모니터링"
        description="모든 부서의 진행 중인 법인카드 반출·반납 내역을 한곳에서 확인합니다. 반납 완료 건은 반납 이력에서 조회합니다."
        tabs={CORP_CARD_MASTER_TABS}
        tabPrefix="/asset/corp-card/master"
        hideUserName
        bannerTone="emerald"
        showPermissionChips
        menuPath="/asset/corp-card/master/monitoring"
        bannerActions={
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            title="현장수령 QR — 클릭하면 크게 보기·인쇄"
            aria-label="현장수령 QR 열기"
            className="shrink-0 rounded-lg border border-white/40 bg-white p-1.5 shadow-sm hover:ring-2 hover:ring-white/50 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            {printPayload ? (
              <LocalQrImage
                payload={printPayload}
                size={72}
                alt="현장수령 QR"
                className="block rounded-sm"
              />
            ) : (
              <span className="block w-[72px] h-[72px] rounded-sm bg-slate-100 animate-pulse" />
            )}
          </button>
        }
      >
        <BoardPanel variant="monitoring" />
      </CorpCardScaffold>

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
            aria-label="현장수령 QR"
          >
            <div className="px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-medium text-slate-800">현장수령 QR</h3>
              <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                휴대폰으로 스캔하면 로그인 없이 현장수령 신청 화면이 열립니다.
              </p>
            </div>
            <div className="px-5 py-6 flex flex-col items-center gap-3">
              {printPayload ? (
                <LocalQrImage
                  payload={printPayload}
                  size={220}
                  alt="법인카드 현장수령 QR"
                  className="rounded-lg border border-slate-100"
                />
              ) : (
                <div className="w-[220px] h-[220px] bg-slate-50 animate-pulse rounded-lg" />
              )}
              <QrPrintBridge payload={printPayload} />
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
                onClick={handlePrint}
                disabled={!printPayload}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-40"
              >
                인쇄
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function QrPrintBridge({ payload }: { payload: string }) {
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
    <img id="corp-card-onsite-qr-img" src={src} alt="" className="hidden" width={280} height={280} />
  );
}
