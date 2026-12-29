import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';

/**
 * Etherpad core writes into its own install folder at runtime: it resolves
 * `settings.root` from the location of its source files (not from a setting)
 * and then writes `var/session-credential.key`, `var/installed_plugins.json`,
 * `var/js/`, `src/plugin_packages/`, `SESSIONKEY.txt` and `APIKEY.txt` under
 * it. A packaged app's bundled core is read-only (AppImage/snap squashfs,
 * /opt or /usr for deb, a signed macOS .app, Program Files on Windows), so
 * the server dies with EACCES/EROFS on first start.
 *
 * This builds a writable "runtime root" under the user's data dir that core
 * runs from instead:
 *
 *   <runtimeDir>/src/            copy of the bundled `src/` (~11 MB, no tests);
 *                                refreshed when the bundled version changes
 *   <runtimeDir>/node_modules/   real dir whose entries link (symlink, or a
 *                                junction on Windows) to the bundled
 *                                `node_modules/<entry>`; `ep_etherpad-lite`
 *                                links to the copied `src/` so core is loaded
 *                                once, from one path
 *   <runtimeDir>/var/, SESSIONKEY.txt, APIKEY.txt
 *                                core's own runtime state; kept across
 *                                version changes
 *
 * `src/` has to be a real copy: core finds its root from the real path of
 * its own files, so a symlinked `src/` would point it back at the read-only
 * install. `node_modules` (~230 MB) is only linked.
 *
 * Pure Node (no electron import) so it can be unit-tested directly.
 */

const STAMP_FILE = '.runtime-stamp.json';

/** Files core keeps in its install dir that a writable old install may hold. */
const MIGRATE_FILES = ['var/session-credential.key', 'SESSIONKEY.txt', 'APIKEY.txt'];

/**
 * Top-level entries of the bundled tree that are not copied on a version
 * change: linked, runtime state, or not needed to run the server.
 */
const SKIP_TOP_LEVEL = new Set([
  'node_modules',
  'var',
  'bin',
  '.git',
  '.github',
  STAMP_FILE,
  ...MIGRATE_FILES.filter((f) => !f.includes('/')),
]);

type Stamp = { version: string; bundledDir: string };

function readStamp(runtimeDir: string): Stamp | null {
  try {
    const s = JSON.parse(readFileSync(join(runtimeDir, STAMP_FILE), 'utf8')) as Partial<Stamp>;
    if (typeof s.version === 'string' && typeof s.bundledDir === 'string') {
      return { version: s.version, bundledDir: s.bundledDir };
    }
  } catch {
    // missing or corrupt: rebuild
  }
  return null;
}

/** Identifies the bundled core build: fetch marker + core's package version. */
export function bundledVersion(bundledDir: string): string {
  let marker = '';
  try {
    marker = readFileSync(join(bundledDir, '.installed-version'), 'utf8').trim();
  } catch {
    // packaged builds may not carry the marker
  }
  const pkg = JSON.parse(readFileSync(join(bundledDir, 'src', 'package.json'), 'utf8')) as {
    version?: string;
  };
  return `${marker}|${pkg.version ?? ''}`;
}

function link(target: string, path: string): void {
  // 'junction' only matters on Windows, where it needs no admin rights or
  // Developer Mode (a directory symlink does). Elsewhere it is a symlink.
  symlinkSync(target, path, 'junction');
}

/**
 * The copy keeps the bundle's modes, which are read-only on a read-only
 * install (and core then cannot create `src/plugin_packages`). Add owner
 * write to every file and dir under `p`. Doesn't follow links.
 */
function makeWritable(p: string): void {
  let st;
  try {
    st = lstatSync(p);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) return;
  chmodSync(p, st.mode | 0o200);
  if (st.isDirectory()) for (const name of readdirSync(p)) makeWritable(join(p, name));
}

function removeTree(p: string): void {
  makeWritable(p);
  rmSync(p, { recursive: true, force: true });
}

