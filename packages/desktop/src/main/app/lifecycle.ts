import { app, dialog, Menu, protocol, safeStorage, session as electronSession, shell } from 'electron';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { ensurePrivateDir } from '../storage/private-dir.js';
import { paths } from '../storage/paths.js';
import { configureLogging, getLogger } from '../logging/logger.js';
import { registerEtherpadAppScheme } from './protocol.js';
import { buildMenuTemplate, applyMenuEnabledState } from './menu.js';
import { setupTray } from './tray.js';
import { WorkspaceStore } from '../workspaces/workspace-store.js';
import { PadHistoryStore } from '../pads/pad-history-store.js';
import { SettingsStore } from '../settings/settings-store.js';
import { WindowStateStore } from '../state/window-state-store.js';
import { AppWindow } from '../windows/app-window.js';
import { WindowManager } from '../windows/window-manager.js';
import { registerIpc } from '../ipc/handlers.js';
import { serializeWindowsForQuit } from './quit-state.js';
import { createUpdater } from './updater.js';
import type { UpdaterController } from './updater.js';
import { createEmbeddedServer, findBundledEtherpadDir } from '../embedded/embedded-server.js';
import { prepareRuntimeRoot } from '../embedded/runtime-root.js';
import type { EmbeddedServerController } from '../embedded/embedded-server.js';
import { syncEmbeddedWorkspaceUrls } from '../embedded/embedded-workspace-url.js';
import { createPadContentIndex } from '../pads/pad-content-index.js';
import type { PadContentIndex } from '../pads/pad-content-index.js';
import { PadSyncService } from '../pads/pad-sync-service.js';
import { CH } from '@shared/ipc/channel-names.js';
import { installPermissionHandler, type MediaPermissionDeps } from './permissions.js';
import { MediaPermissionStore } from './media-permission-store.js';
import { DeletionTokenStore, safeStorageCipher } from '../pads/deletion-token-store.js';
import { attachDeletionTokenBridge, basePathOf, type BridgedWebContents } from '../pads/deletion-token-bridge.js';
import { guardWebContents, originOf, PadViewRegistry, type NavigationRole } from './navigation.js';

export type AppContext = {
  windowManager: WindowManager<AppWindow>;
  workspaces: WorkspaceStore;
  padHistory: PadHistoryStore;
  settings: SettingsStore;
  windowState: WindowStateStore;
  paths: ReturnType<typeof paths>;
  preloadPath: string;
  rendererUrl: string | null;
  rendererFile: string;
  /** Called by settings handlers after minimizeToTray changes, so the tray follows. */
  onMinimizeToTrayChanged?: (enabled: boolean) => void;
  /**
   * Called whenever something that affects the contextual menu state changes
   * (active workspace, active tab). The lifecycle wires this to refresh the
   * native menu's enabled/disabled state.
   */
  onMenuStateMayHaveChanged?: () => void;
  /** Auto-updater controller — undefined until boot() completes wiring. */
  updater?: UpdaterController;
  /** Embedded Etherpad server controller — present when any workspace has kind: 'embedded'. */
  embeddedServer?: EmbeddedServerController;
  /** In-memory pad content index for Quick Switcher content search. */
  padContentIndex?: PadContentIndex;
  /** Camera/microphone answers per workspace and origin. */
  mediaPermissions?: MediaPermissionStore;
  /** What workspace sessions' permission handlers use to judge and prompt. */
  permissionDeps?: MediaPermissionDeps;
  /** Pad deletion tokens the app saved for the user (encrypted). */
  deletionTokens?: DeletionTokenStore;
};

