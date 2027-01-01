import { describe, it, expect } from 'vitest';
import { normalizeServerUrl, parsePadUrl } from '@shared/url';

describe('server URLs never keep credentials', () => {
  it('normalizeServerUrl drops user:password@', () => {
    expect(normalizeServerUrl('https://alice:s3cret@pads.example.com/')).toBe('https://pads.example.com');
    expect(normalizeServerUrl('https://alice@pads.example.com/etherpad')).toBe('https://pads.example.com/etherpad');
  });

  it('parsePadUrl drops user:password@ from the server part', () => {
    expect(parsePadUrl('https://alice:s3cret@pads.example.com/p/notes')).toEqual({
      serverUrl: 'https://pads.example.com',
      padName: 'notes',
    });
  });
});
