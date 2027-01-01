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
type CheckHandler = (wc: unknown, perm: string, origin: string) => boolean;
type DeviceHandler = (d: { deviceType: string; origin: string }) => boolean;

const WS = 'ws-1';
const SERVER = 'https://pads.example.com';
const PAD = `${SERVER}/p/call`;

function padWc(url = PAD) {
  return { id: 3, getURL: () => url };
}

let dir: string;
let store: MediaPermissionStore;
let prompt: ReturnType<typeof vi.fn<(req: MediaPromptRequest) => Promise<boolean>>>;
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
  prompt = vi.fn(async () => true);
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
      [WS]: { [SERVER]: 'allow' },
    });
    // A new run reads the saved answer.
    const reloaded = new MediaPermissionStore(join(dir, 'media-permissions.json'));
    expect(reloaded.get(WS, SERVER)).toBe('allow');
    expect(reloaded.get('ws-2', SERVER)).toBeUndefined();
  });

  it('remembers Block for this run only, and does not ask again meanwhile', async () => {
    prompt.mockResolvedValue(false);
    expect(await ask('media', { requestingUrl: PAD })).toBe(false);
    expect(await ask('media', { requestingUrl: PAD })).toBe(false);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(check(padWc(), 'media', SERVER)).toBe(false);
    const reloaded = new MediaPermissionStore(join(dir, 'media-permissions.json'));
    expect(reloaded.get(WS, SERVER)).toBeUndefined();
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

  it('treats a failed prompt as Block', async () => {
    prompt.mockRejectedValue(new Error('no shell'));
    expect(await ask('media', { requestingUrl: PAD })).toBe(false);
  });

  it('forgets a removed workspace', async () => {
    await ask('media', { requestingUrl: PAD });
    store.forgetWorkspace(WS);
    expect(store.get(WS, SERVER)).toBeUndefined();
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
    // Not blocked yet: report camera/mic as usable so plugins show their button.
    expect(check(padWc(), 'media', SERVER)).toBe(true);
    expect(check(padWc(), 'media', 'https://video.example.net')).toBe(false);
    expect(check(padWc(), 'fullscreen', 'https://video.example.net')).toBe(false);
    expect(check(padWc(), 'clipboard-read', SERVER)).toBe(false);
  });

  it('device handler allows media devices only after Allow, and only on the workspace origin', async () => {
    expect(device({ deviceType: 'videoinput', origin: SERVER })).toBe(false);
    await ask('media', { requestingUrl: PAD });
    expect(device({ deviceType: 'videoinput', origin: SERVER })).toBe(true);
    expect(device({ deviceType: 'audioinput', origin: SERVER })).toBe(true);
    expect(device({ deviceType: 'videoinput', origin: 'https://video.example.net' })).toBe(false);
    expect(device({ deviceType: 'usb', origin: SERVER })).toBe(false);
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
});
