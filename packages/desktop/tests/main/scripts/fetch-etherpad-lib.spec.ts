import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = resolve(HERE, '../../../scripts/fetch-etherpad-lib.mjs');
const VERSION_FILE = resolve(HERE, '../../../etherpad-version.json');

type Lib = {
  parseVersionFile: (json: unknown, file?: string) => { version: string; sha256: string };
  verifyTarball: (path: string, expected: string) => Promise<string>;
  parsePnpmVersion: (pm: string | undefined) => string | null;
};

const load = async () => (await import(`file://${LIB}`)) as Lib;

const HASH = 'a'.repeat(64);

describe('fetch-etherpad helpers', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'epd-fetchlib-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('the committed etherpad-version.json pins a version and a tarball hash', async () => {
    const { parseVersionFile } = await load();
    const parsed = parseVersionFile(JSON.parse(readFileSync(VERSION_FILE, 'utf8')));
    expect(parsed.version).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(parsed.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects a version file without a valid hash', async () => {
    const { parseVersionFile } = await load();
    expect(() => parseVersionFile({ version: 'v3.5.0' })).toThrow(/sha256/);
    expect(() => parseVersionFile({ version: 'v3.5.0', sha256: 'abc' })).toThrow(/sha256/);
    expect(() => parseVersionFile({ version: 'v3.5.0', sha256: HASH.toUpperCase() })).toThrow(/sha256/);
    expect(() => parseVersionFile({ version: 'main', sha256: HASH })).toThrow(/version/);
    expect(parseVersionFile({ version: 'v3.5.0', sha256: HASH })).toEqual({ version: 'v3.5.0', sha256: HASH });
  });

  it('accepts a tarball only when its SHA-256 matches', async () => {
    const { verifyTarball } = await load();
    const file = join(dir, 'core.tar.gz');
    writeFileSync(file, 'tarball bytes');
    const good = createHash('sha256').update('tarball bytes').digest('hex');
    await expect(verifyTarball(file, good)).resolves.toBe(good);
    writeFileSync(file, 'tarball bytes, changed');
    await expect(verifyTarball(file, good)).rejects.toThrow(/mismatch/);
  });

  it('reads only a plain x.y.z pnpm version from packageManager', async () => {
    const { parsePnpmVersion } = await load();
    expect(parsePnpmVersion('pnpm@12.4.2')).toBe('12.4.2');
    expect(parsePnpmVersion('pnpm@12.4.2+sha512.abcdef0123')).toBe('12.4.2');
    expect(parsePnpmVersion('pnpm@12.4.2 & calc.exe')).toBeNull();
    expect(parsePnpmVersion('pnpm@12.4.2-beta.1')).toBeNull();
    expect(parsePnpmVersion('pnpm@12.4.2"; rm -rf /')).toBeNull();
    expect(parsePnpmVersion('npm@10.0.0')).toBeNull();
    expect(parsePnpmVersion(undefined)).toBeNull();
  });
});

describe('fetch-etherpad install marker', () => {
  type MarkerLib = {
    installIsCurrent: (v: string | null, h: string | null, version: string, sha256: string) => boolean;
  };
  const loadMarker = async () => (await import(`file://${LIB}`)) as MarkerLib;

  it('refetches an install made before the hash was pinned (no hash marker)', async () => {
    const { installIsCurrent } = await loadMarker();
    expect(installIsCurrent('v3.5.0\n', null, 'v3.5.0', HASH)).toBe(false);
  });

  it('keeps an install only when version and hash both match', async () => {
    const { installIsCurrent } = await loadMarker();
    expect(installIsCurrent('v3.5.0\n', `${HASH}\n`, 'v3.5.0', HASH)).toBe(true);
    expect(installIsCurrent('v3.5.0\n', `${'b'.repeat(64)}\n`, 'v3.5.0', HASH)).toBe(false);
    expect(installIsCurrent('v3.4.0\n', `${HASH}\n`, 'v3.5.0', HASH)).toBe(false);
    expect(installIsCurrent(null, `${HASH}\n`, 'v3.5.0', HASH)).toBe(false);
  });
});
