/** 사무문구 묶음 발주파일 — PDF 합본 / 엑셀 탭 취합 */

import * as XLSX from 'xlsx';
import { PDFDocument } from 'pdf-lib';
import { getKSTDateString } from '@/utils/dateUtils';
import {
  getOfficeQuoteLinesFromOptions,
  getSuppliesQuoteAttachment,
  type OfficeQuoteLine,
  type SuppliesQuoteAttachment,
} from '@/lib/production-office-statement-match';

export type OfficeOrderFileSource = {
  postNumber?: string;
  userName?: string;
  deptName?: string;
  title?: string;
  options?: unknown;
};

type LoadedFile = {
  label: string;
  userName: string;
  fileName: string;
  bytes: ArrayBuffer;
  kind: 'pdf' | 'excel';
  quoteLines: OfficeQuoteLine[];
};

const NAME_HEADER_KEYS = ['품명', '품목', '제품명'];
const QTY_HEADER_KEYS = ['수량'];
const FOOTER_ROW = /배송료|결제금액|공급가액|총합계|총액|^합계$/;

const AGG_COLUMNS = [
  { key: 'applicant', label: '신청자' },
  { key: 'no', label: '번호' },
  { key: 'code', label: '코드' },
  { key: 'name', label: '제품명' },
  { key: 'price', label: '단가(원)' },
  { key: 'qty', label: '수량' },
  { key: 'sum', label: '합계(원)' },
] as const;

type AggKey = (typeof AGG_COLUMNS)[number]['key'];

function extOf(name: string, mime?: string) {
  const fromName = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  if (fromName) return fromName;
  const m = String(mime || '').toLowerCase();
  if (m.includes('pdf')) return 'pdf';
  if (m.includes('spreadsheet') || m.includes('excel')) return 'xlsx';
  return '';
}

function kindOf(att: SuppliesQuoteAttachment): 'pdf' | 'excel' | 'other' {
  const ext = extOf(att.fileName || att.storedFileName || att.url, att.mimeType);
  if (ext === 'pdf') return 'pdf';
  if (ext === 'xls' || ext === 'xlsx' || ext === 'xlsm' || ext === 'csv') return 'excel';
  return 'other';
}

function excelSheetName(raw: string, used: Set<string>) {
  let name = String(raw || '')
    .replace(/[:\\/?*[\]]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) name = '시트';
  name = name.slice(0, 31);
  let out = name;
  let n = 2;
  while (used.has(out)) {
    const suffix = `(${n})`;
    out = `${name.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    n += 1;
  }
  used.add(out);
  return out;
}

function applicantName(item: OfficeOrderFileSource) {
  return String(item.userName || '').trim() || String(item.postNumber || '').trim() || '신청자';
}

function departmentName(items: Array<{ deptName?: string }>) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const name = String(item.deptName || '').trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  let best = '';
  let bestN = 0;
  counts.forEach((n, name) => {
    if (n > bestN) {
      best = name;
      bestN = n;
    }
  });
  return best;
}

function deptTabName(dept: string, kind: '발주서') {
  const suffix = `(${kind})`;
  const base = String(dept || '').trim() || '부서';
  return `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
}

function toNumber(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = Number(
    String(v ?? '')
      .replace(/,/g, '')
      .replace(/원/g, '')
      .trim()
  );
  return Number.isFinite(n) ? n : 0;
}

type QuoteItem = {
  code: string;
  name: string;
  price: number;
  qty: number;
  sum: number;
};

function collectQuoteItems(files: LoadedFile[]): QuoteItem[] {
  const items: QuoteItem[] = [];
  for (const file of files) {
    const rows = rowsFromExcelFile(file);
    if (rows.length > 0) {
      for (const row of rows) {
        const price = toNumber(row[4]);
        const qty = toNumber(row[5]);
        const sum = toNumber(row[6]) || price * qty;
        items.push({
          code: String(row[2] ?? '').trim(),
          name: String(row[3] ?? '').trim(),
          price,
          qty,
          sum,
        });
      }
      continue;
    }
    for (const line of file.quoteLines) {
      items.push({
        code: String(line.code || '').trim(),
        name: line.productName,
        price: line.unitPrice,
        qty: line.qty,
        sum: line.supplyPrice || line.unitPrice * line.qty,
      });
    }
  }
  return items.filter((it) => it.qty > 0 || it.sum > 0);
}

/** 코드 + 단가가 같으면 수량·합계를 한 줄로 */
function mergeQuoteItems(items: QuoteItem[]): QuoteItem[] {
  const map = new Map<string, QuoteItem>();
  const order: string[] = [];
  for (const it of items) {
    const key = it.code
      ? `${compactText(it.code)}|${it.price}`
      : `n:${compactText(it.name)}|${it.price}`;
    const prev = map.get(key);
    if (prev) {
      prev.qty += it.qty;
      prev.sum += it.sum;
    } else {
      map.set(key, { ...it });
      order.push(key);
    }
  }
  return order.map((k) => map.get(k)!);
}

function setSheetCell(
  ws: XLSX.WorkSheet,
  r: number,
  c: number,
  value: string | number
) {
  // 축약 표기({ r, c }) 금지 — 운영 빌드 압축기가 인라인 시 변수명을 잘못 바꿔 "c is not defined" 발생
  const addr = XLSX.utils.encode_cell({ r: r, c: c });
  if (typeof value === 'number') {
    ws[addr] = { t: 'n', v: value, z: '#,##0' };
  } else {
    ws[addr] = { t: 's', v: value };
  }
}

function clearSheetCell(ws: XLSX.WorkSheet, r: number, c: number) {
  delete ws[XLSX.utils.encode_cell({ r: r, c: c })];
}

function shiftSheetRows(ws: XLSX.WorkSheet, at: number, count: number) {
  if (count <= 0) return;
  const moved: Array<[string, XLSX.CellObject]> = [];
  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const addr = XLSX.utils.decode_cell(key);
    if (addr.r >= at) {
      moved.push([key, ws[key] as XLSX.CellObject]);
      delete ws[key];
    }
  }
  for (const [key, cell] of moved) {
    const addr = XLSX.utils.decode_cell(key);
    addr.r += count;
    ws[XLSX.utils.encode_cell(addr)] = cell;
  }
  if (ws['!merges']) {
    ws['!merges'] = ws['!merges'].map((m) => {
      const s = { r: m.s.r, c: m.s.c };
      const e = { r: m.e.r, c: m.e.c };
      if (s.r >= at) s.r += count;
      if (e.r >= at) e.r += count;
      return { s, e };
    });
  }
  if (ws['!rows']) {
    const next: XLSX.RowInfo[] = [];
    ws['!rows'].forEach((row, i) => {
      next[i >= at ? i + count : i] = row;
    });
    ws['!rows'] = next;
  }
  if (ws['!ref']) {
    const range = XLSX.utils.decode_range(ws['!ref']);
    if (range.e.r >= at) range.e.r += count;
    ws['!ref'] = XLSX.utils.encode_range(range);
  }
}

