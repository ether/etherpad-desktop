import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  installPermissionHandler,
  isWorkspaceOrigin,
  type MediaPermissionDeps,
  type MediaPromptRequest,
} from '../../../src/main/app/permissions';
import { MediaPermissionStore } from '../../../src/main/app/media-permission-store';

type RequestHandler = (
  wc: unknown,
  perm: string,
  cb: (allow: boolean) => void,
  details?: { requestingUrl?: string; mediaTypes?: string[] },
) => void;
type CheckHandler = (
  wc: unknown,
  perm: string,
  origin: string,
  details?: { securityOrigin?: string; mediaType?: string; isMainFrame?: boolean },
) => boolean;
type DeviceHandler = (d: { deviceType: string; origin: string }) => boolean;

const WS = 'ws-1';
const SERVER = 'https://pads.example.com';
const PAD = `${SERVER}/p/call`;

function padWc(url = PAD) {
  return { id: 3, getURL: () => url };
}

let dir: string;
let store: MediaPermissionStore;
let prompt: ReturnType<typeof vi.fn<(req: MediaPromptRequest) => Promise<boolean | null>>>;
let request: RequestHandler;
let check: CheckHandler;
let device: DeviceHandler;
let serverUrl: string;

function install() {
  const sess = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
  };
  const deps: MediaPermissionDeps = {
    workspace: (id) => (id === WS ? { name: 'Team', serverUrl } : null),
    decisions: store,
    prompt,
  };
  installPermissionHandler(sess as never, { workspaceId: WS, deps });
  request = sess.setPermissionRequestHandler.mock.calls[0]![0] as RequestHandler;
  check = sess.setPermissionCheckHandler.mock.calls[0]![0] as CheckHandler;
  device = sess.setDevicePermissionHandler.mock.calls[0]![0] as DeviceHandler;
}

