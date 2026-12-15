import { useEffect, useRef, useState } from 'preact/hooks';
import { chats } from '../../app/state';
import { chatPath, goBack, path } from '../../app/router';
import { toast } from '../../app/toast';
import { Screen } from '../../ui/Screen';
import '../settings/settings.css';
import { AvatarError } from '../profile/avatarImage';
import { WallpaperArt } from './Layer';
import { processPhoto } from './image';
import { animatePref, setAnimatePref } from './mesh';
import { reducedMotion } from '../../ui/motion';
import { lowFx } from '../../app/lowfx';
import { animateAllowed } from './fx/loop';
import { FX_PRESETS, MAX_DIM, NONE, STILL_PRESETS, isFxPreset, sameWallpaper, type Preset, type Wallpaper } from './model';
import { ChatColorSection } from '../colors/ChatColorSection';
import type { Loaded } from './store';
import { clearLocal, isShareable, load, photoBytes, setLocal, share, sharePhoto, subscribe } from './sync';
import { wp, type WpKey } from './strings';

const shareError = (code: string): string => wp(code === 'PASSIVE_TAB' ? 'errPassive' : code === 'NOT_DIRECT' ? 'errNotDirect' : code.startsWith('UPLOAD_') ? 'errUpload' : code === 'BAD_PHOTO' ? 'failed' : 'errSend');

/**
 * Chat background screen (ADR-007): edits a DRAFT with a live preview. Nothing is sent or saved until "Apply"; closing the screen discards the
 * draft. In a direct chat "For both" (default) sends the sealed wallpaper message (a photo is uploaded first, the message follows only when the
 * upload is complete); otherwise it is saved for this device only.
 */
