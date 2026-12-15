import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { Engine } from '../engine';
import { lockGeneration, onLock } from './lockCleanup';
import { engine } from './state';

/** Own profile as the engine stores it (re-read on the `profile` event; cleared on lock). `avatar` is a raw base64 JPEG. */
export const ownProfile = signal<{ name: string; avatar?: string; bg?: string; bgShare?: boolean } | null>(null);

/** Bumped by the `profile` engine event (a contact's or the own photo changed): components that call peerAvatarSrc() re-render. */
export const profileVersion = signal(0);

/** Room for a whole 1000-chat list. Also bounded by characters (a photo is <= 24,000), so the worst case stays near 8 MB however many photos are shown. */
const MAX_CACHE = 1024;
const MAX_CHARS = 8_000_000;
/** key -> data URL for the photo shown under that key (the photo's `avatarKey`, else the user id). Bounded (least recently used dropped), cleared on lock.
 *  Data URLs, not object URLs: the string is `data:...` + the photo string the engine already holds, so nothing is duplicated until an <img> flattens it, and there is nothing to revoke
 *  (a forgotten revoke would leave a decrypted photo in the browser's blob store after the lock). */
const urls = new Map<string, { b64: string; url: string }>();
let chars = 0;

/** `data:` URL for an engine-validated base64 JPEG (MemberView.avatar / ChatSummary.avatar / own profile). undefined in, undefined out. `key`: the photo's `avatarKey` (default: the user id). */
export function avatarSrc(userId: string, b64: string | undefined, key: string = userId): string | undefined {
  if (!b64) return undefined;
  wire();
  const hit = urls.get(key);
  if (hit && hit.b64 === b64) {
    urls.delete(key); // refresh recency
    urls.set(key, hit);
    return hit.url;
  }
  if (hit) chars -= hit.b64.length;
  const url = `data:image/jpeg;base64,${b64}`;
  urls.delete(key);
  urls.set(key, { b64, url });
  chars += b64.length;
  while (urls.size > MAX_CACHE || (chars > MAX_CHARS && urls.size > 1)) {
    const [k, v] = urls.entries().next().value as [string, { b64: string }];
    urls.delete(k);
    chars -= v.b64.length;
  }
  return url;
}
/** Live photo of a contact as a `data:` URL (reactive: re-read after the `profile` event, independent of the chat summaries' change detection). */
export function peerAvatarSrc(userId: string | undefined): string | undefined {
  void profileVersion.value; // subscribe
  if (!userId) return undefined;
  wire();
  return avatarSrc(userId, engine.contactAvatar?.(userId));
}
/** A contact's profile background id (engine/profilebg.ts; the UI maps it to art from its own tables). Reactive like peerAvatarSrc. undefined = none shared. */
export function peerBackground(userId: string | undefined): string | undefined {
  void profileVersion.value; // subscribe
  if (!userId) return undefined;
  wire();
  return engine.contactBackground?.(userId);
}
let ownAsked = -1;
/** Own photo as a `data:` URL for places that show "me" next to others (reaction chips). The profile is read once per unlock; reactive via `ownProfile`. */
export function ownAvatarSrc(userId: string): string | undefined {
  const p = ownProfile.value;
  if (!p && ownAsked !== lockGeneration()) {
    ownAsked = lockGeneration();
    wire();
    void refreshOwnProfile();
  }
  return avatarSrc(userId, p?.avatar);
}
/** For tests and diagnostics: how many photo URLs are cached. */
export const avatarCacheSize = (): number => urls.size;
export function clearAvatarCache(): void {
  urls.clear();
  chars = 0;
}

/** App lock: the own name and photo and every cached photo URL are decrypted content. */
onLock(() => {
  ownProfile.value = null;
  clearAvatarCache();
  profileVersion.value++;
});

export async function refreshOwnProfile(): Promise<void> {
  const gen = lockGeneration();
  try {
    const p = (await engine.getProfile()) ?? null;
    if (gen === lockGeneration()) ownProfile.value = p; // a read that was in flight when the app locked must not bring the profile back
  } catch {
    ownProfile.value = null; // locked
  }
}

let wiredFor: Engine | null = null;
function wire(): void {
  if (!engine || wiredFor === engine || typeof engine.subscribe !== 'function') return;
  wiredFor = engine;
  engine.subscribe((type, p) => {
    if (type === 'profile') {
      profileVersion.value++;
      if ((p as { userIds: string[] }).userIds.includes(engine.me.userId)) void refreshOwnProfile();
    } else if (type === 'session') {
      const st = (p as { state: string }).state;
      if (st !== 'ready') {
        ownProfile.value = null;
        clearAvatarCache();
        profileVersion.value++;
      } else void refreshOwnProfile();
    }
  });
}

/** Own profile for the menu / Settings; loads it on first use. */
export function useOwnProfile(): { name: string; avatar?: string; bg?: string; bgShare?: boolean } | null {
  useEffect(() => {
    wire();
    void refreshOwnProfile();
  }, []);
  return ownProfile.value;
}
