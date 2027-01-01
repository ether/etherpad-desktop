import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MediaPermissionDialog, MediaPermissionPrompt, MEDIA_ALLOW_DELAY_MS } from '../../src/dialogs/MediaPermissionDialog';
import { useShellStore, dialogActions } from '../../src/state/store';
import { setLanguage } from '../../src/i18n/index';

const ctx = { requestId: 'm1', workspaceName: 'Team', origin: 'https://pads.example.com', camera: true, microphone: true };

beforeEach(() => {
  useShellStore.setState(useShellStore.getInitialState());
  dialogActions.resetMediaPromptQueue();
  dialogActions.openDialog('mediaPermission', ctx);
  window.etherpadDesktop = {
    mediaPermission: { respond: vi.fn().mockResolvedValue({ ok: true, value: { ok: true } }) },
  };
});
afterEach(() => {
  vi.useRealTimers();
  setLanguage('en');
});

const allowButton = () => screen.getByRole('button', { name: 'Allow' });
const waitForAllow = () => vi.waitFor(() => expect(allowButton()).toBeEnabled(), { timeout: 3000 });

describe('MediaPermissionDialog', () => {
  it('names the origin, the instance and what is requested', () => {
    render(<MediaPermissionDialog />);
    expect(screen.getByRole('heading', { name: 'Allow camera and microphone?' })).toBeInTheDocument();
    expect(
      screen.getByText('https://pads.example.com (Team) wants to use your camera and microphone.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Allow is remembered for this instance. Block lasts until you restart the app.'),
    ).toBeInTheDocument();
  });

  it('says microphone only when only the microphone is requested', () => {
    dialogActions.openDialog('mediaPermission', { ...ctx, camera: false });
    render(<MediaPermissionDialog />);
    expect(screen.getByRole('heading', { name: 'Allow microphone?' })).toBeInTheDocument();
    expect(screen.getByText('https://pads.example.com (Team) wants to use your microphone.')).toBeInTheDocument();
  });

  it('says camera only when only the camera is requested', () => {
    dialogActions.openDialog('mediaPermission', { ...ctx, microphone: false });
    render(<MediaPermissionDialog />);
    expect(screen.getByRole('heading', { name: 'Allow camera?' })).toBeInTheDocument();
    expect(screen.getByText('https://pads.example.com (Team) wants to use your camera.')).toBeInTheDocument();
  });

  it('focuses Block, not Allow, when it opens', () => {
    render(<MediaPermissionDialog />);
    expect(screen.getByRole('button', { name: 'Block' })).toHaveFocus();
    expect(allowButton()).not.toHaveFocus();
  });

  it('a key press landing as the prompt opens answers Block', async () => {
    render(<MediaPermissionDialog />);
    await userEvent.keyboard('{Enter}');
    expect(window.etherpadDesktop.mediaPermission.respond).toHaveBeenCalledWith({ requestId: 'm1', allow: false });
    expect(window.etherpadDesktop.mediaPermission.respond).not.toHaveBeenCalledWith({ requestId: 'm1', allow: true });
  });

  it('ignores Allow until a short delay has passed', async () => {
    vi.useFakeTimers();
    render(<MediaPermissionDialog />);
    expect(allowButton()).toBeDisabled();
    act(() => allowButton().click());
    expect(window.etherpadDesktop.mediaPermission.respond).not.toHaveBeenCalled();
    expect(useShellStore.getState().openDialog).toBe('mediaPermission');
    act(() => vi.advanceTimersByTime(MEDIA_ALLOW_DELAY_MS - 50));
    expect(allowButton()).toBeDisabled();
    act(() => vi.advanceTimersByTime(50));
    expect(allowButton()).toBeEnabled();
  });

  it('starts the delay again for the next queued prompt', () => {
    vi.useFakeTimers();
    dialogActions.closeDialog();
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'a' });
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'b' });
    render(<MediaPermissionDialog />);
    act(() => vi.advanceTimersByTime(MEDIA_ALLOW_DELAY_MS));
    expect(allowButton()).toBeEnabled();
    act(() => screen.getByRole('button', { name: 'Block' }).click());
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'b' });
    expect(allowButton()).toBeDisabled();
  });

  it('Allow answers allow=true and closes', async () => {
    render(<MediaPermissionDialog />);
    await waitForAllow();
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(window.etherpadDesktop.mediaPermission.respond).toHaveBeenCalledWith({ requestId: 'm1', allow: true });
    expect(useShellStore.getState().openDialog).toBeNull();
  });

  it('Block answers allow=false', async () => {
    render(<MediaPermissionDialog />);
    await userEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(window.etherpadDesktop.mediaPermission.respond).toHaveBeenCalledWith({ requestId: 'm1', allow: false });
  });

  it('Escape counts as Block', async () => {
    render(<MediaPermissionDialog />);
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() =>
      expect(window.etherpadDesktop.mediaPermission.respond).toHaveBeenCalledWith({ requestId: 'm1', allow: false }),
    );
  });

  it('renders the German strings', () => {
    setLanguage('de');
    render(<MediaPermissionDialog />);
    expect(screen.getByRole('heading', { name: 'Kamera und Mikrofon erlauben?' })).toBeInTheDocument();
    expect(
      screen.getByText('https://pads.example.com (Team) möchte deine Kamera und dein Mikrofon verwenden.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Erlauben' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Blockieren' })).toBeInTheDocument();
  });
});