export function WallpaperPicker({ chatId }: { chatId: string }) {
  const back = `${chatPath(chatId)}/info`;
  const direct = isShareable(chatId);
  const [eff, setEff] = useState<Loaded | null>(null); // the effective value now (what the chat shows)
  const [w, setW] = useState<Wallpaper>({ ...NONE }); // the draft
  const [fresh, setFresh] = useState<{ url: string; bytes: Uint8Array } | null>(null); // a photo chosen in this session (never sent)
  const [pref, setPref] = useState(true); // the "For both" switch
  const [animate, setAnimate] = useState(animatePref); // local switch (auto / on / off): never part of the draft, never sent
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState<number | null>(null); // upload progress 0..1 while a photo is being sent for both
  const sending = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const touched = useRef(false);
  const own = useRef<string | undefined>(undefined); // object URL made here (the store's own URL is not ours to revoke)

  useEffect(() => {
    const off = subscribe(chatId, (l) => {
      setEff(l);
      if (!touched.current) setW(l.wp); // an untouched draft follows the effective value (e.g. the contact changed it meanwhile)
    });
    return () => {
      off();
      sending.current?.abort(); // leaving the screen cancels an upload that is still running: nothing is sent
      if (own.current) URL.revokeObjectURL(own.current);
    };
  }, [chatId]);

  const edit = (next: Wallpaper): void => {
    touched.current = true;
    setErr('');
    setW(next);
  };
  // coming from a photo or the default: the photo's blur / dim / no-pattern must not carry over to the gradient
  // an animated one starts sharp and without the doodle pattern (the effect is the picture); the sliders and the switch still work
  const pickPreset = (id: string): void => {
    const base = w.kind === 'preset' ? w : { ...NONE, kind: 'preset' as const };
    edit(isFxPreset(id) ? { ...base, id, blur: 0, pattern: false } : { ...base, id, ...(isFxPreset(w.id) ? { pattern: true } : {}) });
  };
  const pickNone = (): void => edit({ ...NONE });
  const onFile = async (f: File): Promise<void> => {
    setErr('');
    try {
      const bytes = await processPhoto(f);
      if (own.current) URL.revokeObjectURL(own.current);
      own.current = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
      setFresh({ url: own.current, bytes });
      edit({ ...w, kind: 'photo', id: '' });
    } catch (e) {
      setErr(wp(e instanceof AvatarError && e.code === 'not-image' ? 'notImage' : e instanceof AvatarError && e.code === 'too-large' ? 'tooBig' : 'failed'));
    }
  };

  const photoUrl = fresh?.url ?? eff?.url;
  const both = direct && pref;
  const dirty = !!eff && ((w.kind === 'photo' && !!fresh) || !sameWallpaper(w, eff.wp) || (both && eff.source === 'local'));
  const apply = async (): Promise<void> => {
    if (!eff || busy || !dirty) return;
    setBusy(true);
    const route = path.peek();
    let done = false;
    try {
      if (both) {
        let r: { ok: true } | { ok: false; error: string };
        if (w.kind === 'photo') {
          const bytes = fresh?.bytes ?? (await photoBytes(chatId));
          if (!bytes) r = { ok: false, error: 'BAD_PHOTO' };
          else {
            const ctl = new AbortController();
            sending.current = ctl;
            setSent(0);
            r = await sharePhoto(chatId, w, bytes, { signal: ctl.signal, onProgress: setSent });
            sending.current = null;
            setSent(null);
          }
        } else r = await share(chatId, w);
        if (r.ok) {
          // queued: the state layer drops my override when the shared row is accepted (a refused Apply must not cost me my photo).
          // Nothing queued (the shared value already equals the draft): no row will come, so drop the override now.
          if (eff.source === 'local' && !(await load(chatId)).pending) await clearLocal(chatId);
          done = true;
        } else if (r.error === 'CANCELED') {
          /* the user canceled: nothing sent, nothing changed */
        } else if (w.kind === 'photo') setErr(shareError(r.error));
        else toast(shareError(r.error));
      } else {
        if (w.kind === 'none') await clearLocal(chatId);
        else await setLocal(chatId, w, w.kind === 'photo' ? (fresh?.bytes ?? (await photoBytes(chatId))) : undefined);
        done = true;
      }
    } catch {
      toast(wp('saveFailed'));
    }
    setBusy(false);
    if (done && path.peek() === route) goBack(back); // not after the user already left this screen
  };
  const reset = (): void => {
    touched.current = false;
    setFresh(null);
    if (own.current) URL.revokeObjectURL(own.current);
    own.current = undefined;
    void clearLocal(chatId).catch(() => toast(wp('saveFailed')));
  };
  const ready = !!eff;
  const tile = (p: Preset) => (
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
      <WallpaperArt wp={{ kind: 'preset', id: p.id, blur: 0, dim: 0, pattern: !p.fx }} still />
      <span class="wp-tile-name" aria-hidden="true">
        {wp(p.id as WpKey)}
      </span>
    </button>
  );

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
        {STILL_PRESETS.map(tile)}
        {photoUrl && (
          <button type="button" role="radio" aria-checked={w.kind === 'photo'} aria-label={wp('photoSet')} class={`wp-tile${w.kind === 'photo' ? ' on' : ''}`} onClick={() => edit({ ...w, kind: 'photo', id: '' })}>
            <WallpaperArt wp={{ kind: 'photo', id: '', blur: 0, dim: 0, pattern: false }} photoUrl={photoUrl} />
          </button>
        )}
      </div>

      <h4 class="section">{wp('animated')}</h4>
      <div class="wp-grid" role="radiogroup" aria-label={wp('animated')} data-testid="wp-fx-grid">
        {FX_PRESETS.map(tile)}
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
          <input type="range" min={0} max={100} step={5} value={w.blur} disabled={none} onInput={(e) => edit({ ...w, blur: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label>
          <span>{wp('dim')}</span>
          <input type="range" min={0} max={MAX_DIM} step={5} value={w.dim} disabled={none} onInput={(e) => edit({ ...w, dim: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <label class="wp-check">
          <input type="checkbox" checked={w.pattern} disabled={w.kind !== 'preset'} onChange={(e) => edit({ ...w, pattern: (e.target as HTMLInputElement).checked })} />
          <span>{wp('pattern')}</span>
        </label>
      </div>

      <ChatColorSection chatId={chatId} />

      <div class="wp-ctl">
        <label class="wp-check">
          <input
            type="checkbox"
            checked={animateAllowed(animate, reducedMotion(), lowFx())}
            data-testid="wp-animate"
            onChange={(e) => {
              const on = (e.target as HTMLInputElement).checked;
              setAnimatePref(on);
              setAnimate(on ? 'on' : 'off');
            }}
          />
          <span>{wp('animate')}</span>
        </label>
        {reducedMotion() && (
          <p class="wp-note muted" data-testid="wp-animate-hint">
            {wp('animateHint')}
          </p>
        )}
      </div>

      {direct && (
        <div class="wp-ctl">
          <label class="wp-check">
            <input type="checkbox" role="switch" checked={both} disabled={!ready || busy} onChange={(e) => setPref((e.target as HTMLInputElement).checked)} />
            <span>{wp('both')}</span>
          </label>
        </div>
      )}
      <p class="wp-note muted" data-testid="wp-hint">
        {!direct ? wp(w.kind === 'photo' ? 'photoOnly' : 'rowHint') : !both ? wp('rowHint') : w.kind === 'photo' ? wp('bothPhotoHint') : wp('bothHint')}
      </p>
      {sent !== null && (
        <p class="wp-note" role="status" data-testid="wp-sending">
          {wp('sending')} {Math.round(sent * 100)}%{' '}
          <button type="button" class="btn text" onClick={() => sending.current?.abort()}>
            {wp('cancelSend')}
          </button>
        </p>
      )}
      <p class="wp-err" role="status">
        {err}
      </p>
      <div class="wp-apply">
        <button type="button" class="btn primary wide" disabled={!ready || busy || !dirty} onClick={() => void apply()}>
          {wp('apply')}
        </button>
      </div>
      <div class="leave">
        <button type="button" class="btn text" disabled={!ready || busy || eff?.source !== 'local'} onClick={reset}>
          {wp(direct ? 'resetMe' : 'reset')}
        </button>
      </div>
      </div>
    </Screen>
  );
}
