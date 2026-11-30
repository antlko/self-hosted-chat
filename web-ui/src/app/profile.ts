import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { Engine } from '../engine';
import { lockGeneration, onLock } from './lockCleanup';
import { engine } from './state';

/** Own profile as the engine stores it (re-read on the `profile` event; cleared on lock). `avatar` is a raw base64 JPEG. */
export const ownProfile = signal<{ name: string; avatar?: string } | null>(null);

/** Bumped by the `profile` engine event (a contact's or the own photo changed): components that call peerAvatarSrc() re-render. */
export const profileVersion = signal(0);

const MAX_CACHE = 256;
/** userId -> data URL for the photo currently shown. Bounded (oldest dropped), cleared on lock. Holds strings only: no object URLs, nothing to revoke. */
const urls = new Map<string, { b64: string; url: string }>();

/** `data:` URL for an engine-validated base64 JPEG (MemberView.avatar / ChatSummary.avatar / own profile). undefined in, undefined out. */
export function avatarSrc(userId: string, b64: string | undefined): string | undefined {
  if (!b64) return undefined;
  wire();
  const hit = urls.get(userId);
  if (hit && hit.b64 === b64) {
    urls.delete(userId); // refresh recency
    urls.set(userId, hit);
    return hit.url;
  }
  const url = `data:image/jpeg;base64,${b64}`;
  urls.delete(userId);
  urls.set(userId, { b64, url });
  if (urls.size > MAX_CACHE) urls.delete(urls.keys().next().value as string);
  return url;
}
/** Live photo of a contact as a `data:` URL (reactive: re-read after the `profile` event, independent of the chat summaries' change detection). */
export function peerAvatarSrc(userId: string | undefined): string | undefined {
  void profileVersion.value; // subscribe
  if (!userId) return undefined;
  wire();
  return avatarSrc(userId, engine.contactAvatar?.(userId));
}
/** For tests and diagnostics: how many photo URLs are cached. */
export const avatarCacheSize = (): number => urls.size;
export function clearAvatarCache(): void {
  urls.clear();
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
export function useOwnProfile(): { name: string; avatar?: string } | null {
  useEffect(() => {
    wire();
    void refreshOwnProfile();
  }, []);
  return ownProfile.value;
}
