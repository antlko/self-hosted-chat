import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { MAX_ALBUM } from '../../engine/body';
import { currentLang, t } from '../../i18n';
import { fileKind, formatBytes, sanitizeFileName } from '../../media/filename';
import { classify, fmtLimit, mediaLimits, refreshLimits, ttlHours } from '../../media/limits';
import { type Processed, processOne } from '../../media/photos';
import { openOverlay } from '../../ui/overlays';
import { IconClose, IconPlus, IconSend } from '../../ui/Icons';
import { IconAlert, IconFileKind } from './icons';
import { takeReply } from '../messages/reply';
import { sender } from './sender';

export interface PreviewArgs {
  chatId: string;
  files: File[];
  mode: 'photo' | 'file';
}

export function openPreview(a: PreviewArgs): void {
  if (!a.files.length) return;
  openOverlay({ id: 'media-preview', label: t(a.mode === 'photo' ? 'media.photo' : 'media.file'), render: (close) => <Preview {...a} close={close} /> });
}

interface Item {
  id: number;
  file: File;
  state: 'processing' | 'ready' | 'error' | 'asfile';
  res?: Extract<Processed, { ok: true }>['result'];
  url?: string;
}

let uid = 0;

function Preview({ chatId, files, mode, close }: PreviewArgs & { close: () => void }) {
  const first = files.slice(0, mode === 'photo' ? MAX_ALBUM : 50);
  const [items, setItems] = useState<Item[]>(() => first.map((file) => ({ id: ++uid, file, state: mode === 'photo' ? 'processing' : 'asfile' })));
  const [sel, setSel] = useState(0);
  const [caption, setCaption] = useState('');
  const chain = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(true);
  const urls = useRef(new Set<string>());
  const more = useRef<HTMLInputElement>(null);
  const composing = useRef(false);

  const patch = (id: number, p: Partial<Item>) => setItems((cur) => cur.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const enqueue = (list: Item[]) => {
    for (const it of list) {
      chain.current = chain.current.then(async () => {
        if (!alive.current) return;
        const r = await processOne(it.file); // one photo at a time: one decoded bitmap alive
        if (!alive.current) return;
        if (r.ok) {
          const url = URL.createObjectURL(r.result.blob);
          urls.current.add(url);
          patch(it.id, { state: 'ready', res: r.result, url });
        } else patch(it.id, { state: 'error' });
      });
    }
  };
  useEffect(() => {
    if (mode === 'photo') enqueue(items);
    return () => {
      alive.current = false;
      for (const u of urls.current) URL.revokeObjectURL(u);
      urls.current.clear();
    };
  }, []);

  useEffect(() => void refreshLimits(), []);
  const busy = items.some((i) => i.state === 'processing');
  const sendable = items.filter((i) => (i.state === 'ready' || i.state === 'asfile') && classify(i.file.size) !== 'toobig');

  const remove = (id: number) => {
    const rest = items.filter((i) => i.id !== id);
    const gone = items.find((i) => i.id === id);
    if (gone?.url) {
      URL.revokeObjectURL(gone.url);
      urls.current.delete(gone.url);
    }
    if (!rest.length) return close();
    setItems(rest);
    setSel((s) => Math.min(s, rest.length - 1));
  };
  const addMore = (list: FileList | null) => {
    if (!list?.length) return;
    const room = MAX_ALBUM - items.length;
    const add = Array.from(list)
      .slice(0, Math.max(0, room))
      .map((file): Item => ({ id: ++uid, file, state: 'processing' }));
    if (!add.length) return;
    setItems((cur) => [...cur, ...add]);
    enqueue(add);
    if (more.current) more.current.value = '';
  };

  const submit = () => {
    if (busy || !sendable.length) return;
    const s = sender();
    const photos = sendable.filter((i) => i.state === 'ready');
    // the pending reply (if any) goes with the FIRST message of this batch only, and the bar is cleared like after a text
    const { extras, restore } = takeReply(chatId);
    let queued = 0;
    try {
      if (photos.length) {
        s.photos(chatId, photos.map((i) => ({ blob: i.res!.blob, w: i.res!.w, h: i.res!.h, thumb: i.res!.thumb, bg: i.res!.bg })), caption, extras);
        queued++;
      }
      for (const i of sendable.filter((x) => x.state === 'asfile')) {
        s.file(chatId, i.file, sanitizeFileName(i.file.name), queued ? {} : extras);
        queued++;
      }
    } catch (e) {
      if (!queued) restore();
      throw e;
    }
    if (items.some((i) => i.state === 'error')) toast(t('media.skipped'));
    close();
  };

  const cur = items[Math.min(sel, items.length - 1)]!;
  return (
    <div class="pv">
      <header class="pv-bar">
        <button type="button" class="icon-btn" aria-label={t('common.close')} onClick={close}>
          <IconClose />
        </button>
        {items.length > 1 && (
          <span class="pv-count">
            {Math.min(sel, items.length - 1) + 1} / {items.length}
          </span>
        )}
      </header>

      {mode === 'photo' ? (
        <div class="pv-stage">
          {cur.state === 'processing' && <div class="pv-skel" aria-busy="true" aria-label={t('common.loading')} />}
          {cur.state === 'ready' && cur.url && <img class="pv-img" src={cur.url} alt="" />}
          {cur.state === 'ready' && cur.res && <span class="pv-size">{formatBytes(cur.res.blob.size, currentLang())}</span>}
          {cur.state === 'error' && (
            <div class="pv-err">
              <IconAlert />
              <p>{t('media.cantCompress')}</p>
              <button type="button" class="btn primary" onClick={() => patch(cur.id, { state: 'asfile' })}>
                {t('media.sendAsFile')}
              </button>
            </div>
          )}
          {cur.state === 'asfile' && <FileRow it={cur} />}
        </div>
      ) : (
        <ul class="pv-files">
          {items.map((it) => (
            <li key={it.id}>
              <FileRow it={it} />
              {items.length > 1 && (
                <button type="button" class="icon-btn" aria-label={t('media.remove')} onClick={() => remove(it.id)}>
                  <IconClose />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {mode === 'photo' && (
        <div class="pv-strip" role="listbox" aria-label={t('media.photo')}>
          {items.map((it, i) => (
            <div key={it.id} class="pv-thumb-wrap">
              <button type="button" role="option" aria-selected={i === sel} class={`pv-thumb${i === sel ? ' sel' : ''}`} onClick={() => setSel(i)} aria-label={`${i + 1}`}>
                {it.url ? <img src={it.url} alt="" /> : it.state === 'error' || it.state === 'asfile' ? <IconAlert /> : <span class="pv-skel sm" />}
              </button>
              {items.length > 1 && (
                <button type="button" class="pv-x" aria-label={t('media.remove')} onClick={() => remove(it.id)}>
                  <IconClose width={14} height={14} />
                </button>
              )}
            </div>
          ))}
          {items.length < MAX_ALBUM && (
            <button type="button" class="pv-thumb add" aria-label={t('media.addMore')} onClick={() => more.current?.click()}>
              <IconPlus />
            </button>
          )}
          <input ref={more} type="file" accept="image/*" multiple hidden onChange={(e) => addMore((e.currentTarget as HTMLInputElement).files)} />
        </div>
      )}

      <form
        class="pv-foot"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {mode === 'photo' ? (
          <input
            class="pv-cap"
            type="text"
            maxLength={1000}
            enterKeyHint="send"
            placeholder={t('media.caption')}
            aria-label={t('media.caption')}
            value={caption}
            onInput={(e) => setCaption((e.currentTarget as HTMLInputElement).value)}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={() => setTimeout(() => (composing.current = false), 0)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && composing.current) e.preventDefault();
            }}
          />
        ) : (
          <span class="pv-cap-spacer" />
        )}
        <button type="submit" class="send in pv-send" aria-label={t('chat.send')} disabled={busy || !sendable.length}>
          <IconSend />
        </button>
      </form>
    </div>
  );
}

/** The line under a file that is not an ordinary small one: what happens to it on the server, or why it cannot be sent. */
function BigNote({ size }: { size: number }) {
  const l = mediaLimits.value;
  const c = classify(size, l);
  if (c === 'small') return null;
  if (c === 'toobig') return <p class="pv-note err" role="alert">{t('media.tooBig', { max: fmtLimit(l.bigMax) })}</p>;
  return (
    <p class="pv-note" role="note">
      {t('media.bigNotice', { h: String(ttlHours(l)), max: fmtLimit(l.bigMax), daily: fmtLimit(l.bigDaily), left: fmtLimit(Math.max(0, l.bigDaily - l.bigUsed)) })}
    </p>
  );
}

function FileRow({ it }: { it: Item }) {
  const name = sanitizeFileName(it.file.name);
  return (
    <div class="pv-file-wrap">
    <div class="pv-file">
      <span class="fb-icon">
        <span class="fb-glyph">
          <IconFileKind kind={fileKind(it.file.type, name)} />
        </span>
      </span>
      <span class="fb-text">
        <span class="fb-name">
          <bdi>{name}</bdi>
        </span>
        <span class="fb-size">{formatBytes(it.file.size, currentLang())}</span>
      </span>
    </div>
    <BigNote size={it.file.size} />
    </div>
  );
}
