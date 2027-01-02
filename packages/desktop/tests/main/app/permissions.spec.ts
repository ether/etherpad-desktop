import { describe, it, expect, vi } from 'vitest';
import { shouldAllowPermission, ALLOWED_PERMISSIONS, installPermissionHandler } from '../../../src/main/app/permissions';

describe('shouldAllowPermission', () => {
  it('does not auto-allow media (camera/mic is asked per workspace and origin)', () => {
    expect(shouldAllowPermission('media')).toBe(false);
  });

  it('allows mediaKeySystem', () => {
    expect(shouldAllowPermission('mediaKeySystem')).toBe(true);
  });

  it('denies display-capture (screen sharing)', () => {
    expect(shouldAllowPermission('display-capture')).toBe(false);
  });

  it('allows fullscreen', () => {
    expect(shouldAllowPermission('fullscreen')).toBe(true);
  });

  it('denies clipboard-read', () => {
    expect(shouldAllowPermission('clipboard-read')).toBe(false);
  });

  it('allows clipboard-sanitized-write', () => {
    expect(shouldAllowPermission('clipboard-sanitized-write')).toBe(true);
  });

  it('denies geolocation', () => {
    expect(shouldAllowPermission('geolocation')).toBe(false);
  });

  it('denies notifications', () => {
    expect(shouldAllowPermission('notifications')).toBe(false);
  });

  it('denies midi', () => {
    expect(shouldAllowPermission('midi')).toBe(false);
  });

  it('denies midiSysex', () => {
    expect(shouldAllowPermission('midiSysex')).toBe(false);
  });

  it('denies pointerLock', () => {
    expect(shouldAllowPermission('pointerLock')).toBe(false);
  });

  it('denies unknown / arbitrary permission strings', () => {
    expect(shouldAllowPermission('openExternal')).toBe(false);
    expect(shouldAllowPermission('unknown-perm')).toBe(false);
    expect(shouldAllowPermission('')).toBe(false);
  });

  it('ALLOWED_PERMISSIONS set has expected size (3 entries)', () => {
    expect(ALLOWED_PERMISSIONS.size).toBe(3);
  });
});

function makeMockSession() {
  return {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
  };
}

describe('installPermissionHandler', () => {
  it('installs all three handlers on the session', () => {
    const mockSess = makeMockSession();
    installPermissionHandler(mockSess as never);
    expect(mockSess.setPermissionRequestHandler).toHaveBeenCalledTimes(1);
    expect(mockSess.setPermissionCheckHandler).toHaveBeenCalledTimes(1);
    expect(mockSess.setDevicePermissionHandler).toHaveBeenCalledTimes(1);
  });

  it('request handler grants allowed permissions via callback(true)', () => {
    const mockSess = makeMockSession();
    installPermissionHandler(mockSess as never);
    const handler = mockSess.setPermissionRequestHandler.mock.calls[0]![0] as (
      wc: unknown,
      perm: string,
      cb: (allow: boolean) => void,
      details?: unknown,
    ) => void;

    const allowedPerms = ['mediaKeySystem', 'fullscreen', 'clipboard-sanitized-write'];
    for (const perm of allowedPerms) {
      const cb = vi.fn();
      handler({}, perm, cb, {});
      expect(cb).toHaveBeenCalledWith(true);
    }
  });

  it('request handler denies disallowed permissions via callback(false)', () => {
    const mockSess = makeMockSession();
    installPermissionHandler(mockSess as never);
    const handler = mockSess.setPermissionRequestHandler.mock.calls[0]![0] as (
      wc: unknown,
      perm: string,
      cb: (allow: boolean) => void,
      details?: unknown,
    ) => void;

    const deniedPerms = ['geolocation', 'notifications', 'midi', 'openExternal', 'media', 'clipboard-read', 'display-capture'];
    for (const perm of deniedPerms) {
      const cb = vi.fn();
      handler({}, perm, cb, {});
      expect(cb).toHaveBeenCalledWith(false);
    }
  });

  // REGRESSION: 2026-05-05 — without setPermissionCheckHandler,
  // navigator.permissions.query({name:'camera'}) returns 'denied' so
  // ep_webrtc's UI gate fires and the toggle silently no-ops.
  it('check handler returns true for allowed permissions', () => {
    const mockSess = makeMockSession();
    installPermissionHandler(mockSess as never);
    const checkHandler = mockSess.setPermissionCheckHandler.mock.calls[0]![0] as (
      wc: unknown,
      perm: string,
      origin: string,
    ) => boolean;
    expect(checkHandler({}, 'fullscreen', 'https://x')).toBe(true);
    expect(checkHandler({}, 'clipboard-sanitized-write', 'https://x')).toBe(true);
  });

  it('check handler returns false for disallowed permissions', () => {
    const mockSess = makeMockSession();
    installPermissionHandler(mockSess as never);
    const checkHandler = mockSess.setPermissionCheckHandler.mock.calls[0]![0] as (
      wc: unknown,
      perm: string,
      origin: string,
    ) => boolean;
    expect(checkHandler({}, 'geolocation', 'https://x')).toBe(false);
    expect(checkHandler({}, 'notifications', 'https://x')).toBe(false);
    expect(checkHandler({}, 'clipboard-read', 'https://x')).toBe(false);
    expect(checkHandler({}, 'display-capture', 'https://x')).toBe(false);
    // The default session only holds the app's own shell: no camera/mic.
    expect(checkHandler({}, 'media', 'https://x')).toBe(false);
  });

  it('device permission handler on the default session denies every device', () => {
    const mockSess = makeMockSession();
    installPermissionHandler(mockSess as never);
    const devHandler = mockSess.setDevicePermissionHandler.mock.calls[0]![0] as (
      details: { deviceType: string; origin: string },
    ) => boolean;
    expect(devHandler({ deviceType: 'audioinput', origin: 'https://x' })).toBe(false);
    expect(devHandler({ deviceType: 'videoinput', origin: 'https://x' })).toBe(false);
    expect(devHandler({ deviceType: 'audiooutput', origin: 'https://x' })).toBe(false);
    expect(devHandler({ deviceType: 'usb', origin: 'https://x' })).toBe(false);
    expect(devHandler({ deviceType: 'serial', origin: 'https://x' })).toBe(false);
    expect(devHandler({ deviceType: 'hid', origin: 'https://x' })).toBe(false);
  });
});
