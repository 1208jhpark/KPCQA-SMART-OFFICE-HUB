import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';

export const dynamic = 'force-dynamic';

const HELD_STATUSES = new Set(['CHECKOUT_PENDING', 'CHECKED_OUT', 'RETURNING']);
const OPEN_STATUSES = new Set(['RESERVED', 'CHECKOUT_PENDING', 'CHECKED_OUT', 'RETURNING']);

type CardRow = {
  id: string;
  name: string;
  issuer: string | null;
  last4: string;
  unitId: string;
  unitName: string;
  status: string;
  liveUnitName: string | null;
};

type UsageRow = {
  id: string;
  cardId: string;
  status: string;
  reservedAt: Date | null;
  checkoutAt: Date | null;
  expectedReturnAt: Date | null;
  returnedAt: Date | null;
  userId?: string | null;
  userName?: string | null;
  userEmail?: string | null;
  pickupType?: string | null;
  pickupName?: string | null;
  place?: string | null;
  purpose?: string | null;
};

type UnitRow = { id: string; unit_name: string; parent_id?: string | null };

async function collectUnitTreeIds(rootId: string): Promise<string[]> {
  const all = await prisma.$queryRaw<UnitRow[]>`
    SELECT u."id", u."unit_name", u."parent_id"
    FROM "OrgUnit" u
    WHERE COALESCE(u."is_deleted", false) = false
  `;
  const ids = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const u of all) {
      const id = String(u.id || '').trim();
      const parent = String(u.parent_id || '').trim();
      if (!id || ids.has(id) || !parent || !ids.has(parent)) continue;
      ids.add(id);
      changed = true;
    }
  }
  return [...ids];
}

async function findUnitMembers(rootUnitId: string) {
  const scopeIds = await collectUnitTreeIds(rootUnitId);
  if (scopeIds.length === 0) return [];
  const users = await prisma.user.findMany({
    where: {
      status: 'Active',
      unit_id: { in: scopeIds },
    },
    select: {
      id: true,
      name: true,
      email: true,
      unit_id: true,
      unit: { select: { unit_name: true } },
    },
    orderBy: [{ name: 'asc' }],
  });
  const rows = users
    .map((u) => {
      const email = String(u.email || '').trim();
      return {
        id: u.id,
        name: String(u.name || '').trim(),
        emailLocal: email.includes('@') ? email.split('@')[0] : email,
        unitName: String(u.unit?.unit_name || '').trim(),
      };
    })
    .filter((u) => u.name);

  // 같은 부서 안에 동명이인이 있을 때만 계정(이메일 앞주소)을 내려보낸다 (계정 노출 최소화)
  const dupCount = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.unitName}\u0000${r.name}`;
    dupCount.set(key, (dupCount.get(key) || 0) + 1);
  }
  return rows.map(({ emailLocal, ...rest }) => ({
    ...rest,
    ...((dupCount.get(`${rest.unitName}\u0000${rest.name}`) || 0) > 1 && emailLocal
      ? { emailLocal }
      : {}),
  }));
}

let tableReady: Promise<void> | null = null;

async function ensureUsageTable() {
  if (!tableReady) {
    tableReady = (async () => {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS "CorpCardUsage" (
            "id" TEXT NOT NULL,
            "cardId" TEXT NOT NULL,
            "unitId" TEXT NOT NULL,
            "unitName" TEXT NOT NULL DEFAULT '',
            "cardName" TEXT NOT NULL DEFAULT '',
            "issuer" TEXT NOT NULL DEFAULT '',
            "last4" TEXT NOT NULL DEFAULT '',
            "userId" TEXT,
            "userName" TEXT NOT NULL DEFAULT '',
            "userEmail" TEXT NOT NULL DEFAULT '',
            "place" TEXT NOT NULL DEFAULT '',
            "purpose" TEXT NOT NULL DEFAULT '',
            "reservedAt" TIMESTAMP(3),
            "checkoutAt" TIMESTAMP(3),
            "expectedReturnAt" TIMESTAMP(3),
            "amount" TEXT NOT NULL DEFAULT '',
            "returnedAt" TIMESTAMP(3),
            "userConfirmedBy" TEXT NOT NULL DEFAULT '',
            "userConfirmedAt" TIMESTAMP(3),
            "managerConfirmedBy" TEXT NOT NULL DEFAULT '',
            "managerConfirmedAt" TIMESTAMP(3),
            "status" TEXT NOT NULL DEFAULT 'RESERVED',
            "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
            "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT "CorpCardUsage_pkey" PRIMARY KEY ("id")
          )
        `);
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "CorpCardUsage" ADD COLUMN IF NOT EXISTS "pickupType" TEXT NOT NULL DEFAULT ''`
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "CorpCardUsage" ADD COLUMN IF NOT EXISTS "pickupName" TEXT NOT NULL DEFAULT ''`
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "CorpCardUsage" ADD COLUMN IF NOT EXISTS "checkoutConfirmedBy" TEXT NOT NULL DEFAULT ''`
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "CorpCardUsage" ADD COLUMN IF NOT EXISTS "checkoutConfirmedAt" TIMESTAMP(3)`
        );
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "CorpCardUsage" ADD COLUMN IF NOT EXISTS "returnType" TEXT NOT NULL DEFAULT ''`
        );
        // 카드 소속과 usage.unitId 가 다른 진행건 = 보드에 안 보이는 고아 잠금 → 반납 완료 처리
        await prisma.$executeRawUnsafe(`
          UPDATE "CorpCardUsage" AS u
          SET
            "status" = 'RETURNED',
            "returnedAt" = COALESCE(u."returnedAt", u."expectedReturnAt", CURRENT_TIMESTAMP),
            "updatedAt" = CURRENT_TIMESTAMP
          FROM "CorpCard" AS c
          WHERE u."cardId" = c."id"
            AND u."status" IN ('RESERVED', 'CHECKOUT_PENDING', 'CHECKED_OUT', 'RETURNING')
            AND u."unitId" IS DISTINCT FROM c."unitId"
        `);
      } catch (error) {
        tableReady = null;
        console.warn('[corp-card onsite] table ensure skipped', error);
      }
    })();
  }
  await tableReady;
}

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function parseKstDateTime(raw: unknown): Date | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/);
  if (m) return new Date(`${m[1]}T${m[2]}:00+09:00`);
  const dOnly = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dOnly) return new Date(`${dOnly[1]}T18:00:00+09:00`);
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function wallFromInput(raw: unknown): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}:00`;
  const dOnly = s.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dOnly) return `${dOnly[1]} 18:00:00`;
  return null;
}

