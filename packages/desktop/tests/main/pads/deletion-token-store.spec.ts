import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  DeletionTokenStore,
  MAX_TOKENS_PER_WORKSPACE,
  isPlausibleToken,
  safeStorageCipher,
  type TokenCipher,
} from '../../../src/main/pads/deletion-token-store';

const WS_A = '00000000-0000-4000-8000-000000000001';
const WS_B = '00000000-0000-4000-8000-000000000002';
const ORIGIN = 'https://pads.example.com';
const TOKEN = 'a'.repeat(32) + 'b'.repeat(32);

/** Reversible but never the plain text, so the file can be checked for leaks. */
function fakeCipher(available = true): TokenCipher {
  return {
    isAvailable: () => available,
    encrypt: (plain) => Buffer.from(`enc:${[...plain].reverse().join('')}`),
    decrypt: (cipher) => {
      const s = cipher.toString();
      if (!s.startsWith('enc:')) throw new Error('bad cipher');
      return [...s.slice(4)].reverse().join('');
    },
  };
}

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'epd-tokens-'));
  file = join(dir, 'deletion-tokens.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('DeletionTokenStore', () => {
  it('saves a token and returns it for the same workspace, origin and pad', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    expect(store.save(WS_A, ORIGIN, 'notes', TOKEN)).toBe(true);
    expect(store.get(WS_A, ORIGIN, 'notes')).toBe(TOKEN);
  });

  it('never writes the plain token to disk, and keeps the file owner-only', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    store.save(WS_A, ORIGIN, 'notes', TOKEN);
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain(TOKEN);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('survives a restart', () => {
    new DeletionTokenStore(file, fakeCipher()).save(WS_A, ORIGIN, 'notes', TOKEN);
    expect(new DeletionTokenStore(file, fakeCipher()).get(WS_A, ORIGIN, 'notes')).toBe(TOKEN);
  });

  it('does not hand a token to another workspace, origin or pad', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    store.save(WS_A, ORIGIN, 'notes', TOKEN);
    expect(store.get(WS_B, ORIGIN, 'notes')).toBeNull();
    expect(store.get(WS_A, 'https://other.example.com', 'notes')).toBeNull();
    expect(store.get(WS_A, 'http://pads.example.com', 'notes')).toBeNull();
    expect(store.get(WS_A, ORIGIN, 'other')).toBeNull();
  });

  it('stores nothing when the OS has no secret store', () => {
    const store = new DeletionTokenStore(file, fakeCipher(false));
    expect(store.canSave()).toBe(false);
    expect(store.save(WS_A, ORIGIN, 'notes', TOKEN)).toBe(false);
    expect(store.get(WS_A, ORIGIN, 'notes')).toBeNull();
  });

  it('stores nothing when encryption throws', () => {
    const cipher = { ...fakeCipher(), encrypt: () => { throw new Error('locked'); } };
    const store = new DeletionTokenStore(file, cipher);
    expect(store.save(WS_A, ORIGIN, 'notes', TOKEN)).toBe(false);
    expect(store.get(WS_A, ORIGIN, 'notes')).toBeNull();
  });

  it('returns null, not garbage, when a stored token cannot be decrypted', () => {
    new DeletionTokenStore(file, fakeCipher()).save(WS_A, ORIGIN, 'notes', TOKEN);
    const broken = { ...fakeCipher(), decrypt: () => { throw new Error('key changed'); } };
    expect(new DeletionTokenStore(file, broken).get(WS_A, ORIGIN, 'notes')).toBeNull();
  });

  it('rejects values that are not plausible tokens', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    expect(store.save(WS_A, ORIGIN, 'notes', '')).toBe(false);
    expect(store.save(WS_A, ORIGIN, 'notes', 'has space')).toBe(false);
    expect(store.save(WS_A, ORIGIN, 'notes', 'x'.repeat(257))).toBe(false);
    expect(store.save(WS_A, ORIGIN, '', TOKEN)).toBe(false);
    expect(isPlausibleToken(TOKEN)).toBe(true);
    expect(isPlausibleToken(42)).toBe(false);
  });

  it('replaces the token for a pad instead of keeping two', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    store.save(WS_A, ORIGIN, 'notes', TOKEN);
    store.save(WS_A, ORIGIN, 'notes', 'c'.repeat(64));
    expect(store.get(WS_A, ORIGIN, 'notes')).toBe('c'.repeat(64));
    expect(JSON.parse(readFileSync(file, 'utf8')).entries).toHaveLength(1);
  });

  it('forgets one pad, or a whole workspace', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    store.save(WS_A, ORIGIN, 'one', TOKEN);
    store.save(WS_A, ORIGIN, 'two', TOKEN);
    store.save(WS_B, ORIGIN, 'one', TOKEN);
    store.forget(WS_A, ORIGIN, 'one');
    expect(store.get(WS_A, ORIGIN, 'one')).toBeNull();
    expect(store.get(WS_A, ORIGIN, 'two')).toBe(TOKEN);
    store.forgetWorkspace(WS_A);
    expect(store.get(WS_A, ORIGIN, 'two')).toBeNull();
    expect(store.get(WS_B, ORIGIN, 'one')).toBe(TOKEN);
    expect(new DeletionTokenStore(file, fakeCipher()).get(WS_A, ORIGIN, 'two')).toBeNull();
  });

  it('keeps memory in step with the file when a removal cannot be written', () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const store = new DeletionTokenStore(file, fakeCipher());
    store.save(WS_A, ORIGIN, 'notes', TOKEN);
    chmodSync(dir, 0o500);
    try {
      expect(() => store.forget(WS_A, ORIGIN, 'notes')).toThrow();
      expect(() => store.forgetWorkspace(WS_A)).toThrow();
      expect(store.get(WS_A, ORIGIN, 'notes')).toBe(TOKEN);
    } finally {
      chmodSync(dir, 0o700);
    }
    store.forget(WS_A, ORIGIN, 'notes');
    expect(store.get(WS_A, ORIGIN, 'notes')).toBeNull();
    expect(new DeletionTokenStore(file, fakeCipher()).get(WS_A, ORIGIN, 'notes')).toBeNull();
  });

  it('drops the oldest token once a workspace holds too many', () => {
    let t = 0;
    const store = new DeletionTokenStore(file, fakeCipher(), () => ++t);
    for (let i = 0; i <= MAX_TOKENS_PER_WORKSPACE; i++) store.save(WS_A, ORIGIN, `p${i}`, TOKEN);
    store.save(WS_B, ORIGIN, 'keep', TOKEN);
    expect(store.get(WS_A, ORIGIN, 'p0')).toBeNull();
    expect(store.get(WS_A, ORIGIN, 'p1')).toBe(TOKEN);
    expect(store.get(WS_A, ORIGIN, `p${MAX_TOKENS_PER_WORKSPACE}`)).toBe(TOKEN);
    expect(store.get(WS_B, ORIGIN, 'keep')).toBe(TOKEN);
  });
});

