import type { Session } from 'electron';
import { getLogger } from '../logging/logger.js';

/**
 * Permissions granted without asking to pages on a workspace's own
 * origin. `fullscreen` and `clipboard-sanitized-write` (copy) are what
 * Etherpad's editor uses; `mediaKeySystem` is for protected media.
 *
 * `media` (camera and microphone, used by ep_webrtc) is not here: the
 * user is asked once per workspace and origin, see `MediaPermissionDeps`.
 *
 * Not granted at all: `clipboard-read` (a page could read whatever the
 * user last copied anywhere), `display-capture` (screen sharing), and
 * everything else (geolocation, notifications, MIDI, USB, ...).
 */
export const ALLOWED_PERMISSIONS = new Set(['mediaKeySystem', 'fullscreen', 'clipboard-sanitized-write']);

export function shouldAllowPermission(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}

export type MediaDecision = 'allow' | 'deny';

export type MediaPromptRequest = {
  workspaceId: string;
  workspaceName: string;
  origin: string;
  camera: boolean;
  microphone: boolean;
};

/** What a workspace session needs to judge requests and ask the user. */
export type MediaPermissionDeps = {
  /** The workspace's server URL now, or null once the workspace is gone. */
  workspace(workspaceId: string): { name: string; serverUrl: string } | null;
  decisions: {
    get(workspaceId: string, origin: string): MediaDecision | undefined;
    set(workspaceId: string, origin: string, decision: MediaDecision): void;
  };
  /** Ask the user. Resolves true to allow, false to block. */
  prompt(req: MediaPromptRequest): Promise<boolean>;
};

function originOf(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    const o = new URL(url).origin;
    return o === 'null' ? null : o;
  } catch {
    return null;
  }
}

/**
 * Whether `origin` is the workspace's own origin. The https: form of an
 * http: server on the same host also counts, because servers commonly
 * upgrade the connection.
 */
export function isWorkspaceOrigin(origin: string | null, serverUrl: string): boolean {
  if (!origin) return false;
  const own = originOf(serverUrl);
  if (!own) return false;
  if (origin === own) return true;
  try {
    const from = new URL(own);
    const to = new URL(origin);
    return from.protocol === 'http:' && to.protocol === 'https:' && from.hostname === to.hostname;
  } catch {
    return false;
  }
}

/**
 * Install permission handlers on a session. Three handlers, all needed:
 *
 *   1. `setPermissionRequestHandler`: getUserMedia and friends. For
 *      camera and microphone this is where the user is asked.
 *   2. `setPermissionCheckHandler`: `navigator.permissions.query()`.
 *      Plugins often gate UI on it; if it says "denied" they hide their
 *      camera button. So it answers true for camera and microphone on the
 *      workspace's own origin unless the user has blocked them.
 *   3. `setDevicePermissionHandler`: picking a particular device.
 *
 * Without `scope` (the default session, which holds only the app's own
 * shell) camera and microphone are refused outright.
 *
 * With `scope` (a workspace's session), every request is refused unless
 * it comes from the workspace's own origin, in the top frame or a
 * same-origin frame. A cross-origin iframe inside a pad gets nothing.
 */
export function installPermissionHandler(
  sess: Session,
  scope?: { workspaceId: string; deps: MediaPermissionDeps },
): void {
  const log = getLogger('permissions');
  // One prompt per origin at a time; concurrent requests share its answer.
  const inflight = new Map<string, Promise<boolean>>();

  const serverUrl = (): string | null => (scope ? (scope.deps.workspace(scope.workspaceId)?.serverUrl ?? null) : null);

  /** The origin the request is judged as, or null if it may not ask. */
  const trustedOrigin = (requestingUrl: string | undefined, topUrl: string | undefined): string | null => {
    const origin = originOf(requestingUrl);
    if (!scope) return origin;
    const url = serverUrl();
    if (!url || !isWorkspaceOrigin(origin, url)) return null;
    // The page hosting the frame must be the workspace's too.
    if (topUrl !== undefined && topUrl !== '' && !isWorkspaceOrigin(originOf(topUrl), url)) return null;
    return origin;
  };

  const askForMedia = (origin: string, mediaTypes: string[] | undefined): Promise<boolean> => {
    if (!scope) return Promise.resolve(false);
    const { workspaceId, deps } = scope;
    const known = deps.decisions.get(workspaceId, origin);
    if (known) return Promise.resolve(known === 'allow');
    const pending = inflight.get(origin);
    if (pending) return pending;
    const types = mediaTypes ?? [];
    const asked = deps
      .prompt({
        workspaceId,
        workspaceName: deps.workspace(workspaceId)?.name ?? '',
        origin,
        // No list means Chromium did not say; name both.
        camera: types.length === 0 || types.includes('video'),
        microphone: types.length === 0 || types.includes('audio'),
      })
      .catch(() => false)
      .then((allow) => {
        deps.decisions.set(workspaceId, origin, allow ? 'allow' : 'deny');
        return allow;
      })
      .finally(() => inflight.delete(origin));
    inflight.set(origin, asked);
    return asked;
  };

  sess.setPermissionRequestHandler((wc, permission, callback, details) => {
    const d = (details ?? {}) as { requestingUrl?: string; mediaTypes?: string[] };
    let topUrl: string | undefined;
    try {
      topUrl = wc?.getURL?.();
    } catch {
      topUrl = undefined;
    }
    const origin = trustedOrigin(d.requestingUrl, topUrl);
    const done = (allowed: boolean, reason: string) => {
      void log.then((l) =>
        l.info('permission request', { permission, allowed, reason, origin, webContentsId: wc?.id }),
      );
      callback(allowed);
    };
    if (scope && !origin) return done(false, 'origin');
    if (shouldAllowPermission(permission)) return done(true, 'allowlist');
    if (permission === 'media' && origin) {
      void askForMedia(origin, d.mediaTypes).then((allow) => done(allow, 'user'));
      return;
    }
    done(false, 'not-allowed');
  });

  sess.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
    let topUrl: string | undefined;
    try {
      topUrl = wc?.getURL?.();
    } catch {
      topUrl = undefined;
    }
    const origin = trustedOrigin(requestingOrigin, topUrl);
    let allowed = false;
    if (scope && !origin) allowed = false;
    else if (shouldAllowPermission(permission)) allowed = true;
    else if (permission === 'media' && scope && origin) {
      allowed = scope.deps.decisions.get(scope.workspaceId, origin) !== 'deny';
    }
    void log.then((l) => l.debug('permission check', { permission, allowed, origin }));
    return allowed;
  });

  // setDevicePermissionHandler is a function on Session in Electron 22+.
  const sessAny = sess as unknown as {
    setDevicePermissionHandler?: (h: (details: { deviceType: string; origin: string }) => boolean) => void;
  };
  if (typeof sessAny.setDevicePermissionHandler === 'function') {
    sessAny.setDevicePermissionHandler(({ deviceType, origin }) => {
      // Only media-style devices; usb, serial, hid and bluetooth are refused.
      const mediaDevice = deviceType === 'audioinput' || deviceType === 'videoinput' || deviceType === 'audiooutput';
      let allowed = false;
      if (mediaDevice && scope) {
        const url = serverUrl();
        allowed =
          url !== null &&
          isWorkspaceOrigin(originOf(origin), url) &&
          scope.deps.decisions.get(scope.workspaceId, originOf(origin)!) === 'allow';
      }
      void log.then((l) => l.debug('device permission check', { deviceType, origin, allowed }));
      return allowed;
    });
  }
}