function serializeUsageDate(value: Date | string | null | undefined) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:00+09:00`;
}

function dbWallToMs(value: Date | string | null | undefined) {
  const iso = serializeUsageDate(value);
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

function tsSql(wall: string | null) {
  if (!wall) return Prisma.sql`NULL`;
  return Prisma.sql`${wall}::timestamp`;
}

function nowWall() {
  const d = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00';
  let hour = get('hour');
  if (hour === '24') hour = '00';
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}:00`;
}

function clipText(raw: unknown, max = 80) {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, max);
}

function usageRangeMs(row: UsageRow) {
  const startMs = dbWallToMs(row.checkoutAt || row.reservedAt);
  if (startMs == null) return null;
  const endMs = dbWallToMs(row.expectedReturnAt || row.returnedAt);
  if (endMs == null) {
    return {
      startMs,
      endMs: HELD_STATUSES.has(row.status) ? Number.POSITIVE_INFINITY : startMs,
    };
  }
  return { startMs, endMs: Math.max(endMs, startMs) };
}

async function findCard(id: string) {
  const rows = await prisma.$queryRaw<CardRow[]>`
    SELECT
      c."id", c."name", c."issuer", c."last4", c."unitId", c."unitName", c."status",
      u."unit_name" AS "liveUnitName"
    FROM "CorpCard" c
    LEFT JOIN "OrgUnit" u ON u."id" = c."unitId"
    WHERE c."id" = ${id}
    LIMIT 1
  `;
  return rows[0] || null;
}

async function findBlockingUsage(cardId: string, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<UsageRow[]>`
    SELECT
      "id", "cardId", "status", "reservedAt", "checkoutAt", "expectedReturnAt", "returnedAt"
    FROM "CorpCardUsage"
    WHERE "cardId" = ${cardId} AND "status" IN ('RESERVED', 'CHECKOUT_PENDING', 'CHECKED_OUT', 'RETURNING')
    ORDER BY "createdAt" DESC
  `;
  const startMs = start.getTime();
  const endMs = end.getTime();
  return (
    rows.find((row) => {
      if (HELD_STATUSES.has(row.status)) return true;
      const range = usageRangeMs(row);
      if (!range) return false;
      return startMs < range.endMs && endMs > range.startMs;
    }) || null
  );
}

