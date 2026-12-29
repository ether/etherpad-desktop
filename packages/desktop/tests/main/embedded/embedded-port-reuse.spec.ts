// Relaunch with an embedded pad open: the server must come back on the
// port saved tabs and the workspace URL point at, or move and say so.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEmbeddedServer,
  findFreePort,
  readLastPort,
} from '../../../src/main/embedded/embedded-server';
import { syncEmbeddedWorkspaceUrls } from '../../../src/main/embedded/embedded-workspace-url';
import { WorkspaceStore } from '../../../src/main/workspaces/workspace-store';

vi.stubGlobal(
  'fetch',
  vi.fn().mockResolvedValue({ ok: true, text: async () => '{"currentVersion":"1.3.1"}' }),
);

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function fakeProc(): ChildProcess {
  const ee = new EventEmitter();
  return Object.assign(ee, {
    stderr: new EventEmitter(),
    stdout: null,
    stdin: null,
    killed: false,
    pid: 1,
    kill: vi.fn(() => {
      setTimeout(() => ee.emit('exit', null, 'SIGTERM'), 5);
      return true;
    }),
  }) as unknown as ChildProcess;
}

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'epd-port-reuse-'));
  dirs.push(d);
  return d;
}
const servers: Server[] = [];
function listen(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      servers.push(srv);
      resolve(srv);
    });
  });
}

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(() => r(undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function controller(userDataDir: string, findFreePortFn: (p?: number) => Promise<number>) {
  return createEmbeddedServer({
    log,
    userDataDir,
    etherpadDir: '/tmp/fake-etherpad',
    nodeRuntime: { execPath: 'node', env: {} },
    spawnFn: vi.fn(() => fakeProc()) as never,
    findFreePortFn,
  });
}

describe('embedded server port reuse across launches', () => {
  it('a first run has no preferred port', async () => {
    const pick = vi.fn().mockResolvedValue(41000);
    const ctl = controller(tmp(), pick);
    await expect(ctl.start()).resolves.toBe('http://127.0.0.1:41000');
    expect(pick).toHaveBeenCalledWith(undefined);
    await ctl.stop();
  });

  it('the next launch asks for the port the previous one used', async () => {
    const userData = tmp();
    const first = controller(userData, vi.fn().mockResolvedValue(41001));
    await first.start();
    await first.stop();

    const pick = vi.fn().mockResolvedValue(41001);
    const second = controller(userData, pick);
    await expect(second.start()).resolves.toBe('http://127.0.0.1:41001');
    expect(pick).toHaveBeenCalledWith(41001);
    await second.stop();
  });

  it('returns the new URL when the old port could not be reused', async () => {
    const userData = tmp();
    const first = controller(userData, vi.fn().mockResolvedValue(41002));
    await first.start();
    await first.stop();

    const second = controller(userData, vi.fn().mockResolvedValue(41999));
    await expect(second.start()).resolves.toBe('http://127.0.0.1:41999');
    expect(readLastPort(join(userData, 'embedded-etherpad', 'settings.json'))).toBe(41999);
    await second.stop();
  });
});

describe('port reuse with a separate runtime root (#189)', () => {
  it('reads the last port from userData/embedded-etherpad/settings.json, not the runtime copy', async () => {
    const userData = tmp();
    const runtime = join(userData, 'embedded-etherpad', 'runtime');
    const make = (pick: (p?: number) => Promise<number>) =>
      createEmbeddedServer({
        log,
        userDataDir: userData,
        etherpadDir: '/tmp/fake-etherpad',
        nodeRuntime: { execPath: 'node', env: {} },
        prepareRuntime: () => runtime,
        spawnFn: vi.fn(() => fakeProc()) as never,
        findFreePortFn: pick,
      });
    const first = make(vi.fn().mockResolvedValue(41003));
    await first.start();
    await first.stop();
    const pick = vi.fn().mockResolvedValue(41003);
    const second = make(pick);
    await second.start();
    expect(pick).toHaveBeenCalledWith(41003);
    await second.stop();
  });
});

describe('readLastPort', () => {
  it('is undefined for a missing, corrupt or portless settings file', () => {
    const d = tmp();
    expect(readLastPort(join(d, 'nope.json'))).toBeUndefined();
    writeFileSync(join(d, 'bad.json'), '{not json');
    expect(readLastPort(join(d, 'bad.json'))).toBeUndefined();
    writeFileSync(join(d, 'noport.json'), '{"ip":"127.0.0.1"}');
    expect(readLastPort(join(d, 'noport.json'))).toBeUndefined();
    writeFileSync(join(d, 'range.json'), '{"port":70000}');
    expect(readLastPort(join(d, 'range.json'))).toBeUndefined();
  });
});

describe('findFreePort (real sockets)', () => {
  it('returns the preferred port when it is free', async () => {
    const probe = await listen(0);
    const port = (probe.address() as { port: number }).port;
    await new Promise((r) => probe.close(() => r(undefined)));
    servers.splice(servers.indexOf(probe), 1);
    await expect(findFreePort(port)).resolves.toBe(port);
  });

  it('returns a different free port when the preferred one is taken', async () => {
    const busy = await listen(0);
    const taken = (busy.address() as { port: number }).port;
    const got = await findFreePort(taken);
    expect(got).not.toBe(taken);
    // and the port it returned is really bindable
    await listen(got);
  });

  it('returns some free port with no preference', async () => {
    const got = await findFreePort();
    expect(got).toBeGreaterThan(0);
  });
});

describe('syncEmbeddedWorkspaceUrls', () => {
  function store() {
    const d = tmp();
    mkdirSync(d, { recursive: true });
    return new WorkspaceStore(join(d, 'workspaces.json'));
  }

  it('rewrites embedded workspace URLs that point at the old port', () => {
    const ws = store();
    const local = ws.add({ name: 'Local', serverUrl: 'http://127.0.0.1:41821', color: '#000000', kind: 'embedded' });
    const remote = ws.add({ name: 'Remote', serverUrl: 'https://pad.example.org', color: '#ffffff' });

    expect(syncEmbeddedWorkspaceUrls(ws, 'http://127.0.0.1:34879')).toBe(true);
    expect(ws.byId(local.id)?.serverUrl).toBe('http://127.0.0.1:34879');
    expect(ws.byId(remote.id)?.serverUrl).toBe('https://pad.example.org');
  });

  it('changes nothing when the port was reused', () => {
    const ws = store();
    ws.add({ name: 'Local', serverUrl: 'http://127.0.0.1:41821', color: '#000000', kind: 'embedded' });
    const update = vi.spyOn(ws, 'update');
    expect(syncEmbeddedWorkspaceUrls(ws, 'http://127.0.0.1:41821')).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
});
