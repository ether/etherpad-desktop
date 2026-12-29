// tests/e2e/embedded-readonly.spec.ts
//
// The bundled Etherpad core is read-only in every packaged install
// (AppImage/snap squashfs, deb under /opt, a signed macOS .app, Program
// Files). Core writes into its own install dir, so the app runs it from a
// writable copy under userData (src/main/embedded/runtime-root.ts). This
// spec makes the bundled tree read-only and checks the embedded server
// still starts, serves a working pad, and keeps the pad across a restart.
//
// Same gate as embedded-workspace.spec.ts (needs `fetch:etherpad`):
//   E2E_EMBEDDED=1 pnpm test:e2e tests/e2e/embedded-readonly.spec.ts

import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp } from './fixtures/launch';
import { freshUserDataDir } from './fixtures/userData';

const RUN_EMBEDDED = Boolean(process.env.E2E_EMBEDDED);
const BUNDLED = new URL('../../resources/etherpad', import.meta.url).pathname;

async function padPage(h: Awaited<ReturnType<typeof launchApp>>, padName: string): Promise<Page> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const w of h.app.windows()) {
      if (w.url().includes(`/p/${padName}`)) return w;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`pad page for "${padName}" never loaded`);
}

/** Ports of every embedded server start so far, in order, from the app's server log. */
function embeddedStarts(userDataDir: string): number[] {
  const logPath = join(userDataDir, 'logs', 'embedded-etherpad.log');
  if (!existsSync(logPath)) return [];
  return [...readFileSync(logPath, 'utf8').matchAll(/embedded etherpad start @ \S+ \(port (\d+)\)/g)].map(
    (m) => Number(m[1]),
  );
}

test.describe.serial('embedded workspace on a read-only install', () => {
  test.setTimeout(300_000);
  test.skip(!RUN_EMBEDDED, 'Skipped: set E2E_EMBEDDED=1 to run (requires fetch:etherpad)');
  test.skip(process.platform === 'win32', 'chmod does not make a tree read-only on Windows');

  test.beforeAll(() => {
    execFileSync('chmod', ['-R', 'a-w', BUNDLED]);
  });
  test.afterAll(() => {
    execFileSync('chmod', ['-R', 'u+w', BUNDLED]);
  });

  test('server starts from a read-only core, a pad round-trips and survives a restart', async () => {
    // Precondition: the bundle really is read-only for this user.
    expect(() => execFileSync('touch', [join(BUNDLED, 'var', 'probe')], { stdio: 'ignore' })).toThrow();

    const { dir: userDataDir, cleanup } = freshUserDataDir();
    try {
      const h1 = await launchApp({ userDataDir });
      let origin: string;
      try {
        await h1.shell.getByLabel(/name/i).fill('Local');
        await h1.shell.getByRole('checkbox', { name: /use a local server/i }).click();
        await h1.shell.getByRole('button', { name: /^add$/i }).click();
        await expect(h1.shell.getByRole('button', { name: /open instance local/i })).toBeVisible({
          timeout: 120_000,
        });

        await h1.shell.getByRole('button', { name: /new pad/i }).click();
        await h1.shell.getByLabel(/pad name/i).fill('ro-roundtrip');
        await h1.shell.getByRole('button', { name: /^open$/i }).click();

        const pad = await padPage(h1, 'ro-roundtrip');
        origin = new URL(pad.url()).origin;
        const inner = pad.frameLocator('iframe[name="ace_outer"]').frameLocator('iframe[name="ace_inner"]');
        await inner.locator('#innerdocbody').click({ timeout: 60_000 });
        await pad.keyboard.type('typed on a read-only install');
        await expect
          .poll(async () => (await fetch(`${origin}/p/ro-roundtrip/export/txt`)).text(), { timeout: 15_000 })
          .toContain('typed on a read-only install');
      } finally {
        await h1.app.close();
      }

      // Core ran from the writable copy under userData and wrote its state there.
      const runtime = join(userDataDir, 'embedded-etherpad', 'runtime');
      expect(existsSync(join(runtime, 'src', 'node', 'server.ts'))).toBe(true);
      expect(readdirSync(join(runtime, 'var'))).toContain('installed_plugins.json');
      expect(existsSync(join(userDataDir, 'embedded-etherpad', 'dirty.db'))).toBe(true);

      // Restart: the app starts the embedded server again on boot (it has an
      // embedded workspace). The pad typed above must still be there.
      // Saved tabs are dropped first to keep this spec about the read-only
      // core; restoring an embedded tab across a relaunch is covered by
      // embedded-relaunch.spec.ts.
      rmSync(join(userDataDir, 'window-state.json'), { force: true });
      // The server may come back on the same port (it reuses a free one), so
      // wait for the restart's own start line rather than a port change.
      const startsBefore = embeddedStarts(userDataDir).length;
      const h2 = await launchApp({ userDataDir });
      try {
        let port: number | null = null;
        await expect
          .poll(
            () => {
              const starts = embeddedStarts(userDataDir);
              port = starts.length > startsBefore ? starts.at(-1)! : null;
              return port !== null;
            },
            { timeout: 60_000 },
          )
          .toBe(true);
        await expect
          .poll(
            async () => {
              try {
                return await (await fetch(`http://127.0.0.1:${port}/p/ro-roundtrip/export/txt`)).text();
              } catch {
                return '';
              }
            },
            { timeout: 120_000, intervals: [1000] },
          )
          .toContain('typed on a read-only install');
      } finally {
        await h2.app.close();
      }
    } finally {
      cleanup();
    }
  });
});
