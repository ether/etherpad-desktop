#!/usr/bin/env node
/**
 * One-time fetch + install of Etherpad source so the desktop's
 * embedded-server module has something to spawn locally.
 *
 *  - Downloads the GitHub source tarball for the pinned version below.
 *  - Extracts into `packages/desktop/resources/etherpad/` (gitignored).
 *  - Runs `pnpm install --prod` inside `src/` so Etherpad's runtime deps
 *    are ready.
 *  - Writes `.installed-version` and `.installed-sha256` markers so re-runs
 *    are no-ops unless `--force` is passed or the pinned version or hash
 *    changes.
 *
 * Idempotent. Safe to invoke from CI or as a postinstall step. Skips work
 * when the marker matches.
 *
 * Uses system `tar` (available on Linux / macOS / Windows 10+) so no new
 * npm dependency is needed.
 *
 * Future: a CI step before `electron-builder` will run this so the
 * shipping installer contains Etherpad pre-installed. For now it's a
 * dev-machine prerequisite for the embedded-server flow.
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rm, stat, rename } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { installIsCurrent, parsePnpmVersion, parseVersionFile, verifyTarball } from './fetch-etherpad-lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

// The pinned Etherpad core release lives in `packages/desktop/etherpad-version.json`
// so automation (.github/workflows/bump-etherpad.yml) can rewrite it without
// touching code. Format: { "version": "vX.Y.Z" }.
// It also records the SHA-256 of the tag's source tarball, checked before
// extracting. Format: { "version": "vX.Y.Z", "sha256": "<hex>" }.
const VERSION_FILE = resolve(__dirname, '..', 'etherpad-version.json');
const { version: ETHERPAD_VERSION, sha256: ETHERPAD_SHA256 } = parseVersionFile(
  JSON.parse(await readFile(VERSION_FILE, 'utf8')),
  VERSION_FILE,
);
const TARBALL_URL = `https://github.com/ether/etherpad/archive/refs/tags/${ETHERPAD_VERSION}.tar.gz`;

const RESOURCES = resolve(__dirname, '..', 'resources');
const TARGET = join(RESOURCES, 'etherpad');
const TARBALL = join(RESOURCES, `etherpad-${ETHERPAD_VERSION}.tar.gz`);
const VERSION_MARKER = join(TARGET, '.installed-version');
// SHA-256 of the tarball the install came from. Kept apart from
// .installed-version, which the app reads (runtime-root.ts).
const HASH_MARKER = join(TARGET, '.installed-sha256');

const FORCE = process.argv.includes('--force');

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

async function run(cmd, args, opts = {}) {
  return new Promise((resolveP, rejectP) => {
    // On Windows, pnpm/tar/etc. resolve to .cmd or .ps1 shims, and Node's
    // spawn() won't find them without going through a shell. Use shell:true
    // on win32 only to avoid Node's DEP0190 warning elsewhere. All cmd/arg
    // values here are hardcoded by us, so the shell variant is not an
    // injection risk. The one value from outside, core's pnpm version, is
    // checked to be a plain x.y.z by parsePnpmVersion().
    const child = spawn(cmd, args, {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      ...opts,
    });
    child.on('exit', (code) => {
      if (code === 0) resolveP();
      else rejectP(new Error(`${cmd} ${args.join(' ')} exited ${code}`));
    });
    child.on('error', rejectP);
  });
}

async function main() {
  if (!FORCE && await exists(VERSION_MARKER)) {
    const installed = await readFile(VERSION_MARKER, 'utf8');
    const installedHash = (await exists(HASH_MARKER)) ? await readFile(HASH_MARKER, 'utf8') : null;
    if (installIsCurrent(installed, installedHash, ETHERPAD_VERSION, ETHERPAD_SHA256)) {
      console.log(`[fetch-etherpad] Already on ${ETHERPAD_VERSION}, skipping (use --force to refetch).`);
      return;
    }
    console.log(`[fetch-etherpad] Marker says ${installed.trim()} (hash ${installedHash ? installedHash.trim() : 'not recorded'}), target is ${ETHERPAD_VERSION} (${ETHERPAD_SHA256}); refetching.`);
  }

  await mkdir(RESOURCES, { recursive: true });
  console.log(`[fetch-etherpad] Downloading ${TARBALL_URL}`);
  const res = await fetch(TARBALL_URL);
  if (!res.ok) throw new Error(`download failed: ${res.status} ${res.statusText}`);
  await pipeline(res.body, createWriteStream(TARBALL));
  // The tag is mutable upstream; the pinned hash is not.
  try {
    await verifyTarball(TARBALL, ETHERPAD_SHA256);
  } catch (err) {
    await rm(TARBALL, { force: true });
    throw err;
  }
  console.log('[fetch-etherpad] Tarball SHA-256 matches etherpad-version.json');

  if (await exists(TARGET)) await rm(TARGET, { recursive: true, force: true });
  console.log('[fetch-etherpad] Extracting');
  await run('tar', ['-xzf', TARBALL, '-C', RESOURCES]);

  // The tarball extracts to `etherpad-<version-without-v>` — rename to `etherpad`.
  const semver = ETHERPAD_VERSION.startsWith('v') ? ETHERPAD_VERSION.slice(1) : ETHERPAD_VERSION;
  const extractedDir = join(RESOURCES, `etherpad-${semver}`);
  if (!(await exists(extractedDir))) {
    throw new Error(`expected ${extractedDir} after extract`);
  }
  await rename(extractedDir, TARGET);

  // Slim Etherpad's deps before installing: we only ship the dirty-db
  // path, so SQL/NoSQL drivers + Swagger UI + Azure auth + OpenTelemetry
  // / Apache Arrow tooling are dead weight. Removing them at the
  // package.json level (vs after install) means pnpm never even
  // downloads them. Cuts the resulting install from ~300MB to ~50MB.
  //
  // Conservative list — only drivers + tools the embedded-server flow
  // demonstrably doesn't load. `ueberdb2` stays (the abstraction layer
  // `dirty` is dispatched through). `tsx` + `cross-env` stay (server
  // entry point). `socket.io` + `express` + standard libs stay.
  console.log('[fetch-etherpad] Slimming unused DB drivers + dev-only deps from Etherpad src/');
  await pruneUnusedDeps(join(TARGET, 'src'));

  // Drop documentation, packaging scripts, dev-only workspace packages
  // before install so pnpm doesn't pull their dev deps either.
  for (const sub of ['doc', 'docs', 'packaging', 'snap', 'docker-compose.yml', 'docker-compose.dev.yml', 'Dockerfile', 'admin', 'ui', 'tests', 'AGENTS.MD', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'best_practices.md', 'README.md']) {
    await rm(join(TARGET, sub), { recursive: true, force: true });
  }

  console.log('[fetch-etherpad] Installing Etherpad runtime deps (pnpm install in src/)');
  // node-linker=hoisted forces a flat, npm-style node_modules layout
  // with REAL files instead of pnpm's default symlink/junction tree.
  // electron-builder packages the result into the installer via
  // extraResources -> 7za on Windows, and 7za can't traverse Windows
  // junctions whose targets get pruned later (some break with
  // "The system cannot find the path specified" mid-archive). A
  // hoisted layout pays a disk-footprint cost (no .pnpm dedup) but
  // is what every Electron app on Windows ships anyway.
  //
  // Core pins its own pnpm via `packageManager` (3.5.0: pnpm@12.4.2). If we
  // ran the desktop's pnpm here, pnpm would try to switch itself to that
  // version, and that self-switch is broken on the macOS and Windows
  // runners (pnpm/action-setup's PNPM_HOME layout). So run the exact pinned
  // version through npx, and turn the auto-switch off so it can't recurse.
  const corePnpm = await corePnpmVersion(TARGET);
  console.log(`[fetch-etherpad] Using pnpm@${corePnpm} (core's packageManager pin)`);
  await run(
    'npx',
    // --ignore-scripts: no dependency lifecycle scripts run on the build
    // machine. Core allows only esbuild's, which just links its platform
    // binary; esbuild finds that package without it.
    // --no-frozen-lockfile is needed because pruneUnusedDeps() edited
    // src/package.json; pnpm still takes every unchanged dependency's
    // version from core's pnpm-lock.yaml.
    ['--yes', `pnpm@${corePnpm}`, 'install', '--prod', '--no-frozen-lockfile', '--ignore-scripts', '--config.node-linker=hoisted'],
    {
      cwd: join(TARGET, 'src'),
      env: {
        ...process.env,
        // pnpm >= 11 setting; replaces managePackageManagerVersions=false.
        pnpm_config_pm_on_fail: 'ignore',
      },
    },
  );

  // Post-install: surgically delete .pnpm entries that ueberdb2 / Etherpad
  // pull in transitively but that the dirty-db embedded path never loads.
  // pnpm can't trim these via --filter / --no-optional because they're
  // bundled as direct deps of intermediate packages. Removing the .pnpm
  // store entry breaks `require('mongodb')` immediately, but the dirty
  // driver doesn't take that path.
  console.log('[fetch-etherpad] Post-install: pruning unused .pnpm store entries');
  // Etherpad is a pnpm workspace — node_modules/.pnpm lives at the
  // workspace root, not under src/.
  await prunePnpmStore(join(TARGET, 'node_modules', '.pnpm'));

  // Core's root package.json links its workspace packages (admin, docs, ui)
  // into node_modules. We deleted those dirs above, and pnpm 12 still makes
  // the links on a --prod install, so they dangle. On Windows they are
  // junctions to nowhere and electron-builder's 7za fails the NSIS build
  // ("The system cannot find the path specified"). Drop every dangling
  // link; live ones like node_modules/ep_etherpad-lite -> ../src stay.
  console.log('[fetch-etherpad] Removing dangling symlinks');
  await removeDanglingLinks(TARGET);

  await writeFile(HASH_MARKER, `${ETHERPAD_SHA256}\n`);
  await writeFile(VERSION_MARKER, `${ETHERPAD_VERSION}\n`);
  await rm(TARBALL, { force: true });
  console.log(`[fetch-etherpad] Done — Etherpad ${ETHERPAD_VERSION} installed at ${TARGET}`);
}

/**
 * The pnpm version core's root package.json pins via `packageManager`
 * (e.g. "pnpm@12.4.2+sha512..." -> "12.4.2"). Fails loudly rather than
 * guessing: installing core with the wrong pnpm major breaks in odd ways.
 */