function fillDeptOrderQuoteSheet(ws: XLSX.WorkSheet, items: QuoteItem[]) {
  const aoa = sheetToAoa(ws);
  const headerIdx = findHeaderRowIndex(aoa);
  if (headerIdx < 0) return;
  const headerRow = Array.isArray(aoa[headerIdx]) ? aoa[headerIdx] : [];
  const colOf: Partial<Record<AggKey, number>> = {};
  headerRow.forEach((h, i) => {
    const key = mapHeaderKey(h);
    if (key && colOf[key] == null) colOf[key] = i;
  });
  let shipIdx = -1;
  let payIdx = -1;
  for (let r = headerIdx + 1; r < aoa.length; r++) {
    const text = compactText((aoa[r] || []).join(''));
    if (shipIdx < 0 && text.includes('배송료')) shipIdx = r;
    if (payIdx < 0 && text.includes('결제금액')) payIdx = r;
  }
  const footerIdx = shipIdx >= 0 ? shipIdx : payIdx;
  if (footerIdx < 0) return;

  const productStart = headerIdx + 1;
  let slots = footerIdx - productStart;
  if (items.length > slots) {
    const extra = items.length - slots;
    shiftSheetRows(ws, footerIdx, extra);
    if (shipIdx >= 0) shipIdx += extra;
    if (payIdx >= 0) payIdx += extra;
    slots = items.length;
  }

  const dataKeys: AggKey[] = ['no', 'code', 'name', 'price', 'qty', 'sum'];
  for (let i = 0; i < slots; i++) {
    for (const key of dataKeys) {
      const c = colOf[key];
      if (c == null) continue;
      clearSheetCell(ws, productStart + i, c);
    }
  }
  items.forEach((it, i) => {
    const r = productStart + i;
    if (colOf.no != null) setSheetCell(ws, r, colOf.no, i + 1);
    if (colOf.code != null) setSheetCell(ws, r, colOf.code, it.code);
    if (colOf.name != null) setSheetCell(ws, r, colOf.name, it.name);
    if (colOf.price != null) setSheetCell(ws, r, colOf.price, it.price);
    if (colOf.qty != null) setSheetCell(ws, r, colOf.qty, it.qty);
    if (colOf.sum != null) setSheetCell(ws, r, colOf.sum, it.sum);
  });

  const productHeight = ws['!rows']?.[productStart];
  if (productHeight) {
    ws['!rows'] = ws['!rows'] || [];
    for (let i = 1; i < slots; i++) ws['!rows'][productStart + i] = { ...productHeight };
  }

  const productTotal = items.reduce((s, it) => s + it.sum, 0);
  const shipping = dreamDepotShippingFee(productTotal);
  if (shipIdx >= 0 && colOf.sum != null) {
    setSheetCell(ws, shipIdx, colOf.sum, shipping);
  }
  if (payIdx >= 0 && colOf.sum != null) {
    setSheetCell(ws, payIdx, colOf.sum, productTotal + (shipIdx >= 0 ? shipping : 0));
  }
}

