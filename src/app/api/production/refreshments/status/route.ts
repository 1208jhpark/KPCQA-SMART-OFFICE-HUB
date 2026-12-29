import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { authorizeApi, authErrorToResponse } from '@/lib/server-auth-guard';
import { getKSTNowYearMonth } from '@/utils/dateUtils';
import {
  REFRESHMENT_STATUS_PATH,
  groupRefreshmentCenters,
  parseRefreshmentMonth,
  parseRefreshmentYear,
  isRefreshmentPayUnitCode,
  type RefreshmentAction,
} from '@/lib/refreshment-order';
import {
  REFRESHMENT_COLUMNS,
  toRefreshmentRow,
  type RefreshmentDbRow,
} from '@/lib/refreshment-order-server';

function errorResponse(error: unknown) {
  if (error instanceof Error) {
    const res = authErrorToResponse(error);
    if (res.status !== 500) return res;
  }
  console.error('[refreshments/status]', error);
  return NextResponse.json({ message: '다과신청 현황 처리에 실패했습니다.' }, { status: 500 });
}

/** 주문완료 이후 다른 센터가 다과신청을 시작했는지 (신청대기 중인 센터는 대기보드로 되돌릴 수 있음) */
const FOLLOWED_SQL = Prisma.sql`
  EXISTS (
    SELECT 1 FROM "RefreshmentOrder" n
    WHERE o."status" = 'ORDERED' AND n."id" <> o."id" AND n."status" NOT IN ('QUEUED', 'READY')
      AND (n."startedAt" >= o."orderedAt" OR n."status" IN ('STARTED', 'CART_DONE'))
  )
`;

async function loadBoard(year: number, month: number) {
  const [rows, active] = await Promise.all([
    prisma.$queryRaw<RefreshmentDbRow[]>`
      SELECT ${REFRESHMENT_COLUMNS}, ${FOLLOWED_SQL} AS "followed"
      FROM "RefreshmentOrder" o
      WHERE "year" = ${year} AND "month" = ${month}
    `,
    prisma.$queryRaw<RefreshmentDbRow[]>`
      SELECT ${REFRESHMENT_COLUMNS} FROM "RefreshmentOrder"
      WHERE "status" IN ('READY', 'STARTED', 'CART_DONE')
      ORDER BY "startedAt" ASC
      LIMIT 1
    `,
  ]);
  return {
    orders: rows.map(toRefreshmentRow),
    active: active[0] ? toRefreshmentRow(active[0]) : null,
  };
}

