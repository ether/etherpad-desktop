import { describe, it, expect, vi } from 'vitest';
import { PadViewFactory } from '../../../src/main/pads/pad-view-factory';

describe('PadViewFactory onViewCreated', () => {
  it('reports the view and workspace before the first load starts', async () => {
    const order: string[] = [];
    const view = {
      webContents: {
        loadURL: vi.fn(async () => {
          order.push('load');
        }),
        on: vi.fn(),
        getUserAgent: () => 'UA',
        setUserAgent: vi.fn(),
        focus: vi.fn(),
        id: 3,
      },
      setBounds: vi.fn(),
      setVisible: vi.fn(),
    };
    const Ctor = vi.fn(function () {
      return view;
    });
    const onViewCreated = vi.fn(() => order.push('created'));
    const factory = new PadViewFactory({ WebContentsView: Ctor as never, onViewCreated });
    await factory.create({ workspaceId: 'ws-1', src: 'https://x/p/a', preloadPath: '/p' });
    expect(onViewCreated).toHaveBeenCalledWith(view, 'ws-1');
    expect(order).toEqual(['created', 'load']);
  });
});
