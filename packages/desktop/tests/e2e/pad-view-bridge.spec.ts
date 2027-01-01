/**
 * Pad pages are content from an Etherpad server. They must not see the
 * shell's `window.etherpadDesktop` API, which is meant for the app's own
 * UI only.
 */
import { test, expect } from '@playwright/test';
import { launchApp, type AppHandle } from './fixtures/launch.js';
import { startPadHost, type PadHost } from './fixtures/pad-host.js';

async function addWorkspaceAndOpenPad(h: AppHandle, serverUrl: string, padName: string) {
  await h.shell.getByLabel(/name/i).fill('Bridge');
  await h.shell.getByLabel(/etherpad url/i).fill(serverUrl);
  await h.shell.getByRole('button', { name: /^add$/i }).click();
  await expect(h.shell.getByRole('button', { name: /open instance bridge/i })).toBeVisible();
  await h.shell.getByRole('button', { name: /new pad/i }).click();
  await h.shell.getByLabel(/pad name/i).fill(padName);
  await h.shell.getByRole('button', { name: /^open$/i }).click();
  await expect(h.shell.getByRole('tab', { name: new RegExp(padName) })).toBeVisible();
}

/** Run `script` inside the pad view whose URL contains `/p/<padName>`. */
async function evalInPad(h: AppHandle, padName: string, script: string): Promise<unknown> {
  await expect
    .poll(async () =>
      h.app.evaluate(({ webContents }, p) =>
        webContents.getAllWebContents().some((wc) => wc.getURL().includes(`/p/${p}`) && !wc.isLoading()),
      padName),
    )
    .toBe(true);
  return h.app.evaluate(
    async ({ webContents }, { p, s }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(`/p/${p}`));
      return wc!.executeJavaScript(s);
    },
    { p: padName, s: script },
  );
}

let host: PadHost;
test.beforeAll(async () => {
  host = await startPadHost();
});
test.afterAll(async () => {
  await host.stop();
});

test('a pad page does not get the app API', async () => {
  const h = await launchApp();
  try {
    await addWorkspaceAndOpenPad(h, host.url, 'bridge-probe');
    expect(await evalInPad(h, 'bridge-probe', 'typeof window.etherpadDesktop')).toBe('undefined');
    // The shell itself still has it.
    expect(await h.shell.evaluate(() => typeof (globalThis as { etherpadDesktop?: unknown }).etherpadDesktop)).toBe('object');
  } finally {
    await h.close();
  }
});
