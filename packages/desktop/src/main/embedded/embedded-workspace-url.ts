import type { WorkspaceStore } from '../workspaces/workspace-store.js';

/**
 * Point every embedded workspace at the URL the embedded server is running
 * on now. The server reuses its last port when it can, but if that port was
 * taken it moves, and a stale workspace URL would send every pad to a
 * closed port. Returns true if anything changed.
 */
export function syncEmbeddedWorkspaceUrls(
  workspaces: Pick<WorkspaceStore, 'list' | 'update'>,
  url: string,
): boolean {
  let changed = false;
  for (const ws of workspaces.list()) {
    if (ws.kind !== 'embedded' || ws.serverUrl === url) continue;
    workspaces.update({ id: ws.id, serverUrl: url });
    changed = true;
  }
  return changed;
}
