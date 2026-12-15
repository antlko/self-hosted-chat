import { useEffect, useState } from 'preact/hooks';
import { WallpaperArt } from './Layer';
import type { Loaded } from './store';
import { subscribe } from './sync';
import './wallpaper.css';

/**
 * Banner at the top of a direct chat's info screen: the background this chat shows now (ADR-016). In a direct chat that is the shared
 * background both people see (ADR-007), so it is the contact's choice whenever they shared it; it is read from the local store and never
 * requested or sent. A chat without a background shows nothing. Animated backgrounds run here under the same pausing rules as in the chat.
 */
export function InfoBackdrop({ chatId }: { chatId: string }) {
  const [l, setL] = useState<Loaded | null>(null);
  useEffect(() => subscribe(chatId, setL), [chatId]);
  if (!l || l.wp.kind === 'none' || (l.wp.kind === 'photo' && !l.url)) return null;
  return (
    <div class="info-backdrop" data-testid="info-backdrop" data-source={l.source} aria-hidden="true">
      <WallpaperArt wp={l.wp} photoUrl={l.url} />
    </div>
  );
}
