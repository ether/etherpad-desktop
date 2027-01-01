import { z } from 'zod';
import { VersionedStore } from '../storage/versioned-store.js';
import type { MediaDecision, MediaType } from './permissions.js';

const allowed = z.object({ audio: z.literal('allow').optional(), video: z.literal('allow').optional() });

const fileSchema = z.object({
  schemaVersion: z.literal(1),
  /** workspaceId -> origin -> { audio?: 'allow', video?: 'allow' }. */
  media: z.record(z.string(), z.record(z.string(), allowed)),
});
type MediaPermissionFile = z.infer<typeof fileSchema>;

/**
 * Camera and microphone answers, per workspace, origin and media type
 * (`audio` is the microphone, `video` the camera). Allowing the
 * microphone does not allow the camera, and the other way round.
 *
 * "Allow" is saved to disk and lasts until the workspace is removed.
 * "Block" is kept in memory only: it stops the page from asking again
 * for the rest of this run, and the user is asked afresh after a restart,
 * so a mistaken block is never permanent.
 */
export class MediaPermissionStore {
  private readonly inner: VersionedStore<MediaPermissionFile>;
  private state: MediaPermissionFile;
  /** workspaceId -> `${origin} ${type}` blocked this run. */
  private readonly blocked = new Map<string, Set<string>>();

  constructor(file: string) {
    this.inner = new VersionedStore<MediaPermissionFile>({
      file,
      schema: fileSchema as z.ZodType<MediaPermissionFile>,
      defaults: () => ({ schemaVersion: 1, media: {} }),
    });
    this.state = this.inner.read();
  }

  get(workspaceId: string, origin: string, type: MediaType): MediaDecision | undefined {
    if (this.blocked.get(workspaceId)?.has(`${origin} ${type}`)) return 'deny';
    return this.state.media[workspaceId]?.[origin]?.[type];
  }

  /**
   * Record one answer for every type in `types`. Throws if Allow can't be
   * saved; nothing changes in memory then.
   */
  set(workspaceId: string, origin: string, types: readonly MediaType[], decision: MediaDecision): void {
    if (decision === 'deny') {
      let set = this.blocked.get(workspaceId);
      if (!set) this.blocked.set(workspaceId, (set = new Set()));
      for (const type of types) set.add(`${origin} ${type}`);
      return;
    }
    const entry = { ...this.state.media[workspaceId]?.[origin] };
    for (const type of types) entry[type] = 'allow';
    const next: MediaPermissionFile = {
      ...this.state,
      media: { ...this.state.media, [workspaceId]: { ...this.state.media[workspaceId], [origin]: entry } },
    };
    this.inner.write(next);
    this.state = next;
    const set = this.blocked.get(workspaceId);
    for (const type of types) set?.delete(`${origin} ${type}`);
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
