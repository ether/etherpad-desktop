import { describe, it, expect, vi } from 'vitest';
import { PadViewFactory } from '../../../src/main/pads/pad-view-factory';
import { TabManager } from '../../../src/main/tabs/tab-manager';

function fakeView() {
  return {
    webContents: {
      loadURL: vi.fn().mockResolvedValue(undefined),
      on: vi.fn(),
      getUserAgent: () => 'UA',
      setUserAgent: vi.fn(),
      focus: vi.fn(),
      id: 1,
    },
    setBounds: vi.fn(),
    setVisible: vi.fn(),
  };
}

describe('pad views without a preload', () => {
  it('creates the view with no preload when none is given', async () => {
    const ctorArgs: Array<{ webPreferences: Record<string, unknown> }> = [];
    const Ctor = vi.fn(function (this: unknown, args: { webPreferences: Record<string, unknown> }) {
      ctorArgs.push(args);
      return fakeView();
    });
    const factory = new PadViewFactory({ WebContentsView: Ctor as never });
    await factory.create({ workspaceId: 'abc', src: 'https://x/p/a' });
    expect(ctorArgs[0]!.webPreferences).not.toHaveProperty('preload');
    expect(ctorArgs[0]!.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false });
  });

  it('TabManager passes no preload when it has none', async () => {
    const create = vi.fn(async () => fakeView());
    const mgr = new TabManager({
      viewHost: { add: vi.fn(), remove: vi.fn(), mainArea: () => ({ x: 0, y: 0, width: 1, height: 1 }) },
      factory: { create } as never,
      onTabsChanged: vi.fn(),
      onTabState: vi.fn(),
    });
    await mgr.open({ workspaceId: 'w', padName: 'p', src: 'https://x/p/p' });
    expect(create).toHaveBeenCalledWith({ workspaceId: 'w', src: 'https://x/p/p' });
  });
});
