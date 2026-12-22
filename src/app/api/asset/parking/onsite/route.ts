import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  buildParkingPostNumber,
  isParkingAllDayCategory,
  normalizeParkingCategory,
  normalizeYmd,
} from '@/lib/parking-permit';

export const dynamic = 'force-dynamic';

type UnitRow = { id: string; unit_name: string; parent_id: string | null };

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

async function findUnitMember(unitId: string, userId: string) {
  const scopeIds = await collectUnitTreeIds(unitId);
  if (!userId || scopeIds.length === 0) return null;
  return prisma.user.findFirst({
    where: {
      id: userId,
      status: 'Active',
      unit_id: { in: scopeIds },
    },
    select: { id: true, name: true, email: true },
  });
}

/** GET — units / members(?unitId=&list=members) */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const unitId = String(searchParams.get('unitId') || '').trim();
    const list = String(searchParams.get('list') || '').trim().toLowerCase();

    if (!unitId) {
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

    const scopeIds = await collectUnitTreeIds(unitId);
    const rows = await prisma.parkingPermitRequest.findMany({
      where: { unitId: { in: scopeIds.length ? scopeIds : [unitId] }, status: 'PENDING' },
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
    });
    return NextResponse.json({
      ok: true,
      items: rows.map((row) => ({
        id: row.id,
        postNumber: row.postNumber,
        unitName: row.unitName,
        applicantName: row.applicantName,
        category: row.category,
        quantity: row.quantity,
        payee: row.payee,
        purpose: row.purpose,
        useDate: row.useDate,
        checkoutByName: row.checkoutByName,
        status: row.status,
      })),
    });
  } catch (error) {
    console.error('[parking onsite GET]', error);
    return NextResponse.json({ error: '현장 주차권 정보를 불러오지 못했습니다.' }, { status: 500 });
  }
}

