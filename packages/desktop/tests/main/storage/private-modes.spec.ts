import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { VersionedStore } from '../../../src/main/storage/versioned-store';
import { ensurePrivateDir } from '../../../src/main/storage/private-dir';

const posix = process.platform !== 'win32';
const mode = (p: string) => statSync(p).mode & 0o777;

let dir: string;
let oldUmask: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'epd-modes-'));
  // A typical desktop umask: without explicit modes files come out 0644.
  oldUmask = process.umask(0o022);
});
afterEach(() => {
  process.umask(oldUmask);
  rmSync(dir, { recursive: true, force: true });
});

describe.runIf(posix)('private file modes', () => {
  it('stores write owner-only files in owner-only dirs', () => {
    const file = join(dir, 'nested', 'workspaces.json');
    const s = new VersionedStore({
      file,
      schema: z.object({ schemaVersion: z.literal(1) }),
      defaults: () => ({ schemaVersion: 1 as const }),
    });
    s.write({ schemaVersion: 1 });
    expect(mode(file)).toBe(0o600);
    expect(mode(join(dir, 'nested'))).toBe(0o700);
  });

  it('ensurePrivateDir creates the dir owner-only', () => {
    const d = join(dir, 'userData');
    ensurePrivateDir(d);
    expect(mode(d)).toBe(0o700);
  });

  it('ensurePrivateDir tightens an existing world-readable dir', () => {
    const d = join(dir, 'existing');
    mkdirSync(d);
    chmodSync(d, 0o755);
    ensurePrivateDir(d);
    expect(mode(d)).toBe(0o700);
  });
});
