import { useEffect, useRef, useState } from 'preact/hooks';
import { chats } from '../../app/state';
import { chatPath } from '../../app/router';
import { Screen } from '../../ui/Screen';
import { AvatarError } from '../profile/avatarImage';
import { WallpaperArt } from './Layer';
import { wallpapers } from './instance';
import { processPhoto } from './image';
import { MAX_DIM, NONE, PRESETS, sameWallpaper, type Wallpaper } from './model';
import { wp, type WpKey } from './strings';

const SAVE_DELAY_MS = 200;

/** Chat background screen: live preview, built-in wallpapers, a photo from the device, blur / dim / pattern. Saved on this device only. */
export function WallpaperPicker({ chatId }: { chatId: string }) {
  const back = `${chatPath(chatId)}/info`;
  const [w, setW] = useState<Wallpaper>({ ...NONE });
  const [ready, setReady] = useState(false);
  const [photoUrl, setPhotoUrl] = useState<string | undefined>();
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const own = useRef<string | undefined>(undefined); // object URL made here for a freshly chosen photo (the store's own URL is not ours to revoke)
  const queued = useRef<{ w: Wallpaper; photo?: Uint8Array } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const shown = useRef(w);
  shown.current = w;

  useEffect(() => {
    let live = true;
    void wallpapers.load(chatId).then((l) => {
      if (!live) return;
      setW(l.wp);
      setPhotoUrl(l.url);
      setReady(true);
    });
    return () => {
      live = false;
      flush();
      if (own.current) URL.revokeObjectURL(own.current);
    };
  }, [chatId]);

  const flush = (): void => {
    clearTimeout(timer.current);
    const q = queued.current;
    if (!q) return;
    queued.current = null;
    chain.current = chain.current.then(() => wallpapers.save(chatId, q.w, q.photo)).catch(() => setErr(wp('saveFailed')));
  };
  const commit = (next: Wallpaper, photo?: Uint8Array, immediate = false): void => {
    setW(next);
    queued.current = { w: next, photo: photo ?? queued.current?.photo };
    clearTimeout(timer.current);
    if (immediate) flush();
    else timer.current = setTimeout(flush, SAVE_DELAY_MS);
  };

  const pickPreset = (id: string): void => {
    setErr('');
    if (own.current) URL.revokeObjectURL(own.current);
    own.current = undefined;
    setPhotoUrl(undefined);
    commit({ ...w, kind: 'preset', id, blur: w.kind === 'none' ? 0 : w.blur, dim: w.kind === 'none' ? 0 : w.dim }, undefined, true);
  };
  const pickNone = (): void => {
    setErr('');
    commit({ ...NONE }, undefined, true);
  };
  const onFile = async (f: File): Promise<void> => {
    setErr('');
    try {
      const bytes = await processPhoto(f);
      if (own.current) URL.revokeObjectURL(own.current);
      own.current = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
      setPhotoUrl(own.current);
      commit({ ...w, kind: 'photo', id: '' }, bytes, true);
    } catch (e) {
      setErr(wp(e instanceof AvatarError && e.code === 'not-image' ? 'notImage' : e instanceof AvatarError && e.code === 'too-large' ? 'tooBig' : 'failed'));
    }
  };

  const title = wp('title');
  const none = w.kind === 'none';
  if (!chats.value.some((c) => c.chatId === chatId)) return <Screen title={title} back={back}>{null}</Screen>;
  return (
    <Screen title={title} back={back}>
      <div class="wp-page">
      <div class="wp-prev" aria-hidden="true" data-testid="wp-preview">
        <WallpaperArt wp={w} photoUrl={photoUrl} />
        <div class="wp-msgs">
          <div class="msg in first last">
            <div class="bubble">{wp('in1')}</div>
          </div>
          <div class="msg out first last">
            <div class="bubble">{wp('out1')}</div>
          </div>
          <div class="msg in first last">
            <div class="bubble">{wp('in2')}</div>
          </div>
        </div>
      </div>

      <h4 class="section">{wp('choose')}</h4>
      <div class="wp-grid" role="radiogroup" aria-label={wp('choose')}>
        <button type="button" role="radio" aria-checked={none} aria-label={wp('none')} class={`wp-tile wp-tile-none${none ? ' on' : ''}`} disabled={!ready} onClick={pickNone}>
          <span aria-hidden="true">∅</span>
        </button>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={w.kind === 'preset' && w.id === p.id}
            aria-label={wp(p.id as WpKey)}
            data-preset={p.id}
            class={`wp-tile${w.kind === 'preset' && w.id === p.id ? ' on' : ''}`}
            disabled={!ready}
            onClick={() => pickPreset(p.id)}
          >
            <WallpaperArt wp={{ kind: 'preset', id: p.id, blur: 0, dim: 0, pattern: true }} />
          </button>
        ))}
        {photoUrl && (
          <button type="button" role="radio" aria-checked={w.kind === 'photo'} aria-label={wp('photoSet')} class={`wp-tile${w.kind === 'photo' ? ' on' : ''}`} onClick={() => commit({ ...w, kind: 'photo', id: '' }, undefined, true)}>
            <WallpaperArt wp={{ kind: 'photo', id: '', blur: 0, dim: 0, pattern: false }} photoUrl={photoUrl} />
          </button>
        )}
      </div>

      <div class="wp-actions">
        <button type="button" class="btn secondary wide" disabled={!ready} onClick={() => input.current?.click()}>
          {wp('photo')}
        </button>
        <input
          ref={input}
          class="photo-input"
          type="file"
          accept="image/*"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="wp-file"
          onChange={(e) => {
            const el = e.target as HTMLInputElement;
            const f = el.files?.[0];
            el.value = '';
            if (f) void onFile(f);
          }}
        />
      </div>

      <div class="wp-ctl">
        <label>
          <span>{wp('blur')}</span>
          <input type="range" min={0} max={100} step={5} value={w.blur} disabled={none} onInput={(e) => commit({ ...shown.current, blur: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label>
          <span>{wp('dim')}</span>
          <input type="range" min={0} max={MAX_DIM} step={5} value={w.dim} disabled={none} onInput={(e) => commit({ ...shown.current, dim: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label class="wp-check">
          <input type="checkbox" checked={w.pattern} disabled={w.kind !== 'preset'} onChange={(e) => commit({ ...shown.current, pattern: (e.target as HTMLInputElement).checked }, undefined, true)} />
          <span>{wp('pattern')}</span>
        </label>
      </div>

      <p class="wp-note muted">{wp('rowHint')}</p>
      <p class="wp-err" role="status">
        {err}
      </p>
      <div class="leave">
        <button type="button" class="btn text" disabled={none || sameWallpaper(w, NONE)} onClick={pickNone}>
          {wp('reset')}
        </button>
      </div>
      </div>
    </Screen>
  );
}
