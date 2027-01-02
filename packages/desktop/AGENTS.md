# AGENTS.md

Guidance for AI agents (Claude, Copilot, Cursor, etc.) working in this repo.

## TL;DR

- TypeScript strict end-to-end, React 19 + Zustand 5 renderer, Electron 41 main.
- All persistent state lives in main-process stores; renderer talks to disk only via IPC.
- IPC payloads are Zod-validated; channels live in `packages/shell/src/ipc/channels.ts`.
- Pad content runs in `WebContentsView`s isolated by per-workspace partitions.
- Tests are click-driven and outcome-asserting (no fluffy mounts).
- `pnpm test` (vitest), `pnpm test:e2e` (Playwright Electron), `pnpm package` (electron-builder).

## Dev loop

| Command | Purpose |
|---|---|
| `pnpm install` | Install deps. Uses pnpm; canonical version pinned in `packageManager`. |
| `pnpm dev` | electron-vite dev mode. Main + preload bundled, renderer served at :5173. |
| `pnpm typecheck` | `tsc -b` across all 4 leaf tsconfigs. Must exit 0. |
| `pnpm lint` | ESLint over `src/` + `tests/`. |
| `pnpm format` | Prettier write. |
| `pnpm test` | Vitest unit + component tests (single run). |
| `pnpm test:watch` | Vitest watch mode. |
| `pnpm test:e2e` | Playwright Electron E2E. Requires Etherpad on `:9003` (auto-spun by global setup). Auto-runs under `xvfb-run` when available so no windows steal focus. Set `E2E_NO_XVFB=1` to disable. |
| `pnpm build` | Production build → `out/main`, `out/preload`, `out/renderer`. |
| `pnpm package` | Build + electron-builder → AppImage + .deb under `release/`. |

After main-process source changes, **restart `pnpm dev`** — Vite HMR only covers the renderer. Main + preload changes need a full restart.

## Architecture

