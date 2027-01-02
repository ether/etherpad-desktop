import { ipcMain, BrowserWindow, session, session as electronSession } from 'electron';
import { installPermissionHandler } from '../app/permissions.js';
import { randomUUID } from 'node:crypto';
import { CH } from '@shared/ipc/channels';
import { workspaceHandlers } from './workspace-handlers.js';
import { tabHandlers } from './tab-handlers.js';
import { stateHandlers } from './state-handlers.js';
import { windowHandlers } from './window-handlers.js';
import { settingsHandlers } from './settings-handlers.js';
import { padHistoryHandlers } from './pad-history-handlers.js';
import { PadSyncService } from '../pads/pad-sync-service.js';
import { clearWorkspaceStorage } from '../workspaces/session.js';
import type { AppContext } from '../app/lifecycle.js';
import {
  httpLoginResponsePayload,
  mediaPermissionResponsePayload,
  quickSwitcherSearchPayload,
} from '@shared/ipc/channels';
import { isShellSender, shellUrlMatcher, UntrustedSenderError } from './sender.js';
import { getLogger } from '../logging/logger.js';
import { InvalidPayloadError, serializeError } from '@shared/types/errors';
import type { MediaPromptRequest } from '../app/permissions.js';

export type IpcRegistration = {
  broadcastShell: (channel: string, payload?: unknown) => void;
  emitTabsChanged: () => void;
  emitTabState: (window: unknown, change: { tabId: string; state: string; errorMessage?: string; title?: string }) => void;
  requestHttpLogin: (host: string, realm?: string) => Promise<{ cancel: boolean; username?: string; password?: string; requestId: string }>;
  /** Ask the shell whether a pad may use the camera/microphone. Resolves false on timeout. */
  requestMediaPermission: (req: MediaPromptRequest) => Promise<boolean | null>;
};

export const MEDIA_PROMPT_TIMEOUT_MS = 60_000;

