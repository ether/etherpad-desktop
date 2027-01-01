import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MediaPermissionDialog } from '../../src/dialogs/MediaPermissionDialog';
import { useShellStore, dialogActions } from '../../src/state/store';
import { setLanguage } from '../../src/i18n/index';

const ctx = { requestId: 'm1', workspaceName: 'Team', origin: 'https://pads.example.com', camera: true, microphone: true };

beforeEach(() => {
  useShellStore.setState(useShellStore.getInitialState());
  dialogActions.openDialog('mediaPermission', ctx);
  window.etherpadDesktop = {
    mediaPermission: { respond: vi.fn().mockResolvedValue({ ok: true, value: { ok: true } }) },
  };
});
afterEach(() => setLanguage('en'));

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
    expect(screen.getByText('https://pads.example.com (Team) wants to use your microphone.')).toBeInTheDocument();
  });

  it('Allow answers allow=true and closes', async () => {
    render(<MediaPermissionDialog />);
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
