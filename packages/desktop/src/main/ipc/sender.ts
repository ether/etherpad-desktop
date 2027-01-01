import { pathToFileURL } from 'node:url';

/**
 * The parts of an `IpcMainInvokeEvent` the sender check reads. Kept
 * structural so unit tests can pass plain objects.
 */
export type IpcSenderEvent = {
  sender?: { id: number } | null;
  senderFrame?: { url: string; parent: unknown } | null;
};

/**
 * Builds a predicate telling whether a URL is the shell renderer's own
 * page: the dev server origin when `rendererUrl` is set (electron-vite
 * dev), otherwise the bundled `index.html` file.
 */
export function shellUrlMatcher(opts: { rendererUrl: string | null; rendererFile: string }): (url: string) => boolean {
  if (opts.rendererUrl) {
    const origin = new URL(opts.rendererUrl).origin;
    return (url) => {
      try {
        return new URL(url).origin === origin;
      } catch {
        return false;
      }
    };
  }
  const expected = pathToFileURL(opts.rendererFile);
  return (url) => {
    try {
      const u = new URL(url);
      return u.protocol === 'file:' && u.host === expected.host && u.pathname === expected.pathname;
    } catch {
      return false;
    }
  };
}

/**
 * True only for IPC sent by the main frame of one of the app's shell
 * views while it shows the shell page. Pad views, subframes and any
 * page the shell view might have been navigated to are refused.
 */
export function isShellSender(
  event: unknown,
  deps: { shellWebContentsIds: () => Iterable<number>; isShellUrl: (url: string) => boolean },
): boolean {
  const e = event as IpcSenderEvent | null | undefined;
  const sender = e?.sender;
  const frame = e?.senderFrame;
  if (!sender || !frame) return false;
  if (frame.parent !== null) return false;
  let known = false;
  for (const id of deps.shellWebContentsIds()) {
    if (id === sender.id) {
      known = true;
      break;
    }
  }
  if (!known) return false;
  return deps.isShellUrl(frame.url);
}

export class UntrustedSenderError extends Error {
  constructor(channel: string) {
    super(`${channel}: sender not allowed`);
    this.name = 'UntrustedSenderError';
  }
}
