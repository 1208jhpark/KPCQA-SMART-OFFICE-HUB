import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeAdminApi, authErrorToResponse } from '@/lib/server-auth-guard';

/** 홈 알람용 — 처리 대기 중인 비밀번호 재설정 요청 건수 (LV_1 전용) */
export async function GET() {
  try {
    await authorizeAdminApi();
    const count = await prisma.user.count({
      where: { password_reset_requested: true },
    });
    return NextResponse.json(
      { count },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error) {
    if (error instanceof Error) {
      const res = authErrorToResponse(error);
      if (res.status !== 500) return res;
    }
    console.error('[password-reset-requests]', error);
    return NextResponse.json({ message: '요청 건수 조회 실패' }, { status: 500 });
  }
}