export async function boot(): Promise<void> {
  const userDataArg = process.argv.find((a) => a.startsWith('--user-data-dir='));
  if (userDataArg) {
    app.setPath('userData', userDataArg.slice('--user-data-dir='.length));
  }

  const lock = app.requestSingleInstanceLock();
  if (!lock) {
    app.quit();
    return;
  }

  registerEtherpadAppScheme(protocol);

  // The e2e suite runs on machines without a keyring. Keep it off the
  // developer's real keyring too, and let it use Chromium's basic store.
  // Never in a packaged build: it weakens encryption for the whole app.
  const e2e = !app.isPackaged && process.env.E2E_TEST === '1';
  if (e2e) app.commandLine.appendSwitch('password-store', 'basic');

  const userData = app.getPath('userData');
  // Workspaces, pad history, logs and the embedded server's pads all live
  // here: keep the dir owner-only before anything is written into it.
  ensurePrivateDir(userData);
  const ps = paths(userData);
  mkdirSync(ps.padCacheDir, { recursive: true });
  await configureLogging(ps.logsDir);
  const log = await getLogger('lifecycle');

  // New windows and navigation: see navigation.ts. Installed before any
  // WebContents exists so every one of them is covered.
  const padViews = new PadViewRegistry();
  let roleLookup: (id: number) => NavigationRole = () => ({ kind: 'unknown' });
  app.on('web-contents-created', (_event, wc) => {
    guardWebContents(wc as never, {
      roleOf: (id) => roleLookup(id),
      openExternal: (url) => void shell.openExternal(url),
      onBlocked: (info) => log.info('blocked navigation', info),
      onUpgrade: (id, origin) => padViews.setOrigin(id, origin),
    });
    wc.once('destroyed', () => padViews.forget(wc.id));
  });

  await app.whenReady();

  // Install permission handler on the default session.
  installPermissionHandler(electronSession.defaultSession);

  const workspaces = new WorkspaceStore(ps.workspacesFile);
  const padHistory = new PadHistoryStore(ps.padHistoryFile);
  const settings = new SettingsStore(ps.settingsFile);
  const windowState = new WindowStateStore(ps.windowStateFile);
  const deletionTokens = new DeletionTokenStore(
    ps.deletionTokensFile,
    safeStorageCipher(safeStorage, { platform: process.platform, allowBasicText: e2e }),
  );

  const preloadPath = join(__dirname, '../preload/index.cjs');
  const rendererUrl = process.env.ELECTRON_RENDERER_URL ?? null;
  const rendererFile = join(__dirname, '../renderer/index.html');

  const ipcRef: { current: ReturnType<typeof registerIpc> | undefined } = { current: undefined };

  // allowQuit is set to true in the before-quit handler so close handlers stop
  // intercepting once a real quit is in progress.
  let allowQuit = false;

  const trayIconPath = join(__dirname, '../../build/icons/tray-icon.png');

  const windowManager = new WindowManager<AppWindow>({
    factory: (opts) => {
      const win: AppWindow = new AppWindow({
        bounds: opts.bounds ?? defaultBounds(),
        preloadPath,
        rendererUrl,
        rendererFile,
        onTabsChanged: () => {
          ipcRef.current?.emitTabsChanged();
        },
        onTabState: (s) => {
          ipcRef.current?.emitTabState(win, s);
        },
        onClosed: () => {
          windowManager.forget(win);
        },
        getMinimizeToTray: () => settings.get().minimizeToTray && !allowQuit,
        onPadViewCreated: (view, workspaceId) => {
          // Fix the origin now: a later edit of the workspace's server
          // address must not change the rules for this already-open view.
          const ws = workspaces.byId(workspaceId);
          padViews.set(view.webContents.id, workspaceId, ws ? originOf(ws.serverUrl) : null);
          const wcId = view.webContents.id;
          attachDeletionTokenBridge(view.webContents as unknown as BridgedWebContents, {
            workspaceId,
            basePath: ws ? basePathOf(ws.serverUrl) : '',
            allowedOrigin: () => padViews.originOf(wcId),
            store: deletionTokens,
            log,
          });
        },
      });

      const crashTimes: number[] = [];
      win.shellView.webContents.on('render-process-gone', () => {
        const now = Date.now();
        crashTimes.push(now);
        while (crashTimes.length > 0 && (now - crashTimes[0]!) > 60_000) crashTimes.shift();
        if (crashTimes.length > 3) {
          log.error('shell crashed >3 times in 60s — giving up');
          dialog.showErrorBox(
            'Etherpad Desktop',
            'The interface keeps crashing. Please restart the app, and if this persists, file an issue.',
          );
          app.quit();
          return;
        }
        log.warn('shell crashed; reloading');
        win.shellView.webContents.reload();
      });

      return win;
    },
  });

  roleLookup = (id) => {
    for (const w of windowManager.list()) {
      if (w.shellView.webContents.id === id) return { kind: 'shell' };
    }
    const origin = padViews.originOf(id);
    return origin ? { kind: 'pad', origin } : { kind: 'unknown' };
  };

  // Find the bundled Etherpad source — dev: `packages/desktop/resources/etherpad/`;
  // packaged: `<resourcesPath>/etherpad/` (electron-builder extraResources).
  // app.getAppPath() gives the asar/dev root; resourcesPath the packaged location.
  const etherpadDir = findBundledEtherpadDir({
    resourcesPath: process.resourcesPath,
    appRoot: app.getAppPath(),
  });
  log.info('embedded etherpad source resolution', {
    resourcesPath: process.resourcesPath,
    appRoot: app.getAppPath(),
    resolved: etherpadDir,
  });
  if (!etherpadDir) {
    log.warn('embedded Etherpad source not bundled; `Use a local server` will fail until ' +
      '`pnpm --filter @etherpad/desktop fetch:etherpad` is run');
  }
  const embeddedServer = createEmbeddedServer({
    log,
    userDataDir: userData,
    ...(etherpadDir ? { etherpadDir } : {}),
    // Core writes into its own install dir, which is read-only in packaged
    // builds; run it from a writable copy under userData instead.
    prepareRuntime: (dir) => {
      const r = prepareRuntimeRoot(dir, join(userData, 'embedded-etherpad', 'runtime'));
      log.info('embedded etherpad runtime root ready', {
        copied: r.copied,
        relinked: r.relinked,
        migrated: r.migrated,
      });
      return r.root;
    },
  });

  // If any persisted workspace is `kind: 'embedded'`, eagerly start the
  // server so it's ready when the user clicks one. Otherwise stay idle.
  // Restored embedded tabs wait on this, so they load once the server is up
  // and from the URL it is actually on.
  const hasEmbedded = workspaces.list().some((w) => w.kind === 'embedded');
  const embeddedReady: Promise<string | null> = hasEmbedded
    ? embeddedServer.start().then(
        (url) => {
          if (syncEmbeddedWorkspaceUrls(workspaces, url)) {
            log.info('embedded server moved port; updated embedded workspace URLs');
            ipcRef.current?.broadcastShell(CH.EV_WORKSPACES_CHANGED, {
              workspaces: workspaces.list(),
              order: workspaces.order(),
            });
          }
          return url;
        },
        (e: unknown) => {
          log.warn('failed to start embedded server on boot', { message: (e as Error).message });
          return null;
        },
      )
    : Promise.resolve(null);

  // Install permission handler on all existing per-workspace sessions.
  // New partitions get the handler when a workspace is added (via workspace-handlers).
  const mediaPermissions = new MediaPermissionStore(join(ps.base, 'media-permissions.json'));
  const permissionDeps: MediaPermissionDeps = {
    workspace: (id) => {
      const ws = workspaces.byId(id);
      return ws ? { name: ws.name, serverUrl: ws.serverUrl } : null;
    },
    decisions: mediaPermissions,
    prompt: (req) => ipcRef.current?.requestMediaPermission(req) ?? Promise.resolve(null),
  };
  for (const ws of workspaces.list()) {
    installPermissionHandler(electronSession.fromPartition(`persist:ws-${ws.id}`), {
      workspaceId: ws.id,
      deps: permissionDeps,
    });
  }

  const padContentIndex = createPadContentIndex({ log });

  const ctx: AppContext = {
    windowManager,
    workspaces,
    padHistory,
    settings,
    windowState,
    paths: ps,
    preloadPath,
    rendererUrl,
    rendererFile,
    embeddedServer,
    padContentIndex,
    mediaPermissions,
    permissionDeps,
    deletionTokens,
  };

  const tray = setupTray({
    iconPath: trayIconPath,
    onShow: () => {
      const wins = windowManager.list().filter((w) => !w.window.isDestroyed());
      let target = wins[0];
      if (!target) {
        target = windowManager.create({ bounds: defaultBounds() });
      }
      target.window.show();
      target.window.focus();
    },
    onQuit: () => {
      allowQuit = true;
      app.quit();
    },
  });

  // Pass the tray sync callback into the context so settings handlers can call it.
  ctx.onMinimizeToTrayChanged = (enabled: boolean) => tray.setEnabled(enabled);

  // Set up the auto-updater and broadcast state changes to all shell views.
  const updater = await createUpdater({ log });
  ctx.updater = updater;
  updater.onStateChange((s) => {
    ipcRef.current?.broadcastShell(CH.EV_UPDATER_STATE, s);
  });

  ipcRef.current = registerIpc(ctx);

  tray.setEnabled(settings.get().minimizeToTray);

  // Start auto-checking: on boot + every 6 hours.
  updater.startAutoCheck(6 * 60 * 60 * 1000);

  // Restore saved layout, or open a fresh window.
  const saved = windowState.read();
  if (saved.windows.length === 0) {
    windowManager.create({ bounds: defaultBounds() });
  } else {
    const padSync = new PadSyncService();
    for (const ws of saved.windows) {
      const win = windowManager.create({ bounds: ws.bounds });
      win.tabManager.setActiveWorkspace(ws.activeWorkspaceId);
      const activeTabs = ws.openTabs.filter((t) => t.workspaceId === ws.activeWorkspaceId);
      for (const t of activeTabs) {
        let wsObj = workspaces.byId(t.workspaceId);
        if (!wsObj) continue;
        if (wsObj.kind === 'embedded') {
          await embeddedReady;
          wsObj = workspaces.byId(t.workspaceId) ?? wsObj;
        }
        // IMPORTANT: route through PadSyncService so restored tabs carry
        // ?lang= and ?userName= just like freshly-opened ones. A hand-built
        // URL here would silently drop the user's language preference for
        // every tab restored at boot.
        const src = padSync.resolveSrc({
          kind: 'remote',
          serverUrl: wsObj.serverUrl,
          padName: t.padName,
          lang: settings.get().language,
          userName: settings.get().userName,
        });
        // A tab whose server is down must not abort boot (loadURL rejects
        // with ERR_CONNECTION_REFUSED and boot() used to exit with it).
        try {
          await win.tabManager.open({
            workspaceId: t.workspaceId,
            padName: t.padName,
            src,
          });
        } catch (e) {
          // Log the code only: the message carries the pad URL.
          log.warn('failed to restore tab', { code: (e as { code?: string }).code ?? 'unknown' });
        }
      }
    }
  }

  const appMenu = Menu.buildFromTemplate(
    buildMenuTemplate({
      newWorkspace: () => ipcRef.current?.broadcastShell('menu.newWorkspace'),
      newTab: () => ipcRef.current?.broadcastShell('menu.newTab'),
      openPad: () => ipcRef.current?.broadcastShell('menu.openPad'),
      openByUrl: () => ipcRef.current?.broadcastShell('menu.openByUrl'),
      closeTab: () => ipcRef.current?.broadcastShell('menu.closeTab'),
      reload: () => ipcRef.current?.broadcastShell('menu.reload'),
      hardReload: () => ipcRef.current?.broadcastShell('menu.hardReload'),
      settings: () => ipcRef.current?.broadcastShell('menu.settings'),
      quit: () => app.quit(),
      about: () => ipcRef.current?.broadcastShell('menu.about'),
      // Under E2E we no-op instead of letting `shell.openPath` invoke
      // `xdg-open` — that hangs on headless CI runners with no DE,
      // which then stalls the worker teardown for 120s.
      openLogs: () =>
        process.env.E2E_TEST === '1'
          ? undefined
          : void shell.openPath(ps.logsDir),
      quickSwitcher: () => ipcRef.current?.broadcastShell('menu.quickSwitcher'),
    }),
  );
  Menu.setApplicationMenu(appMenu);

  /** Recompute menu item enabled state from the current windows' active tabs. */
  const refreshMenuEnabledState = () => {
    const wins = windowManager.list().filter((w) => !w.window.isDestroyed());
    // For app-level menu, "active tab" is true if ANY window has one — the
    // shortcuts target the focused window, but the menu is global.
    const hasActiveWorkspace = wins.some((w) => w.tabManager.getActiveWorkspaceId() !== null);
    const hasActiveTab = wins.some((w) => w.tabManager.getActiveTabId() !== null);
    applyMenuEnabledState(appMenu, { hasActiveWorkspace, hasActiveTab });
  };

  // Wire the menu refresh into the AppContext so workspace/tab/active-workspace
  // mutations all trigger it. (Patching ipcRef.current.emitTabsChanged from
  // here would miss direct deps captures inside individual IPC handler
  // factories.)
  ctx.onMenuStateMayHaveChanged = refreshMenuEnabledState;
  refreshMenuEnabledState();

  app.on('second-instance', () => {
    const wins = windowManager.list();
    if (wins.length > 0) {
      wins[0]!.window.focus();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform === 'darwin') return;
    // When minimizeToTray is on, all windows hiding via the close button is expected;
    // the tray keeps the app alive. Only quit when the tray's "Quit" action fires.
    if (settings.get().minimizeToTray) return;
    app.quit();
  });

  app.on('before-quit', () => {
    allowQuit = true;
    tray.destroy();
    updater.stop();
    // Best-effort — don't await; quit shouldn't block on server shutdown.
    void embeddedServer.stop().catch(() => { /* ignore */ });
    try {
      if (!settings.get().rememberOpenTabsOnQuit) {
        windowState.save({ schemaVersion: 1, windows: [] });
        return;
      }
      windowState.save(serializeWindowsForQuit(windowManager.list()));
    } catch (e) {
      // Best-effort persistence — never block quit on a save error or a
      // destroyed-window access. Logged so we can spot regressions.
      log.warn('failed to persist window state on quit', { message: (e as Error).message });
    }
  });

  app.on('login', (event, _wc, _details, authInfo, callback) => {
    event.preventDefault();
    void ipcRef.current
      ?.requestHttpLogin(authInfo.host, authInfo.realm)
      .then((resp) => {
        if (resp.cancel || !resp.username) callback();
        else callback(resp.username, resp.password ?? '');
      })
      .catch(() => callback());
  });

  app.on('certificate-error', (event, _wc, _url, _err, _cert, callback) => {
    event.preventDefault();
    callback(false);
  });

  log.info('app ready');
}

function defaultBounds() {
  return { x: 100, y: 100, width: 1280, height: 800 };
}