async function corePnpmVersion(coreDir) {
  const pkg = JSON.parse(await readFile(join(coreDir, 'package.json'), 'utf8'));
  const version = parsePnpmVersion(pkg.packageManager);
  if (!version) {
    throw new Error(`${coreDir}/package.json: expected "packageManager": "pnpm@x.y.z", got ${JSON.stringify(pkg.packageManager)}`);
  }
  return version;
}

const SLIM_REMOVE = [
  // SQL / NoSQL drivers not used when dbType: "dirty"
  '@elastic/elasticsearch',
  'cassandra-driver',
  'mongodb',
  'mssql',
  'mysql2',
  'pg',
  'rethinkdb',
  'redis',
  'surrealdb',
];

/**
 * Substrings matching .pnpm store directory names that the dirty-db
 * embedded path never loads. .pnpm dirs are formatted like
 * `<scope>+<pkg>@<version>...`, so the colon in scoped names becomes
 * `+` — match accordingly.
 *
 * Anything in here is verified safe to delete via the post-install
 * smoke test (`node --require tsx/cjs node/server.ts` → /api/ probe).
 * Add cautiously; verify before commit.
 */
const PNPM_PRUNE_PREFIXES = [
  // Cloud DB drivers (transitively via ueberdb2)
  '@elastic+',
  'cassandra-driver@',
  'mongodb@',
  'mongodb-',
  'mysql2@',
  'mysql@',
  'pg@',
  'pg-',
  'redis@',
  '@redis+',
  'rethinkdb@',
  'surrealdb@',
  'tedious@',
  // Cloud-DB heavy transitives
  'apache-arrow@',
  '@js-joda+',
  '@azure+',
  '@typespec+',
  // Note: @opentelemetry was tempting but prom-client (Etherpad's
  // metrics export) require()s @opentelemetry/api during boot; pruning
  // it surfaces a noisy error in logs even though Etherpad continues.
  // Note: swagger-ui-express + swagger-jsdoc were tempting prunes but
  // Etherpad's RestAPI hook require()s swagger-ui-express at server
  // boot. Removing them logs an error and disables /api-docs but the
  // core /api/ still works — keeping them in for a clean boot.
  // @types/* — TypeScript type defs, never require()d at runtime.
  '@types+',
  // Alternative ueberdb2 backends we don't use
  'rusty-store-kv-',
  // MongoDB leftovers (mongodb itself was pruned earlier)
  'bson@',
  // tsx (TypeScript loader) requires esbuild + typescript at runtime, so
  // they must stay even though they look like dev tools.
  // jsdom is used by Etherpad's ImportEtherpad — keep.
];

