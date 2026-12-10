import { useEffect, useRef, useState } from 'preact/hooks';
import { chats } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { sendViews, type SendView } from '../../media/sendstate';
import { loadXfer } from '../transfer/loader';
import { ttlHours, uploadErrorKey } from '../../media/limits';
import { Ring, IconAttach, IconTransfer, IconFileDoc, IconImage, IconMic, IconRetry } from './icons';
import { IconClose } from '../../ui/Icons';

type Mode = 'photo' | 'file' | 'xfer';

const imageFiles = (l: FileList | DataTransferItemList | File[] | null | undefined): File[] => {
  const out: File[] = [];
  if (!l) return out;
  for (const x of Array.from(l as ArrayLike<File | DataTransferItem>)) {
    const f = x instanceof File ? x : (x as DataTransferItem).kind === 'file' ? (x as DataTransferItem).getAsFile() : null;
    if (f && /^image\//.test(f.type)) out.push(f);
  }
  return out;
};

/** composerLeft: attach button + Photo/File sheet + the upload tray (progress, cancel, retry) above the composer. */
export function Attach({ chatId }: { chatId: string; hasText: boolean }) {
  const [open, setOpen] = useState(false);
  const photoIn = useRef<HTMLInputElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const xferIn = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // direct transfer: only in an active 1:1 chat, and only where the browser has WebRTC
  const chat = chats.value.find((c) => c.chatId === chatId);
  const peer = chat?.kind === 'direct' && chat.state === 'active' && chat.blockedBy.length === 0 ? chat.members.find((m) => !m.self && !m.left) : undefined;
  const canXfer = !!peer && typeof RTCPeerConnection !== 'undefined' && globalThis.isSecureContext !== false;
  const offerDirect = (files: File[]) => {
    if (!peer || !files.length) return;
    void loadXfer()
      .then(async (r) => {
        for (const f of files.slice(0, 5)) await r.offerFile(chatId, peer.userId, f);
      })
      .catch(() => toast(t('xfer.offline')));
  };
  const launch = (files: File[], mode: 'photo' | 'file') => {
    if (!files.length) return;
    void import('./Preview').then((m) => m.openPreview({ chatId, files, mode }));
  };
  const choose = (mode: Mode) => {
    setOpen(false);
    (mode === 'photo' ? photoIn : mode === 'file' ? fileIn : xferIn).current?.click(); // inside the tap: required by iOS
  };

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  // paste an image / drop files onto the chat
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const f = imageFiles(e.clipboardData?.files);
      if (f.length) {
        e.preventDefault();
        launch(f, 'photo');
      }
    };
    const over = (e: DragEvent) => e.dataTransfer?.types.includes('Files') && e.preventDefault();
    const drop = (e: DragEvent) => {
      const all = Array.from(e.dataTransfer?.files ?? []);
      if (!all.length) return;
      e.preventDefault();
      const imgs = imageFiles(all);
      launch(imgs.length === all.length ? imgs : all, imgs.length === all.length ? 'photo' : 'file');
    };
    document.addEventListener('paste', paste);
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('paste', paste);
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, [chatId]);

  const mine = sendViews.value.filter((v) => v.chatId === chatId);
  return (
    <div class="attach" ref={root}>
      <button type="button" class="icon-btn attach-btn" aria-label={t('media.attach')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <IconAttach />
      </button>
      {open && (
        <div class="sheet" role="menu" aria-label={t('media.attach')}>
          <button type="button" role="menuitem" class="sheet-item primary" ref={(el) => el?.focus({ preventScroll: true })} onClick={() => choose('photo')}>
            <IconImage />
            <span>{t('media.photo')}</span>
          </button>
          <button type="button" role="menuitem" class="sheet-item" onClick={() => choose('file')}>
            <IconFileDoc />
            <span>{t('media.file')}</span>
          </button>
          {canXfer && (
            <button type="button" role="menuitem" class="sheet-item" title={t('xfer.menuHint')} onClick={() => choose('xfer')}>
              <IconTransfer />
              <span>{t('xfer.menu')}</span>
            </button>
          )}
        </div>
      )}
      <input ref={photoIn} type="file" accept="image/*" multiple hidden tabIndex={-1} onChange={(e) => {
        const el = e.currentTarget as HTMLInputElement;
        launch(Array.from(el.files ?? []), 'photo');
        el.value = '';
      }} />
      <input ref={fileIn} type="file" multiple hidden tabIndex={-1} onChange={(e) => {
        const el = e.currentTarget as HTMLInputElement;
        launch(Array.from(el.files ?? []), 'file');
        el.value = '';
      }} />
      <input ref={xferIn} type="file" multiple hidden tabIndex={-1} onChange={(e) => {
        const el = e.currentTarget as HTMLInputElement;
        offerDirect(Array.from(el.files ?? []));
        el.value = '';
      }} />
      {mine.length > 0 && (
        <div class="tray" role="status">
          {mine.map((v) => (
            <Chip key={v.id} v={v} />
          ))}
        </div>
      )}
    </div>
  );
}

function Chip({ v }: { v: SendView }) {
  const failed = v.state === 'failed';
  return (
    <div class={`chip st-${v.state}`} data-kind={v.kind}>
      <span class="chip-ico">
        {v.kind === 'photo' && v.thumb ? <img src={`data:image/jpeg;base64,${v.thumb}`} alt="" style={{ background: v.bg ? `#${v.bg}` : undefined }} /> : v.kind === 'voice' ? <IconMic /> : <IconFileDoc />}
        {!failed && <Ring value={v.state === 'sending' ? 1 : v.progress} size={44} spin={v.state === 'waiting'} />}
        {v.count > 1 && <b class="chip-n">{v.count}</b>}
      </span>
      {v.name && <span class="chip-name">{v.name}</span>}
      {(failed || v.state === 'waiting') && uploadErrorKey(v.error) && <span class="chip-err" role="alert">{t(uploadErrorKey(v.error)!)}</span>}
      {v.big && !failed && <span class="chip-big">{t('media.bigKept', { h: String(ttlHours()) })}</span>}
      {failed && (
        <button type="button" class="icon-btn chip-btn" aria-label={t('media.retry')} onClick={v.retry}>
          <IconRetry />
        </button>
      )}
      <button type="button" class="icon-btn chip-btn" aria-label={t('common.cancel')} onClick={v.cancel}>
        <IconClose />
      </button>
    </div>
  );
}
