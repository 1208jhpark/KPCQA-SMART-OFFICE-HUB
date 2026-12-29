import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import { getKSTNowYearMonth } from '@/utils/dateUtils';
import { REFRESHMENT_DEPT_PATH, parseRefreshmentYear } from '@/lib/refreshment-order';
import {
  REFRESHMENT_COLUMNS,
  toRefreshmentRow,
  type RefreshmentDbRow,
} from '@/lib/refreshment-order-server';

/** 소속 부서의 월별 다과신청 기록 */
export async function GET(req: Request) {
  try {
    const auth = await authorizeApi(REFRESHMENT_DEPT_PATH);
    const sp = new URL(req.url).searchParams;
    const now = getKSTNowYearMonth();
    const year = parseRefreshmentYear(sp.get('year')) ?? now.year;
    const unitId = String(auth.user.unit_id || '');
    const unitName = String(auth.user.unit?.unit_name || '');

    if (!unitId) {
      return NextResponse.json({ year, years: [now.year], unitName, orders: [] });
    }

    const [rows, yearRows] = await Promise.all([
      prisma.$queryRaw<RefreshmentDbRow[]>`
        SELECT ${REFRESHMENT_COLUMNS} FROM "RefreshmentOrder"
        WHERE "unitId" = ${unitId} AND "year" = ${year}
        ORDER BY "month" DESC
      `,
      prisma.$queryRaw<{ year: number }[]>`
        SELECT DISTINCT "year" FROM "RefreshmentOrder" WHERE "unitId" = ${unitId}
      `,
    ]);
    const years = Array.from(new Set([now.year, year, ...yearRows.map((r) => r.year)])).sort(
      (a, b) => b - a
    );

    return NextResponse.json(
      { year, years, unitName, orders: rows.map(toRefreshmentRow) },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error) {
    if (error instanceof Error) {
      const res = authErrorToResponse(error);
      if (res.status !== 500) return res;
    }
    console.error('[refreshments/dept]', error);
    return NextResponse.json({ message: '부서 신청기록을 불러오지 못했습니다.' }, { status: 500 });
  }
}