async function pruneUnusedDeps(pkgDir) {
  const pkgPath = join(pkgDir, 'package.json');
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  let removed = 0;
  for (const name of SLIM_REMOVE) {
    if (pkg.dependencies?.[name]) {
      delete pkg.dependencies[name];
      removed += 1;
    }
    if (pkg.optionalDependencies?.[name]) {
      delete pkg.optionalDependencies[name];
      removed += 1;
    }
  }
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2));
  console.log(`[fetch-etherpad]   pruned ${removed} entries from ${pkgDir}/package.json`);
}

async function prunePnpmStore(pnpmDir) {
  const { readdir } = await import('node:fs/promises');
  let entries;
  try {
    entries = await readdir(pnpmDir);
  } catch {
    console.warn(`[fetch-etherpad]   ${pnpmDir} missing; skipping store prune`);
    return;
  }
  let removedCount = 0;
  let removedBytes = 0;
  for (const entry of entries) {
    if (!PNPM_PRUNE_PREFIXES.some((p) => entry.startsWith(p))) continue;
    const full = join(pnpmDir, entry);
    try {
      const size = await dirSize(full);
      await rm(full, { recursive: true, force: true });
      removedCount += 1;
      removedBytes += size;
    } catch (err) {
      console.warn(`[fetch-etherpad]   failed to prune ${entry}:`, err.message);
    }
  }
  const mb = (removedBytes / 1024 / 1024).toFixed(1);
  console.log(`[fetch-etherpad]   pruned ${removedCount} .pnpm store entries (${mb} MB)`);
}

