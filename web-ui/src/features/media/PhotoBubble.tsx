import type { MessageView } from '../../engine';
import type { PhotoBody, PhotoItem } from '../../engine/body';
import { t } from '../../i18n';
import { IconRetry } from './icons';
import { Grid, itemsOf, thumbUrl } from './PhotoGrid';
import { useMediaUrl, useVisible } from './hooks';

function Tile({ it, index, items }: { it: PhotoItem; index: number; items: PhotoItem[] }) {
  const [ref, seen] = useVisible<HTMLButtonElement>();
  const m = useMediaUrl(it, seen);
  const open = () => {
    if (m.error) return m.retry();
    void import('./Viewer').then((v) => v.openViewer(items, index));
  };
  return (
    <button type="button" ref={ref} class={`pt${m.url ? ' loaded' : ''}`} onClick={open} aria-label={m.error ? t('media.retry') : t('media.open')} style={{ background: it.bg ? `#${it.bg}` : undefined }}>
      {thumbUrl(it) && <img class="pt-thumb" src={thumbUrl(it)} alt="" decoding="async" />}
      {m.url && <img class="pt-full" src={m.url} alt="" decoding="async" draggable={false} />}
      {m.error && (
        <span class="pt-err">
          <IconRetry />
        </span>
      )}
    </button>
  );
}

export function PhotoBubble({ msg }: { msg: MessageView }) {
  const b = msg.body as PhotoBody | null;
  if (!b || b.t !== 'photo') return <span class="muted-text">{t('msg.unsupported')}</span>;
  const items = itemsOf(b);
  return <Grid b={b} render={(it, i) => <Tile it={it} index={i} items={items} />} />;
}
