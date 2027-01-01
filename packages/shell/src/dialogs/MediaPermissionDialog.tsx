import React, { useEffect, useState } from 'react';
import { ipc } from '../platform/ipc.js';
import { dialogActions, useShellStore } from '../state/store.js';
import { t, fmt } from '../i18n/index.js';
import { DialogShell } from '../components/DialogShell.js';

type Ctx = { requestId?: string; workspaceName?: string; origin?: string; camera?: boolean; microphone?: boolean };

/**
 * How long Allow stays disabled after the prompt appears. The pad picks
 * when the prompt shows, so without a delay it could time it to land
 * under a click or key press the user meant for something else.
 */
export const MEDIA_ALLOW_DELAY_MS = 700;

/**
 * Asks whether a pad may use the camera and/or microphone. Main asks once
 * per instance, origin and media type. Closing the dialog any other way
 * counts as Block. Block has focus, and Allow only works after a short
 * delay.
 */
export function MediaPermissionDialog(): React.JSX.Element {
  const ctx = useShellStore((s) => s.dialogContext as Ctx);
  const strings = t.settings.mediaPermission;
  // Keyed by request: when the next queued prompt replaces this one
  // without an unmount, its Allow starts disabled again.
  const requestId = ctx.requestId ?? '';
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const allowReady = readyFor === requestId;

  useEffect(() => {
    const timer = setTimeout(() => setReadyFor(requestId), MEDIA_ALLOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [requestId]);

  const answer = async (allow: boolean) => {
    dialogActions.closeDialog();
    await ipc.mediaPermission.respond({ requestId, allow });
  };

  const cameraOnly = ctx.camera && !ctx.microphone;
  const microphoneOnly = ctx.microphone && !ctx.camera;
  const title = cameraOnly ? strings.titleCamera : microphoneOnly ? strings.titleMicrophone : strings.title;
  const template = cameraOnly
    ? strings.bodyCamera
    : microphoneOnly
      ? strings.bodyMicrophone
      : strings.bodyCameraAndMicrophone;

  return (
    <DialogShell labelledBy="media-permission-title" onDismiss={() => void answer(false)}>
      <h2 id="media-permission-title">{title}</h2>
      <p>{fmt(template, { origin: ctx.origin ?? '', name: ctx.workspaceName ?? '' })}</p>
      <p style={{ fontSize: '0.9em', opacity: 0.8 }}>{strings.hint}</p>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button
          className="btn-primary"
          title={strings.allow}
          disabled={!allowReady}
          onClick={() => {
            if (allowReady) void answer(true);
          }}
        >
          {strings.allow}
        </button>
        <button className="btn-secondary" title={strings.block} onClick={() => void answer(false)} autoFocus>
          {strings.block}
        </button>
      </div>
    </DialogShell>
  );
}

/**
 * The prompt as App renders it: keyed by request, so when the next queued
 * prompt replaces this one it mounts fresh. Block takes focus again and
 * the Allow delay restarts, wherever the user last clicked or pressed.
 */
export function MediaPermissionPrompt(): React.JSX.Element {
  const requestId = useShellStore((s) => String((s.dialogContext as Ctx).requestId ?? ''));
  return <MediaPermissionDialog key={requestId} />;
}
