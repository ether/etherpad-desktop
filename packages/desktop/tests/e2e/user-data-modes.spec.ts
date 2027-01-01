/**
 * The app's data dir holds the workspace list, pad history and logs. It
 * must be owner-only, and the stores inside it owner read/write only.
 */
import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launchApp } from './fixtures/launch.js';
import { startPadHost, type PadHost } from './fixtures/pad-host.js';

const mode = (p: string) => statSync(p).mode & 0o777;

let host: PadHost;
test.beforeAll(async () => {
  host = await startPadHost();
});
test.afterAll(async () => {
  await host.stop();
});

test('user data is created owner-only', async () => {
  test.skip(process.platform === 'win32', 'POSIX modes only');
  const parent = mkdtempSync(join(tmpdir(), 'epd-modes-e2e-'));
  const userDataDir = join(parent, 'not-yet-created');
  const h = await launchApp({ userDataDir });
  try {
    await h.shell.getByLabel(/name/i).fill('Modes');
    await h.shell.getByLabel(/etherpad url/i).fill(host.url);
    await h.shell.getByRole('button', { name: /^add$/i }).click();
    await expect(h.shell.getByRole('button', { name: /open instance modes/i })).toBeVisible();
    const file = join(userDataDir, 'workspaces.json');
    await expect.poll(() => readFileSync(file, 'utf8').includes('Modes')).toBe(true);
    expect(mode(userDataDir)).toBe(0o700);
    expect(mode(file)).toBe(0o600);
  } finally {
    await h.close();
    rmSync(parent, { recursive: true, force: true });
  }
});
