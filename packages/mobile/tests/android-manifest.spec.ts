import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The app keeps the server list, pad history and WebView cookies
 * (server sessions). None of it may leave the device through adb backup,
 * cloud backup or device-to-device transfer.
 */
const manifest = readFileSync(
  fileURLToPath(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url)),
  'utf8',
);
const rules = readFileSync(
  fileURLToPath(new URL('../android/app/src/main/res/xml/data_extraction_rules.xml', import.meta.url)),
  'utf8',
);

test('app data is excluded from backups', () => {
  expect(manifest).toContain('android:allowBackup="false"');
  expect(manifest).not.toContain('android:allowBackup="true"');
  expect(manifest).toContain('android:fullBackupContent="false"');
  expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
});

test('Android 12+ extraction rules exclude every data domain', () => {
  for (const section of ['cloud-backup', 'device-transfer']) {
    const body = rules.split(`<${section}>`)[1]!.split(`</${section}>`)[0]!;
    for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) {
      expect(body, `${section} ${domain}`).toContain(`<exclude domain="${domain}" path="." />`);
    }
  }
});
