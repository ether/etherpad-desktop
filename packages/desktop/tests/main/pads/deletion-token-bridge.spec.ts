import { describe, it, expect, vi } from 'vitest';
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
  const listeners: Record<string, Array<() => void>> = {};
  const wc = {
    getURL: () => getDom().window.location.href,
    on: (event: string, l: () => void) => {
      (listeners[event] ??= []).push(l);
    },
    executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, scripts: { code: string }[]) =>
      getDom().window.eval(scripts[0]!.code),
    ),
  };
  return { wc, domReady: () => listeners['dom-ready']?.forEach((l) => l()) };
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
    details.open = true;
    details.dispatchEvent(new p.dom.window.Event('toggle'));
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
    details.open = true;
    details.dispatchEvent(new p.dom.window.Event('toggle'));
    expect(input.value).toBe(TOKEN);

    input.value = 'typed-by-user';
    details.dispatchEvent(new p.dom.window.Event('toggle'));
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
