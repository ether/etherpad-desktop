import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type RouteHandler = (req: IncomingMessage, res: ServerResponse) => void;

export type PadHost = {
  /** Base URL, e.g. http://127.0.0.1:43123 */
  url: string;
  /** Same server reached through a different origin (localhost vs 127.0.0.1). */
  altUrl: string;
  port: number;
  /** Serve `html` at /p/<padName>. */
  setPad(padName: string, html: string): void;
  /** Serve an arbitrary path. */
  route(path: string, handler: RouteHandler): void;
  /** Paths requested so far, in order. */
  hits: string[];
  stop(): Promise<void>;
};

/**
 * An Etherpad-shaped HTTP server on an ephemeral port, for tests that need
 * to control what a pad page contains. It answers the shell's `/api/`
 * probe and serves per-pad HTML. Binds 127.0.0.1 on a random port so it
 * never collides with a real Etherpad.
 */
export async function startPadHost(): Promise<PadHost> {
  const pads = new Map<string, string>();
  const routes = new Map<string, RouteHandler>();
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '/';
    hits.push(url);
    const path = url.split('?')[0]!;
    const custom = routes.get(path);
    if (custom) {
      custom(req, res);
      return;
    }
    if (path === '/api/' || path === '/api') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ currentVersion: '1.9.0' }));
      return;
    }
    if (path.startsWith('/p/')) {
      const rest = path.slice('/p/'.length);
      const slash = rest.indexOf('/');
      const padName = decodeURIComponent(slash === -1 ? rest : rest.slice(0, slash));
      const sub = slash === -1 ? '' : rest.slice(slash);
      if (sub === '/export/txt') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`content of ${padName}`);
        return;
      }
      const html =
        pads.get(padName) ??
        `<!doctype html><html><head><title>${padName}</title></head><body>${padName}</body></html>`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    altUrl: `http://localhost:${port}`,
    port,
    setPad: (padName, html) => void pads.set(padName, html),
    route: (path, handler) => void routes.set(path, handler),
    hits,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
