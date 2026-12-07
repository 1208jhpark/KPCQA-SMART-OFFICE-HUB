import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import {
  PARKING_HISTORY_PATH,
  PARKING_MONITORING_PATH,
  normalizeYmd,
} from '@/lib/parking-permit';

export const dynamic = 'force-dynamic';

const AUTH_PATHS = [PARKING_HISTORY_PATH, PARKING_MONITORING_PATH];
const AUTH_ERRORS = new Set([
  'UNAUTHORIZED',
  'UNAUTHORIZED_EXPIRED',
  'USER_NOT_FOUND',
  'FORBIDDEN',
  'FORBIDDEN_EDIT',
  'FORBIDDEN_ADMIN',
  'MENU_NOT_CONFIGURED',
]);

function toErrorResponse(error: unknown, fallback: string) {
  const msg = error instanceof Error ? error.message : String(error);
  if (AUTH_ERRORS.has(msg)) return authErrorToResponse(error);
  console.error('[parking history]', error);
  return NextResponse.json({ error: fallback, details: msg }, { status: 500 });
}

async function authorizeParkingHistory() {
  let lastError: unknown;
  for (const path of AUTH_PATHS) {
    try {
      return await authorizeApi(path);
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      if (!AUTH_ERRORS.has(msg)) throw error;
    }
  }
  throw lastError;
}

function mapRow(row: any) {
  return {
    id: row.id,
    postNumber: row.postNumber,
    unitId: row.unitId,
    unitName: row.unitName,
    deptHead: row.deptHead,
    applicantName: row.applicantName,
    applicantEmail: row.applicantEmail,
    vehicleNumber: row.vehicleNumber,
    vehicleType: row.vehicleType,
    driverName: row.driverName,
    category: row.category || '',
    quantity: Number(row.quantity ?? 1) || 1,
    payee: row.payee || '',
    purpose: row.purpose,
    useDate: row.useDate,
    useEndDate: row.useEndDate,
    checkoutDate: row.checkoutDate || null,
    checkoutByName: row.checkoutByName || '',
    note: row.note,
    status: row.status,
    permitCode: row.permitCode,
    issuedAt: row.issuedAt,
    issuedByName: row.issuedByName,
    rejectedAt: row.rejectedAt,
    rejectedByName: row.rejectedByName,
    rejectReason: row.rejectReason,
    managerConfirmedBy: row.managerConfirmedBy || '',
    managerConfirmedAt: row.managerConfirmedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** GET — 발급 완료 이력만 */
export async function GET(req: Request) {
  try {
    await authorizeParkingHistory();
    const url = new URL(req.url);
    const unitId = String(url.searchParams.get('unitId') || '').trim();
    const from = normalizeYmd(url.searchParams.get('from'));
    const to = normalizeYmd(url.searchParams.get('to'));
    const q = String(url.searchParams.get('q') || '').trim();

    const rows = await prisma.parkingPermitRequest.findMany({
      where: {
        status: 'ISSUED',
        ...(unitId ? { unitId } : {}),
        ...(from || to
          ? {
              useDate: {
                ...(from ? { gte: from } : {}),
                ...(to ? { lte: to } : {}),
              },
            }
          : {}),
        ...(q
          ? {
              OR: [
                { postNumber: { contains: q, mode: 'insensitive' } },
                { vehicleNumber: { contains: q, mode: 'insensitive' } },
                { applicantName: { contains: q, mode: 'insensitive' } },
                { unitName: { contains: q, mode: 'insensitive' } },
                { permitCode: { contains: q, mode: 'insensitive' } },
                { payee: { contains: q, mode: 'insensitive' } },
                { purpose: { contains: q, mode: 'insensitive' } },
                { checkoutByName: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ updatedAt: 'desc' }],
      take: 800,
    });

    return NextResponse.json({ items: rows.map(mapRow) });
  } catch (error) {
    return toErrorResponse(error, '주차권 이력 조회 실패');
  }
}
