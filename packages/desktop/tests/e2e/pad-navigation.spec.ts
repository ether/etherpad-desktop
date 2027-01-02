/**
 * New windows and navigation from pad pages and the shell: nothing opens
 * a new Electron window, web links go to the system browser, a pad view
 * stays on its workspace's origin and the shell never navigates.
 */
import { test, expect } from '@playwright/test';
import { launchApp, type AppHandle } from './fixtures/launch.js';
import { startPadHost, type PadHost } from './fixtures/pad-host.js';

async function addWorkspaceAndOpenPad(h: AppHandle, serverUrl: string, padName: string) {
  await h.shell.getByLabel(/name/i).fill('Nav');
  await h.shell.getByLabel(/etherpad url/i).fill(serverUrl);
  await h.shell.getByRole('button', { name: /^add$/i }).click();
  await expect(h.shell.getByRole('button', { name: /open instance nav/i })).toBeVisible();
  await openPad(h, padName);
}

async function openPad(h: AppHandle, padName: string) {
  await h.shell.getByRole('button', { name: /new pad/i }).click();
  await h.shell.getByLabel(/pad name/i).fill(padName);
  await h.shell.getByRole('button', { name: /^open$/i }).click();
  await expect(h.shell.getByRole('tab', { name: new RegExp(padName) })).toBeVisible();
  await expect
    .poll(() =>
      h.app.evaluate(({ webContents }, p) =>
        webContents.getAllWebContents().some((wc) => wc.getURL().includes(`/p/${p}`) && !wc.isLoading()),
      padName),
    )
    .toBe(true);
}

/** Replace shell.openExternal with a recorder so no real browser starts. */
async function recordExternalOpens(h: AppHandle) {
  await h.app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    shell.openExternal = async (url: string) => {
      g.__opened.push(url);
    };
  });
}

const opened = (h: AppHandle) =>
  h.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);

/** Run script in the pad view with a user gesture (so popups aren't blocked). */
async function runInPad(h: AppHandle, padName: string, script: string) {
  await h.app.evaluate(
    async ({ webContents }, { p, s }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(`/p/${p}`))!;
      await wc.executeJavaScript(s, true);
    },
    { p: padName, s: script },
  );
}

const urls = (h: AppHandle) =>
  h.app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()));

const windowCount = (h: AppHandle) => h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

let host: PadHost;
test.beforeAll(async () => {
  host = await startPadHost();
  host.route('/elsewhere', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>elsewhere</title>elsewhere');
  });
});
test.afterAll(async () => {
  await host.stop();
});

test('window.open from a pad opens the system browser, not an app window', async () => {
  const h = await launchApp();
  try {
    await addWorkspaceAndOpenPad(h, host.url, 'nav-popup');
    await recordExternalOpens(h);
    const before = await windowCount(h);
    const target = `${host.altUrl}/elsewhere`;
    await runInPad(h, 'nav-popup', `window.open(${JSON.stringify(target)}, '_blank'); 1`);
    await expect.poll(() => opened(h)).toEqual([target]);
    expect(await windowCount(h)).toBe(before);
    expect((await urls(h)).some((u) => u.includes('/elsewhere'))).toBe(false);

    // Non-web schemes are dropped, not handed to the OS.
    await runInPad(h, 'nav-popup', `window.open('file:///etc/hostname', '_blank'); 1`);
    await new Promise((r) => setTimeout(r, 500));
    expect(await opened(h)).toEqual([target]);
  } finally {
    await h.close();
  }
});