/** 드림디포: 5만원 이상 무료배송, 미만 3,000원 (도서·산간·업체배송 별도 제외) */
const DREAM_DEPOT_FREE_SHIPPING_MIN = 50000;
const DREAM_DEPOT_SHIPPING_FEE = 3000;

export function dreamDepotShippingFee(productTotal: number): number {
  if (!(productTotal > 0)) return 0;
  return productTotal >= DREAM_DEPOT_FREE_SHIPPING_MIN ? 0 : DREAM_DEPOT_SHIPPING_FEE;
}

const DREAM_DEPOT_LABEL_FILL = 'C0C0C0';
const DREAM_DEPOT_HEADER_FILL = 'CCCCFF';

function issueDateLabel() {
  const [y, m, d] = (getKSTDateString() || '').split('-');
  return y && m && d ? `발행일: ${y}년 ${m}월 ${d}일` : '';
}

/** 공급받는자·공급자 칸 (0-based 행 3~7, F열 간격 제외) — 원본처럼 칸마다 테두리 */
const DREAM_DEPOT_PARTY_ROWS = { start: 3, end: 7 };
const DREAM_DEPOT_GAP_COL = 5;

/** 드림디포 견적서와 같은 칸 구성의 빈 양식 */
function buildDreamDepotTemplateSheet(): XLSX.WorkSheet {
  const ws: XLSX.WorkSheet = {};
  const put = (addr: string, v: string, fill?: string) => {
    ws[addr] = fill
      ? { t: 's', v, s: { patternType: 'solid', fgColor: { rgb: fill } } }
      : { t: 's', v };
  };
  put('A1', '견       적       서');
  put('A2', 'Dream depot');
  put('K2', issueDateLabel());
  put('A3', '공급받는자');
  put('G3', '공급자');
  for (const col of ['A', 'G']) {
    const right = col === 'A' ? 'D' : 'J';
    put(`${col}4`, '사업자번  호', DREAM_DEPOT_LABEL_FILL);
    put(`${col}5`, '상호', DREAM_DEPOT_LABEL_FILL);
    put(`${right}5`, '대표', DREAM_DEPOT_LABEL_FILL);
    put(`${col}6`, '주소', DREAM_DEPOT_LABEL_FILL);
    put(`${col}7`, '업태', DREAM_DEPOT_LABEL_FILL);
    put(`${right}7`, '종목', DREAM_DEPOT_LABEL_FILL);
    put(`${col}8`, '전화', DREAM_DEPOT_LABEL_FILL);
    put(`${right}8`, '팩스', DREAM_DEPOT_LABEL_FILL);
  }
  put('A10', '번호', DREAM_DEPOT_HEADER_FILL);
  put('B10', '코드', DREAM_DEPOT_HEADER_FILL);
  put('C10', '제품명', DREAM_DEPOT_HEADER_FILL);
  for (const c of ['D', 'E', 'F', 'G', 'H']) {
    ws[`${c}10`] = { t: 'z', s: { patternType: 'solid', fgColor: { rgb: DREAM_DEPOT_HEADER_FILL } } } as any;
  }
  put('I10', '단가(원)', DREAM_DEPOT_HEADER_FILL);
  put('J10', '수량', DREAM_DEPOT_HEADER_FILL);
  put('K10', '합계(원)', DREAM_DEPOT_HEADER_FILL);
  // 11행 = 품목 1칸(부족하면 fillDeptOrderQuoteSheet가 아래로 늘림)
  put('A12', '배 송 료');
  put('A13', '결 제 금 액');

  const r = XLSX.utils.decode_range;
  ws['!merges'] = [
    'A1:K1', 'B4:E4', 'H4:K4', 'B5:C5', 'H5:I5', 'B6:E6', 'H6:K6',
    'B7:C7', 'H7:I7', 'B8:C8', 'H8:I8', 'C10:H10', 'C11:H11', 'A12:J12', 'A13:J13',
  ].map(r);
  ws['!cols'] = [6.625, 9.625, 5.625, 6.625, 14.625, 3.625, 6.625, 3.625, 11.625, 6.625, 14.625].map(
    (width) => ({ width })
  );
  ws['!rows'] = [50.1, 35.1, 24, 33, 33, 33, 33, 33, 15, 30, 21.95, 24, 24].map((hpt) => ({ hpt }));
  ws['!ref'] = 'A1:K13';
  return ws;
}

/** 견적 시트 생성까지 실패했을 때 최후 폴백 — 품목 라인만 담은 단순 시트 */
function buildPlainOrderSheet(items: QuoteItem[]): XLSX.WorkSheet {
  const aoa: (string | number)[][] = [
    ['견적서'],
    [],
    ['번호', '코드', '제품명', '단가(원)', '수량', '합계(원)'],
  ];
  items.forEach((it, i) => {
    aoa.push([i + 1, it.code, it.name, it.price, it.qty, it.sum]);
  });
  const productTotal = items.reduce((s, it) => s + it.sum, 0);
  const shipping = dreamDepotShippingFee(productTotal);
  aoa.push([]);
  aoa.push(['', '', '배송료', '', '', shipping]);
  aoa.push(['', '', '결제금액', '', '', productTotal + shipping]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 40 },
    { wch: 12 },
    { wch: 8 },
    { wch: 12 },
  ];
  return ws;
}

