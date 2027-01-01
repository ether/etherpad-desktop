import { describe, it, expect } from 'vitest';
import { redactForLog } from '../../../src/main/logging/logger';

describe('redactForLog pad URLs', () => {
  it('redacts url-like keys that carry pad names', () => {
    expect(
      redactForLog({
        permission: 'media',
        url: 'https://pads.example.com/p/secret-plans',
        requestingUrl: 'https://pads.example.com/p/secret-plans',
        requestingOrigin: 'https://pads.example.com',
        origin: 'https://pads.example.com',
        webContentsId: 4,
      }),
    ).toEqual({
      permission: 'media',
      url: '[redacted]',
      requestingUrl: '[redacted]',
      requestingOrigin: '[redacted]',
      origin: '[redacted]',
      webContentsId: 4,
    });
  });
});
