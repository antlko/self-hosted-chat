import { useEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { AvatarError, type Crop, MAX_ZOOM, cropSquare, decodeImage, drawCrop, renderAvatar } from './avatarImage';
import { ph } from './strings';

const PREVIEW_PX = 256;
const KEY_STEP = 0.03;

/**
 * Crop editor (lazy chunk, shown in an overlay): a circular preview of the square that will be saved, a zoom slider, drag (or arrow keys) to move.
 * Save re-encodes to a 128x128 JPEG (metadata stripped), then `engine.setProfile`, or `engine.setGroupPhoto` when `chatId` is given
 * (group admin editing the group photo). Nothing leaves the device before Save.
 */
export function AvatarEditor({ file, chatId, close }: { file: Blob; chatId?: string; close: () => void }) {
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [crop, setCrop] = useState<Crop>({ zoom: 1, cx: 0.5, cy: 0.5 });
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const bmpRef = useRef<ImageBitmap | null>(null);

  useEffect(() => {
    let live = true;
    decodeImage(file).then(
      (b) => {
        if (!live) return b.close();
        bmpRef.current = b;
        setBmp(b);
      },
      (e) => {
        if (!live) return;
        toast(ph(e instanceof AvatarError && e.code === 'too-large' ? 'tooBig' : 'notImage'));
        close();
      },
    );
    return () => {
      live = false;
      bmpRef.current?.close(); // no leaked bitmaps
      bmpRef.current = null;
    };
  }, []);

  useEffect(() => {
    const c = canvas.current;
    if (!bmp || !c) return;
    const id = requestAnimationFrame(() => drawCrop(c, bmp, crop, PREVIEW_PX));
    return () => cancelAnimationFrame(id);
  }, [bmp, crop]);

  const move = (dx: number, dy: number): void => setCrop((c) => norm(bmp, { ...c, cx: c.cx + dx, cy: c.cy + dy }));
  const onDown = (e: PointerEvent): void => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, cx: crop.cx, cy: crop.cy };
  };
  const onMove = (e: PointerEvent): void => {
    const d = drag.current;
    if (!d || !bmp) return;
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const side = Math.min(bmp.width, bmp.height) / crop.zoom; // source px shown across the preview
    const k = side / (box.width || PREVIEW_PX); // source px per screen px
    setCrop((c) => norm(bmp, { ...c, cx: d.cx - ((e.clientX - d.x) * k) / bmp.width, cy: d.cy - ((e.clientY - d.y) * k) / bmp.height }));
  };
  const onKey = (e: KeyboardEvent): void => {
    const s = KEY_STEP / crop.zoom;
    const m: Record<string, [number, number]> = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] };
    const v = m[e.key];
    if (v) {
      e.preventDefault();
      move(v[0], v[1]);
    } else if (e.key === '+' || e.key === '=') setCrop((c) => norm(bmp, { ...c, zoom: c.zoom + 0.1 }));
    else if (e.key === '-') setCrop((c) => norm(bmp, { ...c, zoom: c.zoom - 0.1 }));
  };

  const save = async (): Promise<void> => {
    if (!bmp || busy) return;
    setBusy(true);
    try {
      const avatar = await renderAvatar(bmp, crop);
      if (chatId) await engine.setGroupPhoto(chatId, avatar);
      else {
        const p = await engine.getProfile();
        if (!p?.name) throw new Error('no profile');
        await engine.setProfile({ name: p.name, avatar });
      }
      toast(ph(chatId ? 'groupSaved' : 'saved'));
      close();
    } catch (e) {
      toast(ph(e instanceof AvatarError && e.code === 'too-large' ? 'tooBig' : 'failed'));
      setBusy(false);
    }
  };

  return (
    <div class="photo-editor">
      <div class="card">
        <h3>{ph(chatId ? 'groupTitle' : 'title')}</h3>
        <div
          class="photo-crop"
          role="group"
          tabIndex={0}
          aria-label={`${ph('preview')}. ${ph('hint')}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onKeyDown={onKey}
        >
          {bmp ? <canvas ref={canvas} width={PREVIEW_PX} height={PREVIEW_PX} aria-hidden="true" /> : <span class="muted">{ph('loading')}</span>}
        </div>
        <label class="photo-zoom">
          <span>{ph('zoom')}</span>
          <input
            type="range"
            min="1"
            max={MAX_ZOOM}
            step="0.01"
            value={crop.zoom}
            disabled={!bmp}
            aria-label={ph('zoom')}
            onInput={(e) => setCrop((c) => norm(bmp, { ...c, zoom: Number((e.target as HTMLInputElement).value) }))}
          />
        </label>
        <div class="confirm">
          <button type="button" class="btn primary" disabled={!bmp || busy} onClick={() => void save()}>
            {t('common.save')}
          </button>
          <button type="button" class="btn text" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Clamp zoom and keep the square inside the picture. */
function norm(b: ImageBitmap | null, c: Crop): Crop {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, c.zoom));
  if (!b) return { ...c, zoom };
  const { sx, sy, side } = cropSquare(b.width, b.height, { ...c, zoom });
  return { zoom, cx: (sx + side / 2) / b.width, cy: (sy + side / 2) / b.height };
}
