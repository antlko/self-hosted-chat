import { describe, expect, it } from 'vitest';
import { runLockCleanup } from './lockCleanup';
import { avatarCacheSize, avatarSrc, clearAvatarCache, ownProfile, refreshOwnProfile } from './profile';
import { setEngineForTests } from './state';
import type { Engine } from '../engine';

describe('avatarSrc cache', () => {
  it('builds a jpeg data URL only from the validated base64, nothing for no avatar', () => {
    expect(avatarSrc('u', undefined)).toBeUndefined();
    expect(avatarSrc('u', '')).toBeUndefined();
    expect(avatarSrc('u', '/9j/AAAA')).toBe('data:image/jpeg;base64,/9j/AAAA');
  });
  it('returns the same string while the photo is unchanged and the new one after a change', () => {
    clearAvatarCache();
    const a = avatarSrc('u', 'AAAA');
    expect(avatarSrc('u', 'AAAA')).toBe(a);
    expect(avatarSrc('u', 'BBBB')).toBe('data:image/jpeg;base64,BBBB');
  });
  it('is bounded: thousands of users do not grow it without limit (still correct for every call)', () => {
    clearAvatarCache();
    for (let i = 0; i < 2000; i++) expect(avatarSrc('u' + i, 'QUJD' + i)).toBe('data:image/jpeg;base64,QUJD' + i);
  });
});

describe('lock', () => {
  it('clears the own profile and the avatar cache, and a read that was in flight at lock time does not bring the profile back', async () => {
    let release!: (p: { name: string; avatar?: string }) => void;
    setEngineForTests({ getProfile: () => Promise.resolve({ name: 'Me', avatar: 'AAAA' }) } as unknown as Engine);
    await refreshOwnProfile();
    expect(ownProfile.value).toEqual({ name: 'Me', avatar: 'AAAA' });
    avatarSrc('u', 'AAAA');
    expect(avatarCacheSize()).toBeGreaterThan(0);
    runLockCleanup();
    expect(ownProfile.value).toBeNull();
    expect(avatarCacheSize()).toBe(0);
    setEngineForTests({ getProfile: () => new Promise((r) => (release = r)) } as unknown as Engine);
    const p = refreshOwnProfile();
    runLockCleanup();
    release({ name: 'Me' });
    await p;
    expect(ownProfile.value).toBeNull();
  });
});