- **Main** (`src/main/`): app lifecycle, native menu, single-instance lock, stores, IPC handlers, BaseWindow + WebContentsView orchestration. Bundled to CJS (`out/main/index.cjs`).
- **Preload** (`src/preload/`): one file. `contextBridge.exposeInMainWorld('etherpadDesktop', api)`. Bundled to CJS.
- **Renderer entry** (`src/renderer/`): Electron-specific bootstrap. Mounts `<App />` from `@etherpad/shell` after calling `setPlatform(createElectronPlatform())`. The React shell itself lives in `packages/shell`.
- **Shell** (`packages/shell/src/`): React + Zustand shell, dialogs, rail/sidebar/tabs, i18n, types, Zod schemas, IPC channel constants. Imported via the `@etherpad/shell` workspace dep. Main/preload still import shared types via the `@shared/*` alias, which now resolves to `packages/shell/src/*`.
- **Window model**: each app window is a `BaseWindow` containing one shell `WebContentsView` (the React UI) + N pad `WebContentsView`s (one per open tab). Pad views are positioned over the shell's "main area" rect by `TabManager`.
- **Visibility invariant** (`TabManager`): exactly one pad view is `setVisible(true)` at a time = the active tab. All others are `setVisible(false)`. When a dialog is open, all pad views are hidden so the dialog (which lives in the shell view's HTML) shows through.
- **Per-workspace partitions**: `partitionFor(workspaceId)` → `'persist:ws-${id}'`. Cookies, localStorage, IndexedDB are isolated per workspace.

## Conventions

- TypeScript strict; no `.js` files in source tree.
- ESLint 9 flat config (`eslint.config.js`). No `.eslintrc.*` files. Run `pnpm lint` (no `--ext` flag needed — extensions are inferred from the globs in the config).
- All persistent state goes through main-process stores (`workspace-store`, `pad-history-store`, `settings-store`, `window-state-store`). Renderer NEVER touches disk.
- IPC payloads are Zod-validated in main via `wrapHandler(channel, schema, handler)`. Channels are constants in `packages/shell/src/ipc/channels.ts` (`CH.WORKSPACE_LIST` etc.).
- Each `WebContentsView` is created via `pad-view-factory.ts` — single seam for future offline-cache / embedded-server work.
- E2E tests use port `9003` for the Etherpad fixture (NEVER `9001` — that's reserved for the user's ad-hoc local testing).
- Commits: conventional style (`feat(scope): …`, `fix(scope): …`, `test(e2e): …`, `docs(scope): …`).
- Push to `origin/feat/linux-mvp` after every fix or feature commit. Don't batch.

## Embedded Etherpad server (Spec 5 v1)

`etherpad-desktop` can spawn a local Etherpad on demand for users who don't
have a remote server. The controller in `src/main/embedded/embedded-server.ts`
is a singleton that spawns the **bundled Etherpad source** with `node
--require tsx/cjs node/server.ts --settings <path>` against a settings file
under `userData/embedded-etherpad/`.

The source tree lives at `packages/desktop/resources/etherpad/` in dev (fetched
by `pnpm fetch:etherpad`, gitignored) and at `<resourcesPath>/etherpad/` in a
packaged app (electron-builder copies it via `extraResources`).
`findBundledEtherpadDir({ resourcesPath, appRoot })` is the single seam that
discovers it.

The pinned Etherpad core release is the `version` field of
`packages/desktop/etherpad-version.json` (`{ "version": "vX.Y.Z", "sha256": "<hex>" }`), read by
`scripts/fetch-etherpad.mjs`, which downloads the tag's source tarball from
`github.com/ether/etherpad` and refuses it unless its SHA-256 matches
`sha256`. `bump-etherpad.yml` writes both fields. The install runs with
`--ignore-scripts`, and `release.yml` checks out with
`persist-credentials: false`. Keep it the only place the version lives so a
bump is a one-file change. The fetch script is idempotent — re-running is a
no-op unless the marker file mismatches or `--force` is passed.

Etherpad 3.x notes:

- Core needs Node >= 24 at runtime. Production spawns Electron-as-Node
  (Electron 43 = Node 24.22), so system Node is not used. The fetch step's
  `pnpm install` switches to the pnpm version core pins in its
  `packageManager` field (pnpm 12 for 3.5.0).
- The settings file the controller writes sets `updates.tier: "off"` and
  `privacy.updateCheck: false`: core's own updater would otherwise show an
  "update available" banner in every pad (and higher tiers rewrite the
  install). The bundled server is updated by shipping a desktop release.
- Etherpad is a pnpm workspace, so the hoisted install puts runtime deps in
  `resources/etherpad/node_modules`. electron-builder drops the top-level
  `node_modules` of an `extraResources` dir, so `build/electron-builder.yml`
  copies it with its own entry. Without it the packaged server cannot find
  `tsx/cjs`.
- Core writes into its own install dir (`var/session-credential.key`,
  `var/installed_plugins.json`, `var/js/`, `src/plugin_packages/`,
  `SESSIONKEY.txt`, `APIKEY.txt`); its root comes from where its source
  files are, not from a setting. Packaged installs are read-only, so
  `src/main/embedded/runtime-root.ts` runs core from
  `userData/embedded-etherpad/runtime/`: a copy of `src/` (~11 MB, refreshed
  when the bundled version changes), a `node_modules/` of links (junctions
  on Windows) into the bundle, and core's `var/` kept across updates.
  `ep_etherpad-lite` must link to the copied `src/`, not the bundle, or core
  is loaded from two paths. Never spawn core with the bundle as cwd.
- `ci.yml`'s `embedded` job fetches the pinned core, boots it inside the app
  and types into a pad (`tests/e2e/embedded-workspace.spec.ts`), then repeats
  that with the bundled tree made read-only (`embedded-readonly.spec.ts`).
  That job is what makes a version bump safe to merge.

**Why bundled instead of `npx etherpad-lite@latest`:** the `etherpad-lite`
and `etherpad` npm packages were both unpublished, so the previous flow
404'd on every cold start. Bundling solves that + skips the multi-hundred-MB
npx download per machine.

The `Workspace.kind` field distinguishes `'remote'` (default for back-compat)
from `'embedded'`. The `AddWorkspaceDialog` exposes a "Use a local server"
checkbox; embedded workspaces skip the URL probe and disable the URL field.

The embedded server controller accepts injected `spawnFn` and `findFreePortFn`
so unit tests can stub out child_process without mocking Node internals.

**Port across relaunches.** The embedded workspace stores the server URL,
and saved tabs reopen at it. `start()` reuses the port the previous run
wrote into `embedded-etherpad/settings.json` (next to `runtime/`, not inside
it, so a runtime refresh keeps it) when it's free, otherwise it
takes a new one and `lifecycle.ts` rewrites the embedded workspace URLs
(`syncEmbeddedWorkspaceUrls`). Restored embedded tabs wait for the eager
start to finish, and a tab that fails to load is logged, never fatal to
boot. `tests/e2e/embedded-relaunch.spec.ts` covers both cases.

**Runtime prerequisite (dev only):** the host machine must have `node` on
`PATH` for the spawn to succeed. Production installers will bundle node via
electron-builder when we're ready to ship; for now the dev machine's `node`
is used.

The E2E test for embedded workspaces (`tests/e2e/embedded-workspace.spec.ts`)
is skipped by default (requires `E2E_EMBEDDED=1` env var) because spinning
up Etherpad even from the bundled source adds ~30s. Unit-level coverage in
`tests/main/embedded/embedded-server.spec.ts` provides the logic guarantees.

## Auto-updater (packaged builds only)

`src/main/app/updater.ts` loads electron-updater only when `app.isPackaged`,
so dev runs and the normal e2e suite never exercise it. Two rules:

- Read `autoUpdater` through `pickAutoUpdater()`. The CJS main bundle keeps
  `await import('electron-updater')` as a native import, and Node's ESM
  loader can't see electron-updater's getter-defined `autoUpdater` export, so
  it only exists on `default` (issue #97).
- `createUpdater()` never throws. If the updater can't load it logs an error,
  reports `{ kind: 'unsupported' }`, and the app boots without it.

`ci.yml`'s `packaged-linux` job packages the `--linux dir` build and runs
`tests/e2e/packaged-boot.spec.ts` against it (`E2E_PACKAGED_APP=<executable>`).

## Distribution

| Format | Workflow | Notes |
|---|---|---|
| AppImage | `release.yml` | Attached to GitHub Release on `v*` tag. |
| .deb | `release.yml` | Attached to GitHub Release on `v*` tag. |
| Snap | `snap-publish.yml` | Built via electron-builder's snap target (snapcraft destructive-mode). Published to edge and stable on a semver tag; the publish job runs in the `snap-store-stable` GitHub Environment, so its reviewers approve each publish. |

**Snap maintainer setup (one-time):**
1. `snapcraft register etherpad-desktop` — claim the name on the Snap Store.
2. Generate a credential: `snapcraft export-login --snaps etherpad-desktop --channels edge,stable --acls package_access,package_push,package_release -` and save as repo secret `SNAPCRAFT_STORE_CREDENTIALS`.
3. Create a GitHub Environment `snap-store-stable` with required reviewers and a deployment rule limited to `v*` tags. `SNAPCRAFT_STORE_CREDENTIALS` stays a repo secret; the environment's reviewer gate is what protects it, because only the publish job reads it and that job waits for approval.

See `.github/workflows/snap-publish.yml` header comment for full detail.

## CI / Dependabot

- Dependabot is configured for npm and GitHub Actions deps (`.github/dependabot.yml`).
- Dependabot PRs auto-merge once CI passes (`.github/workflows/dependabot-auto-merge.yml`). No semver filter: trust CI for major bumps too; CI gates breakage.
- The auto-merge job runs only for PRs whose author is `dependabot[bot]` and whose head branch is in this repo. It waits for the `lint-typecheck-test` and `e2e` jobs using `lewagon/wait-on-check-action`, then enables squash auto-merge pinned to the head commit.
- Third-party actions (anything outside `actions/*`) are pinned by commit SHA with the tag in a comment. Dependabot keeps them current.
- `bump-etherpad.yml` (every 6h + manual dispatch) opens a `fix(deps): bump bundled Etherpad to vX.Y.Z` PR when ether/etherpad has a newer release than `packages/desktop/etherpad-version.json`, then dispatches `ci.yml` on it (a PR opened with `GITHUB_TOKEN` gets no `pull_request` runs). It closes older bump PRs it supersedes. Bump PRs are not auto-merged; a person merges them once green.
- Releases: merging release-please's PR tags `vX.Y.Z` as a draft release, and `release-please.yml` dispatches `release.yml` + `snap-publish.yml` on the tag (tags made with `GITHUB_TOKEN` don't fire tag-push triggers). `release.yml`'s `publish` job publishes the draft once Linux, macOS and Windows installers are all attached; if any build fails it stays a draft.

## House rules

- Match the spec at `docs/superpowers/specs/2026-05-03-etherpad-desktop-linux-mvp-design.md` and the plan at `docs/superpowers/plans/2026-05-03-etherpad-desktop-linux-mvp.md`.
- Never log pad content, pad names, or server URLs. Workspace IDs (UUIDs) are fine.
- Never use the name "etherpad-lite" in new code/packaging/docs — the project is "etherpad". Legacy URL refs in code (e.g. `github.com/ether/etherpad-lite` for upstream attribution) can stay.
- `i18n` for ALL user-facing strings. Shell uses `t.<section>.<key>` in `packages/shell/src/i18n/`. Pad webview honours `?lang=<code>` URL params.

## Testing standards

The bar is **solid, not fluffy**:

- Tests must drive events (`userEvent.click`, `fireEvent.change`, `<page>.click()`), not state injection (state injection is fine for setting up preconditions, but not for the assertion path).
- Tests must assert behavioural outcomes — IPC calls with the right shape, store mutations, dialog dismissal, side effects. NOT just "heading exists."
- Every IPC handler has a happy-path test AND a failure-path test (invalid payload, missing entity, store error).
- Every event subscription in `App.tsx` has a renderer test that fires the event and asserts the resulting store/IPC reaction.
- Every menu item has both an IPC-level test (in `keyboard-shortcuts.spec.ts`) AND a real `Menu.getApplicationMenu().items[…].click()` test (in `menu-click.spec.ts`).
- Coverage audit at `docs/test-coverage-audit.md` — keep it current as new surface lands.

## Tray module

`src/main/app/tray.ts` exports `setupTray(opts) → TrayController`. The controller is lazily created — `setEnabled(true)` builds the Tray; `setEnabled(false)` destroys it. Construction errors (e.g., DEs without a system tray) are caught and logged; the setting still persists but has no visible effect.

The `minimizeToTray` setting (default `false`) wires into `lifecycle.ts`:
- `AppWindow` takes a `getMinimizeToTray?: () => boolean` callback; when it returns `true`, the `close` event is intercepted and the window is hidden instead.
- `window-all-closed` skips `app.quit()` when `minimizeToTray` is on.
- `before-quit` sets `allowQuit = true` and calls `tray.destroy()` so subsequent close events no longer intercept.
- Settings changes to `minimizeToTray` call `tray.setEnabled(...)` via `ctx.onMinimizeToTrayChanged`.

## Known gotchas (paid for in production-bug currency)

These are real bugs we've hit and fixed in this codebase. Keep them in mind:

1. **CSP must allow `'unsafe-eval'`** in dev so Vite HMR works. The shell renderer's CSP is in `src/renderer/index.html`. The relaxation only affects shell-bundled JS; pad content runs in separate `WebContentsView`s.

2. **`exactOptionalPropertyTypes: true`** mismatches with Zod's `.optional()` (which infers `T | undefined` rather than `T?`). Where this bites: `PadHistoryEntry.title?` vs `padHistoryEntrySchema.title.optional()` → cast at the boundary. See `src/main/pads/pad-history-store.ts`.

3. **Vitest 4.x** — `test.workspace` was removed. Projects are now declared inline via `test.projects` in `vitest.config.ts`. The `vitest.workspace.ts` file (with `defineWorkspace`) is no longer auto-discovered; keep projects in `vitest.config.ts`. The `--workspace` CLI flag is also gone.

4. **TypeScript composite projects** — leaf configs (`main`, `preload`, `renderer`) reference `../shell/tsconfig.shell.json` AND set `paths: { '@shared/*': ['../shell/src/*'] }`. Do NOT add shell sources to leaf `include` arrays — that double-compiles them and corrupts cross-project type checking.

5. **`baseUrl: '.'` is required** in any tsconfig that uses non-relative `paths` patterns (TS5090).

6. **`electron-log/main` imports `electron` eagerly.** A test running in node-env Vitest can't load it. The logger module dynamic-imports it inside async `configureLogging`/`getLogger`, keeping the `redactForLog` pure-function export available for tests without electron present.

7. **Pure functions used by both lifecycle and tests must be in standalone files** that don't import `electron`. Example: `src/main/app/quit-state.ts` exports `serializeWindowsForQuit` so the test in `tests/main/app/lifecycle-quit.spec.ts` can import without triggering electron module load.

8. **Native menu accelerators are not deliverable via Playwright in xvfb/headless.** To test menu-fired actions, use either:
   - `app.evaluate(({ webContents }) => webContents.getAllWebContents().forEach(...))` to fire the IPC channel directly (faster but doesn't exercise the menu's click handler).
   - `app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(...).submenu.items.find(...).click())` to programmatically click the actual menu item (covers the `cb.<x>()` → `broadcastShell` path).
   We have BOTH in the suite (`keyboard-shortcuts.spec.ts` and `menu-click.spec.ts`).

9. **Pad views stack ON TOP of the shell view** in `BaseWindow.contentView` (later-added = on top). HTML rendered by the shell renderer (e.g. dialog overlays) cannot paint over a pad view. Solution: `setPadViewsHidden(true)` whenever `openDialog !== null`; `applyVisibility()` restores after.

10. **Tab visibility invariant** — exactly one pad view is `setVisible(true)` at a time = the active tab. `TabManager.applyVisibility()` is the single enforcer; every method that mutates state calls it.

11. **Renderer must subscribe to event broadcasts** to keep its store fresh. Main process only persists; the renderer has its own copy of state in Zustand and ONLY refreshes when it receives an `EV_*` event. Forget to subscribe → "Save doesn't save" symptoms.

12. **Pad URL must include `?lang=<code>`** to set Etherpad's pad UI language. Pure `webContents.reload()` does NOT pick up a setting change because the URL is unchanged. Use `webContents.loadURL(newUrl)` to apply language changes.

13. **Electron silently denies all permission requests by default.** `session.setPermissionRequestHandler` must be called for plugins like `ep_webrtc` that need camera/mic (`'media'`). See `src/main/app/permissions.ts` and the `installPermissionHandler` calls in `lifecycle.ts` (default session and existing workspaces) and `handlers.ts` (per-workspace partitions on add). Workspace sessions only answer requests from the workspace's own origin (cross-origin iframes get nothing); camera/mic show the shell's `MediaPermissionDialog` once per workspace and origin, and Allow is saved in `media-permissions.json` in userData.

### Manual smoke test — plugin permissions (ep_webrtc)

1. Stop your local Etherpad: `pkill -f 'node.*9001'`.
2. Install the plugin: `cd /home/jose/etherpad/etherpad-lite/src && pnpm add ep_webrtc`.
3. Restart: `pnpm --filter ep_etherpad-lite run prod -- --settings /tmp/epd-adhoc/settings.json &`.
4. In the desktop app, open a pad on http://127.0.0.1:9001.
5. Click the camera icon (ep_webrtc adds one).
6. The shell should show the "Allow camera and microphone?" prompt; click Allow. If camera/mic is silently denied, the per-workspace partition didn't pick up the handler; check `installPermissionHandler` is called for both the default session and `persist:ws-<id>`.

13. **Zustand selectors that build new arrays/objects per call** (e.g. `s => s.padHistory[wsId] ?? []`) cause infinite re-render loops. Use a stable empty-value sentinel: `const EMPTY: never[] = []`; return that instead of `[]` literals. Pattern in `PadSidebar.tsx` and `OpenPadDialog.tsx`.

14. **Platform reads in `packages/shell/src/platform/ipc.ts` are lazy** (`getPlatform()` is called on each `ipc.*` access), so tests can override by calling `setPlatform(buildMockPlatform({...}))` between cases. The legacy `window.etherpadDesktop = {…}` test pattern still works — `tests/setup.ts` installs a setter that routes the assignment through `setPlatform()`.

15. **Quit must be defensive** — a window may already be destroyed when `before-quit` fires (user hit X). Use `serializeWindowsForQuit` which filters `!w.window.isDestroyed()` before serialising. The `closed` event on each `BaseWindow` calls `windowManager.forget(win)` so the manager drops stale refs without calling `.destroy()` again.

16. **CI: `pnpm/action-setup`** — do NOT pass `version:` when `package.json` has a `packageManager` field. pnpm-action-setup v4 errors on the conflict. Just `- uses: pnpm/action-setup@v4` with no `with:` block. The `packageManager` field is canonical.

17. **Menu item handlers without renderer wiring are dead.** When adding a `menu.<x>` IPC channel, also add the `if (k === 'menu.<x>') …` branch in `App.tsx`'s `onMenuShellMessage` callback. The menu-click E2E test catches this.

## Tests as documentation

When in doubt about a behaviour, search the test names — they describe the contract. `packages/desktop/tests/e2e/*.spec.ts` are the user-flow contracts; `packages/shell/tests/**/*.spec.tsx` are the per-component contracts; `packages/desktop/tests/main/*.spec.ts` are the per-module contracts.

## When changing surface area

If you add a new IPC channel, dialog, menu item, event, or component:
1. Add the implementation.
2. Add a unit test (vitest) that drives the new surface.
3. Add an E2E test (Playwright) if there's a user-visible flow.
4. Update `docs/test-coverage-audit.md` with the new surface entry.
5. Update this `AGENTS.md` if it introduces a new gotcha or convention.
6. Push.

## Pointers

- Spec: `docs/superpowers/specs/2026-05-03-etherpad-desktop-linux-mvp-design.md`
- Plan: `docs/superpowers/plans/2026-05-03-etherpad-desktop-linux-mvp.md`
- Coverage audit: `docs/test-coverage-audit.md`
- Manual smoke checklist: `docs/smoke-test.md`