const ask = (perm: string, details: { requestingUrl?: string; mediaTypes?: string[] }, wc = padWc()) =>
  new Promise<boolean>((resolve) => request(wc, perm, resolve, details));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'epd-mediaperm-'));
  store = new MediaPermissionStore(join(dir, 'media-permissions.json'));
  prompt = vi.fn(async (): Promise<boolean | null> => true);
  serverUrl = SERVER;
  install();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('camera and microphone prompt', () => {
  it('asks the user the first time and names what is requested', async () => {
    expect(await ask('media', { requestingUrl: PAD, mediaTypes: ['video', 'audio'] })).toBe(true);
    expect(prompt).toHaveBeenCalledWith({
      workspaceId: WS,
      workspaceName: 'Team',
      origin: SERVER,
      camera: true,
      microphone: true,
    });
    const onlyMic = vi.fn(async () => true);
    prompt = onlyMic;
    install();
    await ask('media', { requestingUrl: 'https://pads.example.com:8443/p/x', mediaTypes: ['audio'] });
    // Other port = other origin: refused without asking.
    expect(onlyMic).not.toHaveBeenCalled();
  });

  it('remembers Allow per workspace and origin, on disk', async () => {
    await ask('media', { requestingUrl: PAD });
    await ask('media', { requestingUrl: `${SERVER}/p/other` });
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(join(dir, 'media-permissions.json'), 'utf8')).media).toEqual({
      [WS]: { [SERVER]: { audio: 'allow', video: 'allow' } },
    });
    // A new run reads the saved answer.
    const reloaded = new MediaPermissionStore(join(dir, 'media-permissions.json'));
    expect(reloaded.get(WS, SERVER, 'video')).toBe('allow');
    expect(reloaded.get('ws-2', SERVER, 'video')).toBeUndefined();
  });

  it('remembers Block for this run only, and does not ask again meanwhile', async () => {
    prompt.mockResolvedValue(false);
    expect(await ask('media', { requestingUrl: PAD })).toBe(false);
    expect(await ask('media', { requestingUrl: PAD })).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(check(padWc(), 'media', SERVER)).toBe(false);
    const reloaded = new MediaPermissionStore(join(dir, 'media-permissions.json'));
    expect(reloaded.get(WS, SERVER, 'audio')).toBeUndefined();
  });

  it('shows one prompt for concurrent requests from the same origin', async () => {
    let answer!: (v: boolean) => void;
    prompt.mockReturnValue(new Promise<boolean>((r) => (answer = r)));
    const a = ask('media', { requestingUrl: PAD });
    const b = ask('media', { requestingUrl: PAD });
    answer(true);
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('an unanswered prompt refuses this request but remembers nothing', async () => {
    prompt.mockResolvedValueOnce(null);
    expect(await ask('media', { requestingUrl: PAD, mediaTypes: ['audio'] })).toBe(false);
    expect(store.get(WS, SERVER, 'audio')).toBeUndefined();
    // The next request asks again.
    expect(await ask('media', { requestingUrl: PAD, mediaTypes: ['audio'] })).toBe(true);
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('treats a failed prompt as Block', async () => {
    prompt.mockRejectedValue(new Error('no shell'));
    expect(await ask('media', { requestingUrl: PAD })).toBe(false);
  });

  it('forgets a removed workspace', async () => {
    await ask('media', { requestingUrl: PAD });
    store.forgetWorkspace(WS);
    expect(store.get(WS, SERVER, 'audio')).toBeUndefined();
  });

  it('a microphone-only Allow does not grant the camera', async () => {
    expect(await ask('media', { requestingUrl: PAD, mediaTypes: ['audio'] })).toBe(true);
    expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({ camera: false, microphone: true }));
    prompt.mockResolvedValue(false);
    // The camera is asked for separately, and the prompt names only it.
    expect(await ask('media', { requestingUrl: PAD, mediaTypes: ['video'] })).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({ camera: true, microphone: false }));
    // Microphone again: still allowed, no prompt.
    expect(await ask('media', { requestingUrl: PAD, mediaTypes: ['audio'] })).toBe(true);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(JSON.parse(readFileSync(join(dir, 'media-permissions.json'), 'utf8')).media).toEqual({
      [WS]: { [SERVER]: { audio: 'allow' } },
    });
  });

  it('asking for both after a microphone-only Allow asks for the camera only', async () => {
    await ask('media', { requestingUrl: PAD, mediaTypes: ['audio'] });
    await ask('media', { requestingUrl: PAD, mediaTypes: ['audio', 'video'] });
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({ camera: true, microphone: false }));
  });

  it('a failed save of Allow still answers, with false, and leaves no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      vi.spyOn(store, 'set').mockImplementation(() => {
        throw new Error('disk full');
      });
      const answered = await Promise.race([
        ask('media', { requestingUrl: PAD, mediaTypes: ['audio'] }),
        new Promise<'hung'>((r) => setTimeout(() => r('hung'), 200)),
      ]);
      expect(answered).toBe(false);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('origin checks in a workspace session', () => {
  it('refuses a cross-origin iframe inside the pad, without asking', async () => {
    expect(await ask('media', { requestingUrl: 'https://video.example.net/embed' })).toBe(false);
    expect(await ask('fullscreen', { requestingUrl: 'https://video.example.net/embed' })).toBe(false);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('refuses a request whose top page is not on the workspace origin', async () => {
    expect(await ask('media', { requestingUrl: PAD }, padWc('https://evil.example/'))).toBe(false);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('allows the editor permissions only on the workspace origin', async () => {
    expect(await ask('fullscreen', { requestingUrl: PAD })).toBe(true);
    expect(await ask('clipboard-sanitized-write', { requestingUrl: PAD })).toBe(true);
    expect(await ask('clipboard-read', { requestingUrl: PAD })).toBe(false);
    expect(await ask('display-capture', { requestingUrl: PAD })).toBe(false);
    expect(await ask('geolocation', { requestingUrl: PAD })).toBe(false);
  });

  it('check handler answers only for the workspace origin', () => {
    expect(check(padWc(), 'fullscreen', SERVER)).toBe(true);
    // Not answered yet: not granted.
    expect(check(padWc(), 'media', SERVER)).toBe(false);
    expect(check(padWc(), 'media', 'https://video.example.net')).toBe(false);
    expect(check(padWc(), 'fullscreen', 'https://video.example.net')).toBe(false);
    expect(check(padWc(), 'clipboard-read', SERVER)).toBe(false);
  });

  it('check handler reports media true only for the types the user allowed', async () => {
    expect(check(padWc(), 'media', SERVER, { mediaType: 'audio', securityOrigin: SERVER })).toBe(false);
    await ask('media', { requestingUrl: PAD, mediaTypes: ['audio'] });
    expect(check(padWc(), 'media', SERVER, { mediaType: 'audio', securityOrigin: SERVER })).toBe(true);
    expect(check(padWc(), 'media', SERVER, { mediaType: 'video', securityOrigin: SERVER })).toBe(false);
    expect(check(padWc(), 'media', SERVER, { mediaType: 'unknown', securityOrigin: SERVER })).toBe(false);
  });

  it('check handler judges media by securityOrigin when Electron gives it', async () => {
    await ask('media', { requestingUrl: PAD });
    expect(check(padWc(), 'media', SERVER, { mediaType: 'audio', securityOrigin: SERVER })).toBe(true);
    // A cross-origin frame inside the pad, reported with the pad's origin
    // as requestingOrigin.
    expect(
      check(padWc(), 'media', SERVER, { mediaType: 'audio', securityOrigin: 'https://video.example.net' }),
    ).toBe(false);
  });

  it('device handler refuses everything (Electron asks it only for HID, serial and USB)', async () => {
    await ask('media', { requestingUrl: PAD });
    expect(device({ deviceType: 'usb', origin: SERVER })).toBe(false);
    expect(device({ deviceType: 'hid', origin: SERVER })).toBe(false);
    expect(device({ deviceType: 'serial', origin: SERVER })).toBe(false);
  });

  it('follows the workspace server address', async () => {
    serverUrl = 'https://new.example.com';
    expect(await ask('fullscreen', { requestingUrl: PAD })).toBe(false);
    expect(await ask('fullscreen', { requestingUrl: 'https://new.example.com/p/x' }, padWc('https://new.example.com/p/x'))).toBe(true);
  });
});

describe('isWorkspaceOrigin', () => {
  it('matches the server origin and its https upgrade on the same host', () => {
    expect(isWorkspaceOrigin('https://pads.example.com', 'https://pads.example.com/etherpad')).toBe(true);
    expect(isWorkspaceOrigin('https://pads.example.com', 'http://pads.example.com')).toBe(true);
    expect(isWorkspaceOrigin('http://pads.example.com', 'https://pads.example.com')).toBe(false);
    expect(isWorkspaceOrigin('https://evil.example', 'https://pads.example.com')).toBe(false);
    expect(isWorkspaceOrigin(null, 'https://pads.example.com')).toBe(false);
  });

  it('accepts the https upgrade only on the same port or the default 443', () => {
    expect(isWorkspaceOrigin('https://127.0.0.1:9001', 'http://127.0.0.1:9001')).toBe(true);
    expect(isWorkspaceOrigin('https://127.0.0.1', 'http://127.0.0.1:9001')).toBe(true);
    expect(isWorkspaceOrigin('https://127.0.0.1:8443', 'http://127.0.0.1:9001')).toBe(false);
    expect(isWorkspaceOrigin('https://pads.example.com:8443', 'http://pads.example.com')).toBe(false);
    expect(isWorkspaceOrigin('https://other.example.com', 'http://pads.example.com')).toBe(false);
  });
});
