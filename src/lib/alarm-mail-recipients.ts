import prisma from '@/lib/prisma';
import { ALARM_MAIL_KINDS } from '@/lib/alarm-mail-catalog';
import {
  collectSpecialAssigneesOnPath,
  collectTaskEditorsOnPath,
  listedEmails,
  type MenuAssigneeRef,
} from '@/lib/menu-special-assignee';
import {
  PRODUCTION_LINE_CATEGORY,
  PRODUCTION_LINE_IDS,
  productionLinePath,
} from '@/lib/production-line';
import {
  REFRESHMENT_STATUS_PATH,
  isRefreshmentPayUnitCode,
} from '@/lib/refreshment-order';
import { isGlobalMgmtOrgMember } from '@/utils/orgUnits';

export type AlarmMailRecipientInfo = {
  names: string[];
  label: string;
};

type NamedUser = {
  id: string;
  email: string;
  name: string;
  unit_id: string | null;
  unit_name: string;
  unit_code: string;
  active: boolean;
};

const USER_ALARM_LABEL: Record<string, string> = {
  'supply-approved': '신청자 본인',
  'it-opinion': '요청자 본인',
  'it-nudge': '해당 자산 사용자',
  'it-audit-d3': '실사 대상 사용자',
  'it-audit-new': '실사 대상 사용자',
  'bc-receive': '신청자 본인',
  'bc-proof-review': '신청자 본인',
  'mkt-approved': '신청자 본인',
  'sv-del-nudge': '설문 대상자',
  'sv-del-d3': '설문 대상자',
  'sv-del-open': '설문 대상자',
  'sv-del-feedback': '제출자 본인',
  'sv-gen-nudge': '설문 대상자',
  'sv-gen-d3': '설문 대상자',
  'sv-gen-open': '설문 대상자',
  'refreshment-ready': '순서 확정한 신청자 본인',
};

const ADMIN_SPECIAL_PATH: Record<string, string> = {
  'supply-low': '/asset/supplies/master/dashboard',
  'supply-out': '/asset/supplies/master/dashboard',
  'supply-new': '/asset/supplies/master/requests',
  'it-inbox': '/equipment/it/master/dashboard',
  'it-replace-d30': '/equipment/it/master/dashboard',
  'it-replace-overdue': '/equipment/it/master/dashboard',
  'bc-pending': '/asset/businesscard/master/requests',
  'bc-proof-done': '/asset/businesscard/master/order',
  'corp-card-checkout-pending': '/asset/corp-card/master/monitoring',
  'corp-card-returning': '/asset/corp-card/master/monitoring',
  'parking-checkout-pending': '/asset/parking/master/monitoring',
  'sv-del-pending-always': '/survey/delivery/admin/active-surveys',
  'sv-del-pending-period': '/survey/delivery/admin/active-surveys',
};

function displayName(user: NamedUser | null, fallback: string) {
  const name = String(user?.name || '').trim();
  if (name) return name;
  return fallback;
}