async function removeDanglingLinks(root) {
  const { readdir, lstat } = await import('node:fs/promises');
  const removed = [];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    let items;
    try { items = await readdir(current, { withFileTypes: true }); } catch { continue; }
    for (const item of items) {
      const p = join(current, item.name);
      // Windows junctions report isSymbolicLink() too; lstat covers both.
      const isLink = item.isSymbolicLink() || (await lstat(p)).isSymbolicLink();
      if (isLink) {
        if (!(await exists(p))) {
          await rm(p, { recursive: true, force: true });
          removed.push(p.slice(root.length + 1));
        }
      } else if (item.isDirectory()) {
        stack.push(p);
      }
    }
  }
  console.log(`[fetch-etherpad]   removed ${removed.length} dangling link(s)${removed.length ? `: ${removed.join(', ')}` : ''}`);
}

async function dirSize(dir) {
  const { readdir: rd, stat: st } = await import('node:fs/promises');
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let items;
    try { items = await rd(current); } catch { continue; }
    for (const name of items) {
      const p = join(current, name);
      let info;
      try { info = await st(p); } catch { continue; }
      if (info.isDirectory()) stack.push(p);
      else total += info.size;
    }
  }
  return total;
}

main().catch((err) => {
  console.error('[fetch-etherpad] failed:', err.message);
  process.exit(1);
});
