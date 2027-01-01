import { z } from 'zod';
import { VersionedStore } from '../storage/versioned-store.js';
import type { MediaDecision } from './permissions.js';

const fileSchema = z.object({
  schemaVersion: z.literal(1),
  /** workspaceId -> origin -> 'allow'. */
  media: z.record(z.string(), z.record(z.string(), z.literal('allow'))),
});
type MediaPermissionFile = z.infer<typeof fileSchema>;

/**
 * Camera and microphone answers, per workspace and origin.
 *
 * "Allow" is saved to disk and lasts until the workspace is removed.
 * "Block" is kept in memory only: it stops the page from asking again
 * for the rest of this run, and the user is asked afresh after a restart,
 * so a mistaken block is never permanent.
 */
export class MediaPermissionStore {
  private readonly inner: VersionedStore<MediaPermissionFile>;
  private state: MediaPermissionFile;
  private readonly blocked = new Map<string, Set<string>>();

  constructor(file: string) {
    this.inner = new VersionedStore<MediaPermissionFile>({
      file,
      schema: fileSchema as z.ZodType<MediaPermissionFile>,
      defaults: () => ({ schemaVersion: 1, media: {} }),
    });
    this.state = this.inner.read();
  }

  get(workspaceId: string, origin: string): MediaDecision | undefined {
    if (this.blocked.get(workspaceId)?.has(origin)) return 'deny';
    return this.state.media[workspaceId]?.[origin];
  }

  set(workspaceId: string, origin: string, decision: MediaDecision): void {
    if (decision === 'deny') {
      let set = this.blocked.get(workspaceId);
      if (!set) this.blocked.set(workspaceId, (set = new Set()));
      set.add(origin);
      return;
    }
    this.blocked.get(workspaceId)?.delete(origin);
    this.state = {
      ...this.state,
      media: { ...this.state.media, [workspaceId]: { ...this.state.media[workspaceId], [origin]: 'allow' } },
    };
    this.inner.write(this.state);
  }

  forgetWorkspace(workspaceId: string): void {
    this.blocked.delete(workspaceId);
    if (!(workspaceId in this.state.media)) return;
    const media = { ...this.state.media };
    delete media[workspaceId];
    this.state = { ...this.state, media };
    this.inner.write(this.state);
  }
}
