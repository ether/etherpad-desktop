// tests/main/embedded/runtime-root.spec.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRuntimeRoot } from '../../../src/main/embedded/runtime-root';

function write(p: string, body = ''): void {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, body);
}

/** Recursively set mode bits on a tree (not following links). */
function chmodTree(p: string, writable: boolean): void {
  const st = lstatSync(p);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) for (const n of readdirSync(p)) chmodTree(join(p, n), writable);
  chmodSync(p, writable ? st.mode | 0o200 : st.mode & ~0o222);
}

/** A minimal bundled core: the layout fetch-etherpad.mjs produces. */
function makeBundle(dir: string, version: string): void {
  write(join(dir, '.installed-version'), `${version}\n`);
  write(join(dir, 'package.json'), '{"name":"etherpad"}');
  write(join(dir, 'src', 'package.json'), JSON.stringify({ name: 'ep_etherpad-lite', version: version.slice(1) }));
  write(join(dir, 'src', 'node', 'server.ts'), `// ${version}`);
  write(join(dir, 'src', 'tests', 'backend', 'big.ts'), 'test only');
  write(join(dir, 'src', 'node_modules', 'htmlparser2', 'index.js'), '');
  write(join(dir, 'node_modules', 'tsx', 'cjs', 'index.cjs'), 'tsx');
  write(join(dir, 'node_modules', '@scope', 'pkg', 'index.js'), 'scoped');
  write(join(dir, 'node_modules', '.modules.yaml'), 'hoisted');
  symlinkSync('../src', join(dir, 'node_modules', 'ep_etherpad-lite'));
  symlinkSync('../admin', join(dir, 'node_modules', 'admin')); // dangling: admin/ is not bundled
  write(join(dir, 'var', '.gitignore'), '*');
  write(join(dir, 'bin', 'run.sh'), '');
}

