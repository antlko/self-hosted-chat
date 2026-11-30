/**
 * The green "call in progress" strip. Lives in the MAIN bundle (the calls runtime is lazy): a tiny signal the runtime fills while the
 * call is running but its screen is minimized, and a tiny component registered in `appBanners`.
 */
import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { ct } from './strings';

export interface BannerInfo {
  kind: 'live' | 'incoming' | 'outgoing' | 'reconnecting' | 'connecting';
  startedAt: number | null;
  video: boolean;
}
export const callBanner = signal<BannerInfo | null>(null);
/** Set by the runtime: reopens the call screen. */
export const bannerAction: { open: () => void } = { open: () => undefined };

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const h = Math.floor(m / 60);
  return `${h ? `${h}:${String(m % 60).padStart(2, '0')}` : m}:${String(sec % 60).padStart(2, '0')}`;
}

export function CallBanner() {
  const b = callBanner.value;
  const [, tick] = useState(0);
  const live = b?.kind === 'live' && !!b.startedAt;
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [live]);
  if (!b) return null;
  let text: string;
  if (b.kind === 'live') text = b.startedAt ? `${ct('bannerLive')} · ${mmss(Math.max(0, Math.floor((Date.now() - b.startedAt) / 1000)))}` : ct('bannerLive');
  else if (b.kind === 'incoming') text = ct(b.video ? 'incomingVideo' : 'incoming');
  else if (b.kind === 'outgoing') text = ct('calling');
  else if (b.kind === 'reconnecting') text = ct('reconnecting');
  else text = ct('connecting');
  const open = (): void => bannerAction.open();
  return (
    <button type="button" class="app-banner" data-kind={b.kind} aria-label={`${text}. ${ct('returnToCall')}`} onClick={open}>
      <span aria-hidden="true">{text}</span>
    </button>
  );
}
