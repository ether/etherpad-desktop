/**
 * Camera and microphone: the first request from a workspace's origin shows
 * a prompt in the shell; Allow is remembered; a cross-origin iframe inside
 * the pad is refused without a prompt.
 */
import { test, expect } from '@playwright/test';
import { _electron } from 'playwright-core';
import type { ElectronApplication, Page } from 'playwright-core';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { freshUserDataDir } from './fixtures/userData.js';

const MAIN_PATH = resolve(new URL('../../out/main/index.cjs', import.meta.url).pathname);

const padPage = (iframeSrc?: string) => `<!doctype html><html><head><title>call</title></head><body>
<div id="st">idle</div>
${iframeSrc ? `<iframe id="f" allow="camera; microphone" src="${iframeSrc}"></iframe>` : ''}
<script>
window.addEventListener('message', (e) => { document.getElementById('st').textContent = String(e.data); });
window.startOne = async (kind) => {
  try { await navigator.mediaDevices.getUserMedia({ [kind]: true }); document.getElementById('st').textContent = kind + ':granted'; }
  catch (e) { document.getElementById('st').textContent = kind + ':blocked:' + e.name; }
};
window.startCam = async () => {
  try { await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); document.getElementById('st').textContent = 'granted'; }
  catch (e) { document.getElementById('st').textContent = 'blocked:' + e.name; }
};
</script></body></html>`;

const framePage = `<!doctype html><html><body><div id="st">idle</div><script>
navigator.mediaDevices.getUserMedia({ video: true, audio: true })
  .then(() => parent.postMessage('frame:granted', '*'))
  .catch((e) => parent.postMessage('frame:blocked:' + e.name, '*'));
</script></body></html>`;

let server: Server;
let base = '';
let alt = '';
test.beforeAll(async () => {
  server = createServer((req, res) => {
    const p = (req.url ?? '/').split('?')[0]!;
    if (p === '/api/' || p === '/api') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"currentVersion":"1.9.0"}');
      return;
    }
    if (p === '/frame') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(framePage);
      return;
    }
    if (p === '/p/framed') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(padPage(`${alt}/frame`));
      return;
    }
    if (p.startsWith('/p/')) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(padPage());
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  alt = `http://localhost:${port}`;
});
test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

async function launch(dir: string): Promise<{ app: ElectronApplication; shell: Page }> {
  const app = await _electron.launch({
    args: [MAIN_PATH, `--user-data-dir=${dir}`, '--use-fake-device-for-media-stream'],
    env: { ...process.env, NODE_ENV: 'production', E2E_TEST: '1' },
  });
  // After a restart the restored pad view can be the first window
  // Playwright sees; wait for the shell page itself.
  const isShell = (p: Page) => p.url().endsWith('/renderer/index.html');
  await app.firstWindow();
  await expect.poll(() => app.windows().some(isShell), { timeout: 30_000 }).toBe(true);
  return { app, shell: app.windows().find(isShell)! };
}

async function addWorkspace(shell: Page) {
  await shell.getByLabel(/name/i).fill('Team');
  await shell.getByLabel(/etherpad url/i).fill(base);
  await shell.getByRole('button', { name: /^add$/i }).click();
  await expect(shell.getByRole('button', { name: /open instance team/i })).toBeVisible();
}

async function openPad(app: ElectronApplication, shell: Page, padName: string) {
  await shell.getByRole('button', { name: /new pad/i }).click();
  await shell.getByLabel(/pad name/i).fill(padName);
  await shell.getByRole('button', { name: /^open$/i }).click();
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, p) => webContents.getAllWebContents().some((w) => w.getURL().includes(`/p/${p}`) && !w.isLoading()),
        padName,
      ),
    )
    .toBe(true);
}

const inPad = (app: ElectronApplication, padName: string, script: string, wait = true) =>
  app.evaluate(
    async ({ webContents }, { p, s, w }) => {
      const wc = webContents.getAllWebContents().find((x) => x.getURL().includes(`/p/${p}`))!;
      const r = wc.executeJavaScript(s, true);
      return w ? await r : null;
    },
    { p: padName, s: script, w: wait },
  );

