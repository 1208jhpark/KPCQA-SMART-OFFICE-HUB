import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { canRequestSupplyOwnerDepts, resolveTopOrgName } from '@/utils/orgUnits';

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

async function loadOrgUnits() {
  return prisma.orgUnit.findMany({
    where: { is_deleted: false },
    select: {
      id: true,
      unit_name: true,
      unit_type: true,
      parent_id: true,
    },
  });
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
    select: {
      id: true,
      name: true,
      email: true,
      unit_id: true,
      unit: {
        select: {
          id: true,
          unit_name: true,
          parent: { select: { unit_name: true } },
        },
      },
    },
  });
}

function scopeForMember(
  member: {
    unit_id: string | null;
    unit?: {
      id?: string | null;
      unit_name?: string | null;
      parent?: { unit_name?: string | null } | null;
    } | null;
  },
  units: Awaited<ReturnType<typeof loadOrgUnits>>
) {
  return {
    myUnitName: member.unit?.unit_name || null,
    myUnitId: member.unit_id || member.unit?.id || null,
    myHqName: member.unit?.parent?.unit_name || null,
    topOrgName: resolveTopOrgName(units),
    units,
    isPower: false,
  };
}

/** GET — units / members / catalog items */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const unitId = String(searchParams.get('unitId') || '').trim();
    const userId = String(searchParams.get('userId') || '').trim();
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

    if (list === 'items') {
      if (!userId) {
        return NextResponse.json({ error: '신청자를 선택해 주세요.' }, { status: 400 });
      }
      const member = await findUnitMember(unitId, userId);
      if (!member) {
        return NextResponse.json({ error: '선택한 부서의 직원이 아닙니다.' }, { status: 400 });
      }
      const units = await loadOrgUnits();
      const scope = scopeForMember(member, units);
      const items = await prisma.supplyItem.findMany({
        where: { is_active: true, is_published: true },
        select: {
          id: true,
          name: true,
          category: true,
          current_stock: true,
          image_url: true,
          description: true,
          owner_dept: true,
          owner_unit_ids: true,
        },
        orderBy: { name: 'asc' },
      });
      const visible = items.filter((item) =>
        canRequestSupplyOwnerDepts(item.owner_dept, {
          ...scope,
          ownerUnitIds: item.owner_unit_ids,
        })
      );
      return NextResponse.json({
        ok: true,
        items: visible.map((item) => ({
          id: item.id,
          name: item.name,
          category: item.category,
          current_stock: item.current_stock,
          image_url: item.image_url,
          description: item.description,
        })),
      });
    }

    return NextResponse.json({ error: 'list 파라미터가 필요합니다.' }, { status: 400 });
  } catch (error) {
    console.error('[supplies onsite GET]', error);
    return NextResponse.json({ error: '현장 소모품 정보를 불러오지 못했습니다.' }, { status: 500 });
  }
}

/** POST — 현장 지급요청 (inventory 신청과 동일: PENDING + 선차감) */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const unitId = String(body.unitId || '').trim();
    const userId = String(body.userId || '').trim();
    const itemId = String(body.item_id || body.itemId || '').trim();
    const qty = Number(body.qty);
    const note = String(body.note || '').trim();
    const issueUnitRaw = String(body.issue_unit || body.issueUnit || '').trim();

    if (!unitId) return NextResponse.json({ error: '부서를 선택해 주세요.' }, { status: 400 });
    if (!userId) return NextResponse.json({ error: '신청자를 선택해 주세요.' }, { status: 400 });
    if (!itemId) return NextResponse.json({ error: '품목을 선택해 주세요.' }, { status: 400 });
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
      return NextResponse.json({ error: '신청 수량은 1 이상의 정수여야 합니다.' }, { status: 400 });
    }

    const member = await findUnitMember(unitId, userId);
    if (!member || !String(member.name || '').trim() || !String(member.email || '').trim()) {
      return NextResponse.json({ error: '선택한 부서의 직원이 아닙니다.' }, { status: 400 });
    }

    const units = await loadOrgUnits();
    const scope = scopeForMember(member, units);

    const existingItem = await prisma.supplyItem.findUnique({ where: { id: itemId } });
    if (!existingItem || !existingItem.is_active || !existingItem.is_published) {
      return NextResponse.json(
        { error: '신청할 수 없는 품목입니다. (미게시·폐기 또는 존재하지 않음)' },
        { status: 400 }
      );
    }
    if (
      !canRequestSupplyOwnerDepts(existingItem.owner_dept, {
        ...scope,
        ownerUnitIds: (existingItem as { owner_unit_ids?: unknown }).owner_unit_ids,
      })
    ) {
      return NextResponse.json(
        { error: '해당 품목은 소속 조직에서 신청할 수 없습니다.' },
        { status: 403 }
      );
    }

    const { getSupplyIssueUnits, toBaseIssueQty, encodeSupplyRequestNote, defaultSupplyIssueUnit } =
      await import('@/utils/supplyIssueUnits');
    const issueUnits = getSupplyIssueUnits(existingItem.description);
    const issueUnit = issueUnitRaw || defaultSupplyIssueUnit(existingItem.description);
    const converted = toBaseIssueQty(existingItem.description, issueUnit, qty);
    if (converted.error) {
      return NextResponse.json({ error: converted.error }, { status: 400 });
    }
    const baseQty = converted.baseQty;
    if (existingItem.current_stock < baseQty) {
      return NextResponse.json(
        {
          error: `재고가 부족합니다. (현재고 ${existingItem.current_stock}${issueUnits.s_unit} · 신청 ${baseQty}${issueUnits.s_unit})`,
        },
        { status: 400 }
      );
    }

    const actualDeptName = member.unit?.unit_name || '소속 부서 없음';
    const memberUnitId = member.unit_id || member.unit?.id || null;
    const storedNote = encodeSupplyRequestNote({
      u: issueUnit,
      q: qty,
      bq: baseQty,
      n: note,
    });
    try {
      const result = await prisma.$transaction(async (tx) => {
        const updated = await tx.supplyItem.updateMany({
          where: {
            id: itemId,
            current_stock: { gte: baseQty },
            is_active: true,
            is_published: true,
          },
          data: { current_stock: { decrement: baseQty } },
        });
        if (updated.count === 0) {
          throw new Error('STOCK_INSUFFICIENT');
        }

        return tx.supplyRequest.create({
          data: {
            item_id: itemId,
            qty: baseQty,
            user_email: member.email,
            user_name: member.name,
            dept_name: actualDeptName,
            unit_id: memberUnitId,
            status: 'PENDING',
            note: storedNote || null,
          },
        });
      });

      return NextResponse.json({
        ok: true,
        success: true,
        data: result,
        message: '소모품 지급요청이 접수되었습니다. 부서·마스터 대장에서 확인할 수 있습니다.',
      });
    } catch (e: any) {
      if (e?.message === 'STOCK_INSUFFICIENT' || e?.code === 'P2025') {
        return NextResponse.json({ error: '재고가 부족하여 신청할 수 없습니다.' }, { status: 409 });
      }
      throw e;
    }
  } catch (error) {
    console.error('[supplies onsite POST]', error);
    return NextResponse.json({ error: '현장 소모품 신청 처리에 실패했습니다.' }, { status: 500 });
  }
}
