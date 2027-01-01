import { describe, it, expect, vi } from 'vitest';
import {
  guardWebContents,
  isWebUrl,
  mayNavigate,
  mayRedirect,
  PadViewRegistry,
  type NavigationRole,
} from '../../../src/main/app/navigation';

type Listener = (event: { preventDefault(): void }, url: string) => void;

function fakeWc(id = 5) {
  const listeners: Record<string, Listener> = {};
  let openHandler: ((d: { url: string }) => { action: string }) | undefined;
  return {
    id,
    setWindowOpenHandler: (h: (d: { url: string }) => { action: string }) => {
      openHandler = h;
    },
    on: (event: string, l: Listener) => {
      listeners[event] = l;
    },
    open: (url: string) => openHandler!({ url }),
    fire(event: 'will-navigate' | 'will-redirect', url: string) {
      const e = { preventDefault: vi.fn() };
      listeners[event]!(e, url);
      return e.preventDefault.mock.calls.length > 0;
    },
  };
}

const PAD: NavigationRole = { kind: 'pad', origin: 'https://pads.example.com' };

describe('navigation rules', () => {
  it('isWebUrl accepts only http and https', () => {
    expect(isWebUrl('https://a.example/')).toBe(true);
    expect(isWebUrl('http://a.example/')).toBe(true);
    expect(isWebUrl('file:///etc/passwd')).toBe(false);
    expect(isWebUrl('javascript:alert(1)')).toBe(false);
    expect(isWebUrl('smb://host/share')).toBe(false);
    expect(isWebUrl('nonsense')).toBe(false);
  });

  it('pad views may navigate within their workspace origin only', () => {
    expect(mayNavigate(PAD, 'https://pads.example.com/p/other')).toBe(true);
    expect(mayNavigate(PAD, 'https://pads.example.com:8443/p/x')).toBe(false);
    expect(mayNavigate(PAD, 'http://pads.example.com/p/x')).toBe(false);
    expect(mayNavigate(PAD, 'https://elsewhere.example/')).toBe(false);
    expect(mayNavigate({ kind: 'shell' }, 'file:///app/index.html')).toBe(false);
    expect(mayNavigate({ kind: 'unknown' }, 'https://pads.example.com/')).toBe(false);
  });

  it('redirects also allow an http to https upgrade on the same host', () => {
    const httpPad: NavigationRole = { kind: 'pad', origin: 'http://pads.example.com' };
    expect(mayRedirect(httpPad, 'https://pads.example.com/p/x')).toBe(true);
    expect(mayRedirect(httpPad, 'https://other.example/p/x')).toBe(false);
    expect(mayRedirect(PAD, 'http://pads.example.com/p/x')).toBe(false);
  });
});

describe('guardWebContents', () => {
  it('denies every new window and sends web links to the system browser', () => {
    const wc = fakeWc();
    const openExternal = vi.fn();
    guardWebContents(wc as never, { roleOf: () => PAD, openExternal });
    expect(wc.open('https://elsewhere.example/')).toEqual({ action: 'deny' });
    expect(wc.open('file:///etc/passwd')).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal).toHaveBeenCalledWith('https://elsewhere.example/');
  });

  it('keeps a pad view on its origin and opens other links externally', () => {
    const wc = fakeWc();
    const openExternal = vi.fn();
    guardWebContents(wc as never, { roleOf: () => PAD, openExternal });
    expect(wc.fire('will-navigate', 'https://pads.example.com/p/two')).toBe(false);
    expect(wc.fire('will-navigate', 'https://elsewhere.example/')).toBe(true);
    expect(openExternal).toHaveBeenCalledWith('https://elsewhere.example/');
    expect(wc.fire('will-redirect', 'https://elsewhere.example/')).toBe(true);
    expect(wc.fire('will-redirect', 'https://pads.example.com/p/two')).toBe(false);
  });

  it('never lets the shell view or an unknown view navigate', () => {
    for (const role of [{ kind: 'shell' }, { kind: 'unknown' }] as NavigationRole[]) {
      const wc = fakeWc();
      const openExternal = vi.fn();
      guardWebContents(wc as never, { roleOf: () => role, openExternal });
      expect(wc.fire('will-navigate', 'https://elsewhere.example/')).toBe(true);
      expect(wc.fire('will-redirect', 'https://elsewhere.example/')).toBe(true);
      expect(openExternal).not.toHaveBeenCalled();
    }
  });

  it('looks the role up when the event fires, not when installed', () => {
    const wc = fakeWc(9);
    const registry = new PadViewRegistry();
    guardWebContents(wc as never, {
      roleOf: (id) => (registry.workspaceOf(id) ? PAD : { kind: 'unknown' }),
      openExternal: vi.fn(),
    });
    expect(wc.fire('will-navigate', 'https://pads.example.com/p/x')).toBe(true);
    registry.set(9, 'ws-1');
    expect(wc.fire('will-navigate', 'https://pads.example.com/p/x')).toBe(false);
    registry.forget(9);
    expect(wc.fire('will-navigate', 'https://pads.example.com/p/x')).toBe(true);
  });
});