export async function GET(req: Request) {
  try {
    const auth = await authorizeApi(REFRESHMENT_STATUS_PATH);
    const sp = new URL(req.url).searchParams;
    const now = getKSTNowYearMonth();
    const year = parseRefreshmentYear(sp.get('year')) ?? now.year;
    const month = parseRefreshmentMonth(sp.get('month')) ?? now.month;
    const board = await loadBoard(year, month);
    return NextResponse.json(
      {
        year,
        month,
        groups: groupRefreshmentCenters(auth.unitsList),
        canEdit: Boolean(auth.permission.isEditor),
        myUnitId: String(auth.user.unit_id || ''),
        canConfirmPay: isRefreshmentPayUnitCode(
          auth.user.unit?.unit_code ||
            auth.unitsList.find((u: { id?: string; unit_code?: string }) => u.id === auth.user.unit_id)
              ?.unit_code
        ),
        ...board,
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error) {
    return errorResponse(error);
  }
}

class FlowError extends Error {}

export async function POST(req: Request) {
  try {
    const auth = await authorizeApi(REFRESHMENT_STATUS_PATH, { requireEditor: true });
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '') as RefreshmentAction;
    const year = parseRefreshmentYear(body?.year);
    const month = parseRefreshmentMonth(body?.month);
    const unitId = String(body?.unitId || '');

    if (!['queue', 'start', 'cart', 'order', 'undo'].includes(action) || !year || !month || !unitId) {
      return NextResponse.json({ message: '잘못된 요청입니다.' }, { status: 400 });
    }
    const center = auth.unitsList.find(
      (u: any) => u.id === unitId && String(u.unit_type || '').toUpperCase() === 'CENTER'
    );
    if (!center) {
      return NextResponse.json({ message: '센터를 찾을 수 없습니다.' }, { status: 404 });
    }
    const actorUnitCode =
      auth.user.unit?.unit_code ||
      auth.unitsList.find((u: { id?: string; unit_code?: string }) => u.id === auth.user.unit_id)
        ?.unit_code;
    if (action === 'order') {
      if (!isRefreshmentPayUnitCode(actorUnitCode)) {
        return NextResponse.json(
          { message: '경영기획본부(PMD)·경영기획센터(PMC)만 결제대기를 처리할 수 있습니다.' },
          { status: 403 }
        );
      }
    } else if (String(auth.user.unit_id || '') !== unitId) {
      return NextResponse.json({ message: '소속 센터의 버튼만 누를 수 있습니다.' }, { status: 403 });
    }

    const actorId = auth.user.id;
    const actorName = auth.user.name || '';
    // DB 세션 시간대와 무관하게 Prisma 규약대로 UTC 저장
    const now = Prisma.sql`(${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

    try {
      await prisma.$transaction(async (tx) => {
        // 한 번에 한 센터만 진행 — 동시 클릭 직렬화
        await tx.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(hashtext($1::text))`,
          'refreshment-order'
        );
        const current = (
          await tx.$queryRaw<RefreshmentDbRow[]>`
            SELECT ${REFRESHMENT_COLUMNS} FROM "RefreshmentOrder"
            WHERE "year" = ${year} AND "month" = ${month} AND "unitId" = ${unitId}
          `
        )[0];

        // 진행보드가 비면 대기보드 1순위를 신청대기로 올림
        const promoteNext = async () => {
          await tx.$executeRaw`
            UPDATE "RefreshmentOrder"
            SET "status" = 'READY', "updatedAt" = ${now}
            WHERE "id" = (
              SELECT "id" FROM "RefreshmentOrder"
              WHERE "status" = 'QUEUED' AND "year" = ${year} AND "month" = ${month}
              ORDER BY "createdAt" ASC, "id" ASC
              LIMIT 1
            )
            AND NOT EXISTS (
              SELECT 1 FROM "RefreshmentOrder" a WHERE a."status" IN ('READY', 'STARTED', 'CART_DONE')
            )
          `;
        };

        if (action === 'queue') {
          if (current) throw new FlowError('이미 신청한 센터입니다.');
          const other = (
            await tx.$queryRaw<RefreshmentDbRow[]>`
              SELECT ${REFRESHMENT_COLUMNS} FROM "RefreshmentOrder"
              WHERE "status" IN ('READY', 'STARTED', 'CART_DONE') AND NOT ("year" = ${year} AND "month" = ${month})
              LIMIT 1
            `
          )[0];
          if (other) {
            throw new FlowError(
              `${other.year}년 ${other.month}월분 ${other.unitName} 다과신청이 끝난 뒤 신청할 수 있습니다.`
            );
          }
          await tx.$executeRaw`
            INSERT INTO "RefreshmentOrder" (
              "id", "year", "month", "unitId", "unitName", "status",
              "startedById", "startedByName", "startedAt", "createdAt", "updatedAt"
            ) VALUES (
              ${randomUUID()}, ${year}, ${month}, ${unitId}, ${center.unit_name}, 'QUEUED',
              ${actorId}, ${actorName}, ${now}, ${now}, ${now}
            )
          `;
          await promoteNext();
          return;
        }

        if (action === 'start') {
          if (current?.status !== 'READY') {
            throw new FlowError('다과신청을 시작할 수 없는 상태입니다.');
          }
          await tx.$executeRaw`
            UPDATE "RefreshmentOrder"
            SET "status" = 'STARTED', "startedById" = ${actorId}, "startedByName" = ${actorName},
                "startedAt" = ${now}, "updatedAt" = ${now}
            WHERE "id" = ${current.id}
          `;
          return;
        }

        if (action === 'undo') {
          // 화면에서 본 단계와 같을 때만 한 단계 되돌림
          if (!current || current.status !== body?.status) {
            throw new FlowError('진행 상태가 바뀌었습니다. 다시 확인해 주세요.');
          }
          if (current.status === 'QUEUED') {
            await tx.$executeRaw`DELETE FROM "RefreshmentOrder" WHERE "id" = ${current.id}`;
            return;
          }
          if (current.status === 'READY') {
            await tx.$executeRaw`DELETE FROM "RefreshmentOrder" WHERE "id" = ${current.id}`;
            await promoteNext();
            return;
          }
          if (current.status === 'STARTED') {
            await tx.$executeRaw`
              UPDATE "RefreshmentOrder"
              SET "status" = 'READY', "startedAt" = "createdAt", "updatedAt" = ${now}
              WHERE "id" = ${current.id}
            `;
            return;
          }
          if (current.status === 'CART_DONE') {
            await tx.$executeRaw`
              UPDATE "RefreshmentOrder"
              SET "status" = 'STARTED', "cartById" = '', "cartByName" = '',
                  "cartAt" = NULL, "updatedAt" = ${now}
              WHERE "id" = ${current.id}
            `;
            return;
          }
          const later = await tx.$queryRaw<{ followed: boolean }[]>`
            SELECT ${FOLLOWED_SQL} AS "followed" FROM "RefreshmentOrder" o
            WHERE o."id" = ${current.id}
          `;
          if (later[0]?.followed) {
            throw new FlowError('다른 센터가 이미 진행해서 주문완료를 취소할 수 없습니다.');
          }
          // 자동 승계된 센터는 대기보드 1순위로 되돌림
          await tx.$executeRaw`
            UPDATE "RefreshmentOrder"
            SET "status" = 'QUEUED', "startedAt" = "createdAt", "updatedAt" = ${now}
            WHERE "status" = 'READY'
          `;
          await tx.$executeRaw`
            UPDATE "RefreshmentOrder"
            SET "status" = 'CART_DONE', "orderedById" = '', "orderedByName" = '',
                "orderedAt" = NULL, "updatedAt" = ${now}
            WHERE "id" = ${current.id}
          `;
          return;
        }

        if (action === 'cart') {
          // 바로가기에서 네: 진행하기를 건너뛰어도 시작·완료를 같은 시각으로 처리
          if (current?.status === 'READY') {
            await tx.$executeRaw`
              UPDATE "RefreshmentOrder"
              SET "status" = 'CART_DONE',
                  "startedById" = ${actorId}, "startedByName" = ${actorName}, "startedAt" = ${now},
                  "cartById" = ${actorId}, "cartByName" = ${actorName}, "cartAt" = ${now},
                  "updatedAt" = ${now}
              WHERE "id" = ${current.id}
            `;
            return;
          }
          if (current?.status !== 'STARTED') {
            throw new FlowError('결재 상신 완료 처리를 할 수 없는 상태입니다.');
          }
          await tx.$executeRaw`
            UPDATE "RefreshmentOrder"
            SET "status" = 'CART_DONE', "cartById" = ${actorId}, "cartByName" = ${actorName},
                "cartAt" = ${now}, "updatedAt" = ${now}
            WHERE "id" = ${current.id}
          `;
          return;
        }

        if (current?.status !== 'CART_DONE') {
          throw new FlowError('주문완료 처리를 할 수 없는 상태입니다.');
        }
        await tx.$executeRaw`
          UPDATE "RefreshmentOrder"
          SET "status" = 'ORDERED', "orderedById" = ${actorId}, "orderedByName" = ${actorName},
              "orderedAt" = ${now}, "updatedAt" = ${now}
          WHERE "id" = ${current.id}
        `;
        await promoteNext();
      });
    } catch (err) {
      if (err instanceof FlowError) {
        return NextResponse.json({ message: err.message }, { status: 409 });
      }
      throw err;
    }

    return NextResponse.json(await loadBoard(year, month));
  } catch (error) {
    return errorResponse(error);
  }
}
