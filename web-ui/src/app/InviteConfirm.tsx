import { useEffect, useRef, useState } from 'preact/hooks';
import type { InvitePreview } from '../engine/types';
import { t } from '../i18n';
import { Dialog, DialogAction } from '../ui/Dialog';
import { ds } from '../ui/dialogStrings';
import { IconLink, IconUsers } from '../ui/Icons';
import { trapFocus } from '../ui/overlays';
import { chatPath } from './router';
import { clearEntry, engine, entry, forgetOpenedWith, urlInvite } from './state';
import { toast } from './toast';

/**
 * An invite link opened by an already registered user never joins by itself: joining pins the inviter, hands out our sender key and
 * sends our name. Asks first (Cancel is the default). The paste/scan path in New chat is an explicit act and skips this.
 */
export function InviteConfirm() {
  const e = entry.value;
  if (e.kind !== 'invite' || urlInvite.value !== e.value) return null;
  return <Sheet key={e.value} code={e.value} />;
}

function Sheet({ code }: { code: string }) {
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const prev = document.activeElement as HTMLElement | null;
    engine.previewInvite(code).then(
      (p) => {
        if (!live) return;
        if (p.kind !== 'chat') {
          toast(t('on.err.invite'));
          clearEntry();
        } else setPreview(p);
      },
      () => {
        if (!live) return;
        toast(t('on.err.invite'));
        clearEntry();
      },
    );
    return () => {
      live = false;
      prev?.focus?.({ preventScroll: true });
    };
  }, [code]);
  const join = () => {
    if (busy || !preview) return;
    setBusy(true);
    engine.joinWithInvite(code).then(
      (id) => clearEntry(chatPath(id)),
      () => {
        toast(t('on.err.invite'));
        clearEntry();
      },
    );
  };
  const cancelIt = () => {
    if (busy) return;
    forgetOpenedWith();
    clearEntry();
  };
  const kind = preview?.chatKind === 'group' ? 'group' : preview?.chatKind === 'direct' ? 'direct' : null;
  return (
    <div class="overlay-host">
      <div
        ref={root}
        class="overlay dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t(kind ? `invite.confirm.title.${kind}` : 'invite.confirm.title')}
        onClick={(ev) => ev.target === ev.currentTarget && !busy && cancelIt()}
        tabIndex={-1}
        onKeyDown={(ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            cancelIt();
          } else if (root.current) trapFocus(root.current, ev);
        }}
      >
        <div class="dlg-card">
          <Dialog
            tone="accent"
            icon={<IconLink />}
            title={t(kind ? `invite.confirm.title.${kind}` : 'invite.confirm.title')}
            description={t(kind ? `invite.confirm.body.${kind}` : 'invite.confirm.checking')}
            busy={busy}
            onCancel={cancelIt}
          >
            <DialogAction tone="accent" icon={<IconUsers />} label={t('invite.confirm.join')} sub={ds('joinSub')} disabled={busy || !preview} onClick={join} />
          </Dialog>
        </div>
      </div>
    </div>
  );
}