describe('guardWebContents follow-ups', () => {
  type Args = { isMainFrame?: boolean; argMainFrame?: boolean };
  function fakeWc2(id = 11) {
    const listeners: Record<string, (...a: unknown[]) => void> = {};
    let openHandler: ((d: { url: string }) => { action: string }) | undefined;
    return {
      id,
      setWindowOpenHandler: (h: (d: { url: string }) => { action: string }) => {
        openHandler = h;
      },
      on: (event: string, l: (...a: unknown[]) => void) => {
        listeners[event] = l;
      },
      open: (url: string) => openHandler!({ url }),
      fire(event: 'will-navigate' | 'will-redirect', url: string, a: Args = {}) {
        const e = { preventDefault: vi.fn(), ...(a.isMainFrame !== undefined ? { isMainFrame: a.isMainFrame } : {}) };
        listeners[event]!(e, url, false, a.argMainFrame);
        return e.preventDefault.mock.calls.length > 0;
      },
    };
  }

  it('leaves cross-origin redirects inside subframes alone', () => {
    const wc = fakeWc2();
    guardWebContents(wc as never, { roleOf: () => PAD, openExternal: vi.fn() });
    expect(wc.fire('will-redirect', 'https://cdn.example/video', { isMainFrame: false })).toBe(false);
    expect(wc.fire('will-redirect', 'https://cdn.example/video', { argMainFrame: false })).toBe(false);
    expect(wc.fire('will-redirect', 'https://cdn.example/video', { isMainFrame: true })).toBe(true);
  });

  it('moves a pad view to https after an upgrade redirect, so later links stay in the app', () => {
    const wc = fakeWc2(12);
    const registry = new PadViewRegistry();
    registry.set(12, 'ws-1', 'http://pads.example.com');
    const openExternal = vi.fn();
    guardWebContents(wc as never, {
      roleOf: (id) => {
        const origin = registry.originOf(id);
        return origin ? { kind: 'pad', origin } : { kind: 'unknown' };
      },
      openExternal,
      onUpgrade: (id, origin) => registry.setOrigin(id, origin),
    });
    expect(wc.fire('will-redirect', 'https://pads.example.com/p/x', { isMainFrame: true })).toBe(false);
    expect(registry.originOf(12)).toBe('https://pads.example.com');
    expect(wc.fire('will-navigate', 'https://pads.example.com/p/other')).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('keeps the origin a view was opened on', () => {
    const registry = new PadViewRegistry();
    registry.set(13, 'ws-1', 'https://old.example.com');
    // The workspace's stored address may change later; the registry entry does not.
    expect(registry.originOf(13)).toBe('https://old.example.com');
    expect(registry.originOf(99)).toBeNull();
    registry.setOrigin(99, 'https://x.example');
    expect(registry.originOf(99)).toBeNull();
  });

  it('rate limits links sent to the system browser', () => {
    let t = 0;
    const wc = fakeWc2(14);
    const openExternal = vi.fn();
    const onBlocked = vi.fn();
    guardWebContents(wc as never, {
      roleOf: () => PAD,
      openExternal,
      onBlocked,
      externalOpenLimit: { max: 3, windowMs: 10_000, now: () => t },
    });
    for (let i = 0; i < 10; i++) wc.open(`https://elsewhere.example/${i}`);
    wc.fire('will-navigate', 'https://elsewhere.example/nav');
    expect(openExternal).toHaveBeenCalledTimes(3);
    expect(onBlocked).toHaveBeenCalledWith(expect.objectContaining({ reason: 'external-throttled' }));
    t = 10_001;
    wc.open('https://elsewhere.example/later');
    expect(openExternal).toHaveBeenCalledTimes(4);
  });
});