describe('safeStorageCipher', () => {
  const safe = (backend: string, available = true) => ({
    isEncryptionAvailable: () => available,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
    getSelectedStorageBackend: () => backend,
  });

  it('refuses Linux basic_text, which is not real encryption', () => {
    expect(safeStorageCipher(safe('basic_text'), { platform: 'linux' }).isAvailable()).toBe(false);
    expect(safeStorageCipher(safe('unknown'), { platform: 'linux' }).isAvailable()).toBe(false);
  });

  it('accepts a Linux keyring backend', () => {
    expect(safeStorageCipher(safe('gnome_libsecret'), { platform: 'linux' }).isAvailable()).toBe(true);
    expect(safeStorageCipher(safe('kwallet6'), { platform: 'linux' }).isAvailable()).toBe(true);
  });

  it('accepts macOS and Windows when encryption is available', () => {
    expect(safeStorageCipher(safe('unknown'), { platform: 'darwin' }).isAvailable()).toBe(true);
    expect(safeStorageCipher(safe('unknown'), { platform: 'win32' }).isAvailable()).toBe(true);
    expect(safeStorageCipher(safe('unknown', false), { platform: 'win32' }).isAvailable()).toBe(false);
  });

  it('allows basic_text only when asked (e2e)', () => {
    expect(safeStorageCipher(safe('basic_text'), { platform: 'linux', allowBasicText: true }).isAvailable()).toBe(true);
  });
});

describe('DeletionTokenStore, captures', () => {
  it('does not overwrite a kept token when asked not to replace it', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    expect(store.save(WS_A, ORIGIN, 'notes', TOKEN)).toBe(true);
    expect(store.save(WS_A, ORIGIN, 'notes', 'c'.repeat(64), { replace: false })).toBe(false);
    expect(store.get(WS_A, ORIGIN, 'notes')).toBe(TOKEN);
    // A pad with no token yet is still saved.
    expect(store.save(WS_A, ORIGIN, 'other', 'c'.repeat(64), { replace: false })).toBe(true);
  });

  it('saves nothing for a workspace removed while a capture was in flight', () => {
    const store = new DeletionTokenStore(file, fakeCipher());
    store.forgetWorkspace(WS_A);
    expect(store.save(WS_A, ORIGIN, 'notes', TOKEN)).toBe(false);
    expect(store.get(WS_A, ORIGIN, 'notes')).toBeNull();
    expect(new DeletionTokenStore(file, fakeCipher()).get(WS_A, ORIGIN, 'notes')).toBeNull();
    expect(store.save(WS_B, ORIGIN, 'notes', TOKEN)).toBe(true);
  });
});
