import prisma from '@/lib/prisma';
import { getKSTDateString } from '@/utils/dateUtils';

type TxClient = {
  businessCardOrderBatch: {
    findMany: (args: {
      where: { id: { startsWith: string } };
      select: { id: true };
    }) => Promise<Array<{ id: string }>>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
  };
  businessCardRequest: {
    update: (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => Promise<unknown>;
  };
};

/** 예: PO-BC-20261209-01 — 당일 시리얼 (보관함 포함 startsWith 조회) */
export async function nextBusinessCardOrderBatchId(
  dayKey?: string,
  client: TxClient = prisma as unknown as TxClient
) {
  const compact = String(dayKey || getKSTDateString()).replace(/-/g, '');
  const prefix = `PO-BC-${compact}-`;
  const rows = await client.businessCardOrderBatch.findMany({
    where: { id: { startsWith: prefix } },
    select: { id: true },
  });
  let maxSeq = 0;
  for (const row of rows) {
    const m = String(row.id || '').match(/-(\d+)$/);
    if (!m) continue;
    maxSeq = Math.max(maxSeq, parseInt(m[1], 10) || 0);
  }
  return `${prefix}${String(maxSeq + 1).padStart(2, '0')}`;
}

/**
 * 부서용 신청 → master/order 묶음 1:1 생성
 * orderDate = applyDate(신청일자), adminStatus = 발주완료
 */
export async function attachDeptRequestToOrderBatch(opts: {
  requestId: string;
  applyDate?: string | null;
  deptHead?: string | null;
  deptName?: string | null;
  processDate?: string | null;
}) {
  const applyDate =
    String(opts.applyDate || '').trim() || getKSTDateString();
  const deptHeadGroup =
    String(opts.deptHead || '').trim() ||
    String(opts.deptName || '').trim() ||
    '부서';
  const processDate = String(opts.processDate || '').trim();

  return prisma.$transaction(async (tx) => {
    const batchId = await nextBusinessCardOrderBatchId(applyDate, tx as any);
    await tx.businessCardOrderBatch.create({
      data: {
        id: batchId,
        orderDate: applyDate,
        totalCount: 1,
        deptHeadGroup,
        status: '발주완료',
        isArchived: false,
        ...(processDate && /^\d{4}-\d{2}-\d{2}$/.test(processDate)
          ? { dispatchedDate: processDate }
          : {}),
      } as any,
    });
    await tx.businessCardRequest.update({
      where: { id: opts.requestId },
      data: {
        adminStatus: '발주완료',
        orderGroupId: batchId,
      },
    });
    return batchId;
  });
}

/** orderGroupId 없는 부서 신청을 master/order로 백필 */
export async function healOrphanDeptOrderBatches() {
  const orphans = await prisma.businessCardRequest.findMany({
    where: {
      applicantType: '부서',
      orderGroupId: null,
    },
    select: {
      id: true,
      applyDate: true,
      deptHead: true,
      deptName: true,
      processDate: true,
    },
    orderBy: { createdAt: 'asc' },
  });
  const attached: string[] = [];
  for (const row of orphans) {
    try {
      const batchId = await attachDeptRequestToOrderBatch({
        requestId: row.id,
        applyDate: row.applyDate,
        deptHead: row.deptHead,
        deptName: row.deptName,
        processDate: row.processDate,
      });
      attached.push(batchId);
    } catch (e) {
      console.error('[healOrphanDeptOrderBatches]', row.id, e);
    }
  }
  return { count: attached.length, batchIds: attached };
}