async function findOpenCheckedOut(cardId: string) {
  const rows = await prisma.$queryRaw<UsageRow[]>`
    SELECT
      "id", "cardId", "status", "reservedAt", "checkoutAt", "expectedReturnAt", "returnedAt",
      "userId", "userName", "userEmail", "pickupType", "pickupName", "place", "purpose"
    FROM "CorpCardUsage"
    WHERE "cardId" = ${cardId} AND "status" = 'CHECKED_OUT'
    ORDER BY "createdAt" DESC
    LIMIT 1
  `;
  return rows[0] || null;
}

async function findOpenUsage(cardId: string) {
  const rows = await prisma.$queryRaw<UsageRow[]>`
    SELECT
      "id", "cardId", "status", "reservedAt", "checkoutAt", "expectedReturnAt", "returnedAt",
      "userId", "userName", "userEmail", "pickupType", "pickupName", "place", "purpose"
    FROM "CorpCardUsage"
    WHERE "cardId" = ${cardId}
      AND "status" IN ('RESERVED', 'CHECKOUT_PENDING', 'CHECKED_OUT', 'RETURNING')
    ORDER BY "createdAt" DESC
    LIMIT 1
  `;
  return rows[0] || null;
}

/** 현장 반납예정: 'YYYY-MM-DD' 또는 'YYYY-MM-DDTHH:mm' → 벽시계 문자열 (시간 없으면 18:00) */
function parseOnsiteReturnWall(raw: unknown): string | null {
  const m = String(raw || '')
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}):(\d{2}))?/);
  if (!m) return null;
  const hh = m[2] ?? '18';
  const mm = m[3] ?? '00';
  if (Number(hh) > 23 || Number(mm) > 59) return null;
  return `${m[1]} ${hh}:${mm}:00`;
}

function reservedDateLabel(value: Date | string | null | undefined) {
  const iso = serializeUsageDate(value);
  return iso ? iso.slice(0, 10) : '';
}

