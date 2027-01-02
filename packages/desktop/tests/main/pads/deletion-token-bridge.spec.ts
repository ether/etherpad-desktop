import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import {
  attachDeletionTokenBridge,
  identifyPage,
  padIdFromPath,
  type TokenStoreLike,
} from '../../../src/main/pads/deletion-token-bridge';

const WS = 'ws-1';
const ORIGIN = 'https://pads.example.com';
const TOKEN = 'f'.repeat(64);

/** The parts of Etherpad core's pad.html the bridge relies on (core 3.x). */
const CORE_DOM = `<!doctype html><html><body>
  <details id="delete-pad-with-token"><summary>Delete with token</summary>
    <input type="password" id="delete-pad-token-input"></details>
  <div id="connectivity"><div class="deleted"><h1>This pad was deleted.</h1></div></div>
  <div id="deletiontoken-modal" class="popup" role="dialog" hidden>
    <h1>Save your pad deletion token</h1>
    <input type="text" id="deletiontoken-value" readonly>
    <button id="deletiontoken-ack" type="button">I've saved it</button>
  </div>
</body></html>`;

function page(url = `${ORIGIN}/p/notes`, html = CORE_DOM) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  // jsdom has no navigation timing entry: give the document the one
  // Chromium does, naming the URL it was loaded from.
  (dom.window.performance as unknown as { getEntriesByType: (t: string) => unknown[] }).getEntriesByType = (t) =>
    t === 'navigation' ? [{ name: url }] : [];
  const doc = dom.window.document;
  const modal = doc.getElementById('deletiontoken-modal') as HTMLElement | null;
  const acks = { count: 0 };
  // What core's showDeletionTokenModalIfPresent / ack handler do.
  doc.getElementById('deletiontoken-ack')?.addEventListener('click', () => {
    acks.count++;
    (doc.getElementById('deletiontoken-value') as HTMLInputElement).value = '';
    modal!.hidden = true;
    modal!.classList.remove('popup-show');
  });
  const showToken = (token: string) => {
    (doc.getElementById('deletiontoken-value') as HTMLInputElement).value = token;
    modal!.hidden = false;
    modal!.classList.add('popup-show');
  };
  return { dom, doc, modal, acks, showToken };
}

function fakeView(getDom: () => JSDOM) {
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
  const wc = {
    getURL: () => getDom().window.location.href,
    on: (event: string, l: (...args: unknown[]) => void) => {
      (listeners[event] ??= []).push(l);
    },
    executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, scripts: { code: string }[]) =>
      getDom().window.eval(scripts[0]!.code),
    ),
  };
  // A real load: main sees did-navigate with the URL the document was
  // loaded from, then dom-ready.
  const loadUrl = () =>
    (getDom().window.performance as unknown as { getEntriesByType: (t: string) => Array<{ name: string }> })
      .getEntriesByType('navigation')[0]!.name;
  return {
    wc,
    navigated: (url: string) => listeners['did-navigate']?.forEach((l) => l({}, url)),
    domReady: () => {
      listeners['did-navigate']?.forEach((l) => l({}, loadUrl()));
      listeners['dom-ready']?.forEach((l) => l());
    },
    /** dom-ready without a did-navigate before it. */
    domReadyOnly: () => listeners['dom-ready']?.forEach((l) => l()),
  };
}

// jsdom's own event helper, the only way to make an event with isTrusted
// true, as a real mouse click or key press would.
const jsdomRequire = createRequire(import.meta.url);
const { fireAnEvent } = jsdomRequire('jsdom/lib/jsdom/living/helpers/events.js') as {
  fireAnEvent: (type: string, target: unknown, iface?: unknown, init?: Record<string, unknown>) => boolean;
};
const { implForWrapper } = jsdomRequire('jsdom/lib/generated/idl/utils.js') as {
  implForWrapper: (wrapper: unknown) => unknown;
};
const trustedClick = (el: Element | null) =>
  fireAnEvent('click', implForWrapper(el), undefined, { bubbles: true, cancelable: true });

/** The user clicks "Delete with token" open: a trusted click, then core's <details> opens. */
async function userOpens(details: HTMLDetailsElement) {
  trustedClick(details.querySelector('summary'));
  details.open = true;
  await flush();
}

