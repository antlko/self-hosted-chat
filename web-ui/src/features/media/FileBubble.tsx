import { useEffect, useRef, useState } from 'preact/hooks';
import type { MessageView } from '../../engine';
import type { FileBody } from '../../engine/body';
import { currentLang, t } from '../../i18n';
import { fileKind, formatBytes, sanitizeFileName } from '../../media/filename';
import { MediaError } from '../../media/errors';
import { saveBlob } from '../../media/save';
import { openSaveSink } from '../../media/filesink';
import { classify, mediaLimits, refreshLimits, ttlHours } from '../../media/limits';
import { IconAlert, IconCheck, IconDownload, IconFileKind, Ring } from './icons';
import { fetchMediaBlob, streamMedia } from './net';
import { cs } from '../cards/ui/strings';

type St = { s: 'idle' | 'loading' | 'done' | 'error' | 'expired'; p: number; err?: string };
/** From this size a file is written to disk as it arrives instead of being collected in memory first. */
const STREAM_FROM = 64 * 1024 * 1024;

export function FileBubble({ msg }: { msg: MessageView }) {
  const b = msg.body as FileBody | null;
  const [st, setSt] = useState<St>({ s: 'idle', p: 0 });
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);
  useEffect(() => void refreshLimits(), []); // what counts as a big file is the server's choice
  if (!b || b.t !== 'file') return <span class="muted-text">{t('msg.unsupported')}</span>;
  const name = sanitizeFileName(b.name); // the sender is not trusted
  const kind = fileKind(b.mime, name);
  const lim = mediaLimits.value;
  const big = classify(b.size, lim) !== 'small';
  // a big file is deleted from the server `ttl` after it was uploaded; the message time is close enough to tell (a grace of 10 min)
  const expired = st.s === 'expired' || (big && Date.now() - msg.ts > lim.ttl * 1000 + 600_000);

  const tap = async () => {
    if (st.s === 'loading') {
      ctl.current?.abort();
      setSt({ s: 'idle', p: 0 });
      return;
    }
    const c = (ctl.current = new AbortController());
    const stream = b.size >= STREAM_FROM;
    let sink: Awaited<ReturnType<typeof openSaveSink>> | null = null;
    setSt({ s: 'loading', p: 0 });
    try {
      // the save target is opened FIRST: the file picker / download start needs the tap's user gesture
      if (stream) sink = await openSaveSink(name, b.size);
      if (sink) {
        try {
          await streamMedia(b, sink, { signal: c.signal, onProgress: (n) => setSt({ s: 'loading', p: n / b.size }) });
          await sink.close();
        } catch (e) {
          await sink.abort();
          throw e;
        }
      } else {
        const blob = await fetchMediaBlob(b, { signal: c.signal, onProgress: (n) => setSt({ s: 'loading', p: n / b.size }) });
        saveBlob(blob, name);
      }
      setSt({ s: 'done', p: 1 });
      setTimeout(() => setSt((x) => (x.s === 'done' ? { s: 'idle', p: 0 } : x)), 1800);
    } catch (e) {
      const code = e instanceof MediaError ? e.code : undefined;
      if (code === 'canceled') setSt({ s: 'idle', p: 0 });
      else if (code === 'expired') setSt({ s: 'expired', p: 0 });
      else setSt({ s: 'error', p: 0, err: code });
    }
  };

  const note = expired ? t('media.bigExpired', { h: String(ttlHours(lim)) }) : st.s === 'error' && st.err === 'unsupported' ? t('media.cantSaveBig') : big ? t('media.bigKept', { h: String(ttlHours(lim)) }) : '';
  const isMd = /\.(md|markdown)$/i.test(name) && b.size <= 60_000 && !expired;
  const openArticle = async () => {
    try {
      const blob = await fetchMediaBlob(b, {});
      const md = (await blob.text()).slice(0, 50_000);
      const { openReader } = await import('../article/ArticleBubble');
      await openReader(name.replace(/\.(md|markdown)$/i, ''), md, `file:${msg.chatId}:${msg.senderUserId}:${msg.clientMsgId}`);
    } catch {
      setSt({ s: 'error', p: 0 });
    }
  };
  const main = (
    <button type="button" class={`fb st-${expired ? 'expired' : st.s}`} onClick={() => void tap()} aria-label={`${name}, ${formatBytes(b.size, currentLang())}`}>
      <span class="fb-icon">
        {st.s === 'loading' && <Ring value={st.p} size={48} />}
        <span class="fb-glyph">{st.s === 'idle' ? <IconFileKind kind={kind} /> : st.s === 'done' ? <IconCheck /> : st.s === 'error' ? <IconAlert /> : <IconDownload />}</span>
      </span>
      <span class="fb-text">
        <span class="fb-name">
          <bdi>{name}</bdi>
        </span>
        <span class="fb-size">{formatBytes(b.size, currentLang())}</span>
        {note && <span class="fb-note">{note}</span>}
      </span>
      <span class="fb-dl" aria-hidden="true">
        {st.s === 'idle' && <IconDownload />}
      </span>
    </button>
  );
  return isMd ? (
    <span class="fb-wrap">
      {main}
      <button type="button" class="fb-art" onClick={() => void openArticle()}>
        {cs('artOpenAs')}
      </button>
    </span>
  ) : (
    main
  );
}