describe('prepareRuntimeRoot', () => {
  let tmp: string;
  let bundle: string;
  let runtime: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'epd-runtime-'));
    bundle = join(tmp, 'resources', 'etherpad');
    runtime = join(tmp, 'userData', 'embedded-etherpad', 'runtime');
    makeBundle(bundle, 'v3.5.0');
    chmodTree(bundle, false); // packaged installs are read-only
  });
  afterEach(() => {
    chmodTree(tmp, true);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('builds a writable root from a read-only bundle: src copied, deps linked, ep_etherpad-lite → copy', () => {
    const r = prepareRuntimeRoot(bundle, runtime);

    expect(r).toEqual({ root: runtime, copied: true, relinked: true, migrated: [] });
    // Core finds its root from its own files' real path, so src is a real copy.
    expect(lstatSync(join(runtime, 'src')).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(runtime, 'src', 'node', 'server.ts'), 'utf8')).toBe('// v3.5.0');
    expect(existsSync(join(runtime, 'src', 'node_modules', 'htmlparser2', 'index.js'))).toBe(true);
    expect(existsSync(join(runtime, 'src', 'tests'))).toBe(false);
    expect(existsSync(join(runtime, 'bin'))).toBe(false);
    // Core creates src/plugin_packages and var/* at runtime: both must be writable.
    expect(() => accessSync(join(runtime, 'src'), constants.W_OK)).not.toThrow();
    expect(() => accessSync(join(runtime, 'var'), constants.W_OK)).not.toThrow();
    // Deps are linked, not copied.
    expect(realpathSync(join(runtime, 'node_modules', 'tsx'))).toBe(realpathSync(join(bundle, 'node_modules', 'tsx')));
    expect(realpathSync(join(runtime, 'node_modules', '@scope'))).toBe(realpathSync(join(bundle, 'node_modules', '@scope')));
    expect(readFileSync(join(runtime, 'node_modules', '.modules.yaml'), 'utf8')).toBe('hoisted');
    // Core's own package resolves to the copy, so it is never loaded from two paths.
    expect(realpathSync(join(runtime, 'node_modules', 'ep_etherpad-lite'))).toBe(realpathSync(join(runtime, 'src')));
    expect(existsSync(join(runtime, 'node_modules', 'admin'))).toBe(false);
  });

  it('is a no-op on the next start and keeps core state', () => {
    prepareRuntimeRoot(bundle, runtime);
    write(join(runtime, 'var', 'session-credential.key'), 'k1');
    write(join(runtime, 'src', 'plugin_packages', '.keep'), '');

    const r = prepareRuntimeRoot(bundle, runtime);

    expect(r).toMatchObject({ copied: false, relinked: false });
    expect(readFileSync(join(runtime, 'var', 'session-credential.key'), 'utf8')).toBe('k1');
    expect(existsSync(join(runtime, 'src', 'plugin_packages', '.keep'))).toBe(true);
  });

  it('recopies src when the bundled version changes, keeping var/ and root key files', () => {
    prepareRuntimeRoot(bundle, runtime);
    write(join(runtime, 'var', 'session-credential.key'), 'k1');
    write(join(runtime, 'APIKEY.txt'), 'api');
    write(join(runtime, 'src', 'node', 'stale.ts'), 'from the old version');

    // Desktop update: a new bundle replaces the old one.
    chmodTree(tmp, true);
    rmSync(bundle, { recursive: true, force: true });
    makeBundle(bundle, 'v3.6.0');
    chmodTree(bundle, false);
    const r = prepareRuntimeRoot(bundle, runtime);

    expect(r).toMatchObject({ copied: true, relinked: true });
    expect(readFileSync(join(runtime, 'src', 'node', 'server.ts'), 'utf8')).toBe('// v3.6.0');
    expect(existsSync(join(runtime, 'src', 'node', 'stale.ts'))).toBe(false);
    expect(readFileSync(join(runtime, 'var', 'session-credential.key'), 'utf8')).toBe('k1');
    expect(readFileSync(join(runtime, 'APIKEY.txt'), 'utf8')).toBe('api');
  });

  it('only relinks deps when the bundle moves (AppImage mount path, snap revision)', () => {
    prepareRuntimeRoot(bundle, runtime);
    write(join(runtime, 'src', 'plugin_packages', '.keep'), '');

    const moved = join(tmp, 'mount2', 'etherpad');
    mkdirSync(join(tmp, 'mount2'));
    chmodSync(bundle, 0o755); // moving a dir rewrites its '..' entry
    renameSync(bundle, moved);
    chmodTree(moved, false);
    const r = prepareRuntimeRoot(moved, runtime);

    expect(r).toMatchObject({ copied: false, relinked: true });
    expect(realpathSync(join(runtime, 'node_modules', 'tsx'))).toBe(realpathSync(join(moved, 'node_modules', 'tsx')));
    expect(existsSync(join(runtime, 'src', 'plugin_packages', '.keep'))).toBe(true);
  });

  it('redoes an interrupted copy (no stamp written)', () => {
    prepareRuntimeRoot(bundle, runtime);
    rmSync(join(runtime, '.runtime-stamp.json'));
    rmSync(join(runtime, 'src', 'node', 'server.ts'));

    const r = prepareRuntimeRoot(bundle, runtime);

    expect(r).toMatchObject({ copied: true, relinked: true });
    expect(existsSync(join(runtime, 'src', 'node', 'server.ts'))).toBe(true);
  });

  it('migrates key files an old writable install kept in its install dir, without overwriting', () => {
    chmodTree(bundle, true);
    write(join(bundle, 'var', 'session-credential.key'), 'old-key');
    write(join(bundle, 'SESSIONKEY.txt'), 'old-session');
    chmodTree(bundle, false);

    const r = prepareRuntimeRoot(bundle, runtime);
    expect(r.migrated.sort()).toEqual(['SESSIONKEY.txt', 'var/session-credential.key']);
    expect(readFileSync(join(runtime, 'var', 'session-credential.key'), 'utf8')).toBe('old-key');
    expect(() => accessSync(join(runtime, 'var', 'session-credential.key'), constants.W_OK)).not.toThrow();

    write(join(runtime, 'SESSIONKEY.txt'), 'new-session');
    expect(prepareRuntimeRoot(bundle, runtime).migrated).toEqual([]);
    expect(readFileSync(join(runtime, 'SESSIONKEY.txt'), 'utf8')).toBe('new-session');
  });
});
