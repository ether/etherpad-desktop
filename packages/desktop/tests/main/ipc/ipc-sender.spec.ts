import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => {
      handlers.set(channel, fn);
    },
  },
  BrowserWindow: {},
  session: { fromPartition: () => ({}) },
}));
vi.mock('../../../src/main/logging/logger', () => ({
  getLogger: async () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  redactForLog: (v: unknown) => v,
}));

import { isShellSender, shellUrlMatcher } from '../../../src/main/ipc/sender';
import { registerIpc } from '../../../src/main/ipc/handlers';
import { CH } from '@shared/ipc/channels';
import { WorkspaceStore } from '../../../src/main/workspaces/workspace-store';
import { PadHistoryStore } from '../../../src/main/pads/pad-history-store';
import { SettingsStore } from '../../../src/main/settings/settings-store';

const RENDERER_FILE = '/opt/app/out/renderer/index.html';
const SHELL_URL = pathToFileURL(RENDERER_FILE).href;

function ev(senderId: number, url: string, parent: unknown = null) {
  return { sender: { id: senderId }, senderFrame: { url, parent } };
}

describe('shellUrlMatcher', () => {
  it('accepts only the bundled shell file in production', () => {
    const m = shellUrlMatcher({ rendererUrl: null, rendererFile: RENDERER_FILE });
    expect(m(SHELL_URL)).toBe(true);
    expect(m(`${SHELL_URL}#/settings`)).toBe(true);
    expect(m('file:///tmp/other.html')).toBe(false);
    expect(m('https://pads.example.com/p/x')).toBe(false);
    expect(m('not a url')).toBe(false);
  });

  it('accepts only the dev server origin when one is set', () => {
    const m = shellUrlMatcher({ rendererUrl: 'http://localhost:5173', rendererFile: RENDERER_FILE });
    expect(m('http://localhost:5173/')).toBe(true);
    expect(m('http://localhost:5174/')).toBe(false);
    expect(m('http://127.0.0.1:5173/')).toBe(false);
  });
});

describe('isShellSender', () => {
  const deps = {
    shellWebContentsIds: () => [7],
    isShellUrl: shellUrlMatcher({ rendererUrl: null, rendererFile: RENDERER_FILE }),
  };

  it('accepts the shell main frame at the shell page', () => {
    expect(isShellSender(ev(7, SHELL_URL), deps)).toBe(true);
  });

  it('refuses a pad view (unknown webContents)', () => {
    expect(isShellSender(ev(8, 'https://pads.example.com/p/x'), deps)).toBe(false);
    expect(isShellSender(ev(8, SHELL_URL), deps)).toBe(false);
  });

  it('refuses a subframe inside the shell view', () => {
    expect(isShellSender(ev(7, SHELL_URL, { url: SHELL_URL }), deps)).toBe(false);
  });

  it('refuses the shell view once it shows another page', () => {
    expect(isShellSender(ev(7, 'https://evil.example/'), deps)).toBe(false);
  });

  it('refuses events without a frame or sender', () => {
    expect(isShellSender({ sender: { id: 7 }, senderFrame: null }, deps)).toBe(false);
    expect(isShellSender({}, deps)).toBe(false);
    expect(isShellSender(undefined, deps)).toBe(false);
  });
});

describe('registerIpc sender and payload checks', () => {
  let dir: string;
  const SHELL_ID = 1;

  beforeEach(() => {
    handlers.clear();
    dir = mkdtempSync(join(tmpdir(), 'epd-ipcsender-'));
    const search = vi.fn((q: string) => [{ workspaceId: 'w', padName: 'p', snippet: q }]);
    registerIpc({
      windowManager: {
        list: () => [
          {
            shellView: { webContents: { id: SHELL_ID, send: vi.fn() } },
            tabManager: { listAll: () => [], getActiveTabId: () => null, listForWorkspace: () => [] },
          },
        ],
      },
      workspaces: new WorkspaceStore(join(dir, 'w.json')),
      padHistory: new PadHistoryStore(join(dir, 'h.json')),
      settings: new SettingsStore(join(dir, 's.json')),
      rendererUrl: null,
      rendererFile: RENDERER_FILE,
      padContentIndex: { search, index: vi.fn(), clear: vi.fn() },
    } as never);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('guards every registered channel', async () => {
    expect(handlers.size).toBeGreaterThan(20);
    for (const [channel, fn] of handlers) {
      await expect(fn(ev(99, 'https://pads.example.com/p/x'), {}), channel).rejects.toThrow(/sender not allowed/);
    }
  });

  it('serves the shell view', async () => {
    const r = (await handlers.get(CH.GET_INITIAL_STATE)!(ev(SHELL_ID, SHELL_URL), {})) as { ok: boolean };
    expect(r.ok).toBe(true);
  });

  it('refuses state reads from a pad view', async () => {
    await expect(handlers.get(CH.GET_INITIAL_STATE)!(ev(99, 'https://pads.example.com/p/x'), {})).rejects.toThrow();
  });

  it('validates the quick switcher payload', async () => {
    const h = handlers.get(CH.QUICK_SWITCHER_SEARCH)!;
    expect(await h(ev(SHELL_ID, SHELL_URL), { query: 'abc' })).toEqual([{ workspaceId: 'w', padName: 'p', snippet: 'abc' }]);
    expect(await h(ev(SHELL_ID, SHELL_URL), { query: 42 })).toEqual([]);
  });

  it('passes long quick switcher queries through to the content index', async () => {
    const h = handlers.get(CH.QUICK_SWITCHER_SEARCH)!;
    const long = 'x'.repeat(500);
    expect(await h(ev(SHELL_ID, SHELL_URL), { query: long })).toEqual([{ workspaceId: 'w', padName: 'p', snippet: long }]);
  });

  it('validates the HTTP login response payload', async () => {
    const h = handlers.get(CH.HTTP_LOGIN_RESPOND)!;
    expect(await h(ev(SHELL_ID, SHELL_URL), { requestId: 'r1', cancel: true })).toEqual({ ok: true });
  });

  it('returns a structured InvalidPayloadError for a malformed login response', async () => {
    const h = handlers.get(CH.HTTP_LOGIN_RESPOND)!;
    for (const bad of [{ requestId: 42 }, { requestId: 'r1', username: { a: 1 } }]) {
      const r = (await h(ev(SHELL_ID, SHELL_URL), bad)) as { ok: boolean; error?: { kind: string; message: string } };
      expect(r.ok).toBe(false);
      expect(r.error?.kind).toBe('InvalidPayloadError');
      expect(typeof r.error?.message).toBe('string');
    }
  });
});