/** POST — 현장 주차권 신청 → PENDING / 발급 대기 수령자 변경 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const unitId = String(body.unitId || '').trim();
    const userId = String(body.userId || '').trim();
    if (!unitId) return NextResponse.json({ error: '부서를 선택해 주세요.' }, { status: 400 });
    if (!userId) return NextResponse.json({ error: '신청자를 선택해 주세요.' }, { status: 400 });

    const unit = await prisma.orgUnit.findFirst({
      where: { id: unitId, is_deleted: false },
      select: {
        id: true,
        unit_name: true,
        parent: { select: { unit_name: true } },
      },
    });
    if (!unit) return NextResponse.json({ error: '부서를 찾을 수 없습니다.' }, { status: 404 });

    const visitor = await findUnitMember(unitId, userId);
    if (!visitor || !String(visitor.name || '').trim()) {
      return NextResponse.json({ error: '선택한 부서의 직원이 아닙니다.' }, { status: 400 });
    }

    const action = String(body.action || '').trim().toUpperCase();
    if (action === 'CHANGE_RECIPIENT') {
      const id = String(body.id || body.requestId || '').trim();
      if (!id) return NextResponse.json({ error: '신청을 선택해 주세요.' }, { status: 400 });
      const existing = await prisma.parkingPermitRequest.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ error: '신청을 찾을 수 없습니다.' }, { status: 404 });
      }
      const scopeIds = await collectUnitTreeIds(unitId);
      if (!scopeIds.includes(existing.unitId)) {
        return NextResponse.json({ error: '다른 부서 신청은 변경할 수 없습니다.' }, { status: 403 });
      }
      if (existing.status !== 'PENDING') {
        return NextResponse.json({ error: '발급 대기 상태만 수령자를 변경할 수 있습니다.' }, { status: 400 });
      }
      const pickupName = String(visitor.name || '').trim();
      const prevPickup =
        String(existing.checkoutByName || '').trim() ||
        String(existing.applicantName || '').trim() ||
        '-';
      const updated = await prisma.parkingPermitRequest.update({
        where: { id },
        data: { checkoutByName: pickupName },
      });
      return NextResponse.json({
        ok: true,
        id: updated.id,
        checkoutByName: updated.checkoutByName,
        message:
          prevPickup === pickupName
            ? '수령 대기 정보가 확인되었습니다. 담당자 발급 확인 후 처리가 완료됩니다.'
            : `수령자가 ${prevPickup} → ${pickupName}(으)로 변경되었습니다. 담당자 발급 확인 후 처리가 완료됩니다.`,
      });
    }

    const useDate = normalizeYmd(body.useDate ?? body.use_date);
    if (!useDate) {
      return NextResponse.json({ error: '반출예정일을 선택해 주세요.' }, { status: 400 });
    }
    const category = normalizeParkingCategory(body.category).slice(0, 40);
    if (!category) {
      return NextResponse.json({ error: '구분을 선택해 주세요.' }, { status: 400 });
    }
    const quantity = Math.max(1, Math.min(9999, Math.round(Number(body.quantity) || 1)));
    const payee = String(body.payee || '')
      .trim()
      .slice(0, 80);
    if (!payee) {
      return NextResponse.json({ error: '지급처를 입력해 주세요.' }, { status: 400 });
    }
    const purpose = String(body.purpose || '')
      .trim()
      .slice(0, 200);
    if (!purpose) {
      return NextResponse.json({ error: '용도를 입력해 주세요.' }, { status: 400 });
    }

    let applicantUserId = visitor.id;
    let applicantName = String(visitor.name || '').trim();
    let applicantEmail = String(visitor.email || '').trim();
    let checkoutByName = applicantName;

    if (isParkingAllDayCategory(category)) {
      const drafterId = String(body.applicantUserId || body.drafterUserId || '').trim();
      const recipientId = String(
        body.recipientUserId || body.checkoutByUserId || visitor.id
      ).trim();
      if (!drafterId) {
        return NextResponse.json({ error: '기안자를 선택해 주세요.' }, { status: 400 });
      }
      const drafter = await findUnitMember(unitId, drafterId);
      const recipient = await findUnitMember(unitId, recipientId);
      if (!drafter || !String(drafter.name || '').trim()) {
        return NextResponse.json({ error: '선택한 기안자를 확인할 수 없습니다.' }, { status: 400 });
      }
      if (!recipient || !String(recipient.name || '').trim()) {
        return NextResponse.json({ error: '선택한 수령자를 확인할 수 없습니다.' }, { status: 400 });
      }
      applicantUserId = drafter.id;
      applicantName = String(drafter.name || '').trim();
      applicantEmail = String(drafter.email || applicantEmail).trim();
      checkoutByName = String(recipient.name || '').trim();
    }

    const todayPrefix = buildParkingPostNumber(0).slice(0, 11);
    const countToday = await prisma.parkingPermitRequest.count({
      where: { postNumber: { startsWith: todayPrefix } },
    });
    const postNumber = buildParkingPostNumber(countToday + 1);

    const created = await prisma.parkingPermitRequest.create({
      data: {
        id: randomUUID().replace(/-/g, '').slice(0, 25),
        postNumber,
        unitId: unit.id,
        unitName: String(unit.unit_name || '').trim(),
        deptHead: String(unit.parent?.unit_name || '').trim(),
        applicantUserId,
        applicantName,
        applicantEmail,
        vehicleNumber: '-',
        vehicleType: '',
        driverName: applicantName,
        category,
        quantity,
        payee,
        purpose,
        useDate,
        useEndDate: useDate,
        checkoutByName,
        note: 'onsite',
        status: 'PENDING',
      },
    });

    return NextResponse.json({
      ok: true,
      id: created.id,
      postNumber: created.postNumber,
      message: '현장 주차권 신청이 접수되었습니다. 발급 대기 장부에 반영됩니다.',
    });
  } catch (error) {
    console.error('[parking onsite POST]', error);
    return NextResponse.json({ error: '현장 신청에 실패했습니다.' }, { status: 500 });
  }
}
