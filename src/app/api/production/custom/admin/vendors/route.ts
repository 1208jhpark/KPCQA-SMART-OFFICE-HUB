import { NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  authorizeAnyMenuPaths,
  authErrorToResponse,
} from '@/lib/server-auth-guard';
import { productionDeptFamilyPaths } from '@/lib/production-line';
import {
  isSeedVendor,
  SEED_VENDOR_DEFAULTS,
} from '@/lib/production-seed-vendors';

export const dynamic = 'force-dynamic';

const READ_PATHS = [
  '/production/custom/my-orders/request',
  '/production/custom/my-orders/history',
  ...productionDeptFamilyPaths(),
  '/production/custom/admin/dashboard',
  '/production/custom/admin/archive',
];

const VALID_CATEGORIES = new Set(['SIGN', 'JEBON', 'PRINT', 'OFFICE_SUPPLIES']);

function parseCategory(raw: unknown, required = false): string {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) {
    if (required) throw new Error('라인(분류)이 필요합니다.');
    return '';
  }
  if (!VALID_CATEGORIES.has(value)) {
    throw new Error('라인(분류)이 올바르지 않습니다.');
  }
  return value;
}

/** 라인 기본 업체 — 같은 category 안에서만 1개 */
async function assignExclusiveLineDefault(vendorId: string, category: string, asDefault: boolean) {
  if (!category) return;
  if (asDefault) {
    await prisma.productionVendorMaster.updateMany({
      where: {
        category,
        priorityCategory: category,
        id: { not: vendorId },
        isActive: true,
      },
      data: { priorityCategory: '' },
    });
    await prisma.productionVendorMaster.update({
      where: { id: vendorId },
      data: { priorityCategory: category },
    });
    return;
  }
  await prisma.productionVendorMaster.update({
    where: { id: vendorId },
    data: { priorityCategory: '' },
  });
}

