// tests/e2e/packaged-boot.spec.ts
//
// Boots the PACKAGED app (electron-builder `--linux dir` output), not
// out/main/index.cjs. Issue #97: every packaged Linux build died at boot
// with "Cannot set properties of undefined (setting 'autoDownload')"
// because the updater only loads when `app.isPackaged` is true, so the
// dev-mode e2e suite could never see it.
//
// Gated on E2E_PACKAGED_APP=<path to the packaged executable>, e.g.
//   pnpm --filter @etherpad/desktop fetch:etherpad
//   pnpm build && pnpm --filter @etherpad/desktop exec electron-builder \
//     --linux dir --config build/electron-builder.yml --publish never
//   E2E_PACKAGED_APP=$PWD/packages/desktop/release/linux-unpacked/etherpad-desktop \
//     pnpm --filter @etherpad/desktop test:e2e tests/e2e/packaged-boot.spec.ts

import { test, expect } from '@playwright/test';
import { _electron } from 'playwright-core';
import type { ElectronApplication, Page } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshUserDataDir } from './fixtures/userData.js';

const PACKAGED_APP = process.env.E2E_PACKAGED_APP ?? '';

async function padPage(app: ElectronApplication, padName: string): Promise<Page> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const w of app.windows()) {
      if (w.url().includes(`/p/${padName}`)) return w;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`pad page for "${padName}" never loaded`);
}

test.describe('packaged build', () => {
  test.setTimeout(240_000);

  test('boots, opens a window, and the embedded server serves a pad', async () => {
    test.skip(!PACKAGED_APP, 'Skipped: set E2E_PACKAGED_APP to a packaged executable');
    expect(existsSync(PACKAGED_APP), `${PACKAGED_APP} does not exist`).toBe(true);

    const { dir, cleanup } = freshUserDataDir();
    const app = await _electron.launch({
      executablePath: PACKAGED_APP,
      // The `dir` target's chrome-sandbox is not setuid root, so Chromium's
      // sandbox can't start in CI or in a test namespace.
      args: ['--no-sandbox', `--user-data-dir=${dir}`],
      env: { ...process.env, E2E_TEST: '1' },
    });
    let stdout = '';
    app.process().stdout?.on('data', (b: Buffer) => (stdout += b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => (stdout += b.toString()));
    try {
      expect(await app.evaluate(({ app: a }) => a.isPackaged)).toBe(true);

      const shell = await app.firstWindow();
      // First-run dialog: the shell rendered, so boot() got past the updater.
      await expect(shell.getByLabel(/name/i)).toBeVisible({ timeout: 60_000 });

      const mainLog = join(dir, 'logs', 'main.log');
      await expect
        .poll(() => (existsSync(mainLog) ? readFileSync(mainLog, 'utf8') : ''), { timeout: 30_000 })
        .toContain('app ready');
      expect(stdout).not.toContain('failed to boot');

      // Start the bundled Etherpad from the packaged resources and open a pad.
      await shell.getByLabel(/name/i).fill('Local');
      await shell.getByRole('checkbox', { name: /use a local server/i }).click();
      await shell.getByRole('button', { name: /^add$/i }).click();
      await expect(shell.getByRole('button', { name: /open instance local/i })).toBeVisible({
        timeout: 120_000,
      });
      await shell.getByRole('button', { name: /new pad/i }).click();
      await shell.getByLabel(/pad name/i).fill('packaged-boot');
      await shell.getByRole('button', { name: /^open$/i }).click();

      const pad = await padPage(app, 'packaged-boot');
      const origin = new URL(pad.url()).origin;
      expect(new URL(origin).hostname).toBe('127.0.0.1');
      const res = await fetch(`${origin}/p/packaged-boot`);
      expect(res.status).toBe(200);
      await expect(
        pad.frameLocator('iframe[name="ace_outer"]').frameLocator('iframe[name="ace_inner"]').locator('#innerdocbody'),
      ).toBeVisible({ timeout: 60_000 });
    } finally {
      await app.close();
      cleanup();
    }
  });
});
