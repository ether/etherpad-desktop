// tests/e2e/embedded-relaunch.spec.ts
//
// Relaunching with a local (embedded) pad tab open. The embedded server
// used to pick a new random port on every start while the workspace kept
// its first URL, and saved tabs were restored before the server was up,
// so the restored tab hit ERR_CONNECTION_REFUSED.
//
// Real two-launch round trip: launch 1 creates the workspace and opens a
// pad, quits normally (which writes window-state.json); launch 2 reuses
// the same userData dir untouched.
//
// Gated on E2E_EMBEDDED=1 like embedded-workspace.spec.ts (needs
// `pnpm fetch:etherpad`).

import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, connect, type Server } from 'node:net';
import { join } from 'node:path';
import { launchApp } from './fixtures/launch';
import { freshUserDataDir } from './fixtures/userData';

const RUN_EMBEDDED = Boolean(process.env.E2E_EMBEDDED);

type AppHandle = Awaited<ReturnType<typeof launchApp>>;

async function padPage(h: AppHandle, padName: string): Promise<Page> {
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    for (const w of h.app.windows()) {
      if (w.url().includes(`/p/${padName}`)) return w;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`pad page for "${padName}" never loaded`);
}

/** The pad loaded from a live server: the editor body is there. */
async function expectEditor(pad: Page): Promise<void> {
  await expect(
    pad
      .frameLocator('iframe[name="ace_outer"]')
      .frameLocator('iframe[name="ace_inner"]')
      .locator('#innerdocbody'),
  ).toBeVisible({ timeout: 150_000 });
}

function embeddedWorkspaceUrl(userDataDir: string): string {
  const file = JSON.parse(readFileSync(join(userDataDir, 'workspaces.json'), 'utf8')) as {
    workspaces: { kind?: string; serverUrl: string }[];
  };
  const ws = file.workspaces.find((w) => w.kind === 'embedded');
  if (!ws) throw new Error('no embedded workspace in workspaces.json');
  return ws.serverUrl;
}

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

async function waitForPortFree(port: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (!(await portInUse(port))) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`port ${port} still in use after the first launch quit`);
}

/** Launch 1: create a local workspace, open `padName`, quit. Returns the server URL. */
async function firstLaunch(userDataDir: string, padName: string): Promise<string> {
  const h = await launchApp({ userDataDir });
  await h.shell.getByLabel(/name/i).fill('Local');
  await h.shell.getByRole('checkbox', { name: /use a local server/i }).click();
  await h.shell.getByRole('button', { name: /^add$/i }).click();
  await expect(h.shell.getByRole('button', { name: /open instance local/i })).toBeVisible({
    timeout: 150_000,
  });
  await h.shell.getByRole('button', { name: /new pad/i }).click();
  await h.shell.getByLabel(/pad name/i).fill(padName);
  await h.shell.getByRole('button', { name: /^open$/i }).click();
  await expectEditor(await padPage(h, padName));
  const url = embeddedWorkspaceUrl(userDataDir);
  await h.app.close();
  // A normal quit saved the open tab; nothing is deleted between launches.
  expect(existsSync(join(userDataDir, 'window-state.json'))).toBe(true);
  return url;
}

test.describe.serial('relaunch with an embedded pad tab open', () => {
  test.setTimeout(420_000);

  test('the restored tab loads, on the same port when it is free', async () => {
    test.skip(!RUN_EMBEDDED, 'Skipped: set E2E_EMBEDDED=1 to run (requires fetch:etherpad)');
    const { dir, cleanup } = freshUserDataDir();
    try {
      const firstUrl = await firstLaunch(dir, 'relaunch-same-port');
      await waitForPortFree(Number(new URL(firstUrl).port));

      const h = await launchApp({ userDataDir: dir });
      try {
        await expect(h.shell.getByRole('tab', { name: /relaunch-same-port/ })).toBeVisible({
          timeout: 30_000,
        });
        const pad = await padPage(h, 'relaunch-same-port');
        await expectEditor(pad);
        expect(new URL(pad.url()).origin).toBe(firstUrl);
        expect(embeddedWorkspaceUrl(dir)).toBe(firstUrl);
      } finally {
        await h.app.close();
      }
    } finally {
      cleanup();
    }
  });

  test('when the old port is taken, the server moves and the workspace URL follows', async () => {
    test.skip(!RUN_EMBEDDED, 'Skipped: set E2E_EMBEDDED=1 to run (requires fetch:etherpad)');
    const { dir, cleanup } = freshUserDataDir();
    let blocker: Server | null = null;
    try {
      const firstUrl = await firstLaunch(dir, 'relaunch-new-port');
      const oldPort = Number(new URL(firstUrl).port);
      await waitForPortFree(oldPort);
      // Something else grabs the old port between launches.
      blocker = createServer();
      await new Promise<void>((resolve, reject) => {
        blocker!.once('error', reject);
        blocker!.listen(oldPort, '127.0.0.1', () => resolve());
      });

      const h = await launchApp({ userDataDir: dir });
      try {
        await expect(h.shell.getByRole('tab', { name: /relaunch-new-port/ })).toBeVisible({
          timeout: 30_000,
        });
        const pad = await padPage(h, 'relaunch-new-port');
        await expectEditor(pad);
        const origin = new URL(pad.url()).origin;
        expect(origin).not.toBe(firstUrl);
        await expect.poll(() => embeddedWorkspaceUrl(dir), { timeout: 15_000 }).toBe(origin);
      } finally {
        await h.app.close();
      }
    } finally {
      blocker?.close();
      cleanup();
    }
  });
});
