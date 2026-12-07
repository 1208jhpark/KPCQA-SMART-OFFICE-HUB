import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import { PARKING_DEPT_PATH } from '@/lib/parking-permit';

export const dynamic = 'force-dynamic';

const AUTH_ERRORS = new Set([
  'UNAUTHORIZED',
  'UNAUTHORIZED_EXPIRED',
  'USER_NOT_FOUND',
  'FORBIDDEN',
  'FORBIDDEN_EDIT',
  'FORBIDDEN_ADMIN',
  'MENU_NOT_CONFIGURED',
]);

/** GET — 로그인 부서 소속원 (종일 신청 시 기안자·수령자 지정) */
export async function GET() {
  try {
    const auth = await authorizeApi(PARKING_DEPT_PATH);
    const myUnit = auth.user?.unit as { id?: string; unit_name?: string } | null | undefined;
    const unitId = String(myUnit?.id || auth.user?.unit_id || '').trim();
    if (!unitId) {
      return NextResponse.json({ members: [], myUserId: '', myUserName: '' });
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
        myUserId: String(auth.user?.id || '').trim(),
        myUserName: String(auth.user?.name || '').trim(),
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
    console.error('[parking dept members]', error);
    return NextResponse.json({ error: '부서원 목록을 불러오지 못했습니다.' }, { status: 500 });
  }
}