describe('media prompt and other dialogs', () => {
  it('waits for an open dialog to close instead of replacing it', () => {
    dialogActions.closeDialog();
    dialogActions.openDialog('settings');
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'm2' });
    expect(useShellStore.getState().openDialog).toBe('settings');
    dialogActions.closeDialog();
    expect(useShellStore.getState().openDialog).toBe('mediaPermission');
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'm2' });
  });

  it('queues a second prompt behind the first', () => {
    dialogActions.closeDialog();
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'a' });
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'b' });
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'a' });
    dialogActions.closeDialog();
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'b' });
    dialogActions.closeDialog();
    expect(useShellStore.getState().openDialog).toBeNull();
  });

  it('comes back after another dialog opens over it', () => {
    dialogActions.closeDialog();
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'm3' });
    dialogActions.openDialog('quickSwitcher');
    expect(useShellStore.getState().openDialog).toBe('quickSwitcher');
    dialogActions.closeDialog();
    expect(useShellStore.getState().openDialog).toBe('mediaPermission');
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'm3' });
  });
});

describe('queued prompts as the app shows them', () => {
  it('the next prompt mounts fresh: Block focused, Allow disabled, after Allow on the first', async () => {
    vi.useFakeTimers();
    dialogActions.closeDialog();
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'mic', camera: false });
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'cam', microphone: false });
    render(<MediaPermissionPrompt />);
    act(() => vi.advanceTimersByTime(MEDIA_ALLOW_DELAY_MS));
    act(() => allowButton().focus());
    act(() => allowButton().click());
    expect(screen.getByRole('heading', { name: 'Allow camera?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Block' })).toHaveFocus();
    expect(allowButton()).toBeDisabled();
  });

  it('drops a prompt main stopped waiting for, open or queued', () => {
    dialogActions.closeDialog();
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'a' });
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'b' });
    dialogActions.requestMediaPermission({ ...ctx, requestId: 'c' });
    dialogActions.cancelMediaPermission('b');
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'a' });
    dialogActions.cancelMediaPermission('a');
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'c' });
    dialogActions.cancelMediaPermission('c');
    expect(useShellStore.getState().openDialog).toBeNull();
  });

  it('a cancel for another prompt leaves the open one alone', () => {
    dialogActions.cancelMediaPermission('other');
    expect(useShellStore.getState().openDialog).toBe('mediaPermission');
    expect(useShellStore.getState().dialogContext).toMatchObject({ requestId: 'm1' });
  });
});