/** 원본 첨부 서식에 기대지 않고 항상 같은 드림디포 양식 (개발·배포 PC 결과 동일) */
function buildDeptOrderSheet(items: QuoteItem[]): XLSX.WorkSheet | null {
  if (items.length === 0) return null;
  const ws = buildDreamDepotTemplateSheet();
  fillDeptOrderQuoteSheet(ws, items);
  return ws;
}

function asOptions(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function compactText(v: unknown) {
  return String(v ?? '').replace(/\s+/g, '');
}

function cellText(v: unknown) {
  return String(v ?? '')
    .replace(/\s+/g, '')
    .trim();
}

function rowHasAny(row: unknown[], keys: string[]) {
  const cells = row.map(cellText);
  return keys.some((k) => cells.some((c) => c.includes(k)));
}

function findHeaderRowIndex(aoa: unknown[][]) {
  const max = Math.min(aoa.length, 40);
  for (let i = 0; i < max; i++) {
    const row = Array.isArray(aoa[i]) ? aoa[i] : [];
    if (rowHasAny(row, NAME_HEADER_KEYS) && rowHasAny(row, QTY_HEADER_KEYS)) return i;
  }
  return -1;
}

function isFooterRow(row: unknown[]) {
  const filled = row.map((c) => String(c ?? '').trim()).filter(Boolean);
  if (filled.length === 0) return false;
  const text = compactText(filled.join(''));
  return FOOTER_ROW.test(text);
}

function mapHeaderKey(h: unknown): Exclude<AggKey, 'applicant'> | null {
  const t = compactText(h);
  if (!t || /사업자/.test(t)) return null;
  if (t.includes('번호')) return 'no';
  if (t.includes('코드')) return 'code';
  if (t.includes('제품명') || t.includes('품명') || t.includes('품목')) return 'name';
  if (t.includes('단가')) return 'price';
  if (t.includes('수량')) return 'qty';
  if (t.includes('합계') || t === '금액') return 'sum';
  return null;
}

function isProductRow(row: unknown[], colOf: Partial<Record<AggKey, number>>) {
  const no = colOf.no != null ? row[colOf.no] : undefined;
  const name = colOf.name != null ? row[colOf.name] : undefined;
  const qty = colOf.qty != null ? row[colOf.qty] : undefined;
  const noText = String(no ?? '').trim();
  const nameText = String(name ?? '').trim();
  const qtyNum = Number(String(qty ?? '').replace(/,/g, ''));
  if (isFooterRow(row)) return false;
  if (/^\d+$/.test(noText) && nameText) return true;
  if (nameText && Number.isFinite(qtyNum) && qtyNum > 0) return true;
  return false;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function triggerArrayDownload(data: ArrayBuffer, filename: string, mime: string) {
  const bytes = new Uint8Array(data.byteLength);
  bytes.set(new Uint8Array(data));
  triggerBlobDownload(new Blob([bytes], { type: mime }), filename);
}

function quoteFileApiUrl(att: SuppliesQuoteAttachment): string | null {
  const stored = String(att.storedFileName || '').trim();
  if (stored) {
    return `/api/production/custom/my-orders/quote-attachment?file=${encodeURIComponent(stored)}`;
  }
  const fromUrl = String(att.url || '')
    .trim()
    .match(/production-office-quote\/([^/?#]+)$/i);
  if (fromUrl?.[1]) {
    return `/api/production/custom/my-orders/quote-attachment?file=${encodeURIComponent(fromUrl[1])}`;
  }
  return null;
}

async function fetchAttachmentBytes(att: SuppliesQuoteAttachment): Promise<ArrayBuffer> {
  const urls = [att.url, quoteFileApiUrl(att)].filter(
    (u, i, arr): u is string => Boolean(u) && arr.indexOf(u) === i
  );
  let lastErr = `${att.fileName} 파일을 가져오지 못했습니다.`;
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) {
        lastErr = `${att.fileName} 파일을 가져오지 못했습니다. (${res.status})`;
        continue;
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength > 0) return buf;
    } catch {
      /* try next */
    }
  }
  throw new Error(lastErr);
}

function itemQuoteLines(item: OfficeOrderFileSource): OfficeQuoteLine[] {
  return getOfficeQuoteLinesFromOptions(asOptions(item.options)).filter(
    (line) => !FOOTER_ROW.test(compactText(line.productName))
  );
}

async function loadBatchFiles(items: OfficeOrderFileSource[]): Promise<{
  files: LoadedFile[];
  missing: number;
  other: number;
  /** 원본 파일 대신 DB 견적 라인으로 채운 건수 */
  fromLines: number;
}> {
  const files: LoadedFile[] = [];
  let missing = 0;
  let other = 0;
  let fromLines = 0;
  for (const item of items) {
    const quoteLines = itemQuoteLines(item);
    const att = getSuppliesQuoteAttachment(item.options);
    const userName = applicantName(item);

    if (att) {
      const kind = kindOf(att);
      if (kind === 'other') {
        if (quoteLines.length > 0) {
          fromLines += 1;
          files.push({
            label: userName,
            userName,
            fileName: att.fileName || '견적라인.xlsx',
            bytes: new ArrayBuffer(0),
            kind: 'excel',
            quoteLines,
          });
        } else {
          other += 1;
        }
        continue;
      }
      try {
        const bytes = await fetchAttachmentBytes(att);
        files.push({
          label: userName,
          userName,
          fileName: att.fileName,
          bytes,
          kind,
          quoteLines,
        });
        continue;
      } catch {
        /* 파일 실패 시 상세보기와 같은 견적 라인으로 폴백 */
      }
    }

    if (quoteLines.length > 0) {
      fromLines += 1;
      files.push({
        label: userName,
        userName,
        fileName: att?.fileName || '견적라인.xlsx',
        bytes: new ArrayBuffer(0),
        kind: 'excel',
        quoteLines,
      });
      continue;
    }
    missing += 1;
  }
  return { files, missing, other, fromLines };
}

async function mergePdfs(files: LoadedFile[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  let copied = 0;
  for (const file of files) {
    try {
      const src = await PDFDocument.load(file.bytes, { ignoreEncryption: true });
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
      copied += pages.length;
    } catch {
      /* skip unreadable pdf */
    }
  }
  if (copied === 0) {
    throw new Error('합본할 PDF 페이지를 읽지 못했습니다.');
  }
  return out.save();
}

function sheetToAoa(ws: XLSX.WorkSheet): unknown[][] {
  return XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    raw: true,
    defval: '',
  });
}

function isPlaceholderSheet(ws: XLSX.WorkSheet): boolean {
  const aoa = sheetToAoa(ws);
  if (findHeaderRowIndex(aoa) >= 0) return false;
  const head = compactText(aoa.slice(0, 6).flat().join(''));
  if (head.includes('견적서') || head.includes('거래명세서')) return false;
  const filled = aoa.flat().filter((c) => String(c ?? '').trim());
  return filled.length <= 2;
}

/** 파일당 견적 본문 시트 1장만 (엑셀 기본 Sheet2/Sheet3 제외) */
function pickQuoteSheet(wb: XLSX.WorkBook): XLSX.WorkSheet | null {
  const content = wb.SheetNames.map((name) => wb.Sheets[name]).filter(
    (ws): ws is XLSX.WorkSheet => Boolean(ws) && !isPlaceholderSheet(ws)
  );
  if (content.length === 0) return wb.Sheets[wb.SheetNames[0]] || null;
  const withHeader = content.find((ws) => findHeaderRowIndex(sheetToAoa(ws)) >= 0);
  return withHeader || content[0];
}

function rowsFromExcelFile(file: LoadedFile): unknown[][] {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(file.bytes, { type: 'array', cellDates: true });
  } catch {
    return [];
  }
  const ws = pickQuoteSheet(wb);
  if (!ws) return [];
  const aoa = sheetToAoa(ws);
  const headerIdx = findHeaderRowIndex(aoa);
  if (headerIdx < 0) return [];
  const headerRow = Array.isArray(aoa[headerIdx]) ? aoa[headerIdx] : [];
  const colOf: Partial<Record<AggKey, number>> = {};
  headerRow.forEach((h, i) => {
    const key = mapHeaderKey(h);
    if (key && colOf[key] == null) colOf[key] = i;
  });
  const rows: unknown[][] = [];
  for (let r = headerIdx + 1; r < aoa.length; r++) {
    const row = Array.isArray(aoa[r]) ? aoa[r] : [];
    if (isFooterRow(row)) break;
    if (!isProductRow(row, colOf)) continue;
    const pick = (key: AggKey) => {
      const idx = colOf[key];
      return idx == null ? '' : row[idx] ?? '';
    };
    rows.push([
      file.userName,
      pick('no'),
      pick('code'),
      pick('name'),
      pick('price'),
      pick('qty'),
      pick('sum'),
    ]);
  }
  return rows;
}