export async function GET(req: Request) {
  try {
    await authorizeAnyMenuPaths(READ_PATHS);
    const { searchParams } = new URL(req.url);
    const category = parseCategory(searchParams.get('category'));
    const vendors = await prisma.productionVendorMaster.findMany({
      where: {
        isActive: true,
        ...(category ? { category } : {}),
      },
    });
    vendors.sort((a, b) => a.label.localeCompare(b.label, 'ko'));
    return NextResponse.json(vendors);
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('제작 외주업체 조회 오류:', error);
    if (error instanceof Error && error.message.includes('라인')) {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    return NextResponse.json({ message: '외주업체 조회 실패' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();

    if (body?.action === 'restore-seeds') {
      await authorizeAnyMenuPaths(READ_PATHS, { requireEditor: true });

      let created = 0;
      let reactivated = 0;

      for (const seed of SEED_VENDOR_DEFAULTS) {
        let existing = await prisma.productionVendorMaster.findUnique({
          where: { id: seed.id },
        });
        if (!existing) {
          existing = await prisma.productionVendorMaster.findFirst({
            where: { label: seed.label },
          });
        }
        if (!existing && seed.id === 'seed_vend_hanseng_bag') {
          existing = await prisma.productionVendorMaster.findFirst({
            where: { label: '한생미디어(쇼핑백)' },
          });
        }

        if (!existing) {
          await prisma.productionVendorMaster.create({
            data: {
              id: seed.id,
              label: seed.label,
              managerName: seed.managerName,
              contact: seed.contact,
              email: seed.email,
              items: seed.items,
              category: seed.category,
              priorityCategory: seed.priorityCategory,
              isActive: true,
            },
          });
          if (seed.priorityCategory) {
            await assignExclusiveLineDefault(seed.id, seed.category, true);
          }
          created += 1;
          continue;
        }

        if (!existing.isActive) {
          await prisma.productionVendorMaster.update({
            where: { id: existing.id },
            data: { isActive: true },
          });
          reactivated += 1;
        }
        if (!String(existing.category || '').trim() && seed.category) {
          await prisma.productionVendorMaster.update({
            where: { id: existing.id },
            data: { category: seed.category },
          });
        }
        if (seed.email && !String(existing.email || '').trim()) {
          await prisma.productionVendorMaster.update({
            where: { id: existing.id },
            data: { email: seed.email },
          });
        }
      }

      return NextResponse.json({
        message:
          created + reactivated === 0
            ? '복구할 시드 업체가 없습니다. (이미 모두 활성)'
            : `시드 업체 복구 완료 (신규 ${created}건, 재활성 ${reactivated}건)`,
        created,
        reactivated,
      });
    }

    await authorizeAnyMenuPaths(READ_PATHS);
    const label = String(body.label || '').trim();
    if (!label) return NextResponse.json({ message: '업체명은 필수입니다.' }, { status: 400 });
    const category = parseCategory(body.category, true);
    const asDefault =
      body.isDefault === true ||
      String(body.priorityCategory || '').trim().toUpperCase() === category;

    const vendor = await prisma.productionVendorMaster.create({
      data: {
        label,
        managerName: String(body.managerName || '').trim(),
        contact: String(body.contact || '').trim(),
        email: String(body.email || '').trim(),
        items: String(body.items || '').trim(),
        category,
        priorityCategory: asDefault ? category : '',
        isActive: true,
      },
    });
    if (asDefault) {
      await assignExclusiveLineDefault(vendor.id, category, true);
    }
    return NextResponse.json({ message: '저장 완료', data: vendor }, { status: 201 });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('제작 외주업체 등록 오류:', error);
    if (error instanceof Error && (error.message.includes('라인') || error.message.includes('우선'))) {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    return NextResponse.json({ message: '저장 실패' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    await authorizeAnyMenuPaths(READ_PATHS, { requireEditor: true });
    const body = await req.json();
    const id = String(body.id || '').trim();
    if (!id) return NextResponse.json({ message: '업체 ID가 필요합니다.' }, { status: 400 });
    const label = String(body.label || '').trim();
    if (!label) return NextResponse.json({ message: '업체명은 필수입니다.' }, { status: 400 });

    const existing = await prisma.productionVendorMaster.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ message: '업체를 찾을 수 없습니다.' }, { status: 404 });
    }

    const category =
      body.category !== undefined
        ? parseCategory(body.category, true)
        : String(existing.category || '').trim().toUpperCase();
    if (!category || !VALID_CATEGORIES.has(category)) {
      return NextResponse.json({ message: '라인(분류)이 필요합니다.' }, { status: 400 });
    }

    let asDefault: boolean | undefined;
    if (body.isDefault !== undefined) {
      asDefault = Boolean(body.isDefault);
    } else if (body.priorityCategory !== undefined) {
      asDefault = String(body.priorityCategory || '').trim().toUpperCase() === category;
    }

    const vendor = await prisma.productionVendorMaster.update({
      where: { id },
      data: {
        label,
        managerName: String(body.managerName || '').trim(),
        contact: String(body.contact || '').trim(),
        email: String(body.email || '').trim(),
        items: String(body.items || '').trim(),
        category,
        ...(asDefault === undefined
          ? {}
          : { priorityCategory: asDefault ? category : '' }),
      },
    });
    if (asDefault !== undefined) {
      await assignExclusiveLineDefault(vendor.id, category, asDefault);
    }
    return NextResponse.json({ message: '저장 완료', data: vendor });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('제작 외주업체 수정 오류:', error);
    if (error instanceof Error && error.message.includes('라인')) {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    return NextResponse.json({ message: '저장 실패' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const auth = await authorizeAnyMenuPaths(READ_PATHS);
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ message: '업체 ID가 필요합니다.' }, { status: 400 });

    const row = await prisma.productionVendorMaster.findUnique({ where: { id } });
    if (!row) return NextResponse.json({ message: '업체를 찾을 수 없습니다.' }, { status: 404 });

    if (isSeedVendor(row)) {
      if (auth.permission.myRole !== 'LV_1') {
        return NextResponse.json(
          { message: '시드 업체 삭제는 LV_1만 가능합니다.' },
          { status: 403 }
        );
      }
    } else if (!auth.permission.isEditor) {
      return NextResponse.json({ message: '편집 권한이 없습니다.' }, { status: 403 });
    }

    const category = String(row.category || '').trim();
    const activeCount = await prisma.productionVendorMaster.count({
      where: {
        isActive: true,
        ...(category ? { category } : {}),
      },
    });
    if (activeCount <= 1) {
      return NextResponse.json(
        { message: '이 라인에는 최소 한 개 이상의 외주업체가 필요합니다.' },
        { status: 400 }
      );
    }

    await prisma.productionVendorMaster.update({
      where: { id },
      data: { isActive: false },
    });
    return NextResponse.json({ message: '삭제(비활성화) 완료' });
  } catch (error) {
    const authRes = authErrorToResponse(error);
    if (authRes.status !== 500) return authRes;
    console.error('제작 외주업체 삭제 오류:', error);
    return NextResponse.json({ message: '삭제 실패' }, { status: 500 });
  }
}