export function registerIpc(ctx: AppContext): IpcRegistration {
  const padSync = new PadSyncService();
  const pendingHttpLogins = new Map<string, (resp: { cancel: boolean; username?: string; password?: string; requestId: string }) => void>();

  const broadcastShell = (channel: string, payload?: unknown) => {
    for (const w of ctx.windowManager.list()) {
      w.shellView.webContents.send(channel, payload);
    }
  };

  const emitWorkspacesChanged = () => {
    broadcastShell(CH.EV_WORKSPACES_CHANGED, { workspaces: ctx.workspaces.list(), order: ctx.workspaces.order() });
    ctx.onMenuStateMayHaveChanged?.();
  };
  const emitPadHistoryChanged = () =>
    broadcastShell(CH.EV_PAD_HISTORY_CHANGED, { ts: Date.now() });
  const emitTabsChanged = () => {
    for (const w of ctx.windowManager.list()) {
      w.shellView.webContents.send(CH.EV_TABS_CHANGED, {
        tabs: w.tabManager.listAll(),
        activeTabId: w.tabManager.getActiveTabId(),
      });
    }
    ctx.onMenuStateMayHaveChanged?.();
  };
  const emitTabState = (_window: unknown, change: { tabId: string; state: string; errorMessage?: string; title?: string }) => {
    broadcastShell(CH.EV_TAB_STATE, change);
  };
  const emitSettingsChanged = () => broadcastShell(CH.EV_SETTINGS_CHANGED, ctx.settings.get());

  const closeAllTabsForWorkspace = (workspaceId: string) => {
    for (const w of ctx.windowManager.list()) {
      const tabs = w.tabManager.listForWorkspace(workspaceId);
      for (const t of tabs) w.tabManager.close(t.tabId);
    }
  };

  const probeIsEtherpad = async (serverUrl: string): Promise<boolean> => {
    const res = await fetch(`${serverUrl}/api/`, { method: 'GET' });
    if (!res.ok) return false;
    const text = await res.text();
    try {
      const json = JSON.parse(text) as unknown;
      return typeof json === 'object' && json !== null && 'currentVersion' in json;
    } catch {
      return false;
    }
  };

  const ws = workspaceHandlers({
    workspaces: ctx.workspaces,
    padHistory: ctx.padHistory,
    closeAllTabsForWorkspace,
    clearWorkspaceStorage: async (id) => {
      // Failed writes here are logged and must not skip the storage wipe.
      try {
        ctx.mediaPermissions?.forgetWorkspace(id);
      } catch (e) {
        void log.then((l) =>
          l.warn('could not forget camera/microphone answers', { message: (e as Error).message }),
        );
      }
      // The workspace is gone: so are the deletion tokens saved for it.
      try {
        ctx.deletionTokens?.forgetWorkspace(id);
      } catch {
        void log.then((l) => l.warn('could not forget deletion tokens of a removed workspace'));
      }
      await clearWorkspaceStorage(session, id);
    },
    probeIsEtherpad,
    emitWorkspacesChanged,
    emitPadHistoryChanged,
    onWorkspaceAdded: (id) =>
      installPermissionHandler(
        electronSession.fromPartition(`persist:ws-${id}`),
        ctx.permissionDeps ? { workspaceId: id, deps: ctx.permissionDeps } : undefined,
      ),
    ...(ctx.embeddedServer !== undefined ? { embeddedServer: ctx.embeddedServer } : {}),
    ...(ctx.padContentIndex !== undefined ? { clearPadContentIndex: (id: string) => ctx.padContentIndex!.clear(id) } : {}),
  });

  const openInActiveWindow = async (input: { workspaceId: string; padName: string; src: string }) => {
    const w = ctx.windowManager.list()[0];
    if (!w) throw new Error('no window');
    return w.tabManager.open(input);
  };

  const closeInAnyWindow = (tabId: string) => {
    for (const w of ctx.windowManager.list()) {
      if (w.tabManager.viewFor(tabId)) {
        w.tabManager.close(tabId);
        return;
      }
    }
  };

  const focusInAnyWindow = (tabId: string) => {
    for (const w of ctx.windowManager.list()) {
      if (w.tabManager.viewFor(tabId)) {
        w.tabManager.focus(tabId);
        return;
      }
    }
  };

  const reloadInAnyWindow = (tabId: string) => {
    for (const w of ctx.windowManager.list()) {
      const view = w.tabManager.viewFor(tabId);
      if (!view) continue;
      const tab = w.tabManager.listAll().find((t) => t.tabId === tabId);
      if (!tab) return;
      const ws = ctx.workspaces.byId(tab.workspaceId);
      if (!ws) return;
      const src = padSync.resolveSrc({
        kind: 'remote',
        serverUrl: ws.serverUrl,
        padName: tab.padName,
        lang: ctx.settings.get().language,
      });
      void view.webContents.loadURL(src);
      return;
    }
  };

  /**
   * Hard reload bypasses the partition's HTTP cache. We've seen Etherpad
   * plugin updates (notably ep_webrtc) where stale cached JS / translation
   * bundles silently break the plugin's UI on the desktop client until a
   * cache clear. The renderer Ctrl+Shift+R / View → Hard Reload Pad menu
   * item routes here.
   */
  const hardReloadInAnyWindow = (tabId: string) => {
    for (const w of ctx.windowManager.list()) {
      const view = w.tabManager.viewFor(tabId);
      if (!view) continue;
      const wc = view.webContents as unknown as { reloadIgnoringCache?: () => void; reload(): void };
      if (typeof wc.reloadIgnoringCache === 'function') {
        wc.reloadIgnoringCache();
      } else {
        wc.reload();
      }
      return;
    }
  };

  const reloadAllPadsWithLanguage = (lang: string) => {
    for (const w of ctx.windowManager.list()) {
      for (const t of w.tabManager.listAll()) {
        const ws = ctx.workspaces.byId(t.workspaceId);
        if (!ws) continue;
        const newSrc = padSync.resolveSrc({
          kind: 'remote',
          serverUrl: ws.serverUrl,
          padName: t.padName,
          lang,
        });
        const view = w.tabManager.viewFor(t.tabId);
        if (view) {
          void view.webContents.loadURL(newSrc);
        }
      }
    }
  };

  const tabs = tabHandlers({
    workspaces: ctx.workspaces,
    padHistory: ctx.padHistory,
    padSync,
    openInActiveWindow,
    closeInAnyWindow,
    focusInAnyWindow,
    reloadInAnyWindow,
    hardReloadInAnyWindow,
    emitTabsChanged,
    emitPadHistoryChanged,
    getLanguage: () => ctx.settings.get().language,
    getUserName: () => ctx.settings.get().userName,
    ...(ctx.padContentIndex !== undefined
      ? {
          indexPadContent: (workspaceId: string, padName: string) => {
            const ws = ctx.workspaces.byId(workspaceId);
            if (ws) {
              void ctx.padContentIndex!.index(workspaceId, ws.serverUrl, padName);
            }
          },
        }
      : {}),
  });

  const wins = windowHandlers({
    setActiveWorkspaceForActiveWindow: (id) => {
      const w = ctx.windowManager.list()[0];
      w?.tabManager.setActiveWorkspace(id);
    },
    reloadShellOfActiveWindow: () => {
      const w = ctx.windowManager.list()[0];
      w?.shellView.webContents.reload();
    },
    setPadViewsHiddenForActiveWindow: (hidden) => {
      const w = ctx.windowManager.list()[0];
      w?.tabManager.setPadViewsHidden(hidden);
    },
    setRailCollapsedForActiveWindow: (collapsed) => {
      const w = ctx.windowManager.list()[0];
      w?.setRailCollapsed(collapsed);
    },
    emitTabsChanged,
  });

  const setts = settingsHandlers({
    settings: ctx.settings,
    emitSettingsChanged,
    reloadAllPadsWithLanguage,
    ...(ctx.onMinimizeToTrayChanged !== undefined
      ? { onMinimizeToTrayChanged: ctx.onMinimizeToTrayChanged }
      : {}),
  });
  const state = stateHandlers({ workspaces: ctx.workspaces, settings: ctx.settings, padHistory: ctx.padHistory });
  const hist = padHistoryHandlers({ padHistory: ctx.padHistory, emit: emitPadHistoryChanged });

  // Only the shell view's own page may call into main. Pad views run
  // server content and get no preload, but check the sender anyway so a
  // frame that somehow reaches ipcRenderer still can't use these channels.
  const isShellUrl = shellUrlMatcher({ rendererUrl: ctx.rendererUrl, rendererFile: ctx.rendererFile });
  const senderDeps = {
    shellWebContentsIds: () => ctx.windowManager.list().map((w) => w.shellView.webContents.id),
    isShellUrl,
  };
  const log = getLogger('ipc');
  const handle = (channel: string, h: (event: unknown, payload: unknown) => Promise<unknown>) => {
    ipcMain.handle(channel, async (event, payload) => {
      if (!isShellSender(event, senderDeps)) {
        void log.then((l) => l.warn('refused IPC from a non-shell sender', { channel }));
        throw new UntrustedSenderError(channel);
      }
      return h(event, payload);
    });
  };
  const register = handle;

  register(CH.WORKSPACE_LIST, (e, p) => ws.list(e, p));
  register(CH.WORKSPACE_ADD, (e, p) => ws.add(e, p));
  register(CH.WORKSPACE_UPDATE, (e, p) => ws.update(e, p));
  register(CH.WORKSPACE_REMOVE, (e, p) => ws.remove(e, p));
  register(CH.WORKSPACE_REORDER, (e, p) => ws.reorder(e, p));
  register(CH.TAB_OPEN, (e, p) => tabs.open(e, p));
  register(CH.TAB_CLOSE, (e, p) => tabs.close(e, p));
  register(CH.TAB_FOCUS, (e, p) => tabs.focus(e, p));
  register(CH.TAB_RELOAD, (e, p) => tabs.reload(e, p));
  register(CH.TAB_HARD_RELOAD, (e, p) => tabs.hardReload(e, p));
  register(CH.WINDOW_SET_ACTIVE_WORKSPACE, (e, p) => wins.setActiveWorkspace(e, p));
  register(CH.WINDOW_RELOAD_SHELL, (e, p) => wins.reloadShell(e, p));
  register(CH.WINDOW_SET_PAD_VIEWS_HIDDEN, (e, p) => wins.setPadViewsHidden(e, p));
  register(CH.WINDOW_SET_RAIL_COLLAPSED, (e, p) => wins.setRailCollapsed(e, p));
  register(CH.SETTINGS_GET, (e, p) => setts.get(e, p));
  register(CH.SETTINGS_UPDATE, (e, p) => setts.update(e, p));
  register(CH.GET_INITIAL_STATE, (e, p) => state.getInitial(e, p));
  register(CH.PAD_HISTORY_LIST, (e, p) => hist.list(e, p));
  register(CH.PAD_HISTORY_PIN, (e, p) => hist.pin(e, p));
  register(CH.PAD_HISTORY_UNPIN, (e, p) => hist.unpin(e, p));
  register(CH.PAD_HISTORY_CLEAR_RECENT, (e, p) => hist.clearRecent(e, p));
  register(CH.PAD_HISTORY_CLEAR_ALL, (e, p) => hist.clearAll(e, p));

  handle(CH.QUICK_SWITCHER_SEARCH, async (_e, payload: unknown) => {
    const parsed = quickSwitcherSearchPayload.safeParse(payload);
    if (!parsed.success) return [];
    return ctx.padContentIndex?.search(parsed.data.query) ?? [];
  });

  handle(CH.UPDATER_CHECK_NOW, async () => {
    await ctx.updater?.check();
    return { ok: true } as const;
  });
  handle(CH.UPDATER_INSTALL_AND_RESTART, async () => {
    ctx.updater?.installAndRestart();
    return { ok: true } as const;
  });
  handle(CH.UPDATER_GET_STATE, async () => {
    return ctx.updater?.getState() ?? { kind: 'unsupported', reason: 'no updater' };
  });

  handle(CH.HTTP_LOGIN_RESPOND, async (_e, raw: unknown) => {
    const parsed = httpLoginResponsePayload.safeParse(raw);
    if (!parsed.success) {
      const e = new InvalidPayloadError(`${CH.HTTP_LOGIN_RESPOND}: ${parsed.error.message}`);
      return { ok: false, error: serializeError(e) };
    }
    const payload = parsed.data;
    const cb = pendingHttpLogins.get(payload.requestId);
    if (cb) {
      pendingHttpLogins.delete(payload.requestId);
      cb({
        requestId: payload.requestId,
        cancel: payload.cancel,
        ...(payload.username !== undefined ? { username: payload.username } : {}),
        ...(payload.password !== undefined ? { password: payload.password } : {}),
      });
    }
    return { ok: true };
  });

  const requestHttpLogin = (host: string, realm?: string) =>
    new Promise<{ cancel: boolean; username?: string; password?: string; requestId: string }>((resolve) => {
      const requestId = randomUUID();
      pendingHttpLogins.set(requestId, resolve);
      broadcastShell(CH.EV_HTTP_LOGIN_REQUEST, { requestId, url: host, realm });
    });

  // Camera/microphone prompts. An unanswered prompt (shell reloaded, or
  // waiting behind another dialog) resolves null after a minute: this
  // request is refused, nothing is remembered, and the shell is told to
  // drop the prompt so a late Allow isn't silently ignored.
  const pendingMedia = new Map<string, (allow: boolean) => void>();
  handle(CH.MEDIA_PERMISSION_RESPOND, async (_e, raw: unknown) => {
    const parsed = mediaPermissionResponsePayload.safeParse(raw);
    if (!parsed.success) {
      const e = new InvalidPayloadError(`${CH.MEDIA_PERMISSION_RESPOND}: ${parsed.error.message}`);
      return { ok: false, error: serializeError(e) };
    }
    const cb = pendingMedia.get(parsed.data.requestId);
    if (cb) {
      pendingMedia.delete(parsed.data.requestId);
      cb(parsed.data.allow);
    }
    return { ok: true, value: { ok: true } };
  });

  const requestMediaPermission = (req: MediaPromptRequest) =>
    new Promise<boolean | null>((resolve) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        pendingMedia.delete(requestId);
        broadcastShell(CH.EV_MEDIA_PERMISSION_CANCEL, { requestId });
        resolve(null);
      }, MEDIA_PROMPT_TIMEOUT_MS);
      pendingMedia.set(requestId, (allow) => {
        clearTimeout(timer);
        resolve(allow);
      });
      broadcastShell(CH.EV_MEDIA_PERMISSION_REQUEST, {
        requestId,
        workspaceName: req.workspaceName,
        origin: req.origin,
        camera: req.camera,
        microphone: req.microphone,
      });
    });

  void BrowserWindow; // keep import alive for typing
  return { broadcastShell, emitTabsChanged, emitTabState, requestHttpLogin, requestMediaPermission };
}