type ExcelWorkbook = import('exceljs').Workbook;
type ExcelWorksheet = import('exceljs').Worksheet;

const THIN_BORDER = {
  style: 'thin' as const,
  color: { argb: 'FF000000' },
};
const GRID_BORDER = {
  top: THIN_BORDER,
  left: THIN_BORDER,
  bottom: THIN_BORDER,
  right: THIN_BORDER,
};

function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

function rgbToArgb(rgb: unknown): string | null {
  const raw = String(rgb || '')
    .replace(/^#/, '')
    .toUpperCase();
  if (/^[0-9A-F]{6}$/.test(raw)) return `FF${raw}`;
  if (/^[0-9A-F]{8}$/.test(raw)) return raw;
  return null;
}

function cellDisplayValue(cell: XLSX.CellObject): import('exceljs').CellValue {
  const formula = typeof cell.f === 'string' ? cell.f : '';
  if (cell.t === 'e' || /#REF!/i.test(formula)) {
    return cell.w || String(cell.v ?? '');
  }
  if (cell.t === 'b') return Boolean(cell.v);
  if (cell.t === 'n') return typeof cell.v === 'number' ? cell.v : Number(cell.v);
  if (cell.v == null) return '';
  return cell.v as import('exceljs').CellValue;
}

function applySafePageSetup(ws: ExcelWorksheet) {
  ws.pageSetup.orientation = 'portrait';
  ws.pageSetup.horizontalDpi = 72;
  ws.pageSetup.verticalDpi = 72;
  ws.pageSetup.fitToPage = false;
  ws.pageSetup.paperSize = 9;
}

function findMergeAt(merges: XLSX.Range[], r: number, c: number): XLSX.Range | undefined {
  return merges.find(
    (m) => r >= m.s.r && r <= m.e.r && c >= m.s.c && c <= m.e.c
  );
}

function hasMerge(merges: XLSX.Range[], r: number, c0: number, c1: number) {
  return merges.some((m) => m.s.r === r && m.e.r === r && m.s.c === c0 && m.e.c === c1);
}

/** 견적서 템플릿은 제품명 1행만 병합. 2행부터 빈칸에 세로선을 그리면 글이 잘리므로 같은 병합을 이어 줌 */
function withProductNameMerges(src: XLSX.WorkSheet): XLSX.Range[] {
  const merges: XLSX.Range[] = (src['!merges'] || []).map((m) => ({
    s: { r: m.s.r, c: m.s.c },
    e: { r: m.e.r, c: m.e.c },
  }));
  const aoa = sheetToAoa(src);
  const headerIdx = findHeaderRowIndex(aoa);
  if (headerIdx < 0) return merges;
  const headerRow = Array.isArray(aoa[headerIdx]) ? aoa[headerIdx] : [];
  const colOf: Partial<Record<AggKey, number>> = {};
  let nameCol = -1;
  headerRow.forEach((h, i) => {
    const key = mapHeaderKey(h);
    if (key && colOf[key] == null) colOf[key] = i;
    if (key === 'name') nameCol = i;
  });
  if (nameCol < 0) return merges;
  const headerMerge = findMergeAt(merges, headerIdx, nameCol);
  if (!headerMerge) return merges;
  const c0 = headerMerge.s.c;
  const c1 = headerMerge.e.c;
  for (let r = headerIdx + 1; r < aoa.length; r++) {
    const row = Array.isArray(aoa[r]) ? aoa[r] : [];
    if (isFooterRow(row)) break;
    if (!isProductRow(row, colOf)) continue;
    if (!hasMerge(merges, r, c0, c1)) {
      merges.push({ s: { r: r, c: c0 }, e: { r: r, c: c1 } });
    }
  }
  return merges;
}

function outerBorder(r: number, c: number, m: XLSX.Range) {
  const border: Partial<Record<'top' | 'bottom' | 'left' | 'right', typeof THIN_BORDER>> = {};
  if (r === m.s.r) border.top = THIN_BORDER;
  if (r === m.e.r) border.bottom = THIN_BORDER;
  if (c === m.s.c) border.left = THIN_BORDER;
  if (c === m.e.c) border.right = THIN_BORDER;
  return border;
}

function paintOriginalSheet(dest: ExcelWorkbook, src: XLSX.WorkSheet, name: string) {
  const destWs: ExcelWorksheet = dest.addWorksheet(name);
  applySafePageSetup(destWs);
  const merges = withProductNameMerges(src);

  (src['!cols'] || []).forEach((col, i) => {
    if (!col) return;
    const width = col.wch != null ? col.wch : col.width;
    if (width != null) destWs.getColumn(i + 1).width = width;
    if (col.hidden) destWs.getColumn(i + 1).hidden = true;
  });
  (src['!rows'] || []).forEach((row, i) => {
    if (!row) return;
    const dRow = destWs.getRow(i + 1);
    if (row.hpt != null) dRow.height = row.hpt;
    else if (row.hpx != null) dRow.height = row.hpx;
    if (row.hidden) dRow.hidden = true;
  });

  let lastR = 0;
  let lastC = 0;
  for (const m of merges) {
    lastR = Math.max(lastR, m.e.r);
    lastC = Math.max(lastC, m.e.c);
  }

  const srcAoa = sheetToAoa(src);
  const hdrIdx = findHeaderRowIndex(srcAoa);
  const hdrColOf: Partial<Record<AggKey, number>> = {};
  (hdrIdx >= 0 && Array.isArray(srcAoa[hdrIdx]) ? srcAoa[hdrIdx] : []).forEach((h, i) => {
    const key = mapHeaderKey(h);
    if (key && hdrColOf[key] == null) hdrColOf[key] = i;
  });
  const noCol = hdrColOf.no ?? -1;
  const codeCol = hdrColOf.code ?? -1;
  const qtyCol = hdrColOf.qty ?? -1;
  const sumCol = hdrColOf.sum ?? -1;
  const footerRowIdx = new Set<number>();
  srcAoa.forEach((row, r) => {
    const text = compactText((Array.isArray(row) ? row : []).join(''));
    if (r > hdrIdx && (text.includes('배송료') || text.includes('결제금액'))) footerRowIdx.add(r);
  });
  const lastDataRow = footerRowIdx.size > 0 ? Math.max(...Array.from(footerRowIdx)) : hdrIdx;

  for (const key of Object.keys(src)) {
    if (key.startsWith('!')) continue;
    const cell = src[key] as XLSX.CellObject | undefined;
    if (!cell || cell.t === 'z') continue;
    const addr = XLSX.utils.decode_cell(key);
    lastR = Math.max(lastR, addr.r);
    lastC = Math.max(lastC, addr.c);
    const dCell = destWs.getCell(addr.r + 1, addr.c + 1);
    dCell.value = cellDisplayValue(cell);
    if (cell.z && cell.z !== 'General') dCell.numFmt = String(cell.z);
    const fillRgb = rgbToArgb((cell.s as { fgColor?: { rgb?: string } } | undefined)?.fgColor?.rgb);
    const pattern = (cell.s as { patternType?: string } | undefined)?.patternType;
    if (fillRgb && pattern === 'solid') {
      dCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: fillRgb },
      };
    }
    const text = compactText(cell.w || cell.v || '');
    if (text === '거래명세서' || text === '견적서') {
      dCell.font = { name: '맑은 고딕', size: 20, underline: true };
      dCell.alignment = { horizontal: 'center', vertical: 'middle' };
    } else if (text === 'Dreamdepot') {
      dCell.font = { name: 'Cooper Black', size: 20 };
      dCell.alignment = { horizontal: 'left', vertical: 'middle' };
    } else if (text.startsWith('발행일')) {
      // K열이 좁아 왼쪽 정렬이면 오른쪽 여백 밖으로 넘침 → 빈 J열 쪽으로 넘기도록
      dCell.alignment = { horizontal: 'right', vertical: 'middle', wrapText: false };
    } else if (
      addr.r >= DREAM_DEPOT_PARTY_ROWS.start &&
      addr.r <= DREAM_DEPOT_PARTY_ROWS.end
    ) {
      // 좁은 라벨 칸 — 원본처럼 「사업자번 / 호」 두 줄
      dCell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    } else {
      dCell.alignment = {
        vertical: 'middle',
        wrapText: false,
        horizontal: typeof cell.v === 'number' ? 'right' : 'left',
      };
    }

    // 서식: 1~10행 볼드 / 4~10행 가운데·10pt / 품목행~결제금액행 10pt
    const isFooterRowCell = footerRowIdx.has(addr.r);
    const inInfoBlock = addr.r >= 3 && addr.r <= 9;
    const inDataBlock = addr.r > hdrIdx && addr.r <= lastDataRow && hdrIdx >= 0;
    const prevFont = dCell.font || {};
    dCell.font = {
      ...prevFont,
      name: prevFont.name || '맑은 고딕',
      // 1행 견적서 제목은 볼드 없음 (2~10행·배송료·결제금액만 볼드)
      ...((addr.r >= 1 && addr.r <= 9) || isFooterRowCell ? { bold: true } : { bold: false }),
      ...(addr.r === 0 ? { size: 20 } : {}),
      ...(inInfoBlock || inDataBlock ? { size: 10 } : {}),
    };
    if (inInfoBlock) {
      dCell.alignment = { ...(dCell.alignment || {}), horizontal: 'center', vertical: 'middle' };
    } else if (isFooterRowCell) {
      // 라벨(배송료·결제금액)은 가운데, 합계금액은 오른쪽
      dCell.alignment = {
        ...(dCell.alignment || {}),
        horizontal: addr.c === sumCol ? 'right' : 'center',
        vertical: 'middle',
      };
    } else if (inDataBlock) {
      const centered = addr.c === noCol || addr.c === codeCol || addr.c === qtyCol;
      dCell.alignment = {
        ...(dCell.alignment || {}),
        horizontal: centered ? 'center' : typeof cell.v === 'number' ? 'right' : 'left',
        vertical: 'middle',
      };
    }
  }

  for (const m of merges) {
    try {
      destWs.mergeCells(m.s.r + 1, m.s.c + 1, m.e.r + 1, m.e.c + 1);
    } catch {
      /* skip overlapping */
    }
  }

  const headerIdx = findHeaderRowIndex(sheetToAoa(src));
  for (let r = 0; r <= lastR; r++) {
    for (let c = 0; c <= lastC; c++) {
      const m = findMergeAt(merges, r, c);
      const inPartyBox =
        r >= DREAM_DEPOT_PARTY_ROWS.start &&
        r <= DREAM_DEPOT_PARTY_ROWS.end &&
        c !== DREAM_DEPOT_GAP_COL;
      if (m) {
        destWs.getCell(r + 1, c + 1).border = outerBorder(r, c, m);
      } else if ((headerIdx >= 0 && r >= headerIdx) || inPartyBox) {
        destWs.getCell(r + 1, c + 1).border = GRID_BORDER;
      }
    }
  }
}

