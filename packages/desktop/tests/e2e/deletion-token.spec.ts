/**
 * The app keeps a pad's deletion token for the user instead of showing
 * Etherpad's "Save your pad deletion token" dialog, and uses it when they
 * delete that pad. The pad pages here copy the parts of core's pad.html
 * and pad.ts that the app relies on.
 */
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp, type AppHandle } from './fixtures/launch.js';
import { startPadHost, type PadHost } from './fixtures/pad-host.js';

const TOKEN = '0123456789abcdef'.repeat(4);

/** Core's markup, plus core-like behaviour: show the token once, delete with it. */
function corePad(opts: { issueToken: boolean }): string {
  return `<!doctype html><html><head><title>pad</title></head><body>
  <h1 id="loaded">pad</h1>
  <details id="delete-pad-with-token"><summary>Delete with token</summary>
    <input type="password" id="delete-pad-token-input">
    <button id="delete-pad-token-submit" type="button">Delete pad</button></details>
  <div id="connectivity"><div class="deleted"><h1>This pad was deleted.</h1></div></div>
  <div id="deletiontoken-modal" class="popup" role="dialog" hidden>
    <h1>Save your pad deletion token</h1>
    <input type="text" id="deletiontoken-value" readonly>
    <button id="deletiontoken-ack" type="button">I've saved it</button>
  </div>
  <script>
    window.modalEverPainted = false;
    const modal = document.getElementById('deletiontoken-modal');
    const check = () => {
      if (!modal.hidden && getComputedStyle(modal).display !== 'none') window.modalEverPainted = true;
    };
    document.getElementById('deletiontoken-ack').addEventListener('click', () => {
      window.acked = true;
      document.getElementById('deletiontoken-value').value = '';
      modal.hidden = true;
      modal.classList.remove('popup-show');
    });
    document.getElementById('delete-pad-token-submit').addEventListener('click', () => {
      if (document.getElementById('delete-pad-token-input').value !== ${JSON.stringify(TOKEN)}) {
        window.deleteRefused = true;
        return;
      }
      // What core does on disconnect 'deleted': show the notice, then go home.
      // Disconnecting then moves the "visible" class on to "reconnecting".
      const notice = document.querySelector('#connectivity .deleted');
      notice.classList.add('visible');
      notice.classList.remove('visible');
      window.location.href = '/';
    });
    ${
      opts.issueToken
        ? `setTimeout(() => {
      document.getElementById('deletiontoken-value').value = ${JSON.stringify(TOKEN)};
      modal.hidden = false;
      modal.classList.add('popup-show');
      // Sample after layout, as a paint would.
      requestAnimationFrame(check);
      setTimeout(check, 50);
    }, 300);`
        : ''
    }
  </script>
</body></html>`;
}

async function addWorkspace(h: AppHandle, name: string, serverUrl: string, opts: { first: boolean }) {
  if (!opts.first) await h.shell.getByRole('button', { name: /add etherpad instance/i }).click();
  const dialog = h.shell.getByRole('dialog');
  await dialog.getByLabel(/^name/i).fill(name);
  await dialog.getByLabel(/etherpad url/i).fill(serverUrl);
  await dialog.getByRole('button', { name: /^add$/i }).click();
  await expect(h.shell.getByRole('button', { name: new RegExp(`open instance ${name}`, 'i') })).toBeVisible();
}

async function openPad(h: AppHandle, padName: string) {
  await h.shell.getByRole('button', { name: /new pad/i }).click();
  await h.shell.getByLabel(/pad name/i).fill(padName);
  await h.shell.getByRole('button', { name: /^open$/i }).click();
  await expect(h.shell.getByRole('tab', { name: new RegExp(padName) }).first()).toBeVisible();
}

/** Run `script` in the page world of the pad view on `origin` showing `/p/<padName>`. */
async function evalInPad(h: AppHandle, origin: string, padName: string, script: string): Promise<unknown> {
  const match = `${origin}/p/${padName}`;
  await expect
    .poll(async () =>
      h.app.evaluate(
        ({ webContents }, m) => webContents.getAllWebContents().some((wc) => wc.getURL().startsWith(m) && !wc.isLoading()),
        match,
      ),
    )
    .toBe(true);
  return h.app.evaluate(
    async ({ webContents }, { m, s }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(m));
      return wc!.executeJavaScript(s);
    },
    { m: match, s: script },
  );
}

/**
 * Click `selector` in that pad view as the user would: real mouse input
 * through main, so the page sees trusted events. The app fills "Delete
 * with token" only for those; a script's `click()` is not enough.
 */
async function userClickInPad(h: AppHandle, origin: string, padName: string, selector: string): Promise<void> {
  await evalInPad(h, origin, padName, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView()`);
  await h.app.evaluate(
    async ({ webContents }, { m, sel }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(m))!;
      const at = (await wc.executeJavaScript(
        `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
      )) as { x: number; y: number };
      wc.focus();
      wc.sendInputEvent({ type: 'mouseDown', x: at.x, y: at.y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    },
    { m: `${origin}/p/${padName}`, sel: selector },
  );
}

