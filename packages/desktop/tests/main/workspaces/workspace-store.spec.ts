import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WorkspaceStore } from '../../../src/main/workspaces/workspace-store';

let dir: string;
let store: WorkspaceStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'epd-ws-'));
  store = new WorkspaceStore(join(dir, 'workspaces.json'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('WorkspaceStore', () => {
  it('starts empty', () => {
    expect(store.list()).toEqual([]);
    expect(store.order()).toEqual([]);
  });

  it('adds a workspace and returns it', () => {
    const ws = store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    expect(ws.name).toBe('A');
    expect(ws.serverUrl).toBe('https://a');
    expect(ws.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.list()).toHaveLength(1);
    expect(store.order()).toEqual([ws.id]);
  });

  it('preserves insertion order', () => {
    const a = store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    const b = store.add({ name: 'B', serverUrl: 'https://b', color: '#000000' });
    expect(store.order()).toEqual([a.id, b.id]);
  });

  it('updates a workspace by id', () => {
    const ws = store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    store.update({ id: ws.id, name: 'A2' });
    expect(store.byId(ws.id)?.name).toBe('A2');
    expect(store.byId(ws.id)?.serverUrl).toBe('https://a');
  });

  it('throws WorkspaceNotFoundError for unknown id', () => {
    expect(() => store.update({ id: '00000000-0000-4000-8000-000000000000', name: 'x' })).toThrow();
  });

  it('removes a workspace from list and order', () => {
    const a = store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    const b = store.add({ name: 'B', serverUrl: 'https://b', color: '#000000' });
    store.remove(a.id);
    expect(store.list().map((w) => w.id)).toEqual([b.id]);
    expect(store.order()).toEqual([b.id]);
  });

  it('reorders workspaces', () => {
    const a = store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    const b = store.add({ name: 'B', serverUrl: 'https://b', color: '#000000' });
    store.reorder([b.id, a.id]);
    expect(store.order()).toEqual([b.id, a.id]);
  });

  it('reject reorder with mismatched id set', () => {
    store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    expect(() => store.reorder(['00000000-0000-4000-8000-000000000000'])).toThrow();
  });

  it('persists across instances', () => {
    const ws = store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    const store2 = new WorkspaceStore(join(dir, 'workspaces.json'));
    expect(store2.list()).toHaveLength(1);
    expect(store2.byId(ws.id)?.name).toBe('A');
  });

  it('normalises serverUrl on add', () => {
    const ws = store.add({ name: 'A', serverUrl: 'https://a.example.com/', color: '#000000' });
    expect(ws.serverUrl).toBe('https://a.example.com');
  });

  it('snapshot returns a deep copy independent from internal state', () => {
    store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    const snap = store.snapshot();
    snap.workspaces.push({ id: 'x', name: 'Y', serverUrl: 'https://y', color: '#000000', createdAt: 1 });
    expect(store.list()).toHaveLength(1);
  });

  it('restore() replaces state from a snapshot', () => {
    const a = store.add({ name: 'A', serverUrl: 'https://a', color: '#000000' });
    const snap = store.snapshot();
    store.add({ name: 'B', serverUrl: 'https://b', color: '#000000' });
    expect(store.list()).toHaveLength(2);
    store.restore(snap);
    expect(store.list().map((w) => w.id)).toEqual([a.id]);
  });
});

describe('WorkspaceStore credential migration', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const ID2 = '22222222-2222-4222-8222-222222222222';
  const preUpgrade = {
    schemaVersion: 1,
    workspaces: [
      { id: ID, name: 'Old', serverUrl: 'https://alice:s3cret@pads.example.com/etherpad', color: '#112233', createdAt: 1 },
      { id: ID2, name: 'Plain', serverUrl: 'https://plain.example.com', color: '#445566', createdAt: 2 },
    ],
    order: [ID, ID2],
  };

  it('strips user:pass@ from stored server URLs on load and on disk', async () => {
    const { writeFileSync, readFileSync } = await import('node:fs');
    const file = join(dir, 'pre-upgrade.json');
    writeFileSync(file, JSON.stringify(preUpgrade));
    const s = new WorkspaceStore(file);
    expect(s.byId(ID)!.serverUrl).toBe('https://pads.example.com/etherpad');
    expect(s.byId(ID2)!.serverUrl).toBe('https://plain.example.com');
    const onDisk = readFileSync(file, 'utf8');
    expect(onDisk).not.toContain('s3cret');
    expect(onDisk).not.toContain('alice');
    expect(JSON.parse(onDisk).workspaces[0].serverUrl).toBe('https://pads.example.com/etherpad');
  });

  it('lets a pasted pad link match the migrated workspace', async () => {
    const { writeFileSync } = await import('node:fs');
    const { parsePadUrl } = await import('@shared/url');
    const file = join(dir, 'pre-upgrade.json');
    writeFileSync(file, JSON.stringify(preUpgrade));
    const s = new WorkspaceStore(file);
    const parsed = parsePadUrl('https://pads.example.com/etherpad/p/notes')!;
    expect(s.list().find((w) => w.serverUrl === parsed.serverUrl)?.id).toBe(ID);
  });

  it('leaves a file without credentials untouched', async () => {
    const { writeFileSync, readFileSync } = await import('node:fs');
    const file = join(dir, 'clean.json');
    const clean = { ...preUpgrade, workspaces: [preUpgrade.workspaces[1]], order: [ID2] };
    const raw = JSON.stringify(clean);
    writeFileSync(file, raw);
    new WorkspaceStore(file);
    expect(readFileSync(file, 'utf8')).toBe(raw);
  });
});