function writePlainXlsxBuffer(items: QuoteItem[], sheetName: string): ArrayBuffer {
  const ws = buildPlainOrderSheet(items);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31) || '발주서');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  if (out instanceof ArrayBuffer) return out;
  if (out instanceof Uint8Array) return toArrayBuffer(out);
  return toArrayBuffer(Uint8Array.from(out as number[]));
}

/** 취합 발주서 1탭만 — 드림디포 견적서 양식 (양식 생성 실패 시에만 단순 엑셀) */
async function mergeExcels(
  files: LoadedFile[],
  deptName: string
): Promise<{ buffer: ArrayBuffer; aggregated: boolean; templateError?: string }> {
  const mergedItems = mergeQuoteItems(collectQuoteItems(files));
  if (mergedItems.length === 0) {
    throw new Error('취합할 견적 품목이 없습니다.');
  }

  const used = new Set<string>();
  const sheetName = excelSheetName(deptTabName(deptName, '발주서'), used);

  let templateError = '';
  try {
    // 번들 방식에 따라 default가 비어 있을 수 있음 → 모듈 자체로 폴백
    const mod = (await import('exceljs')) as unknown as {
      default?: typeof import('exceljs');
    } & typeof import('exceljs');
    const ExcelJS = mod.default?.Workbook ? mod.default : mod;
    const dest = new ExcelJS.Workbook();
    dest.creator = 'KPCQA WISE';
    const orderWs = buildDeptOrderSheet(mergedItems);
    if (orderWs) {
      paintOriginalSheet(dest, orderWs, sheetName);
    }
    if (dest.worksheets.length > 0) {
      const written = (await dest.xlsx.writeBuffer()) as ArrayBuffer | Uint8Array;
      return { buffer: toArrayBuffer(written), aggregated: true };
    }
    templateError = '시트를 만들지 못했습니다.';
  } catch (err: any) {
    console.error('[office-order-bundle] template excel paint failed, plain fallback', err);
    templateError = String(err?.message || err || '알 수 없는 오류');
  }

  return {
    buffer: writePlainXlsxBuffer(mergedItems, sheetName),
    aggregated: true,
    templateError,
  };
}

