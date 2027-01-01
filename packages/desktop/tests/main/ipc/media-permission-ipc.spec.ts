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
}));

import { registerIpc, MEDIA_PROMPT_TIMEOUT_MS } from '../../../src/main/ipc/handlers';
import { CH } from '@shared/ipc/channels';
import { WorkspaceStore } from '../../../src/main/workspaces/workspace-store';
import { PadHistoryStore } from '../../../src/main/pads/pad-history-store';
import { SettingsStore } from '../../../src/main/settings/settings-store';

const RENDERER_FILE = '/app/out/renderer/index.html';
// The shell view's main frame, as #200's sender check expects.
const shellEvent = { sender: { id: 1 }, senderFrame: { url: pathToFileURL(RENDERER_FILE).href, parent: null } };
// A pad view (or any other webContents) answering.
const padEvent = { sender: { id: 7 }, senderFrame: { url: 'https://pads.example.com/p/x', parent: null } };

describe('media permission prompt over IPC', () => {
  let dir: string;
  let send: ReturnType<typeof vi.fn>;
  let reg: ReturnType<typeof registerIpc>;
  const req = { workspaceId: 'w', workspaceName: 'Team', origin: 'https://pads.example.com', camera: true, microphone: false };

  beforeEach(() => {
    handlers.clear();
    dir = mkdtempSync(join(tmpdir(), 'epd-mediaipc-'));
    send = vi.fn();
    reg = registerIpc({
      windowManager: {
        list: () => [
          {
            shellView: { webContents: { id: 1, send } },
            tabManager: { listAll: () => [], getActiveTabId: () => null, listForWorkspace: () => [] },
          },
        ],
      },
      workspaces: new WorkspaceStore(join(dir, 'w.json')),
      padHistory: new PadHistoryStore(join(dir, 'h.json')),
      settings: new SettingsStore(join(dir, 's.json')),
      rendererUrl: null,
      rendererFile: RENDERER_FILE,
    } as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  const sentRequest = () => {
    const call = send.mock.calls.find((c) => c[0] === CH.EV_MEDIA_PERMISSION_REQUEST)!;
    return call[1] as { requestId: string; origin: string; workspaceName: string; camera: boolean; microphone: boolean };
  };

  it('sends the request to the shell and resolves with its answer', async () => {
    const answer = reg.requestMediaPermission(req);
    const sent = sentRequest();
    expect(sent).toMatchObject({ workspaceName: 'Team', origin: 'https://pads.example.com', camera: true, microphone: false });
    const h = handlers.get(CH.MEDIA_PERMISSION_RESPOND)!;
    expect(await h(shellEvent, { requestId: sent.requestId, allow: true })).toEqual({ ok: true, value: { ok: true } });
    expect(await answer).toBe(true);
  });

  it('rejects a malformed answer with a structured error and keeps waiting', async () => {
    vi.useFakeTimers();
    const answer = reg.requestMediaPermission(req);
    const h = handlers.get(CH.MEDIA_PERMISSION_RESPOND)!;
    const r = (await h(shellEvent, { requestId: sentRequest().requestId, allow: 'yes' })) as { ok: boolean; error?: { kind: string } };
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe('InvalidPayloadError');
    vi.advanceTimersByTime(MEDIA_PROMPT_TIMEOUT_MS);
    expect(await answer).toBe(false);
  });

  it('refuses an answer from a sender that is not the shell', async () => {
    vi.useFakeTimers();
    const answer = reg.requestMediaPermission(req);
    const h = handlers.get(CH.MEDIA_PERMISSION_RESPOND)!;
    await expect(h(padEvent, { requestId: sentRequest().requestId, allow: true })).rejects.toThrow();
    vi.advanceTimersByTime(MEDIA_PROMPT_TIMEOUT_MS);
    expect(await answer).toBe(false);
  });

  it('counts an unanswered prompt as Block after the timeout', async () => {
    vi.useFakeTimers();
    const answer = reg.requestMediaPermission(req);
    vi.advanceTimersByTime(MEDIA_PROMPT_TIMEOUT_MS);
    expect(await answer).toBe(false);
  });
});
