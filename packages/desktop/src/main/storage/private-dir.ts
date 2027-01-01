import { chmodSync, mkdirSync } from 'node:fs';

/** Mode for directories holding app data: owner only. */
export const PRIVATE_DIR_MODE = 0o700;
/** Mode for files holding app data: owner read/write only. */
export const PRIVATE_FILE_MODE = 0o600;

/**
 * Create `dir` (and parents) if needed and make it owner-only. The mode
 * on mkdir is filtered by the umask and ignored for existing dirs, so the
 * dir itself is chmod'ed as well. No-op for the chmod on Windows, where
 * POSIX modes don't apply.
 */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  if (process.platform === 'win32') return;
  try {
    chmodSync(dir, PRIVATE_DIR_MODE);
  } catch {
    // Not ours to change (e.g. a dir owned by another user); leave it.
  }
}
