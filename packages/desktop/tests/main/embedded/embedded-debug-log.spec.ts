import { describe, it, expect, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embeddedDebugLogPath } from '../../../src/main/embedded/embedded-server';

describe('embeddedDebugLogPath', () => {
  it('is off when the setting is unset or empty', () => {
    expect(embeddedDebugLogPath(undefined)).toBeNull();
    expect(embeddedDebugLogPath('')).toBeNull();
  });

  it('uses an absolute path as given', () => {
    const p = join(tmpdir(), 'runner', 'debug.log');
    expect(embeddedDebugLogPath(p)).toBe(p);
  });

  it('otherwise writes inside a fresh mkdtemp dir, never a fixed shared name', () => {
    const mk = vi.fn((prefix: string) => `${prefix}AbC123`);
    const p = embeddedDebugLogPath('1', mk)!;
    expect(mk).toHaveBeenCalledWith(join(tmpdir(), 'epd-embedded-debug-'));
    expect(p).toBe(join(`${join(tmpdir(), 'epd-embedded-debug-')}AbC123`, 'embedded.log'));
    expect(p).not.toBe('/tmp/epd-embedded-debug.log');
  });
});