/** GET — units / members(?unitId=&list=members) / cards(?unitId=) */
export async function GET(req: Request) {
  try {
    await ensureUsageTable();
    const { searchParams } = new URL(req.url);
    const unitId = String(searchParams.get('unitId') || '').trim();
    const list = String(searchParams.get('list') || '').trim().toLowerCase();

    if (!unitId) {
      // 로그인 스코프와 무관 — CENTER/DEPT 만 (최상위 KPCQA·원장·부원장·상무 등 ORGANIZATION/HQ 제외)
      const units = await prisma.$queryRaw<UnitRow[]>`
        SELECT u."id", u."unit_name", u."parent_id"
        FROM "OrgUnit" u
        WHERE COALESCE(u."is_active", true) = true
          AND COALESCE(u."is_deleted", false) = false
          AND UPPER(TRIM(COALESCE(u."unit_type", ''))) NOT IN ('ORGANIZATION', 'HQ')
        ORDER BY u."sort_order" ASC, u."unit_name" ASC
      `;
      return NextResponse.json({
        ok: true,
        units: units.map((u) => ({ id: u.id, name: u.unit_name })),
      });
    }

    if (list === 'members') {
      const members = await findUnitMembers(unitId);
      return NextResponse.json({ ok: true, members });
    }

    const mode = String(searchParams.get('mode') || 'checkout').trim().toLowerCase();
    const cards = await prisma.$queryRaw<CardRow[]>`
      SELECT
        c."id", c."name", c."issuer", c."last4", c."unitId", c."unitName", c."status",
        u."unit_name" AS "liveUnitName"
      FROM "CorpCard" c
      LEFT JOIN "OrgUnit" u ON u."id" = c."unitId"
      WHERE c."unitId" = ${unitId}
        AND COALESCE(c."status", 'ACTIVE') <> 'SUSPENDED'
      ORDER BY c."createdAt" ASC, c."id" ASC
    `;

    // 가용/대여 판정은 cardId 기준
    const cardIds = cards.map((c) => c.id).filter(Boolean);
    const openByCard = new Map<string, UsageRow>();
    if (cardIds.length > 0) {
      const openUsages = await prisma.$queryRaw<UsageRow[]>`
        SELECT
          "id", "cardId", "status", "reservedAt", "checkoutAt", "expectedReturnAt", "returnedAt",
          "userId", "userName", "userEmail", "pickupType", "pickupName", "place", "purpose"
        FROM "CorpCardUsage"
        WHERE "cardId" IN (${Prisma.join(cardIds)})
          AND "status" IN ('RESERVED', 'CHECKOUT_PENDING', 'CHECKED_OUT', 'RETURNING')
        ORDER BY "createdAt" DESC
      `;
      for (const row of openUsages) {
        if (!OPEN_STATUSES.has(row.status)) continue;
        if (!openByCard.has(row.cardId)) openByCard.set(row.cardId, row);
      }
    }

    if (mode === 'return') {
      const checkedOut = cards
        .map((card) => {
          const open = openByCard.get(card.id);
          if (!open || open.status !== 'CHECKED_OUT') return null;
          const holder =
            String(open.pickupName || '').trim() || String(open.userName || '').trim();
          return {
            id: card.id,
            name: card.name,
            issuer: String(card.issuer || '').trim(),
            last4: card.last4,
            unitId: card.unitId,
            unitName: card.liveUnitName || card.unitName,
            usageId: open.id,
            holderName: holder,
            place: String(open.place || '').trim(),
            purpose: String(open.purpose || '').trim(),
          };
        })
        .filter(Boolean);
      return NextResponse.json({ ok: true, mode: 'return', cards: checkedOut });
    }

    // 웹 보드와 동일: 부서 카드 전체 + 상태(신청가능/수령대기/대여중 등)
    // 수령대기중은 현장 수령자(대리수령) 변경 가능
    const checkoutCards = cards.map((card) => {
      const open = openByCard.get(card.id);
      let usageStatus:
        | 'AVAILABLE'
        | 'RESERVED'
        | 'CHECKOUT_PENDING'
        | 'CHECKED_OUT'
        | 'RETURNING' = 'AVAILABLE';
      if (open?.status === 'RESERVED') usageStatus = 'RESERVED';
      if (open?.status === 'CHECKOUT_PENDING') usageStatus = 'CHECKOUT_PENDING';
      if (open?.status === 'CHECKED_OUT') usageStatus = 'CHECKED_OUT';
      if (open?.status === 'RETURNING') usageStatus = 'RETURNING';
      const holder =
        String(open?.pickupName || '').trim() || String(open?.userName || '').trim();
      const reserved = usageStatus === 'RESERVED';
      return {
        id: card.id,
        name: card.name,
        issuer: String(card.issuer || '').trim(),
        last4: card.last4,
        unitId: card.unitId,
        unitName: card.liveUnitName || card.unitName,
        usageStatus,
        holderName: holder,
        applicantName: String(open?.userName || '').trim(),
        pickupType: String(open?.pickupType || '').toUpperCase() === 'PROXY' ? 'PROXY' : 'SELF',
        place: String(open?.place || '').trim(),
        purpose: String(open?.purpose || '').trim(),
        expectedReturnAt: reservedDateLabel(open?.expectedReturnAt),
        expectedReturnTime: serializeUsageDate(open?.expectedReturnAt)?.slice(11, 16) || '',
        reserved,
        reservedBy: reserved ? String(open?.userName || '').trim() : '',
        reservedAt: reserved ? reservedDateLabel(open?.reservedAt) : '',
        usageId: open?.id || '',
        selectable:
          usageStatus === 'AVAILABLE' ||
          usageStatus === 'RESERVED' ||
          usageStatus === 'CHECKOUT_PENDING',
      };
    });

    return NextResponse.json({ ok: true, mode: 'checkout', cards: checkoutCards });
  } catch (error) {
    console.error('[corp-card onsite GET]', error);
    return NextResponse.json({ error: '현장수령 정보를 불러오지 못했습니다.' }, { status: 500 });
  }
}

