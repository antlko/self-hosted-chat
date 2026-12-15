import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Dialog, DialogAction, type DialogTone } from './Dialog';
import { IconTrash } from './Icons';
import { openOverlay } from './overlays';

export interface ConfirmOptions {
  id: string;
  title: string;
  description?: string;
  icon?: ComponentChildren;
  /** 'danger' (default) tints the badge and the one action; 'accent' for non-destructive questions. */
  tone?: DialogTone;
  /** Label and sublabel of the single action row; its icon defaults to the badge icon. */
  action: string;
  sub?: string;
  actionIcon?: ComponentChildren;
  cancelLabel?: string;
  /** Runs when the action is chosen; the dialog stays open (rows disabled) until it settles, then closes. A rejection keeps it open with `errorText`. */
  run: () => Promise<unknown> | unknown;
  errorText?: string;
  /** Runs once the dialog is gone after a successful `run` (navigation must wait for the layer's history entry to pop). */
  after?: () => void;
  /** Focus goes back here when the dialog closes. */
  opener?: HTMLElement | null;
}

function Confirm({ o, close, done }: { o: ConfirmOptions; close: () => void; done: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tone = o.tone ?? 'danger';
  const icon = o.icon ?? <IconTrash />;
  const go = () => {
    setBusy(true);
    setErr(null);
    void Promise.resolve()
      .then(o.run)
      .then(() => {
        done();
        close();
      }, () => {
        setErr(o.errorText ?? null);
        setBusy(false);
        if (!o.errorText) close();
      });
  };
  return (
    <Dialog tone={tone} icon={icon} title={o.title} description={o.description} error={err} busy={busy} cancelLabel={o.cancelLabel} focus={tone === 'danger' ? 'cancel' : 'first'} onCancel={close}>
      <DialogAction tone={tone} icon={o.actionIcon ?? icon} label={o.action} sub={o.sub} disabled={busy} onClick={go} />
    </Dialog>
  );
}

/** A one-action confirmation in the shared dialog language (leave, remove, close poll ...). */
export function openConfirm(o: ConfirmOptions): void {
  let ok = false;
  let closed = false;
  let fired = false;
  // `after` runs once, whichever comes last: the action finishing or the layer going away (Esc / backdrop / back while the action was in flight)
  const fire = () => {
    if (fired || !ok || !closed) return;
    fired = true;
    o.after?.();
  };
  openOverlay({
    id: o.id,
    kind: 'dialog',
    label: o.title,
    render: (close) => <Confirm o={o} close={close} done={() => ((ok = true), fire())} />,
    onClose: () => {
      closed = true;
      fire();
      setTimeout(() => {
        if (o.opener?.isConnected) o.opener.focus({ preventScroll: true });
      }, 0);
    },
  });
}
