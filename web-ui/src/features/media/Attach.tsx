import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { sendViews, type SendView } from '../../media/sendstate';
import { loadXfer } from '../transfer/loader';
import { ttlHours, uploadErrorKey } from '../../media/limits';
import { Ring, IconAttach, IconFileDoc, IconMic, IconRetry } from './icons';
import { IconClose } from '../../ui/Icons';
import { usePresence } from '../../ui/motion';
import { ActionRow } from '../actions/ActionRow';
import { setPicker } from '../actions/pickers';
import { availableActions, xferPeer } from '../actions/registry';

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
  const pres = usePresence(open, 100);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const typed = useRef({ s: '', at: 0 });
  const root = useRef<HTMLDivElement>(null);
  const items = availableActions(chatId); // reactive: Checklist / Poll / Article join when their feature registers

  // direct transfer: only in an active 1:1 chat, and only where the browser has WebRTC (the registry row checks the same)
  const peer = xferPeer(chatId);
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
  const rowButtons = (): HTMLButtonElement[] => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus({ preventScroll: true });
  };

  useEffect(() => setOpen(false), [chatId]);
  useEffect(
    () => () => {
      setPicker('photo', null);
      setPicker('file', null);
      setPicker('xfer', null);
    },
    [],
  );

  // first row gets the focus when the menu opens (arrows move from there)
  useEffect(() => {
    if (open) rowButtons()[0]?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // used: a screen listening for Esc on window must not also go back
      setOpen(false);
      if (root.current?.contains(document.activeElement)) btn.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const onMenuKey = (e: KeyboardEvent) => {
    const list = rowButtons();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const go = (i: number) => {
      e.preventDefault();
      list[(i + list.length) % list.length]!.focus({ preventScroll: true });
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Tab') {
      e.preventDefault();
      close(true);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
      // typeahead: letters typed within 700 ms narrow the match; the search starts after the focused row
      const now = Date.now();
      const q = (now - typed.current.at > 700 ? '' : typed.current.s) + e.key.toLowerCase();
      typed.current = { s: q, at: now };
      const names = list.map((b) => (b.querySelector('.arow-label')?.textContent ?? '').toLowerCase());
      const order = list.map((_, i) => (at + (q.length > 1 ? 0 : 1) + i + list.length) % list.length);
      const hit = order.find((i) => names[i]!.startsWith(q));
      if (hit !== undefined) go(hit);
    }
  };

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
      <button
        ref={btn}
        type="button"
        class="icon-btn attach-btn"
        aria-label={t('media.attach')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <IconAttach />
      </button>
      {pres.mounted && (
        <div
          ref={menu}
          class="amenu rm-fade"
          data-phase={pres.phase}
          role={open ? 'menu' : undefined}
          aria-label={t('media.attach')}
          aria-hidden={open ? undefined : 'true'}
          onAnimationEnd={pres.onAnimationEnd}
          onKeyDown={onMenuKey}
        >
          {items.map((a) => (
            <ActionRow
              key={a.id}
              action={a}
              mode="menu"
              onIntent={a.preload}
              onRun={() => {
                setOpen(false);
                a.run?.({ chatId, args: '', gesture: true }); // inside the tap: required by iOS
              }}
            />
          ))}
        </div>
      )}
      <input
        ref={(el) => setPicker('photo', el)}
        type="file"
        accept="image/*"
        multiple
        hidden
        tabIndex={-1}
        onChange={(e) => {
          const el = e.currentTarget as HTMLInputElement;
          launch(Array.from(el.files ?? []), 'photo');
          el.value = '';
        }}
      />
      <input
        ref={(el) => setPicker('file', el)}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(e) => {
          const el = e.currentTarget as HTMLInputElement;
          launch(Array.from(el.files ?? []), 'file');
          el.value = '';
        }}
      />
      <input
        ref={(el) => setPicker('xfer', el)}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(e) => {
          const el = e.currentTarget as HTMLInputElement;
          offerDirect(Array.from(el.files ?? []));
          el.value = '';
        }}
      />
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
        {(v.kind === 'photo' || v.kind === 'vnote') && v.thumb ? (
          <img src={`data:image/jpeg;base64,${v.thumb}`} alt="" style={{ background: v.bg ? `#${v.bg}` : undefined }} />
        ) : v.kind === 'voice' ? (
          <IconMic />
        ) : (
          <IconFileDoc />
        )}
        {!failed && <Ring value={v.state === 'sending' ? 1 : v.progress} size={44} spin={v.state === 'waiting'} />}
        {v.count > 1 && <b class="chip-n">{v.count}</b>}
      </span>
      {v.name && <span class="chip-name">{v.name}</span>}
      {(failed || v.state === 'waiting') && uploadErrorKey(v.error) && (
        <span class="chip-err" role="alert">
          {t(uploadErrorKey(v.error)!)}
        </span>
      )}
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