/** POST — action CHECKOUT → CHECKOUT_PENDING / RETURN → RETURNING */
export async function POST(req: Request) {
  try {
    await ensureUsageTable();
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || 'CHECKOUT').trim().toUpperCase();
    const cardId = String(body.cardId || '').trim();
    const unitId = String(body.unitId || '').trim();
    const userId = String(body.userId || '').trim();
    const place = clipText(body.place);
    const purpose = clipText(body.purpose);

    if (!cardId) return NextResponse.json({ error: '카드를 선택해 주세요.' }, { status: 400 });
    if (!unitId) return NextResponse.json({ error: '부서를 선택해 주세요.' }, { status: 400 });
    if (!userId) return NextResponse.json({ error: '신청자를 선택해 주세요.' }, { status: 400 });
    if (!place) return NextResponse.json({ error: '사용처를 입력해 주세요.' }, { status: 400 });
    if (!purpose) return NextResponse.json({ error: '사용목적을 입력해 주세요.' }, { status: 400 });

    const scopeIds = await collectUnitTreeIds(unitId);
    // body.userId = 현장에 온 사람(실물 수령/반납자). 대리수령 시 기안자는 applicantUserId.
    const visitor = await prisma.user.findFirst({
      where: {
        id: userId,
        status: 'Active',
        unit_id: { in: scopeIds },
      },
      select: { id: true, name: true, email: true },
    });
    if (!visitor) {
      return NextResponse.json({ error: '선택한 부서의 직원이 아닙니다.' }, { status: 400 });
    }
    const visitorName = clipText(visitor.name, 100);
    const visitorEmail = clipText(visitor.email || 'onsite', 120) || 'onsite';
    if (!visitorName) {
      return NextResponse.json({ error: '신청자 이름이 없습니다.' }, { status: 400 });
    }

    const card = await findCard(cardId);
    if (!card) return NextResponse.json({ error: '카드를 찾을 수 없습니다.' }, { status: 404 });
    if (card.unitId !== unitId) {
      return NextResponse.json({ error: '선택한 부서의 카드가 아닙니다.' }, { status: 400 });
    }
    if (card.status === 'SUSPENDED') {
      return NextResponse.json({ error: '정지된 카드는 사용할 수 없습니다.' }, { status: 400 });
    }

    const now = new Date();
    const nowWallTs = nowWall();

    if (action === 'RETURN') {
      const amount = clipText(body.amount, 40);
      if (!amount.replace(/[^\d]/g, '')) {
        return NextResponse.json({ error: '사용금액을 입력해 주세요.' }, { status: 400 });
      }
      const open = await findOpenCheckedOut(cardId);
      if (!open) {
        return NextResponse.json({ error: '대여 중인 카드만 반납할 수 있습니다.' }, { status: 400 });
      }
      // 수령인(보유자)과 다른 이름으로 반납하면 자동 대리반납
      const holderName =
        clipText(open.pickupName, 100) || clipText(open.userName, 100);
      const holderUserId = String(open.userId || '').trim();
      const samePerson =
        (holderUserId && holderUserId === visitor.id) ||
        (!!holderName && holderName === visitorName);
      const returnType = samePerson ? 'SELF' : 'PROXY';
      await prisma.$executeRaw`
        UPDATE "CorpCardUsage"
        SET
          "returnedAt" = ${tsSql(nowWallTs)},
          "amount" = ${amount},
          "place" = ${place},
          "purpose" = ${purpose},
          "userConfirmedBy" = ${visitorName},
          "userConfirmedAt" = ${tsSql(nowWallTs)},
          "returnType" = ${returnType},
          "status" = ${'RETURNING'},
          "updatedAt" = ${now}
        WHERE "id" = ${open.id}
      `;
      return NextResponse.json({
        ok: true,
        id: open.id,
        returnType,
        message: samePerson
          ? '현장반납 신청이 접수되었습니다. 담당자 확인 후 반납이 완료됩니다.'
          : `현장 대리반납 신청이 접수되었습니다. (수령인: ${holderName || '-'}) 담당자 확인 후 반납이 완료됩니다.`,
      });
    }

    // 앞에 고른 이름 = 카드 받으러 온 사람(대리수령자). 기안자는 PROXY 시 별도 선택.
    const pickupType =
      String(body.pickupType || '').trim().toUpperCase() === 'PROXY' ? 'PROXY' : 'SELF';
    const pickupName = visitorName;

    const open = await findOpenUsage(cardId);
    if (open?.status === 'RETURNING') {
      return NextResponse.json({ error: '반납 대기중인 카드입니다.' }, { status: 400 });
    }
    if (open?.status === 'CHECKED_OUT') {
      return NextResponse.json({ error: '이미 대여 중인 카드입니다.' }, { status: 400 });
    }

    // 수령대기중 수령자 변경 (일정 유지)
    // - 기안자 본인: 현장에 온 사람이 기안자가 되고 대리수령은 없음
    // - 대리수령: 기안 유지, 현장에 온 사람이 대리수령자
    if (open?.status === 'CHECKOUT_PENDING') {
      const prevApplicant = clipText(open.userName, 100);
      const prevApplicantId = String(open.userId || '').trim();
      if (
        pickupType === 'PROXY' &&
        ((prevApplicantId && prevApplicantId === visitor.id) || prevApplicant === visitorName)
      ) {
        return NextResponse.json(
          { error: '기안자 본인은 대리수령자가 될 수 없습니다. 기안자 본인을 선택해 주세요.' },
          { status: 400 }
        );
      }
      // 반납예정 일시: 기존과 달라진 경우에만 갱신
      const prevIso = serializeUsageDate(open.expectedReturnAt);
      const prevReturnWall = prevIso ? `${prevIso.slice(0, 10)} ${prevIso.slice(11, 16)}:00` : '';
      const requestedWall = parseOnsiteReturnWall(body.expectedReturnAt);
      let nextReturnWall: string | null = null;
      if (requestedWall && requestedWall !== prevReturnWall) {
        const nextReturnAt = new Date(`${requestedWall.replace(' ', 'T')}+09:00`);
        const startMs = Math.max(dbWallToMs(open.checkoutAt) ?? 0, Date.now());
        if (Number.isNaN(nextReturnAt.getTime()) || nextReturnAt.getTime() <= startMs) {
          return NextResponse.json(
            { error: '반납예정 일시는 수령 예정 시각과 현재 시각보다 이후여야 합니다.' },
            { status: 400 }
          );
        }
        nextReturnWall = requestedWall;
      }
      const nextUserId = pickupType === 'SELF' ? visitor.id : open.userId;
      const nextUserName = pickupType === 'SELF' ? visitorName : open.userName;
      const nextUserEmail = pickupType === 'SELF' ? visitorEmail : open.userEmail;
      await prisma.$executeRaw`
        UPDATE "CorpCardUsage"
        SET
          "place" = ${place},
          "purpose" = ${purpose},
          "userId" = ${nextUserId},
          "userName" = ${nextUserName},
          "userEmail" = ${nextUserEmail},
          "pickupType" = ${pickupType},
          "pickupName" = ${pickupName},
          "expectedReturnAt" = ${nextReturnWall ? tsSql(nextReturnWall) : Prisma.sql`"expectedReturnAt"`},
          "updatedAt" = ${now}
        WHERE "id" = ${open.id}
      `;
      const prevProxy =
        String(open.pickupType || '').toUpperCase() === 'PROXY'
          ? clipText(open.pickupName, 100)
          : '';
      const message =
        pickupType === 'SELF'
          ? prevApplicant === visitorName && !prevProxy
            ? '수령 대기 정보가 확인되었습니다. 담당자 확인 후 카드를 수령해 주세요.'
            : `기안자가 ${prevApplicant || '-'} → ${visitorName}(으)로 변경되었습니다${
                prevProxy ? ` (대리수령 ${prevProxy} → 없음)` : ''
              }. 담당자 확인 후 카드를 수령해 주세요.`
          : prevProxy === visitorName
            ? '수령 대기 정보가 확인되었습니다. 담당자 확인 후 카드를 수령해 주세요.'
            : `대리수령자가 ${prevProxy || '없음'} → ${visitorName}(으)로 변경되었습니다. 담당자 확인 후 카드를 수령해 주세요.`;
      return NextResponse.json({ ok: true, id: open.id, message });
    }

    let drafterId = visitor.id;
    let drafterName = visitorName;
    let drafterEmail = visitorEmail;
    if (pickupType === 'PROXY') {
      const applicantUserId = String(body.applicantUserId || '').trim();
      const applicantName = clipText(body.applicantName, 100);
      if (!applicantUserId || !applicantName) {
        return NextResponse.json({ error: '기안자를 선택해 주세요.' }, { status: 400 });
      }
      if (applicantUserId === visitor.id || applicantName === visitorName) {
        return NextResponse.json(
          { error: '기안자와 대리수령자(본인)는 다른 사람으로 선택해 주세요.' },
          { status: 400 }
        );
      }
      const drafter = await prisma.user.findFirst({
        where: {
          id: applicantUserId,
          status: 'Active',
          unit_id: { in: scopeIds },
        },
        select: { id: true, name: true, email: true },
      });
      if (!drafter || clipText(drafter.name, 100) !== applicantName) {
        return NextResponse.json(
          { error: '선택한 기안자를 확인할 수 없습니다.' },
          { status: 400 }
        );
      }
      drafterId = drafter.id;
      drafterName = applicantName;
      drafterEmail = clipText(drafter.email || 'onsite', 120) || 'onsite';
    }

    // 현장수령: 반납예정 일시 (시간 미지정 시 18:00)
    const expectedReturnAtWall = parseOnsiteReturnWall(body.expectedReturnAt);
    const expectedReturnAt = expectedReturnAtWall
      ? new Date(`${expectedReturnAtWall.replace(' ', 'T')}+09:00`)
      : null;
    if (!expectedReturnAt || !expectedReturnAtWall || Number.isNaN(expectedReturnAt.getTime())) {
      return NextResponse.json({ error: '반납예정일을 선택해 주세요.' }, { status: 400 });
    }

    const checkoutAtWall = nowWallTs;
    const checkoutAt = parseKstDateTime(checkoutAtWall.replace(' ', 'T'));
    if (!checkoutAt) {
      return NextResponse.json({ error: '수령 일시를 확인할 수 없습니다.' }, { status: 500 });
    }
    if (expectedReturnAt.getTime() <= checkoutAt.getTime()) {
      return NextResponse.json(
        {
          error: '반납예정 일시는 현재 시각보다 이후여야 합니다. 날짜나 시간을 다시 선택해 주세요.',
        },
        { status: 400 }
      );
    }

    // 웹과 동일: 기존 예약이 있으면 그 건을 수령대기로 전환
    if (open?.status === 'RESERVED') {
      await prisma.$executeRaw`
        UPDATE "CorpCardUsage"
        SET
          "checkoutAt" = ${tsSql(checkoutAtWall)},
          "expectedReturnAt" = ${tsSql(expectedReturnAtWall)},
          "place" = ${place},
          "purpose" = ${purpose},
          "userId" = ${drafterId},
          "userName" = ${drafterName},
          "userEmail" = ${drafterEmail},
          "pickupType" = ${pickupType},
          "pickupName" = ${pickupName},
          "status" = ${'CHECKOUT_PENDING'},
          "updatedAt" = ${now}
        WHERE "id" = ${open.id}
      `;
      return NextResponse.json({
        ok: true,
        id: open.id,
        message: '현장수령 신청이 접수되었습니다. 담당자 확인 후 카드를 수령해 주세요.',
      });
    }

    const blocking = await findBlockingUsage(cardId, checkoutAt, expectedReturnAt);
    if (blocking) {
      const msg =
        blocking.status === 'CHECKOUT_PENDING'
          ? '수령 대기중인 카드입니다.'
          : blocking.status === 'CHECKED_OUT' || blocking.status === 'RETURNING'
            ? '이미 대여 중인 카드입니다.'
            : '선택한 기간에 이미 예약된 카드입니다.';
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    const unitName = card.liveUnitName || card.unitName;
    const id = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "CorpCardUsage" (
        "id", "cardId", "unitId", "unitName", "cardName", "issuer", "last4",
        "userId", "userName", "userEmail", "place", "purpose",
        "reservedAt", "checkoutAt", "expectedReturnAt", "pickupType", "pickupName",
        "status", "createdAt", "updatedAt"
      ) VALUES (
        ${id}, ${card.id}, ${card.unitId}, ${unitName}, ${card.name}, ${String(card.issuer || '')}, ${card.last4},
        ${drafterId}, ${drafterName}, ${drafterEmail}, ${place}, ${purpose},
        ${tsSql(checkoutAtWall)}, ${tsSql(checkoutAtWall)}, ${tsSql(expectedReturnAtWall)}, ${pickupType}, ${pickupName},
        ${'CHECKOUT_PENDING'}, ${now}, ${now}
      )
    `;

    return NextResponse.json({
      ok: true,
      id,
      message: '현장수령 신청이 접수되었습니다. 담당자 확인 후 카드를 수령해 주세요.',
    });
  } catch (error) {
    console.error('[corp-card onsite POST]', error);
    return NextResponse.json({ error: '현장 신청에 실패했습니다.' }, { status: 500 });
  }
}