/** The user clicks it closed again. */
async function userCloses(details: HTMLDetailsElement) {
  trustedClick(details.querySelector('summary'));
  details.open = false;
  await flush();
}

function memoryStore(canSave = true) {
  const m = new Map<string, string>();
  const key = (w: string, o: string, p: string) => `${w}|${o}|${p}`;
  const store: TokenStoreLike & { map: Map<string, string> } = {
    map: m,
    save: vi.fn((w, o, p, t) => {
      if (!canSave) return false;
      m.set(key(w, o, p), t);
      return true;
    }),
    get: (w, o, p) => m.get(key(w, o, p)) ?? null,
    forget: vi.fn((w, o, p) => void m.delete(key(w, o, p))),
  };
  return store;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('padIdFromPath / identifyPage', () => {
  it('reads the pad from /p/<pad>, also under a base path', () => {
    expect(padIdFromPath('/p/notes')).toBe('notes');
    expect(padIdFromPath('/etherpad/p/my%20pad')).toBe('my pad');
    expect(padIdFromPath('/p/notes/timeslider')).toBeNull();
    expect(padIdFromPath('/')).toBeNull();
    expect(padIdFromPath('/p/%E0%A4%A')).toBeNull();
  });

  it('only identifies pages on the allowed origin', () => {
    expect(identifyPage(`${ORIGIN}/p/notes`, ORIGIN)).toEqual({ origin: ORIGIN, padId: 'notes' });
    expect(identifyPage('https://evil.example/p/notes', ORIGIN)).toBeNull();
    expect(identifyPage(`${ORIGIN}/p/notes`, null)).toBeNull();
  });
});

describe('attachDeletionTokenBridge', () => {
  it('saves the token, closes core\'s dialog without it ever showing, and keys it to this pad', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    p.showToken(TOKEN);
    // Hidden synchronously by the observer, before any paint.
    await Promise.resolve();
    expect(p.modal!.style.display).toBe('none');
    await flush();
    await flush();
    expect(store.get(WS, ORIGIN, 'notes')).toBe(TOKEN);
    expect(p.acks.count).toBe(1);
    expect(p.modal!.hidden).toBe(true);
    expect(p.modal!.style.display).toBe('');
  });

  it('fills "Delete with token" on the same visit the token was saved', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store: memoryStore() });
    domReady();
    p.showToken(TOKEN);
    await flush();
    await flush();
    const details = p.doc.getElementById('delete-pad-with-token') as HTMLDetailsElement;
    await userOpens(details);
    expect((p.doc.getElementById('delete-pad-token-input') as HTMLInputElement).value).toBe(TOKEN);
  });

  it('does not confirm or fill another pad the view moved to before the save finished', async () => {
    let p = page();
    const other = page(`${ORIGIN}/p/other`);
    other.showToken('e'.repeat(64));
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    const realSave = store.save;
    // The view moves on to /p/other (same origin) while the token is saved.
    store.save = vi.fn((...args: Parameters<TokenStoreLike['save']>) => {
      const ok = realSave(...args);
      p = other;
      return ok;
    });
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    const first = p;
    first.showToken(TOKEN);
    await flush();
    await flush();
    expect(store.get(WS, ORIGIN, 'notes')).toBe(TOKEN);
    // The other pad's dialog is left alone and its field gets no token.
    expect(other.acks.count).toBe(0);
    expect(other.modal!.hidden).toBe(false);
    const details = other.doc.getElementById('delete-pad-with-token') as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new other.dom.window.Event('toggle'));
    expect((other.doc.getElementById('delete-pad-token-input') as HTMLInputElement).value).toBe('');
  });

  it('logs, and does not throw, when forgetting a deleted pad\'s token fails', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.forget = vi.fn(() => {
      throw new Error('disk full');
    });
    const log = { info: vi.fn(), warn: vi.fn() };
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store, log });
    domReady();
    await flush();
    p.doc.querySelector('#connectivity .deleted')!.classList.add('visible');
    await flush();
    await flush();
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('also catches a dialog that was already open when the script ran', async () => {
    const p = page();
    p.showToken(TOKEN);
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    await flush();
    expect(store.get(WS, ORIGIN, 'notes')).toBe(TOKEN);
    expect(p.acks.count).toBe(1);
  });

  it('shows core\'s dialog after all when the token cannot be saved', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore(false);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    p.showToken(TOKEN);
    await flush();
    await flush();
    expect(p.acks.count).toBe(0);
    expect(p.modal!.hidden).toBe(false);
    expect(p.modal!.style.display).toBe('');
    expect((p.doc.getElementById('deletiontoken-value') as HTMLInputElement).value).toBe(TOKEN);
  });

  it('does nothing on a page of another origin', async () => {
    const p = page('https://evil.example/p/notes');
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    p.showToken(TOKEN);
    await flush();
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(p.modal!.hidden).toBe(false);
  });

  it('does not keep a token from a document the view has since left', async () => {
    let p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    const first = p;
    p = page(`${ORIGIN}/p/other`);
    domReady();
    first.showToken(TOKEN);
    await flush();
    await flush();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('leaves a server without the dialog alone (older core)', async () => {
    const p = page(`${ORIGIN}/p/notes`, '<!doctype html><body>pad</body>');
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('fills "Delete with token" with the saved token once the user opens it, never over their input', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|notes`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    const input = p.doc.getElementById('delete-pad-token-input') as HTMLInputElement;
    const details = p.doc.getElementById('delete-pad-with-token') as HTMLDetailsElement;
    expect(input.value).toBe('');
    await userOpens(details);
    expect(input.value).toBe(TOKEN);

    input.value = 'typed-by-user';
    await userCloses(details);
    await userOpens(details);
    expect(input.value).toBe('typed-by-user');
  });

  it('does not fill a token saved for another pad, workspace or origin', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|other`, TOKEN);
    store.map.set(`ws-2|${ORIGIN}|notes`, TOKEN);
    store.map.set(`${WS}|https://other.example|notes`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    const details = p.doc.getElementById('delete-pad-with-token') as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new p.dom.window.Event('toggle'));
    expect((p.doc.getElementById('delete-pad-token-input') as HTMLInputElement).value).toBe('');
  });

  it('forgets the token even when core moves the notice on in the same task', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|notes`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    // What core 3.x does: show "deleted", then disconnecting shows "reconnecting".
    const notice = p.doc.querySelector('#connectivity .deleted')!;
    notice.classList.add('visible');
    notice.classList.remove('visible');
    await flush();
    await flush();
    expect(store.get(WS, ORIGIN, 'notes')).toBeNull();
  });

  it('does not forget the token for other notices', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|notes`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    p.doc.querySelector('#connectivity .deleted')!.classList.add('other');
    await flush();
    expect(store.get(WS, ORIGIN, 'notes')).toBe(TOKEN);
  });

  it('forgets the token once core says the pad was deleted', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|notes`, TOKEN);
    store.map.set(`${WS}|${ORIGIN}|keep`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    expect(store.forget).not.toHaveBeenCalled();
    p.doc.querySelector('#connectivity .deleted')!.classList.add('visible');
    await flush();
    await flush();
    expect(store.forget).toHaveBeenCalledWith(WS, ORIGIN, 'notes');
    expect(store.get(WS, ORIGIN, 'notes')).toBeNull();
    expect(store.get(WS, ORIGIN, 'keep')).toBe(TOKEN);
  });
});

describe('attachDeletionTokenBridge, pages that try to get a token', () => {
  const inputOf = (p: ReturnType<typeof page>) => p.doc.getElementById('delete-pad-token-input') as HTMLInputElement;
  const detailsOf = (p: ReturnType<typeof page>) => p.doc.getElementById('delete-pad-with-token') as HTMLDetailsElement;
  const OPEN_DOM = CORE_DOM.replace('<details id="delete-pad-with-token">', '<details id="delete-pad-with-token" open>');

  it('gives nothing to a same-origin page that replaceState()s to a pad and offers its own delete input', async () => {
    const p = page(`${ORIGIN}/~mallory/x.html`, OPEN_DOM);
    p.dom.window.history.replaceState(null, '', '/p/victim');
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|victim`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    expect(inputOf(p).value).toBe('');
    await userCloses(detailsOf(p));
    await userOpens(detailsOf(p));
    expect(inputOf(p).value).toBe('');
    expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
  });

  it('checks the document the script runs in by the URL it was loaded from, not location', async () => {
    // Main was told the view loaded /p/victim, but the document the
    // script lands in was loaded from elsewhere and replaceState()d there.
    const p = page(`${ORIGIN}/~mallory/x.html`);
    p.dom.window.history.replaceState(null, '', '/p/victim');
    const { wc, navigated, domReadyOnly } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|victim`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    navigated(`${ORIGIN}/p/victim`);
    domReadyOnly();
    await flush();
    await userOpens(detailsOf(p));
    expect(inputOf(p).value).toBe('');
  });

  it('fills only when the user opens "Delete with token", never on load or on a script\'s toggle', async () => {
    const p = page(`${ORIGIN}/p/notes`, OPEN_DOM);
    const { wc, domReady } = fakeView(() => p.dom);
    const store = memoryStore();
    store.map.set(`${WS}|${ORIGIN}|notes`, TOKEN);
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    await flush();
    const details = detailsOf(p);
    // Shipped open: nothing.
    expect(inputOf(p).value).toBe('');
    // A synthetic toggle: nothing.
    details.dispatchEvent(new p.dom.window.Event('toggle'));
    expect(inputOf(p).value).toBe('');
    // The page closes and reopens it itself. The browser's toggle events
    // are trusted, but no user clicked: nothing.
    details.open = false;
    await flush();
    details.open = true;
    await flush();
    expect(inputOf(p).value).toBe('');
    // A script's summary.click() is not the user's either.
    details.open = false;
    await flush();
    details.querySelector('summary')!.click();
    details.open = true;
    await flush();
    expect(inputOf(p).value).toBe('');
    // The user opens it: filled.
    details.open = false;
    await flush();
    await userOpens(details);
    expect(inputOf(p).value).toBe(TOKEN);
  });

  it('keys tokens on the workspace base path and ignores pad paths outside it', async () => {
    const store = memoryStore();
    // A pad under the workspace's base path: saved for origin + base path.
    const a = page(`${ORIGIN}/a/p/foo`);
    const va = fakeView(() => a.dom);
    attachDeletionTokenBridge(va.wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, basePath: '/a', store });
    va.domReady();
    a.showToken(TOKEN);
    await flush();
    await flush();
    expect(store.map.get(`${WS}|${ORIGIN}/a|foo`)).toBe(TOKEN);
    expect(store.map.has(`${WS}|${ORIGIN}|foo`)).toBe(false);

    // Another Etherpad on the same origin: not a pad of this workspace.
    const b = page(`${ORIGIN}/b/p/foo`);
    const vb = fakeView(() => b.dom);
    attachDeletionTokenBridge(vb.wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, basePath: '/a', store });
    vb.domReady();
    b.showToken('e'.repeat(64));
    await flush();
    await flush();
    await userOpens(detailsOf(b));
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(inputOf(b).value).toBe('');
    expect(b.acks.count).toBe(0);
  });

  it('does not overwrite a kept token with one from a later dialog', async () => {
    const p = page();
    const { wc, domReady } = fakeView(() => p.dom);
    const kept = new Map<string, string>([[`${WS}|${ORIGIN}|notes`, TOKEN]]);
    const store: TokenStoreLike = {
      save: (w, o, pad, t, opts) => {
        const k = `${w}|${o}|${pad}`;
        if (opts?.replace === false && kept.has(k)) return false;
        kept.set(k, t);
        return true;
      },
      get: (w, o, pad) => kept.get(`${w}|${o}|${pad}`) ?? null,
      forget: () => {},
    };
    attachDeletionTokenBridge(wc, { workspaceId: WS, allowedOrigin: () => ORIGIN, store });
    domReady();
    p.showToken('e'.repeat(64));
    await flush();
    await flush();
    expect(kept.get(`${WS}|${ORIGIN}|notes`)).toBe(TOKEN);
    // Not kept, so the dialog is shown for the user to copy.
    expect(p.acks.count).toBe(0);
    expect(p.modal!.style.display).toBe('');
  });
});