test('a pad view stays on its workspace origin', async () => {
  const h = await launchApp();
  try {
    await addWorkspaceAndOpenPad(h, host.url, 'nav-stay');
    await recordExternalOpens(h);

    // Same origin: allowed.
    await runInPad(h, 'nav-stay', `location.href = ${JSON.stringify(`${host.url}/p/nav-same`)}; 1`);
    await expect.poll(async () => (await urls(h)).some((u) => u.startsWith(`${host.url}/p/nav-same`))).toBe(true);

    // Another origin: stays put, link goes to the system browser.
    const target = `${host.altUrl}/elsewhere`;
    await runInPad(h, 'nav-same', `location.href = ${JSON.stringify(target)}; 1`);
    await expect.poll(() => opened(h)).toEqual([target]);
    expect((await urls(h)).some((u) => u.includes('/elsewhere'))).toBe(false);
    expect((await urls(h)).some((u) => u.startsWith(`${host.url}/p/nav-same`))).toBe(true);
  } finally {
    await h.close();
  }
});

test('a redirect to another origin is stopped', async () => {
  host.route('/p/nav-redirect', (_req, res) => {
    res.writeHead(302, { location: `${host.altUrl}/elsewhere` });
    res.end();
  });
  const h = await launchApp();
  try {
    await h.shell.getByLabel(/name/i).fill('Nav');
    await h.shell.getByLabel(/etherpad url/i).fill(host.url);
    await h.shell.getByRole('button', { name: /^add$/i }).click();
    await h.shell.getByRole('button', { name: /new pad/i }).click();
    await h.shell.getByLabel(/pad name/i).fill('nav-redirect');
    await h.shell.getByRole('button', { name: /^open$/i }).click();
    // The pad request is made; the redirect it answers with is not followed.
    await expect.poll(() => host.hits.some((u) => u.startsWith('/p/nav-redirect'))).toBe(true);
    await new Promise((r) => setTimeout(r, 1500));
    expect((await urls(h)).some((u) => u.includes('/elsewhere'))).toBe(false);
    expect(host.hits.includes('/elsewhere')).toBe(false);
  } finally {
    await h.close();
  }
});

test('the shell neither navigates nor opens app windows', async () => {
  const h = await launchApp();
  try {
    await expect(h.shell.getByLabel(/etherpad url/i)).toBeVisible();
    await recordExternalOpens(h);
    const shellUrl = h.shell.url();
    const before = await windowCount(h);
    await h.shell.evaluate(() => {
      (globalThis as unknown as { open: (u: string) => void }).open('https://etherpad.org/');
    });
    await expect.poll(() => opened(h)).toEqual(['https://etherpad.org/']);
    expect(await windowCount(h)).toBe(before);

    await h.shell.evaluate((u) => {
      (globalThis as unknown as { location: { href: string } }).location.href = u;
    }, `${host.altUrl}/elsewhere`);
    await new Promise((r) => setTimeout(r, 1000));
    // Checked from main: Playwright's page object keeps waiting for the
    // navigation it saw start, even though it was cancelled.
    const shellState = await h.app.evaluate(async ({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
      return wc ? await wc.executeJavaScript('document.querySelector("input") !== null') : 'gone';
    }, shellUrl);
    expect(shellState).toBe(true);
    expect((await urls(h)).some((u) => u.includes('/elsewhere'))).toBe(false);
    expect(host.hits.includes('/elsewhere')).toBe(false);
  } finally {
    await h.close();
  }
});

test('a redirect inside a pad iframe is not stopped', async () => {
  host.route('/frame-redirect', (_req, res) => {
    res.writeHead(302, { location: `${host.altUrl}/elsewhere-frame` });
    res.end();
  });
  host.route('/elsewhere-frame', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>frame</title>frame');
  });
  host.setPad(
    'nav-iframe',
    `<!doctype html><html><head><title>nav-iframe</title></head><body><iframe src="/frame-redirect"></iframe></body></html>`,
  );
  const h = await launchApp();
  try {
    await addWorkspaceAndOpenPad(h, host.url, 'nav-iframe');
    // The iframe followed its redirect to the other origin...
    await expect.poll(() => host.hits.includes('/elsewhere-frame')).toBe(true);
    // ...and the pad itself stayed where it was.
    expect((await urls(h)).some((u) => u.startsWith(`${host.url}/p/nav-iframe`))).toBe(true);
  } finally {
    await h.close();
  }
});
