/**
 * Rules for new windows and navigation in every WebContents the app
 * creates. Installed once from `app.on('web-contents-created')`, so views
 * added later are covered too.
 *
 * - No WebContents may open a new Electron window. http(s) links that ask
 *   for one (target="_blank", window.open) open in the system browser.
 * - The shell view never navigates away from the shell page.
 * - A pad view stays on its workspace's origin. A link to another origin
 *   opens in the system browser instead; a redirect to another origin is
 *   stopped, except an http: to https: upgrade on the same host. After
 *   that upgrade the view's origin becomes the https: one.
 * - Redirects inside subframes (embedded media, for example) are left to
 *   the page; only main-frame redirects are checked.
 * - Links sent to the system browser are rate limited per WebContents, so
 *   a page cannot open an endless stream of browser tabs.
 * - Any other WebContents (none exist today) may not navigate.
 */

export type NavigationRole =
  | { kind: 'shell' }
  | { kind: 'pad'; origin: string }
  | { kind: 'unknown' };

export type GuardedWebContents = {
  id: number;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' } | { action: 'allow' }): void;
  on(
    event: 'will-navigate' | 'will-redirect',
    listener: (
      event: { preventDefault(): void; url?: string; isMainFrame?: boolean },
      url: string,
      isInPlace?: boolean,
      isMainFrame?: boolean,
    ) => void,
  ): void;
};

export type ExternalOpenLimit = {
  /** Most links handed to the system browser within `windowMs`. */
  max: number;
  windowMs: number;
  now?: () => number;
};

export const DEFAULT_EXTERNAL_OPEN_LIMIT: ExternalOpenLimit = { max: 3, windowMs: 10_000 };

export type NavigationGuardDeps = {
  /** Look up what a WebContents is, at event time (views are registered after creation). */
  roleOf: (webContentsId: number) => NavigationRole;
  openExternal: (url: string) => void;
  onBlocked?: (info: {
    webContentsId: number;
    kind: NavigationRole['kind'];
    reason: 'window-open' | 'navigate' | 'redirect' | 'external-throttled';
  }) => void;
  /** Called after a pad view's main frame is allowed to upgrade from http: to https:. */
  onUpgrade?: (webContentsId: number, origin: string) => void;
  externalOpenLimit?: ExternalOpenLimit;
};

/** True for http: and https: URLs, the only ones handed to the system browser. */
export function isWebUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function originOf(url: string): string | null {
  try {
    const o = new URL(url).origin;
    return o === 'null' ? null : o;
  } catch {
    return null;
  }
}

/** Whether a WebContents with `role` may navigate its main frame to `url`. */
export function mayNavigate(role: NavigationRole, url: string): boolean {
  if (role.kind !== 'pad') return false;
  return originOf(url) === role.origin;
}

/**
 * Whether a server-side redirect to `url` may proceed. Same as
 * navigation, plus the one cross-origin hop servers commonly make: an
 * http: workspace upgrading to https: on the same host.
 */
export function mayRedirect(role: NavigationRole, url: string): boolean {
  if (mayNavigate(role, url)) return true;
  return isUpgrade(role, url);
}

/** True when `url` is the https: form of a pad view's http: origin. */
export function isUpgrade(role: NavigationRole, url: string): boolean {
  if (role.kind !== 'pad') return false;
  try {
    const from = new URL(role.origin);
    const to = new URL(url);
    return from.protocol === 'http:' && to.protocol === 'https:' && from.hostname === to.hostname;
  } catch {
    return false;
  }
}

/**
 * Remembers which workspace each pad view belongs to and the origin it
 * was opened on. Filled by the pad view factory before the first load, so
 * a redirect during that load is already judged against the right origin.
 * The origin is fixed when the view is created: editing the workspace's
 * server address later does not change the rules for tabs already open.
 */
export class PadViewRegistry {
  private readonly byWebContents = new Map<number, { workspaceId: string; origin: string | null }>();
  set(webContentsId: number, workspaceId: string, origin: string | null = null): void {
    this.byWebContents.set(webContentsId, { workspaceId, origin });
  }
  forget(webContentsId: number): void {
    this.byWebContents.delete(webContentsId);
  }
  workspaceOf(webContentsId: number): string | undefined {
    return this.byWebContents.get(webContentsId)?.workspaceId;
  }
  originOf(webContentsId: number): string | null {
    return this.byWebContents.get(webContentsId)?.origin ?? null;
  }
  /** Record the origin a view moved to (http: to https: upgrade). */
  setOrigin(webContentsId: number, origin: string): void {
    const entry = this.byWebContents.get(webContentsId);
    if (entry) entry.origin = origin;
  }
}

function externalOpener(deps: NavigationGuardDeps, webContentsId: number, kind: () => NavigationRole['kind']) {
  const limit = deps.externalOpenLimit ?? DEFAULT_EXTERNAL_OPEN_LIMIT;
  const now = limit.now ?? Date.now;
  let recent: number[] = [];
  return (url: string): void => {
    const t = now();
    recent = recent.filter((at) => t - at < limit.windowMs);
    if (recent.length >= limit.max) {
      deps.onBlocked?.({ webContentsId, kind: kind(), reason: 'external-throttled' });
      return;
    }
    recent.push(t);
    deps.openExternal(url);
  };
}

export function guardWebContents(wc: GuardedWebContents, deps: NavigationGuardDeps): void {
  const openExternal = externalOpener(deps, wc.id, () => deps.roleOf(wc.id).kind);

  wc.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) openExternal(url);
    deps.onBlocked?.({ webContentsId: wc.id, kind: deps.roleOf(wc.id).kind, reason: 'window-open' });
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, url) => {
    const role = deps.roleOf(wc.id);
    if (mayNavigate(role, url)) return;
    event.preventDefault();
    // A pad link to another site behaves like a link in a browser tab
    // that the app can't show: it opens in the system browser.
    if (role.kind === 'pad' && isWebUrl(url)) openExternal(url);
    deps.onBlocked?.({ webContentsId: wc.id, kind: role.kind, reason: 'navigate' });
  });

  wc.on('will-redirect', (event, url, _isInPlace, isMainFrameArg) => {
    // Electron emits will-redirect for subframes too. Only the main frame
    // decides where the pad view is; an iframe's own redirects are not
    // ours to stop. Unknown (undefined) is treated as the main frame.
    const isMainFrame = event.isMainFrame ?? isMainFrameArg;
    if (isMainFrame === false) return;
    const role = deps.roleOf(wc.id);
    if (mayNavigate(role, url)) return;
    if (isUpgrade(role, url)) {
      const upgraded = originOf(url);
      if (upgraded) deps.onUpgrade?.(wc.id, upgraded);
      return;
    }
    event.preventDefault();
    deps.onBlocked?.({ webContentsId: wc.id, kind: role.kind, reason: 'redirect' });
  });
}
