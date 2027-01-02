/**
 * Saves a pad's deletion token for the user instead of asking them to copy
 * it out of Etherpad's "Save your pad deletion token" dialog, and hands it
 * back when they delete that pad.
 *
 * Etherpad core (3.0 and later) shows the one-time token in
 * `#deletiontoken-modal` when the pad's creator first opens it. The app
 * needs no core change and gives pad pages no new API: main runs small
 * scripts in an isolated world of the pad view's main frame, which sees the
 * page's DOM but none of its JavaScript. They
 *
 *   1. wait for the dialog to open with a token, hide it at once, and
 *      return the token. Main stores it encrypted; only if that worked is
 *      the dialog's own "I've saved it" button clicked. If it did not (no
 *      OS keyring, say) the dialog is shown after all.
 *   2. fill core's "Delete with token" field with the stored token when the
 *      user opens that section, so core's own delete flow uses it.
 *   3. wait for core's "this pad was deleted" notice and forget the token.
 *
 * A server without the dialog (older core, or `suppressPadDeletionTokenModal`)
 * just keeps its own behaviour. The token is only read from, and only
 * written into, the main frame of a pad view whose page is on the origin the
 * view was opened for, and it is keyed by workspace, origin and pad.
 */
import { isPlausibleToken } from './deletion-token-store.js';

/** Isolated world for these scripts. 0 is the page's own world. */
export const DELETION_TOKEN_WORLD_ID = 1207;
/** How long a page load may take to show the dialog before we stop watching. */
export const CAPTURE_TIMEOUT_MS = 120_000;

export type TokenStoreLike = {
  save(workspaceId: string, origin: string, padId: string, token: string): boolean;
  get(workspaceId: string, origin: string, padId: string): string | null;
  forget(workspaceId: string, origin: string, padId: string): void;
};

export type BridgedWebContents = {
  getURL(): string;
  on(event: 'dom-ready', listener: () => void): void;
  executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[]): Promise<unknown>;
};

export type DeletionTokenBridgeDeps = {
  workspaceId: string;
  /** The origin the view may be on, read at event time (see PadViewRegistry). */
  allowedOrigin: () => string | null;
  store: TokenStoreLike;
  log?: { info(msg: string, meta?: Record<string, unknown>): void; warn(msg: string, meta?: Record<string, unknown>): void };
  captureTimeoutMs?: number;
};

type PageIdentity = { origin: string; padId: string };