function resolveUsers(
  refs: MenuAssigneeRef[],
  byId: Map<string, NamedUser>,
  byEmail: Map<string, NamedUser>
): Array<{ user: NamedUser | null; name: string }> {
  const rows: Array<{ user: NamedUser | null; name: string }> = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const user =
      (ref.userId ? byId.get(ref.userId) : undefined) ||
      (ref.email ? byEmail.get(ref.email) : undefined) ||
      null;
    if (user && !user.active) continue;
    const key = user?.id || ref.userId || ref.email || '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push({ user, name: displayName(user, ref.email || '지정자') });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

function resolveRefs(
  refs: MenuAssigneeRef[],
  byId: Map<string, NamedUser>,
  byEmail: Map<string, NamedUser>
): string[] {
  return resolveUsers(refs, byId, byEmail).map((row) => row.name);
}

function namesLabel(names: string[], empty = '-') {
  return names.length > 0 ? names.join(', ') : empty;
}

function productionSettlementPath(kindId: string): string | null {
  const statement = kindId.match(/^prod-statement(?:-memo)?-(.+)$/);
  if (!statement) return null;
  const category = statement[1];
  const line = PRODUCTION_LINE_IDS.find((id) => PRODUCTION_LINE_CATEGORY[id] === category);
  return line ? productionLinePath(line, 'settlement') : null;
}

export async function buildAlarmMailRecipients(): Promise<Record<string, AlarmMailRecipientInfo>> {
  const [menus, users, units, config] = await Promise.all([
    prisma.interfaceConfig.findMany(),
    prisma.user.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        unit_id: true,
        status: true,
        unit: { select: { unit_name: true, unit_code: true } },
      },
    }),
    prisma.orgUnit.findMany({
      where: { is_deleted: false, is_active: true },
      select: { id: true, unit_name: true, unit_code: true, parent_id: true },
    }),
    prisma.systemConfig.findUnique({
      where: { id: 'global' },
      select: { global_mgmt_dept: true },
    }),
  ]);

  const named: NamedUser[] = users.map((u) => ({
    id: u.id,
    email: String(u.email || '').trim().toLowerCase(),
    name: String(u.name || '').trim(),
    unit_id: u.unit_id,
    unit_name: String(u.unit?.unit_name || '').trim(),
    unit_code: String(u.unit?.unit_code || '').trim(),
    active: String(u.status || '') === 'Active',
  }));
  const byId = new Map(named.map((u) => [u.id, u]));
  const byEmail = new Map(named.filter((u) => u.email).map((u) => [u.email, u]));

  const specialNames = (path: string) =>
    resolveRefs(collectSpecialAssigneesOnPath(menus, path), byId, byEmail);

  const equipRefs: MenuAssigneeRef[] = [
    ...collectSpecialAssigneesOnPath(menus, '/equipment/main'),
  ];
  for (const menu of menus) {
    const p = String(menu.path || '').replace(/\/$/, '');
    if (!/^\/equipment\/main\/[^/]+$/.test(p)) continue;
    const masterId = String(menu.master_editor_id || '').trim();
    if (masterId) equipRefs.push({ userId: masterId });
    for (const email of listedEmails(menu.task_accesses)) equipRefs.push({ email });
    for (const email of listedEmails(menu.task_masters)) equipRefs.push({ email });
  }
  const equipNames = resolveRefs(equipRefs, byId, byEmail);

  const mktNames = resolveUsers(
    collectSpecialAssigneesOnPath(menus, '/marketing/distribution/dept'),
    byId,
    byEmail
  )
    .filter((row) =>
      row.user
        ? isGlobalMgmtOrgMember({
            myUnitName: row.user.unit_name,
            myUnitId: row.user.unit_id,
            globalMgmtDept: config?.global_mgmt_dept,
            units,
          })
        : false
    )
    .map((row) => row.name);

  const refreshmentNames = resolveUsers(
    collectTaskEditorsOnPath(menus, REFRESHMENT_STATUS_PATH),
    byId,
    byEmail
  )
    .filter((row) => (row.user ? isRefreshmentPayUnitCode(row.user.unit_code) : false))
    .map((row) => row.name);

  const out: Record<string, AlarmMailRecipientInfo> = {};
  for (const kind of ALARM_MAIL_KINDS) {
    if (kind.audience === 'user') {
      const label = USER_ALARM_LABEL[kind.id] || '해당 사용자 본인';
      out[kind.id] = { names: [], label };
      continue;
    }

    if (kind.id === 'mkt-pending') {
      out[kind.id] = {
        names: mktNames,
        label: mktNames.length > 0 ? `${namesLabel(mktNames)} · 총괄관리부서` : '-',
      };
      continue;
    }

    if (kind.id === 'equip-calib') {
      out[kind.id] = {
        names: equipNames,
        label:
          equipNames.length > 0
            ? `${namesLabel(equipNames)} · 해당 부서 장비`
            : '-',
      };
      continue;
    }

    if (kind.id === 'refreshment-cart-done') {
      out[kind.id] = {
        names: refreshmentNames,
        label:
          refreshmentNames.length > 0
            ? `${namesLabel(refreshmentNames)} · Task Editor · PMD/PMC`
            : '-',
      };
      continue;
    }

    const path = ADMIN_SPECIAL_PATH[kind.id] || productionSettlementPath(kind.id);
    const names = path ? specialNames(path) : [];
    out[kind.id] = { names, label: namesLabel(names) };
  }
  return out;
}
