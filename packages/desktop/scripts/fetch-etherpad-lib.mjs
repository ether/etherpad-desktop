/**
 * Pure helpers for fetch-etherpad.mjs, split out so unit tests can load
 * them without starting a download.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

/**
 * Validates the parsed `etherpad-version.json`:
 * `{ "version": "vX.Y.Z", "sha256": "<64 hex chars>" }`. The hash is the
 * SHA-256 of GitHub's source tarball for that tag.
 */
export function parseVersionFile(json, file = 'etherpad-version.json') {
  const version = json?.version;
  if (typeof version !== 'string' || !/^v\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`${file}: "version" must look like vX.Y.Z, got ${JSON.stringify(version)}`);
  }
  const sha256 = json?.sha256;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`${file}: "sha256" must be the tarball's SHA-256 (64 lowercase hex chars), got ${JSON.stringify(sha256)}`);
  }
  return { version, sha256 };
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** Throws unless the file at `path` hashes to `expected`. */
export async function verifyTarball(path, expected) {
  const actual = await sha256File(path);
  if (actual !== expected) {
    throw new Error(`tarball SHA-256 mismatch: expected ${expected}, got ${actual}`);
  }
  return actual;
}

/**
 * The pnpm version from a `packageManager` field ("pnpm@12.4.2" or
 * "pnpm@12.4.2+sha512.<hash>"). Only a plain x.y.z is accepted: the value
 * reaches a command line (through a shell on Windows).
 */
export function parsePnpmVersion(packageManager) {
  const m = /^pnpm@(\d+\.\d+\.\d+)(?:\+sha\d+\.[0-9a-fA-F]+)?$/.exec(packageManager ?? '');
  return m ? m[1] : null;
}

/**
 * Whether an existing install can be kept. Both markers must match the
 * pin: the version (`.installed-version`) and the verified tarball hash
 * (`.installed-sha256`). An install from before the hash was pinned has no
 * hash marker, so it is fetched and verified again. Pass null for a
 * missing marker.
 */
export function installIsCurrent(versionMarker, hashMarker, version, sha256) {
  if (versionMarker == null || hashMarker == null) return false;
  return versionMarker.trim() === version && hashMarker.trim() === sha256;
}
