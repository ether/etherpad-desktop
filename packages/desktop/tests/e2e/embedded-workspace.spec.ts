// tests/e2e/embedded-workspace.spec.ts
//
// This test exercises creating a local (embedded) Etherpad workspace.
// It depends on `pnpm fetch:etherpad` having populated
// `packages/desktop/resources/etherpad/` so the embedded-server spawn
// has source to run. On a fresh clone with bundled source the test
// takes ~30-60s (Etherpad cold-start).
//
// Gated on E2E_EMBEDDED=1 by default — too slow to add to every PR's
// e2e batch. Unit-level coverage in tests/main/embedded/ +
// tests/main/ipc/workspace-handlers.spec.ts covers the logic paths.
//
// To run locally:
//   pnpm --filter @etherpad/desktop fetch:etherpad
//   E2E_EMBEDDED=1 pnpm test:e2e --grep "embedded workspace"

import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { launchApp } from './fixtures/launch';

// The bundled core version the fetch script installs (vX.Y.Z).
const PINNED_VERSION = (
  JSON.parse(readFileSync(new URL('../../etherpad-version.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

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

const RUN_EMBEDDED = Boolean(process.env.E2E_EMBEDDED);

test.describe.serial('embedded workspace', () => {
  test.setTimeout(180_000);

  test('user can create a local workspace and open a pad in it', async () => {
    test.skip(!RUN_EMBEDDED, 'Skipped: set E2E_EMBEDDED=1 to run (requires fetch:etherpad)');

    const h = await launchApp();
    try {
      // The first-run AddWorkspaceDialog should be showing
      await h.shell.getByLabel(/name/i).fill('Local');

      // Toggle the embedded checkbox — actual label is
      // "Use a local server (runs on this computer)".
      await h.shell.getByRole('checkbox', { name: /use a local server/i }).click();

      // The URL field is hidden when embedded is checked (since #45; this
      // spec predates that and asserted the older "disabled" behaviour).
      await expect(h.shell.getByLabel(/etherpad url/i)).toHaveCount(0);

      // Click Add — spawns the bundled Etherpad. Cold-start ~30-60s.
      await h.shell.getByRole('button', { name: /^add$/i }).click();

      await expect(
        h.shell.getByRole('button', { name: /open instance local/i }),
      ).toBeVisible({ timeout: 120_000 });

      // Open a pad
      await h.shell.getByRole('button', { name: /new pad/i }).click();
      await h.shell.getByLabel(/pad name/i).fill('local-test');
      await h.shell.getByRole('button', { name: /^open$/i }).click();
      await expect(h.shell.getByRole('tab', { name: /local-test/ })).toBeVisible();
    } finally {
      await h.close();
    }
  });

  test('the bundled Etherpad serves a working pad on 127.0.0.1', async () => {
    test.skip(!RUN_EMBEDDED, 'Skipped: set E2E_EMBEDDED=1 to run (requires fetch:etherpad)');

    const h = await launchApp();
    try {
      await h.shell.getByLabel(/name/i).fill('Local');
      await h.shell.getByRole('checkbox', { name: /use a local server/i }).click();
      await h.shell.getByRole('button', { name: /^add$/i }).click();
      await expect(
        h.shell.getByRole('button', { name: /open instance local/i }),
      ).toBeVisible({ timeout: 120_000 });

      await h.shell.getByRole('button', { name: /new pad/i }).click();
      await h.shell.getByLabel(/pad name/i).fill('embedded-roundtrip');
      await h.shell.getByRole('button', { name: /^open$/i }).click();

      const pad = await padPage(h, 'embedded-roundtrip');
      const origin = new URL(pad.url()).origin;
      // Loopback only: the embedded server must never listen on a public interface.
      expect(new URL(origin).hostname).toBe('127.0.0.1');

      // It is the bundled core release, not some other server.
      const health = (await (await fetch(`${origin}/health`)).json()) as { releaseId?: string };
      expect(`v${health.releaseId}`).toBe(PINNED_VERSION);

      // Type into the real editor and read it back through the export endpoint.
      const inner = pad
        .frameLocator('iframe[name="ace_outer"]')
        .frameLocator('iframe[name="ace_inner"]');
      await inner.locator('#innerdocbody').click({ timeout: 60_000 });
      await pad.keyboard.type('typed in the desktop app');
      await expect
        .poll(async () => (await fetch(`${origin}/p/embedded-roundtrip/export/txt`)).text(), {
          timeout: 15_000,
        })
        .toContain('typed in the desktop app');
    } finally {
      await h.close();
    }
  });
});
