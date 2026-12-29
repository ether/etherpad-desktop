// Regression coverage for issue #97: packaged builds died at boot with
// "Cannot set properties of undefined (setting 'autoDownload')" because
// `(await import('electron-updater')).autoUpdater` is undefined when Node
// loads the CJS package through its ESM loader.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const mockApp = vi.hoisted(() => ({ isPackaged: true }));
vi.mock('electron', () => ({ app: mockApp }));

import { createUpdater, pickAutoUpdater } from '../../../src/main/app/updater';
import type { AutoUpdaterImpl } from '../../../src/main/app/updater';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function makeFake() {
  const ee = new EventEmitter();
  const fake: AutoUpdaterImpl & { _ee: EventEmitter } = {
    _ee: ee,
    autoDownload: false,
    autoInstallOnAppQuit: true,
    on: (event, listener) => {
      ee.on(event, listener as (...args: unknown[]) => void);
    },
    checkForUpdates: vi.fn().mockResolvedValue(null),
    quitAndInstall: vi.fn(),
  };
  return fake;
}

/** What Node's native `import('electron-updater')` hands back: no named autoUpdater. */
function nativeNamespaceShape(autoUpdater: unknown) {
  return { default: { autoUpdater }, AppImageUpdater: class {}, __esModule: true };
}

beforeEach(() => {
  mockApp.isPackaged = true;
  log.warn.mockClear();
  log.error.mockClear();
});

describe('electron-updater interop under the native ESM loader', () => {
  it('Node exposes autoUpdater only on `default` (the shape that broke #97)', () => {
    // Run a real Node process, the same loader Electron's main process uses
    // for the bundle's `await import()`. Only property descriptors are read so
    // the lazy getter (which needs Electron's `app`) never fires.
    const desktopDir = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
    const script = `
      const ns = await import('electron-updater');
      const d = Object.getOwnPropertyDescriptor(ns.default, 'autoUpdater');
      console.log(JSON.stringify({ named: 'autoUpdater' in ns, onDefault: typeof d?.get }));
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: desktopDir,
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual({ named: false, onDefault: 'function' });
  });

  it('pickAutoUpdater reads autoUpdater from `default`', () => {
    const fake = makeFake();
    expect(pickAutoUpdater(nativeNamespaceShape(fake))).toBe(fake);
  });

  it('pickAutoUpdater still accepts a named export', () => {
    const fake = makeFake();
    expect(pickAutoUpdater({ autoUpdater: fake })).toBe(fake);
  });

  it('pickAutoUpdater throws a clear error when neither is present', () => {
    expect(() => pickAutoUpdater({ default: {} })).toThrow(/did not export autoUpdater/);
    expect(() => pickAutoUpdater(null)).toThrow(/did not export autoUpdater/);
  });
});

describe('createUpdater when packaged', () => {
  it('wires the autoUpdater found on `default` of the module namespace', async () => {
    const fake = makeFake();
    const ctl = await createUpdater({
      log,
      loadModule: () => Promise.resolve(nativeNamespaceShape(fake)),
    });
    expect(fake.autoDownload).toBe(true);
    expect(fake.autoInstallOnAppQuit).toBe(false);
    expect(ctl.getState()).toEqual({ kind: 'idle' });
    fake._ee.emit('checking-for-update');
    expect(ctl.getState()).toEqual({ kind: 'checking' });
  });

  it('does not throw when the module has no autoUpdater; reports unsupported', async () => {
    const ctl = await createUpdater({ log, loadModule: () => Promise.resolve({ default: {} }) });
    expect(ctl.getState()).toMatchObject({ kind: 'unsupported' });
    expect(log.error).toHaveBeenCalledWith(
      'auto-updater unavailable; continuing without it',
      expect.objectContaining({ message: expect.stringMatching(/autoUpdater/) }),
    );
    // The controller is inert but safe to drive.
    await expect(ctl.check()).resolves.toBeUndefined();
    expect(() => ctl.installAndRestart()).not.toThrow();
    ctl.startAutoCheck(1000);
    ctl.stop();
  });

  it('does not throw when importing electron-updater fails', async () => {
    const ctl = await createUpdater({
      log,
      loadModule: () => Promise.reject(new Error("Cannot find module 'electron-updater'")),
    });
    expect(ctl.getState()).toMatchObject({ kind: 'unsupported' });
    expect(log.error).toHaveBeenCalledWith(
      'auto-updater unavailable; continuing without it',
      { message: "Cannot find module 'electron-updater'" },
    );
  });

  it('does not throw when the autoUpdater getter itself throws', async () => {
    const mod = {
      default: Object.defineProperty({}, 'autoUpdater', {
        get() {
          throw new Error('package-type probe failed');
        },
      }),
    };
    const ctl = await createUpdater({ log, loadModule: () => Promise.resolve(mod) });
    expect(ctl.getState()).toMatchObject({ kind: 'unsupported' });
  });
});
