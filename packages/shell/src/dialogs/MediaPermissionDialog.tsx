import React from 'react';
import { ipc } from '../platform/ipc.js';
import { dialogActions, useShellStore } from '../state/store.js';
import { t, fmt } from '../i18n/index.js';
import { DialogShell } from '../components/DialogShell.js';

type Ctx = { requestId?: string; workspaceName?: string; origin?: string; camera?: boolean; microphone?: boolean };

/**
 * Asks whether a pad may use the camera and/or microphone. Main asks once
 * per instance and origin. Closing the dialog any other way counts as Block.
 */
export function MediaPermissionDialog(): React.JSX.Element {
  const ctx = useShellStore((s) => s.dialogContext as Ctx);
  const strings = t.settings.mediaPermission;

  const answer = async (allow: boolean) => {
    dialogActions.closeDialog();
    await ipc.mediaPermission.respond({ requestId: ctx.requestId ?? '', allow });
  };

  const template =
    ctx.camera && !ctx.microphone
      ? strings.bodyCamera
      : ctx.microphone && !ctx.camera
        ? strings.bodyMicrophone
        : strings.bodyCameraAndMicrophone;

  return (
    <DialogShell labelledBy="media-permission-title" onDismiss={() => void answer(false)}>
      <h2 id="media-permission-title">{strings.title}</h2>
      <p>{fmt(template, { origin: ctx.origin ?? '', name: ctx.workspaceName ?? '' })}</p>
      <p style={{ fontSize: '0.9em', opacity: 0.8 }}>{strings.hint}</p>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button className="btn-primary" title={strings.allow} onClick={() => void answer(true)}>
          {strings.allow}
        </button>
        <button className="btn-secondary" title={strings.block} onClick={() => void answer(false)} autoFocus>
          {strings.block}
        </button>
      </div>
    </DialogShell>
  );
}