test('asks once per workspace origin and remembers Allow across restarts', async () => {
  const { dir, cleanup } = freshUserDataDir();
  let { app, shell } = await launch(dir);
  try {
    await addWorkspace(shell);
    await openPad(app, shell, 'call');
    await inPad(app, 'call', 'startCam(); 1', false);
    await expect(shell.getByRole('heading', { name: 'Allow camera and microphone?' })).toBeVisible();
    await expect(shell.getByText(`${base} (Team) wants to use your camera and microphone.`)).toBeVisible();
    await shell.getByRole('button', { name: 'Allow' }).click();
    await expect.poll(() => inPad(app, 'call', 'document.getElementById("st").textContent')).toBe('granted');

    await app.close();
    ({ app, shell } = await launch(dir));
    await shell.getByRole('button', { name: /open instance team/i }).click();
    await openPad(app, shell, 'call-2');
    await inPad(app, 'call-2', 'startCam(); 1', false);
    await expect.poll(() => inPad(app, 'call-2', 'document.getElementById("st").textContent')).toBe('granted');
    await expect(shell.getByRole('heading', { name: 'Allow camera and microphone?' })).toHaveCount(0);
  } finally {
    await app.close();
    cleanup();
  }
});

test('a microphone-only Allow does not open the camera', async () => {
  const { dir, cleanup } = freshUserDataDir();
  const { app, shell } = await launch(dir);
  try {
    await addWorkspace(shell);
    await openPad(app, shell, 'call');
    await inPad(app, 'call', 'startOne("audio"); 1', false);
    await expect(shell.getByRole('heading', { name: 'Allow microphone?' })).toBeVisible();
    await expect(shell.getByRole('button', { name: 'Block' })).toBeFocused();
    await shell.getByRole('button', { name: 'Allow' }).click();
    await expect.poll(() => inPad(app, 'call', 'document.getElementById("st").textContent')).toBe('audio:granted');

    await inPad(app, 'call', 'startOne("video"); 1', false);
    await expect(shell.getByRole('heading', { name: 'Allow camera?' })).toBeVisible();
    await shell.getByRole('button', { name: 'Block' }).click();
    await expect.poll(() => inPad(app, 'call', 'document.getElementById("st").textContent')).toMatch(/^video:blocked:/);
  } finally {
    await app.close();
    cleanup();
  }
});

test('Block refuses the request', async () => {
  const { dir, cleanup } = freshUserDataDir();
  const { app, shell } = await launch(dir);
  try {
    await addWorkspace(shell);
    await openPad(app, shell, 'call');
    await inPad(app, 'call', 'startCam(); 1', false);
    await shell.getByRole('button', { name: 'Block' }).click();
    await expect.poll(() => inPad(app, 'call', 'document.getElementById("st").textContent')).toMatch(/^blocked:/);
  } finally {
    await app.close();
    cleanup();
  }
});

test('a cross-origin iframe in a pad is refused without a prompt', async () => {
  const { dir, cleanup } = freshUserDataDir();
  const { app, shell } = await launch(dir);
  try {
    await addWorkspace(shell);
    await shell.getByRole('button', { name: /new pad/i }).click();
    await shell.getByLabel(/pad name/i).fill('framed');
    await shell.getByRole('button', { name: /^open$/i }).click();
    await expect
      .poll(() =>
        app.evaluate(({ webContents }) =>
          webContents.getAllWebContents().some((w) => w.getURL().includes('/p/framed') && !w.isLoading()),
        ),
      )
      .toBe(true);
    await expect
      .poll(() => inPad(app, 'framed', 'document.getElementById("st").textContent'))
      .toMatch(/^frame:blocked:/);
    await expect(shell.getByRole('heading', { name: 'Allow camera and microphone?' })).toHaveCount(0);
  } finally {
    await app.close();
    cleanup();
  }
});
