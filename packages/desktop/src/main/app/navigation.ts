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
 *   stopped, except an http: to https: upgrade on the same host.
 * - Any other WebContents (none exist today) may not navigate.
 */

export type NavigationRole =
  | { kind: 'shell' }
  | { kind: 'pad'; origin: string }
  | { kind: 'unknown' };

export type GuardedWebContents = {
  id: number;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' } | { action: 'allow' }): void;
  on(event: 'will-navigate' | 'will-redirect', listener: (event: { preventDefault(): void; url?: string }, url: string) => void): void;
};

export type NavigationGuardDeps = {
  /** Look up what a WebContents is, at event time (views are registered after creation). */
  roleOf: (webContentsId: number) => NavigationRole;
  openExternal: (url: string) => void;
  onBlocked?: (info: { webContentsId: number; kind: NavigationRole['kind']; reason: 'window-open' | 'navigate' | 'redirect' }) => void;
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
 * Remembers which workspace each pad view belongs to. Filled by the pad
 * view factory before the first load, so a redirect during that load is
 * already judged against the right origin.
 */
export class PadViewRegistry {
  private readonly byWebContents = new Map<number, string>();
  set(webContentsId: number, workspaceId: string): void {
    this.byWebContents.set(webContentsId, workspaceId);
  }
  forget(webContentsId: number): void {
    this.byWebContents.delete(webContentsId);
  }
  workspaceOf(webContentsId: number): string | undefined {
    return this.byWebContents.get(webContentsId);
  }
}

export function guardWebContents(wc: GuardedWebContents, deps: NavigationGuardDeps): void {
  wc.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) deps.openExternal(url);
    deps.onBlocked?.({ webContentsId: wc.id, kind: deps.roleOf(wc.id).kind, reason: 'window-open' });
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, url) => {
    const role = deps.roleOf(wc.id);
    if (mayNavigate(role, url)) return;
    event.preventDefault();
    // A pad link to another site behaves like a link in a browser tab
    // that the app can't show: it opens in the system browser.
    if (role.kind === 'pad' && isWebUrl(url)) deps.openExternal(url);
    deps.onBlocked?.({ webContentsId: wc.id, kind: role.kind, reason: 'navigate' });
  });

  wc.on('will-redirect', (event, url) => {
    const role = deps.roleOf(wc.id);
    if (mayRedirect(role, url)) return;
    event.preventDefault();
    deps.onBlocked?.({ webContentsId: wc.id, kind: role.kind, reason: 'redirect' });
  });
}