async function reloadPad(h: AppHandle, origin: string, padName: string) {
  await h.app.evaluate(({ webContents }, m) => {
    webContents.getAllWebContents().find((w) => w.getURL().startsWith(m))!.reload();
  }, `${origin}/p/${padName}`);
}

function tokenFile(h: AppHandle): string {
  return join(h.userDataDir, 'deletion-tokens.json');
}

function storedEntries(h: AppHandle): Array<{ padId: string; origin: string }> {
  if (!existsSync(tokenFile(h))) return [];
  return JSON.parse(readFileSync(tokenFile(h), 'utf8')).entries;
}

let host: PadHost;
test.beforeAll(async () => {
  host = await startPadHost();
});
test.afterAll(async () => {
  await host.stop();
});

test('the app saves the deletion token instead of showing the dialog, then deletes with it', async () => {
  host.setPad('keepme', corePad({ issueToken: true }));
  const h = await launchApp();
  try {
    await addWorkspace(h, 'Tokens', host.url, { first: true });
    await openPad(h, 'keepme');

    // Core's dialog was confirmed by the app and never painted.
    await expect.poll(() => evalInPad(h, host.url, 'keepme', 'window.acked === true')).toBe(true);
    expect(await evalInPad(h, host.url, 'keepme', 'window.modalEverPainted')).toBe(false);
    expect(await evalInPad(h, host.url, 'keepme', "document.getElementById('deletiontoken-modal').hidden")).toBe(true);

    // Stored for this pad, encrypted.
    await expect.poll(() => storedEntries(h).map((e) => e.padId)).toEqual(['keepme']);
    expect(readFileSync(tokenFile(h), 'utf8')).not.toContain(TOKEN);

    // Same visit: "Delete with token" is already filled in when opened.
    await userClickInPad(h, host.url, 'keepme', '#delete-pad-with-token summary');
    await expect
      .poll(() => evalInPad(h, host.url, 'keepme', "document.getElementById('delete-pad-token-input').value"))
      .toBe(TOKEN);

    // Later visit: core no longer sends the token. "Delete with token" is
    // filled in by the app when opened, and core's delete flow uses it.
    host.setPad('keepme', corePad({ issueToken: false }));
    await reloadPad(h, host.url, 'keepme');
    await expect
      .poll(() => evalInPad(h, host.url, 'keepme', "document.getElementById('deletiontoken-modal') !== null && !window.acked"))
      .toBe(true);
    expect(await evalInPad(h, host.url, 'keepme', "document.getElementById('delete-pad-token-input').value")).toBe('');
    await userClickInPad(h, host.url, 'keepme', '#delete-pad-with-token summary');
    await expect
      .poll(() => evalInPad(h, host.url, 'keepme', "document.getElementById('delete-pad-token-input').value"))
      .toBe(TOKEN);
    await evalInPad(h, host.url, 'keepme', "document.getElementById('delete-pad-token-submit').click()");

    // Deleted: the app forgets the token.
    await expect.poll(() => storedEntries(h)).toEqual([]);
  } finally {
    await h.close();
  }
});

test('a token saved for one workspace is not offered to another', async () => {
  host.setPad('shared-name', corePad({ issueToken: true }));
  const h = await launchApp();
  try {
    await addWorkspace(h, 'First', host.url, { first: true });
    await openPad(h, 'shared-name');
    await expect.poll(() => storedEntries(h).map((e) => e.padId)).toEqual(['shared-name']);

    // Same server reached on a second origin, as a second workspace.
    host.setPad('shared-name', corePad({ issueToken: false }));
    await addWorkspace(h, 'Second', host.altUrl, { first: false });
    await openPad(h, 'shared-name');
    await userClickInPad(h, host.altUrl, 'shared-name', '#delete-pad-with-token summary');
    // Give the app time to (wrongly) fill it.
    await new Promise((r) => setTimeout(r, 500));
    expect(
      await evalInPad(h, host.altUrl, 'shared-name', "document.getElementById('delete-pad-token-input').value"),
    ).toBe('');
  } finally {
    await h.close();
  }
});

test('removing a workspace forgets its saved tokens', async () => {
  host.setPad('doomed-pad', corePad({ issueToken: true }));
  const h = await launchApp();
  try {
    await addWorkspace(h, 'Doomed', host.url, { first: true });
    await openPad(h, 'doomed-pad');
    await expect.poll(() => storedEntries(h).map((e) => e.padId)).toEqual(['doomed-pad']);

    await h.shell.getByRole('button', { name: /^settings$/i }).click();
    await h.shell.getByRole('button', { name: /^remove$/i }).click();
    await h.shell.getByRole('button', { name: /^remove$/i }).click();
    await expect(h.shell.getByRole('button', { name: /open instance doomed/i })).toHaveCount(0);
    await expect.poll(() => storedEntries(h)).toEqual([]);
  } finally {
    await h.close();
  }
});
