import { Prisma } from '@prisma/client';
import type { RefreshmentOrderRow } from '@/lib/refreshment-order';

export const REFRESHMENT_COLUMNS = Prisma.sql`
  "id", "year", "month", "unitId", "unitName", "status",
  "startedByName", "startedAt", "cartByName", "cartAt", "orderedByName", "orderedAt", "createdAt"
`;

type DbRow = Omit<RefreshmentOrderRow, 'startedAt' | 'cartAt' | 'orderedAt' | 'createdAt'> & {
  startedAt: Date;
  cartAt: Date | null;
  orderedAt: Date | null;
  createdAt: Date;
};

export function toRefreshmentRow(row: DbRow): RefreshmentOrderRow {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt.toISOString(),
    cartAt: row.cartAt ? row.cartAt.toISOString() : null,
    orderedAt: row.orderedAt ? row.orderedAt.toISOString() : null,
  };
}

export type RefreshmentDbRow = DbRow;
