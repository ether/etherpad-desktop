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

/** `audio` is the microphone, `video` the camera. */
export type MediaType = 'audio' | 'video';
const ALL_MEDIA: readonly MediaType[] = ['audio', 'video'];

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
  /** Answers per workspace, origin and media type. */
  decisions: {
    get(workspaceId: string, origin: string, type: MediaType): MediaDecision | undefined;
    set(workspaceId: string, origin: string, types: readonly MediaType[], decision: MediaDecision): void;
  };
  /**
   * Ask the user. Resolves true to allow, false to block, null when no
   * answer came (timeout): that request is refused and nothing is saved.
   */
  prompt(req: MediaPromptRequest): Promise<boolean | null>;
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
 * http: server also counts, because servers commonly upgrade the
 * connection, but only on the same host and on the same port or the
 * default https port (443). Another port is another service.
 */
export function isWorkspaceOrigin(origin: string | null, serverUrl: string): boolean {
  if (!origin) return false;
  const own = originOf(serverUrl);
  if (!own) return false;
  if (origin === own) return true;
  try {
    const from = new URL(own);
    const to = new URL(origin);
    return (
      from.protocol === 'http:' &&
      to.protocol === 'https:' &&
      from.hostname === to.hostname &&
      (to.port === '' || to.port === from.port)
    );
  } catch {
    return false;
  }
}

/** The media types a request names; none named means both. */
function mediaTypesOf(list: readonly string[] | undefined): MediaType[] {
  const types = ALL_MEDIA.filter((t) => list?.includes(t));
  return types.length > 0 ? types : [...ALL_MEDIA];
}

/**
 * Install permission handlers on a session. Three handlers, all needed:
 *
 *   1. `setPermissionRequestHandler`: getUserMedia and friends. For
 *      camera and microphone this is where the user is asked.
 *   2. `setPermissionCheckHandler`: `navigator.permissions.query()`.
 *      Camera and microphone report true only once the user has allowed
 *      that type for the workspace's own origin.
 *   3. `setDevicePermissionHandler`: Electron calls it only for HID,
 *      serial and USB devices. All of those are refused.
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
  // One prompt per origin and set of types at a time; concurrent requests
  // for the same thing share its answer.
  const inflight = new Map<string, Promise<boolean>>();

  const serverUrl = (): string | null => (scope ? (scope.deps.workspace(scope.workspaceId)?.serverUrl ?? null) : null);

  const topUrlOf = (wc: { getURL?: () => string } | null | undefined): string | undefined => {
    try {
      return wc?.getURL?.();
    } catch {
      return undefined;
    }
  };

  /** The origin the request is judged as, or null if it may not ask. */
  const trustedOrigin = (requestingOrigin: string | undefined, topUrl: string | undefined): string | null => {
    const origin = originOf(requestingOrigin);
    if (!scope) return origin;
    const url = serverUrl();
    if (!url || !isWorkspaceOrigin(origin, url)) return null;
    // The page hosting the frame must be the workspace's too.
    if (topUrl !== undefined && topUrl !== '' && !isWorkspaceOrigin(originOf(topUrl), url)) return null;
    return origin;
  };

  const askForMedia = async (origin: string, types: MediaType[]): Promise<boolean> => {
    if (!scope) return false;
    const { workspaceId, deps } = scope;
    const known = types.map((t) => deps.decisions.get(workspaceId, origin, t));
    if (known.includes('deny')) return false;
    // Only what has not been allowed yet is asked about; a microphone-only
    // Allow never covers the camera.
    const ask = types.filter((_, i) => known[i] !== 'allow');
    if (ask.length === 0) return true;
    const key = `${origin} ${ask.join(',')}`;
    let pending = inflight.get(key);
    if (!pending) {
      pending = deps
        .prompt({
          workspaceId,
          workspaceName: deps.workspace(workspaceId)?.name ?? '',
          origin,
          camera: ask.includes('video'),
          microphone: ask.includes('audio'),
        })
        .catch(() => false)
        .then((allow) => {
          if (allow === null) return false;
          try {
            deps.decisions.set(workspaceId, origin, ask, allow ? 'allow' : 'deny');
          } catch (e) {
            // Could not save Allow: refuse rather than hang the request.
            void log.then((l) =>
              l.warn('could not save camera/microphone answer', { origin, message: (e as Error).message }),
            );
            return false;
          }
          return allow;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    return pending;
  };

  sess.setPermissionRequestHandler((wc, permission, callback, details) => {
    const d = (details ?? {}) as { requestingUrl?: string; mediaTypes?: string[] };
    const origin = trustedOrigin(d.requestingUrl, topUrlOf(wc));
    const done = (allowed: boolean, reason: string) => {
      void log.then((l) =>
        l.info('permission request', { permission, allowed, reason, origin, webContentsId: wc?.id }),
      );
      callback(allowed);
    };
    if (scope && !origin) return done(false, 'origin');
    if (shouldAllowPermission(permission)) return done(true, 'allowlist');
    if (permission === 'media' && origin) {
      askForMedia(origin, mediaTypesOf(d.mediaTypes)).then(
        (allow) => done(allow, 'user'),
        () => done(false, 'error'),
      );
      return;
    }
    done(false, 'not-allowed');
  });

  sess.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const d = (details ?? {}) as { securityOrigin?: string; mediaType?: string };
    // For media checks Electron names the requesting frame's origin in
    // securityOrigin; prefer it over requestingOrigin.
    const origin = trustedOrigin(d.securityOrigin || requestingOrigin, topUrlOf(wc));
    let allowed = false;
    if (scope && !origin) allowed = false;
    else if (shouldAllowPermission(permission)) allowed = true;
    else if (permission === 'media' && scope && origin) {
      // True only once the user has allowed that type. An unknown type
      // needs both.
      const types: readonly MediaType[] =
        d.mediaType === 'audio' || d.mediaType === 'video' ? [d.mediaType] : ALL_MEDIA;
      allowed = types.every((t) => scope.deps.decisions.get(scope.workspaceId, origin, t) === 'allow');
    }
    void log.then((l) => l.debug('permission check', { permission, allowed, origin }));
    return allowed;
  });

  // setDevicePermissionHandler is a function on Session in Electron 22+.
  // Electron only calls it for HID, serial and USB; camera and microphone
  // go through the request handler above. Refuse them all.
  const sessAny = sess as unknown as {
    setDevicePermissionHandler?: (h: (details: { deviceType: string; origin: string }) => boolean) => void;
  };
  if (typeof sessAny.setDevicePermissionHandler === 'function') {
    sessAny.setDevicePermissionHandler(({ deviceType, origin }) => {
      void log.then((l) => l.debug('device permission check', { deviceType, origin, allowed: false }));
      return false;
    });
  }
}
