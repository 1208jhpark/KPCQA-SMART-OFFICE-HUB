/** admin/interface 특별지정자 — Master · Task Access · Task Editor. 일반 Edit LV 제외 */

export function asMenuArray(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** 명단 row: { email } 또는 예전 문자열 email */
export function listedEmails(rows: unknown): string[] {
  return asMenuArray(rows)
    .map((row) => {
      if (typeof row === 'string') return row.trim().toLowerCase();
      return String(row?.email || '').trim().toLowerCase();
    })
    .filter(Boolean);
}

/** Master 책임자 · Task Access · Task Editor 만. 일반 Edit 레벨(LV_*)은 제외 */
export function isSpecialAssignee(menu: any, user: { id: string; email: string }) {
  if (!menu) return false;
  if (
    menu.master_editor_id &&
    String(menu.master_editor_id).trim() === String(user.id || '').trim()
  ) {
    return true;
  }
  const email = String(user.email || '').trim().toLowerCase();
  if (!email) return false;
  const listed = [
    ...listedEmails(menu.task_accesses),
    ...listedEmails(menu.task_masters),
  ];
  return listed.includes(email);
}

export function menuByPath(menus: any[], menuPath: string) {
  const key = menuPath.replace(/\/$/, '').toLowerCase();
  return menus.find((m) => String(m.path || '').replace(/\/$/, '').toLowerCase() === key) || null;
}

function walkMenuChain(menus: any[], menuPath: string): any[] {
  const byId = new Map(menus.map((m) => [String(m.id), m]));
  const chain: any[] = [];
  let cur = menuByPath(menus, menuPath);
  const seen = new Set<string>();
  while (cur) {
    const id = String(cur.id || '');
    if (id) {
      if (seen.has(id)) break;
      seen.add(id);
    }
    chain.push(cur);
    const pid = cur.parent_id != null ? String(cur.parent_id) : '';
    cur = pid ? byId.get(pid) || null : null;
  }
  return chain;
}

/**
 * 해당 경로 메뉴 + 상위(parent) 체인에서 Master / Task Access / Task Editor 여부.
 * admin/interface 에서 L3에만 지정해도 L4 알람이 뜨도록 함.
 */
export function isSpecialAssigneeOnPath(
  menus: any[],
  menuPath: string,
  user: { id: string; email: string }
) {
  return walkMenuChain(menus, menuPath).some((cur) => isSpecialAssignee(cur, user));
}

/** admin/interface 1️⃣ Task Editor 만. Master · Task Access · 일반 Edit LV 제외 */
export function isTaskEditorOnPath(
  menus: any[],
  menuPath: string,
  user: { email: string }
) {
  const email = String(user.email || '').trim().toLowerCase();
  if (!email) return false;
  return walkMenuChain(menus, menuPath).some((cur) =>
    listedEmails(cur.task_masters).includes(email)
  );
}

export type MenuAssigneeRef = {
  userId?: string;
  email?: string;
};

/** 경로 + 상위 메뉴의 Master / Task Access / Task Editor 명단 */
export function collectSpecialAssigneesOnPath(
  menus: any[],
  menuPath: string
): MenuAssigneeRef[] {
  const out: MenuAssigneeRef[] = [];
  const seen = new Set<string>();
  const push = (ref: MenuAssigneeRef) => {
    const key = ref.userId
      ? `id:${ref.userId}`
      : ref.email
        ? `email:${ref.email}`
        : '';
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(ref);
  };

  for (const menu of walkMenuChain(menus, menuPath)) {
    const masterId = String(menu.master_editor_id || '').trim();
    if (masterId) push({ userId: masterId });
    for (const email of listedEmails(menu.task_accesses)) push({ email });
    for (const email of listedEmails(menu.task_masters)) push({ email });
  }
  return out;
}

/** 경로 + 상위 메뉴의 Task Editor 명단만 */
export function collectTaskEditorsOnPath(menus: any[], menuPath: string): MenuAssigneeRef[] {
  const out: MenuAssigneeRef[] = [];
  const seen = new Set<string>();
  for (const menu of walkMenuChain(menus, menuPath)) {
    for (const email of listedEmails(menu.task_masters)) {
      if (seen.has(email)) continue;
      seen.add(email);
      out.push({ email });
    }
  }
  return out;
}
