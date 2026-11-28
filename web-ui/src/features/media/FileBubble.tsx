import { useEffect, useRef, useState } from 'preact/hooks';
import type { MessageView } from '../../engine';
import type { FileBody } from '../../engine/body';
import { currentLang, t } from '../../i18n';
import { fileKind, formatBytes, sanitizeFileName } from '../../media/filename';
import { MediaError } from '../../media/errors';
import { saveBlob } from '../../media/save';
import { IconAlert, IconCheck, IconDownload, IconFileKind, Ring } from './icons';
import { fetchMediaBlob } from './net';

type St = { s: 'idle' | 'loading' | 'done' | 'error'; p: number };

export function FileBubble({ msg }: { msg: MessageView }) {
  const b = msg.body as FileBody | null;
  const [st, setSt] = useState<St>({ s: 'idle', p: 0 });
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);
  if (!b || b.t !== 'file') return <span class="muted-text">{t('msg.unsupported')}</span>;
  const name = sanitizeFileName(b.name); // the sender is not trusted
  const kind = fileKind(b.mime, name);

  const tap = async () => {
    if (st.s === 'loading') {
      ctl.current?.abort();
      setSt({ s: 'idle', p: 0 });
      return;
    }
    const c = (ctl.current = new AbortController());
    setSt({ s: 'loading', p: 0 });
    try {
      const blob = await fetchMediaBlob(b, { signal: c.signal, onProgress: (n) => setSt({ s: 'loading', p: n / b.size }) });
      saveBlob(blob, name);
      setSt({ s: 'done', p: 1 });
      setTimeout(() => setSt((x) => (x.s === 'done' ? { s: 'idle', p: 0 } : x)), 1800);
    } catch (e) {
      if (e instanceof MediaError && e.code === 'canceled') setSt({ s: 'idle', p: 0 });
      else setSt({ s: 'error', p: 0 });
    }
  };

  return (
    <button type="button" class={`fb st-${st.s}`} onClick={() => void tap()} aria-label={`${name}, ${formatBytes(b.size, currentLang())}`}>
      <span class="fb-icon">
        {st.s === 'loading' && <Ring value={st.p} size={48} />}
        <span class="fb-glyph">{st.s === 'idle' ? <IconFileKind kind={kind} /> : st.s === 'done' ? <IconCheck /> : st.s === 'error' ? <IconAlert /> : <IconDownload />}</span>
      </span>
      <span class="fb-text">
        <span class="fb-name">
          <bdi>{name}</bdi>
        </span>
        <span class="fb-size">{formatBytes(b.size, currentLang())}</span>
      </span>
      <span class="fb-dl" aria-hidden="true">
        {st.s === 'idle' && <IconDownload />}
      </span>
    </button>
  );
}
