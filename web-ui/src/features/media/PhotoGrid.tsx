import type { ComponentChildren } from 'preact';
import type { MessageView } from '../../engine';
import type { PhotoBody, PhotoItem } from '../../engine/body';

export const itemsOf = (b: PhotoBody): PhotoItem[] => [b, ...(b.more ?? [])];
export const thumbUrl = (it: PhotoItem): string | undefined => (it.thumb ? `data:image/jpeg;base64,${it.thumb}` : undefined);

/** Instant placeholder: dominant colour + 32 px thumbnail, same box as the final tile (no layout shift). Also used while this chunk loads. */
export function PhotoPlaceholder({ msg }: { msg: MessageView }) {
  const b = msg.body as PhotoBody | null;
  if (!b || b.t !== 'photo') return null;
  return <Grid b={b} render={(it) => <span class="pt-ph" style={{ background: it.bg ? `#${it.bg}` : undefined }}>{thumbUrl(it) && <img class="pt-thumb" src={thumbUrl(it)} alt="" />}</span>} />;
}

export function Grid({ b, render }: { b: PhotoBody; render: (it: PhotoItem, i: number) => ComponentChildren }) {
  const items = itemsOf(b);
  const n = items.length;
  const raw = b.w / b.h;
  const ratio = n === 1 && Number.isFinite(raw) && raw > 0 ? Math.max(0.6, Math.min(1.8, raw)) : 1;
  return (
    <div class={`pb pb-${n > 4 ? 'many' : n}${b.caption ? ' has-cap' : ' no-cap'}`} style={n === 1 ? { '--r': String(ratio) } : undefined}>
      <div class="pb-grid">
        {items.map((it, i) => (
          <div key={it.mediaId} class="pb-cell">
            {render(it, i)}
          </div>
        ))}
      </div>
      {b.caption && <div class="pb-cap">{b.caption}</div>}
    </div>
  );
}

