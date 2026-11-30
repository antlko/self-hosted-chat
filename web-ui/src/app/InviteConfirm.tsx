import { useEffect, useRef, useState } from 'preact/hooks';
import type { InvitePreview } from '../engine/types';
import { t } from '../i18n';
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
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    const prev = document.activeElement as HTMLElement | null;
    cancel.current?.focus({ preventScroll: true });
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
        class="overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-confirm-title"
        tabIndex={-1}
        onKeyDown={(ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            cancelIt();
          } else if (root.current) trapFocus(root.current, ev);
        }}
      >
        <div class="erase-dialog">
          <div class="card">
            <h3 id="invite-confirm-title">{t(kind ? `invite.confirm.title.${kind}` : 'invite.confirm.title')}</h3>
            <p>{t(kind ? `invite.confirm.body.${kind}` : 'invite.confirm.checking')}</p>
            <div class="stack">
              <button type="button" class="btn primary" disabled={busy || !preview} onClick={join}>
                {t('invite.confirm.join')}
              </button>
              <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={cancelIt}>
                {t('common.cancel')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
