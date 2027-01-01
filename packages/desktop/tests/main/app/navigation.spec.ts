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