/** The pad a pad-page URL shows: the segment after the last `/p/`. */
export function padIdFromPath(pathname: string): string | null {
  const m = /\/p\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try {
    const id = decodeURIComponent(m[1]!);
    return id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

export function identifyPage(url: string, allowedOrigin: string | null): PageIdentity | null {
  if (!allowedOrigin) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== allowedOrigin) return null;
  const padId = padIdFromPath(u.pathname);
  return padId ? { origin: u.origin, padId } : null;
}

// Every script reports `location` as the isolated world sees it. The page
// cannot redefine that, so main knows which document a result came from.
const WHERE = 'const where = { origin: location.origin, path: location.pathname };';

export function captureScript(timeoutMs: number): string {
  return `(() => new Promise((resolve) => {
  ${WHERE}
  const modal = document.getElementById('deletiontoken-modal');
  const input = document.getElementById('deletiontoken-value');
  const ack = document.getElementById('deletiontoken-ack');
  if (!modal || !input || !ack) { resolve({ ...where, kind: 'none' }); return; }
  let done = false;
  let timer = 0;
  const finish = (result) => {
    if (done) return;
    done = true;
    obs.disconnect();
    clearTimeout(timer);
    resolve({ ...where, ...result });
  };
  const check = () => {
    if (done || modal.hidden) return;
    const token = input.value;
    if (!token) return;
    // Hidden before the browser paints: the user never sees the dialog
    // unless saving fails and main asks for it to be shown.
    modal.style.setProperty('display', 'none', 'important');
    finish({ kind: 'token', token });
  };
  const obs = new MutationObserver(check);
  obs.observe(modal, { attributes: true, attributeFilter: ['hidden', 'class'] });
  timer = setTimeout(() => finish({ kind: 'none' }), ${Math.max(0, Math.floor(timeoutMs))});
  check();
}))()`;
}

/** Saving worked: let core close its dialog as if the user had confirmed. */
export const ACK_SCRIPT = `(() => {
  const modal = document.getElementById('deletiontoken-modal');
  const ack = document.getElementById('deletiontoken-ack');
  if (ack) ack.click();
  if (modal) modal.style.removeProperty('display');
  return true;
})()`;

/** Saving failed: show core's dialog so the user can copy the token. */
export const REVEAL_SCRIPT = `(() => {
  const modal = document.getElementById('deletiontoken-modal');
  if (modal) modal.style.removeProperty('display');
  return true;
})()`;

// Core marks the notice `visible` and, in the same task, may move the
// `visible` class on to another notice (disconnecting makes it show
// "reconnecting"). The observer only runs after that task, so it also
// looks at each record's old value to see that `visible` was set.
export const DELETED_WATCH_SCRIPT = `(() => new Promise((resolve) => {
  ${WHERE}
  const notice = document.querySelector('#connectivity .deleted');
  if (!notice) { resolve({ ...where, kind: 'none' }); return; }
  const wasVisible = (v) => typeof v === 'string' && v.split(/\\s+/).includes('visible');
  const check = (records) => {
    const seen = notice.classList.contains('visible') || records.some((r) => wasVisible(r.oldValue));
    if (!seen) return;
    obs.disconnect();
    resolve({ ...where, kind: 'deleted' });
  };
  const obs = new MutationObserver(check);
  obs.observe(notice, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  check([]);
}))()`;

export function fillScript(expectedOrigin: string, token: string): string {
  return `((expectedOrigin, token) => {
  if (location.origin !== expectedOrigin) return false;
  const details = document.getElementById('delete-pad-with-token');
  const input = document.getElementById('delete-pad-token-input');
  if (!details || !input) return false;
  // Only once the user opens "Delete with token", and never over what they typed.
  const fill = () => { if (details.open && !input.value) input.value = token; };
  details.addEventListener('toggle', fill);
  fill();
  return true;
})(${JSON.stringify(expectedOrigin)}, ${JSON.stringify(token)})`;
}

type ScriptResult = { origin?: unknown; path?: unknown; kind?: unknown; token?: unknown };

function asResult(v: unknown): ScriptResult {
  return typeof v === 'object' && v !== null ? (v as ScriptResult) : {};
}

/** Wire one pad view. Call before its first load. */
export function attachDeletionTokenBridge(wc: BridgedWebContents, deps: DeletionTokenBridgeDeps): void {
  let generation = 0;
  const run = (code: string) => wc.executeJavaScriptInIsolatedWorld(DELETION_TOKEN_WORLD_ID, [{ code }]);

  wc.on('dom-ready', () => {
    const gen = ++generation;
    const page = identifyPage(wc.getURL(), deps.allowedOrigin());
    if (!page) return;

    // A result counts only if it came from this very document, which is
    // still on the origin the view is allowed, and still this pad.
    const fromThisPage = (r: ScriptResult): boolean =>
      gen === generation &&
      r.origin === page.origin &&
      r.origin === deps.allowedOrigin() &&
      typeof r.path === 'string' &&
      padIdFromPath(r.path) === page.padId;

    void run(captureScript(deps.captureTimeoutMs ?? CAPTURE_TIMEOUT_MS))
      .then(async (raw) => {
        const r = asResult(raw);
        if (r.kind !== 'token') return;
        if (!fromThisPage(r) || !isPlausibleToken(r.token)) {
          // Not ours to keep; make sure the user still sees the dialog.
          if (gen === generation) await run(REVEAL_SCRIPT);
          return;
        }
        const saved = deps.store.save(deps.workspaceId, page.origin, page.padId, r.token);
        if (gen !== generation) return;
        if (saved) {
          deps.log?.info('saved pad deletion token');
          await run(ACK_SCRIPT);
          // The user may delete the pad before ever reloading it.
          if (gen === generation) await run(fillScript(page.origin, r.token));
        } else {
          deps.log?.warn('could not save pad deletion token; showing the dialog');
          await run(REVEAL_SCRIPT);
        }
      })
      .catch(() => {
        /* the page went away */
      });

    void run(DELETED_WATCH_SCRIPT)
      .then((raw) => {
        const r = asResult(raw);
        if (r.kind !== 'deleted') return;
        // Checked against this document only, not the generation: core
        // starts navigating away right after the notice.
        if (r.origin !== page.origin || typeof r.path !== 'string' || padIdFromPath(r.path) !== page.padId) return;
        deps.store.forget(deps.workspaceId, page.origin, page.padId);
      })
      .catch(() => {
        /* the page went away */
      });

    const token = deps.store.get(deps.workspaceId, page.origin, page.padId);
    if (token) {
      void run(fillScript(page.origin, token)).catch(() => {
        /* the page went away */
      });
    }
  });
}
