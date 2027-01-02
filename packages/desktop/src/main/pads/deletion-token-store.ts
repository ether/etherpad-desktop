import { z } from 'zod';
import { VersionedStore } from '../storage/versioned-store.js';

/**
 * Encrypts tokens before they reach disk. Backed by Electron's
 * `safeStorage` in the app (see `safeStorageCipher`), by a fake in tests.
 */
export type TokenCipher = {
  /** False when the OS gives us no real secret store: nothing is saved then. */
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string;
};

/** Most tokens kept per workspace. The oldest is dropped past this. */
export const MAX_TOKENS_PER_WORKSPACE = 1000;
const MAX_TOKEN_LENGTH = 256;
const MAX_PAD_ID_LENGTH = 1000;

/**
 * Etherpad issues 64 hex characters today. Accept any short printable
 * ASCII string so a future format still works, but nothing that could
 * be a page's attempt to stuff arbitrary data into the store.
 */
export function isPlausibleToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TOKEN_LENGTH &&
    /^[\x21-\x7e]+$/.test(value)
  );
}

const entrySchema = z.object({
  workspaceId: z.string().min(1),
  origin: z.string().min(1),
  padId: z.string().min(1).max(MAX_PAD_ID_LENGTH),
  /** base64 of the cipher's output. Never the plain token. */
  cipher: z.string().min(1),
  savedAt: z.number(),
});

const fileSchema = z.object({
  schemaVersion: z.literal(1),
  entries: z.array(entrySchema),
});

type Entry = z.infer<typeof entrySchema>;
type TokenFile = z.infer<typeof fileSchema>;

/**
 * Pad deletion tokens the app saved for the user, encrypted at rest.
 * A token is keyed by workspace, server origin and pad, and is only
 * handed back for that same triple: a workspace whose server address
 * changes does not offer the old server's tokens to the new one.
 */
export class DeletionTokenStore {
  private readonly inner: VersionedStore<TokenFile>;
  private state: TokenFile;
  /** Workspaces removed this run: a capture still in flight saves nothing for them. */
  private readonly removed = new Set<string>();

  constructor(
    file: string,
    private readonly cipher: TokenCipher,
    private readonly now: () => number = Date.now,
  ) {
    this.inner = new VersionedStore<TokenFile>({
      file,
      schema: fileSchema as z.ZodType<TokenFile>,
      defaults: () => ({ schemaVersion: 1, entries: [] }),
    });
    this.state = this.inner.read();
  }

  /** Whether `save` can work on this machine. */
  canSave(): boolean {
    try {
      return this.cipher.isAvailable();
    } catch {
      return false;
    }
  }

  /**
   * Returns false (and stores nothing) when the token can't be kept
   * encrypted, when the workspace was removed, or when `replace` is false
   * and a token is already kept for this pad.
   */
  save(
    workspaceId: string,
    origin: string,
    padId: string,
    token: string,
    opts: { replace?: boolean } = {},
  ): boolean {
    if (this.removed.has(workspaceId)) return false;
    if (opts.replace === false && this.state.entries.some((e) => same(e, workspaceId, origin, padId))) return false;
    if (!isPlausibleToken(token)) return false;
    if (padId.length === 0 || padId.length > MAX_PAD_ID_LENGTH) return false;
    if (!this.canSave()) return false;
    let cipher: string;
    try {
      cipher = this.cipher.encrypt(token).toString('base64');
    } catch {
      return false;
    }
    const others = this.state.entries.filter((e) => !same(e, workspaceId, origin, padId));
    const entry: Entry = { workspaceId, origin, padId, cipher, savedAt: this.now() };
    let entries = [...others, entry];
    const inWorkspace = entries.filter((e) => e.workspaceId === workspaceId);
    if (inWorkspace.length > MAX_TOKENS_PER_WORKSPACE) {
      const drop = new Set(
        [...inWorkspace]
          .sort((a, b) => a.savedAt - b.savedAt)
          .slice(0, inWorkspace.length - MAX_TOKENS_PER_WORKSPACE),
      );
      entries = entries.filter((e) => !drop.has(e));
    }
    const previous = this.state;
    this.state = { ...this.state, entries };
    try {
      this.inner.write(this.state);
    } catch {
      this.state = previous;
      return false;
    }
    return true;
  }

  get(workspaceId: string, origin: string, padId: string): string | null {
    const entry = this.state.entries.find((e) => same(e, workspaceId, origin, padId));
    if (!entry) return null;
    try {
      const token = this.cipher.decrypt(Buffer.from(entry.cipher, 'base64'));
      return isPlausibleToken(token) ? token : null;
    } catch {
      return null;
    }
  }

  forget(workspaceId: string, origin: string, padId: string): void {
    this.replace(this.state.entries.filter((e) => !same(e, workspaceId, origin, padId)));
  }

  forgetWorkspace(workspaceId: string): void {
    this.removed.add(workspaceId);
    this.replace(this.state.entries.filter((e) => e.workspaceId !== workspaceId));
  }

  /** Throws if the file can't be written; memory then still matches the file. */
  private replace(entries: Entry[]): void {
    if (entries.length === this.state.entries.length) return;
    const next = { ...this.state, entries };
    this.inner.write(next);
    this.state = next;
  }
}

function same(e: Entry, workspaceId: string, origin: string, padId: string): boolean {
  return e.workspaceId === workspaceId && e.origin === origin && e.padId === padId;
}

export type SafeStorageLike = {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
  getSelectedStorageBackend?: () => string;
  setUsePlainTextEncryption?: (use: boolean) => void;
};

/**
 * `TokenCipher` over Electron's `safeStorage`. On Linux, `basic_text`
 * means no keyring was found and Chromium would "encrypt" with a fixed,
 * public key: treat that as unavailable so the token is never kept in a
 * form anyone can read. `allowBasicText` exists for the e2e suite only,
 * which runs on CI machines that have no keyring.
 */
export function safeStorageCipher(
  safeStorage: SafeStorageLike,
  opts: { platform: NodeJS.Platform; allowBasicText?: boolean },
): TokenCipher {
  // Electron reports basic_text as unavailable until told to use it.
  if (opts.allowBasicText && opts.platform === 'linux') safeStorage.setUsePlainTextEncryption?.(true);
  return {
    isAvailable: () => {
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (opts.platform !== 'linux' || opts.allowBasicText) return true;
      const backend = safeStorage.getSelectedStorageBackend?.() ?? 'unknown';
      return backend !== 'basic_text' && backend !== 'unknown';
    },
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (cipher) => safeStorage.decryptString(cipher),
  };
}