function copySrc(bundledDir: string, runtimeDir: string): void {
  const testsDir = join(bundledDir, 'src', 'tests');
  for (const name of readdirSync(bundledDir)) {
    if (SKIP_TOP_LEVEL.has(name)) continue;
    const from = join(bundledDir, name);
    const to = join(runtimeDir, name);
    removeTree(to);
    cpSync(from, to, {
      recursive: true,
      filter: (p) => p !== testsDir && !p.startsWith(testsDir + sep),
    });
    makeWritable(to);
  }
}

function linkNodeModules(bundledDir: string, runtimeDir: string): void {
  const fromDir = join(bundledDir, 'node_modules');
  const toDir = join(runtimeDir, 'node_modules');
  removeTree(toDir);
  mkdirSync(toDir, { recursive: true });
  if (!existsSync(fromDir)) return;
  for (const name of readdirSync(fromDir)) {
    const to = join(toDir, name);
    if (name === 'ep_etherpad-lite') {
      // Core's own package: must resolve to the copied src, not the bundle.
      link(join(runtimeDir, 'src'), to);
      continue;
    }
    const from = join(fromDir, name);
    let real: string;
    try {
      real = realpathSync(from);
    } catch {
      continue; // dangling workspace link (admin/ui/docs are not bundled)
    }
    if (lstatSync(real).isDirectory()) link(real, to);
    else {
      copyFileSync(real, to);
      makeWritable(to);
    }
  }
}

function migrateFromInstallDir(bundledDir: string, runtimeDir: string): string[] {
  const migrated: string[] = [];
  for (const rel of MIGRATE_FILES) {
    const from = join(bundledDir, rel);
    const to = join(runtimeDir, rel);
    if (existsSync(to) || !existsSync(from)) continue;
    try {
      mkdirSync(join(to, '..'), { recursive: true });
      copyFileSync(from, to);
      makeWritable(to);
      migrated.push(rel);
    } catch {
      // best effort: core recreates any of these that are missing
    }
  }
  return migrated;
}

export type RuntimeRootResult = {
  /** The writable root to run core from (spawn cwd is `<root>/src`). */
  root: string;
  /** True when `src/` was (re)copied on this call. */
  copied: boolean;
  /** True when `node_modules` links were (re)built on this call. */
  relinked: boolean;
  /** Install-dir files copied over from an old writable install. */
  migrated: string[];
};

/**
 * Make sure `runtimeDir` holds a runnable, writable Etherpad root for the
 * core at `bundledDir`. Cheap when nothing changed (one stamp read).
 */
export function prepareRuntimeRoot(bundledDir: string, runtimeDir: string): RuntimeRootResult {
  const version = bundledVersion(bundledDir);
  const stamp = readStamp(runtimeDir);
  const srcPresent = existsSync(join(runtimeDir, 'src', 'node', 'server.ts'));
  const nmPresent = existsSync(join(runtimeDir, 'node_modules'));
  const needCopy = !srcPresent || stamp?.version !== version;
  // The bundled path changes on every AppImage launch (/tmp/.mount_XXXX) and
  // on every snap revision, so links are rebuilt whenever it moves.
  const needLink = needCopy || !nmPresent || stamp?.bundledDir !== bundledDir;

  mkdirSync(runtimeDir, { recursive: true });
  if (needCopy || needLink) rmSync(join(runtimeDir, STAMP_FILE), { force: true });
  if (needCopy) copySrc(bundledDir, runtimeDir);
  if (needLink) linkNodeModules(bundledDir, runtimeDir);
  mkdirSync(join(runtimeDir, 'var'), { recursive: true });
  const migrated = migrateFromInstallDir(bundledDir, runtimeDir);
  // Written last: an interrupted copy leaves no stamp and is redone.
  if (needCopy || needLink) {
    writeFileSync(join(runtimeDir, STAMP_FILE), JSON.stringify({ version, bundledDir } satisfies Stamp));
  }
  return { root: runtimeDir, copied: needCopy, relinked: needLink, migrated };
}
