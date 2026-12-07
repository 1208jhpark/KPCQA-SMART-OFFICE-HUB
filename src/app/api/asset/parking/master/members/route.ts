import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import { PARKING_HISTORY_PATH, PARKING_MONITORING_PATH } from '@/lib/parking-permit';

export const dynamic = 'force-dynamic';

const AUTH_PATHS = [PARKING_MONITORING_PATH, PARKING_HISTORY_PATH];
const AUTH_ERRORS = new Set([
  'UNAUTHORIZED',
  'UNAUTHORIZED_EXPIRED',
  'USER_NOT_FOUND',
  'FORBIDDEN',
  'FORBIDDEN_EDIT',
  'FORBIDDEN_ADMIN',
  'MENU_NOT_CONFIGURED',
]);

async function authorizeParkingMaster() {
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

/** GET — 반출부서(unitId) 소속 부서원 */
export async function GET(req: Request) {
  try {
    await authorizeParkingMaster();
    const url = new URL(req.url);
    const unitId = String(url.searchParams.get('unitId') || '').trim();
    if (!unitId) {
      return NextResponse.json({ members: [] });
    }

    const users = await prisma.user.findMany({
      where: {
        status: 'Active',
        unit_id: unitId,
      },
      select: {
        id: true,
        name: true,
        email: true,
        unit: { select: { unit_name: true } },
      },
      orderBy: [{ name: 'asc' }],
    });

    return NextResponse.json(
      {
        members: users
          .map((u) => ({
            id: u.id,
            name: String(u.name || '').trim(),
            email: String(u.email || '').trim(),
            unitName: String(u.unit?.unit_name || '').trim(),
          }))
          .filter((u) => u.name),
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (AUTH_ERRORS.has(msg)) return authErrorToResponse(error);
    console.error('[parking members]', error);
    return NextResponse.json({ error: '부서원 목록을 불러오지 못했습니다.' }, { status: 500 });
  }
}
