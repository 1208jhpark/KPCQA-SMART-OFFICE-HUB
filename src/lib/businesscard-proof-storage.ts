import fs from 'fs/promises';
import path from 'path';

/**
 * 명함 시안(proof) 비공개 저장소
 * - public/ 밖 → URL 직접 접근 불가, /api/asset/businesscard/proof 만 사용
 * - 레거시 public/uploads/businesscard-proof 파일이 있으면 최초 접근 시 이전
 */
export const BC_PROOF_PRIVATE_DIR = path.join(
  process.cwd(),
  'storage',
  'businesscard-proof'
);
export const BC_PROOF_LEGACY_PUBLIC_DIR = path.join(
  process.cwd(),
  'public',
  'uploads',
  'businesscard-proof'
);

/** 경로 조작 방지 — DB 값도 basename만 사용 */
export function sanitizeBcProofStoredName(storedFileName: string): string {
  return path.basename(String(storedFileName || '').trim());
}

export function bcProofPrivatePath(storedFileName: string): string {
  return path.join(BC_PROOF_PRIVATE_DIR, sanitizeBcProofStoredName(storedFileName));
}

export function bcProofLegacyPath(storedFileName: string): string {
  return path.join(BC_PROOF_LEGACY_PUBLIC_DIR, sanitizeBcProofStoredName(storedFileName));
}

let migrateStarted = false;

export async function ensureBcProofStorageDir(): Promise<void> {
  await fs.mkdir(BC_PROOF_PRIVATE_DIR, { recursive: true });
  if (migrateStarted) return;
  migrateStarted = true;
  try {
    const names = await fs.readdir(BC_PROOF_LEGACY_PUBLIC_DIR);
    for (const name of names) {
      if (!name || name === '.gitkeep' || name.startsWith('.')) continue;
      const safe = sanitizeBcProofStoredName(name);
      if (safe !== name) continue;
      const from = path.join(BC_PROOF_LEGACY_PUBLIC_DIR, safe);
      const to = path.join(BC_PROOF_PRIVATE_DIR, safe);
      try {
        await fs.access(to);
        // 이미 private에 있으면 레거시만 제거 시도
        await fs.unlink(from).catch(() => {});
      } catch {
        try {
          await fs.rename(from, to);
        } catch {
          try {
            await fs.copyFile(from, to);
            await fs.unlink(from).catch(() => {});
          } catch {
            /* ignore single-file migrate errors */
          }
        }
      }
    }
  } catch {
    /* legacy dir 없음 */
  }
}

export async function readBcProofFile(storedFileName: string): Promise<Buffer> {
  const safe = sanitizeBcProofStoredName(storedFileName);
  if (!safe) throw new Error('empty proof filename');
  await ensureBcProofStorageDir();
  const primary = path.join(BC_PROOF_PRIVATE_DIR, safe);
  try {
    return await fs.readFile(primary);
  } catch {
    const legacy = path.join(BC_PROOF_LEGACY_PUBLIC_DIR, safe);
    const buf = await fs.readFile(legacy);
    // 읽기 성공 시 private로 복사
    try {
      await fs.copyFile(legacy, primary);
      await fs.unlink(legacy).catch(() => {});
    } catch {
      /* keep serving even if migrate copy fails */
    }
    return buf;
  }
}

export async function unlinkBcProofFile(storedFileName: string): Promise<void> {
  const safe = sanitizeBcProofStoredName(storedFileName);
  if (!safe) return;
  await fs.unlink(path.join(BC_PROOF_PRIVATE_DIR, safe)).catch(() => {});
  await fs.unlink(path.join(BC_PROOF_LEGACY_PUBLIC_DIR, safe)).catch(() => {});
}