export type OfficeOrderBundleResult = {
  pdfCount: number;
  excelCount: number;
  aggregated: boolean;
  warnings: string[];
  /** 원본 파일 없이 견적 라인으로 생성 */
  fromLines: number;
};

/** 묶음 내 드림디포 첨부 — 엑셀 취합 발주서(원본 파일 없으면 품목 라인으로 생성) */
export async function downloadOfficeOrderFileBundle(
  items: OfficeOrderFileSource[],
  baseName: string
): Promise<OfficeOrderBundleResult> {
  const { files, missing, other, fromLines } = await loadBatchFiles(items);
  const warnings: string[] = [];
  if (missing > 0) warnings.push(`견적 데이터 없음 ${missing}건`);
  if (other > 0) warnings.push(`엑셀이 아닌 첨부 ${other}건은 제외`);
  if (fromLines > 0) {
    warnings.push(`원본 파일 없음 → 신청 품목 ${fromLines}건으로 발주서 생성`);
  }

  const pdfs = files.filter((f) => f.kind === 'pdf');
  const excels = files.filter((f) => f.kind === 'excel');

  if (excels.length === 0 && pdfs.length === 0) {
    throw new Error(
      warnings.length
        ? `내려받을 엑셀 견적 데이터가 없습니다. (${warnings.join(', ')})`
        : '신청 시 첨부된 드림디포 엑셀 견적서(또는 품목 데이터)가 없습니다.'
    );
  }

  // PDF 신청 UI는 숨김 — 레거시 첨부가 있을 때만 합본 생성(안내 문구는 호출측에서 생략 가능)
  if (pdfs.length > 0) {
    const bytes = await mergePdfs(pdfs);
    triggerArrayDownload(toArrayBuffer(bytes), `${baseName}_합본.pdf`, 'application/pdf');
  }

  let aggregated = false;
  if (excels.length > 0) {
    const merged = await mergeExcels(excels, departmentName(items));
    aggregated = merged.aggregated;
    if (merged.templateError) {
      warnings.push(`견적서 양식 생성 실패(단순 표로 저장): ${merged.templateError}`);
    }
    triggerArrayDownload(
      merged.buffer,
      `${baseName}_취합.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
  }

  return {
    pdfCount: pdfs.length,
    excelCount: excels.length,
    aggregated,
    warnings,
    fromLines,
  };
}
