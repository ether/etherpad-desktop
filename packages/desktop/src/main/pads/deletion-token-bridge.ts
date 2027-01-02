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
 * view was opened for, and it is keyed by workspace, origin plus the
 * workspace's base path, and pad.
 */
import { isPlausibleToken } from './deletion-token-store.js';

/** Isolated world for these scripts. 0 is the page's own world. */
export const DELETION_TOKEN_WORLD_ID = 1207;
/** How long a page load may take to show the dialog before we stop watching. */
export const CAPTURE_TIMEOUT_MS = 120_000;

export type TokenStoreLike = {
  save(workspaceId: string, origin: string, padId: string, token: string, opts?: { replace?: boolean }): boolean;
  get(workspaceId: string, origin: string, padId: string): string | null;
  forget(workspaceId: string, origin: string, padId: string): void;
};

export type BridgedWebContents = {
  on(event: 'dom-ready', listener: () => void): void;
  /** Main-frame, cross-document navigations only (not pushState/replaceState). */
  on(event: 'did-navigate', listener: (event: unknown, url: string) => void): void;
  executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[]): Promise<unknown>;
};

export type DeletionTokenBridgeDeps = {
  workspaceId: string;
  /** The origin the view may be on, read at event time (see PadViewRegistry). */
  allowedOrigin: () => string | null;
  /**
   * Path of the workspace's server URL, without a trailing slash ('' at
   * the root; see `basePathOf`). Only `<basePath>/p/<pad>` is a pad page,
   * and tokens are keyed by origin plus this path.
   */
  basePath?: string;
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

/** The workspace base path of a server URL: its path without trailing slashes. */
export function basePathOf(serverUrl: string): string {
  try {
    return new URL(serverUrl).pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** The pad at `<basePath>/p/<pad>`, or null for any other path. */
export function padIdUnder(basePath: string, pathname: string): string | null {
  const prefix = `${basePath}/p/`;
  if (!pathname.startsWith(prefix)) return null;
  return padIdFromPath(pathname.slice(basePath.length));
}

export function identifyPage(url: string, allowedOrigin: string | null, basePath = ''): PageIdentity | null {
  if (!allowedOrigin) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== allowedOrigin) return null;
  const padId = padIdUnder(basePath, u.pathname);
  return padId ? { origin: u.origin, padId } : null;
}

// Every script reports the URL the document was loaded from, taken from
// its navigation timing entry. `location` is not used: the page can change
// it with history.replaceState without loading a new document. The entry
// can't be changed, and this world's `performance` is not the page's. No
// entry means no answer.
const DOC_URL = `(() => {
  try {
    const u = new URL(performance.getEntriesByType('navigation')[0].name);
    return { origin: u.origin, path: u.pathname };
  } catch {
    return { origin: null, path: null };
  }
})()`;
const WHERE = `const where = ${DOC_URL};`;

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

/**
 * Wraps `body` so it only runs in the document main expects: on
 * `origin`, showing `padId`. The view may have moved to another pad on
 * the same origin between a result and the script that acts on it.
 */
function onPad(origin: string, basePath: string, padId: string, body: string): string {
  return `((expectedOrigin, base, expectedPad) => {
  const doc = ${DOC_URL};
  const prefix = base + '/p/';
  const m = typeof doc.path === 'string' && doc.path.startsWith(prefix)
    ? new RegExp('^([^/]+)/?$').exec(doc.path.slice(prefix.length))
    : null;
  let pad = null;
  try { pad = m ? decodeURIComponent(m[1]) : null; } catch { pad = null; }
  if (doc.origin !== expectedOrigin || pad !== expectedPad) return false;
  ${body}
})(${JSON.stringify(origin)}, ${JSON.stringify(basePath)}, ${JSON.stringify(padId)})`;
}

/** Saving worked: let core close its dialog as if the user had confirmed. */
export function ackScript(origin: string, basePath: string, padId: string): string {
  return onPad(
    origin,
    basePath,
    padId,
    `const modal = document.getElementById('deletiontoken-modal');
  const ack = document.getElementById('deletiontoken-ack');
  // Only the dialog this bridge hid, never one the user can see.
  if (!modal || !ack || modal.style.display !== 'none') return false;
  ack.click();
  modal.style.removeProperty('display');
  return true;`,
  );
}

/** Saving failed: show core's dialog so the user can copy the token. */
export function revealScript(origin: string, basePath: string, padId: string): string {
  return onPad(
    origin,
    basePath,
    padId,
    `const modal = document.getElementById('deletiontoken-modal');
  if (modal) modal.style.removeProperty('display');
  return true;`,
  );
}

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

/** How soon after the user's click on "Delete with token" it must open. */
export const FILL_GESTURE_MS = 1000;

/**
 * Fills "Delete with token" only when the user opens it themselves: a
 * trusted click on its summary (mouse, or Enter/Space on it), then a
 * trusted `toggle` to open. A `toggle` alone is not enough, as the browser
 * also fires a trusted one when a script sets `details.open`. A page that
 * ships the section open, fires a synthetic event or calls `click()` gets
 * nothing. Never over what the user typed.
 */
export function fillScript(origin: string, basePath: string, padId: string, token: string): string {
  return onPad(
    origin,
    basePath,
    padId,
    `const token = ${JSON.stringify(token)};
  const details = document.getElementById('delete-pad-with-token');
  const input = document.getElementById('delete-pad-token-input');
  const summary = details ? details.querySelector(':scope > summary') : null;
  if (!details || !input || !summary) return false;
  let clickedAt = -Infinity;
  summary.addEventListener('click', (e) => { if (e.isTrusted) clickedAt = performance.now(); }, true);
  details.addEventListener('toggle', (e) => {
    const byUser = e.isTrusted && performance.now() - clickedAt < ${FILL_GESTURE_MS};
    clickedAt = -Infinity;
    if (byUser && details.open && !input.value) input.value = token;
  });
  return true;`,
  );
}

type ScriptResult = { origin?: unknown; path?: unknown; kind?: unknown; token?: unknown };

function asResult(v: unknown): ScriptResult {
  return typeof v === 'object' && v !== null ? (v as ScriptResult) : {};
}

/** Wire one pad view. Call before its first load. */
export function attachDeletionTokenBridge(wc: BridgedWebContents, deps: DeletionTokenBridgeDeps): void {
  let generation = 0;
  // The URL of the document the view last loaded, as main saw it. Not
  // wc.getURL(): the page can change that with history.replaceState.
  let documentUrl = '';
  const basePath = deps.basePath ?? '';
  const run = (code: string) => wc.executeJavaScriptInIsolatedWorld(DELETION_TOKEN_WORLD_ID, [{ code }]);

  wc.on('did-navigate', (_event, url) => {
    documentUrl = typeof url === 'string' ? url : '';
  });

  wc.on('dom-ready', () => {
    const gen = ++generation;
    const page = identifyPage(documentUrl, deps.allowedOrigin(), basePath);
    if (!page) return;
    // Tokens are keyed by origin and base path, so two Etherpads on one
    // origin never share an entry.
    const server = page.origin + basePath;

    // A result counts only if it came from this very document, which is
    // still on the origin the view is allowed, and still this pad.
    const fromThisPage = (r: ScriptResult): boolean =>
      gen === generation &&
      r.origin === page.origin &&
      r.origin === deps.allowedOrigin() &&
      typeof r.path === 'string' &&
      padIdUnder(basePath, r.path) === page.padId;

    void run(captureScript(deps.captureTimeoutMs ?? CAPTURE_TIMEOUT_MS))
      .then(async (raw) => {
        const r = asResult(raw);
        if (r.kind !== 'token') return;
        if (!fromThisPage(r) || !isPlausibleToken(r.token)) {
          // Not ours to keep; make sure the user still sees the dialog.
          if (gen === generation && typeof r.origin === 'string' && typeof r.path === 'string') {
            const pad = padIdUnder(basePath, r.path);
            if (pad) await run(revealScript(r.origin, basePath, pad));
          }
          return;
        }
        // Never over a token already kept for this pad: core shows the
        // dialog once, so a second one is as likely a page's forgery.
        const saved = deps.store.save(deps.workspaceId, server, page.padId, r.token, { replace: false });
        if (gen !== generation) return;
        if (saved) {
          deps.log?.info('saved pad deletion token');
          await run(ackScript(page.origin, basePath, page.padId));
          // The user may delete the pad before ever reloading it.
          if (gen === generation) await run(fillScript(page.origin, basePath, page.padId, r.token));
        } else {
          deps.log?.warn('could not save pad deletion token; showing the dialog');
          await run(revealScript(page.origin, basePath, page.padId));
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
        if (r.origin !== page.origin || typeof r.path !== 'string' || padIdUnder(basePath, r.path) !== page.padId) return;
        try {
          deps.store.forget(deps.workspaceId, server, page.padId);
        } catch {
          // The token stays on disk; the next "deleted" notice retries.
          deps.log?.warn('could not forget a deleted pad\'s deletion token');
        }
      })
      .catch(() => {
        /* the page went away */
      });

    const token = deps.store.get(deps.workspaceId, server, page.padId);
    if (token) {
      void run(fillScript(page.origin, basePath, page.padId, token)).catch(() => {
        /* the page went away */
      });
    }
  });
}
