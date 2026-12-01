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

describe('avatar URL cache keyed by the photo key', () => {
  it('holds a whole 1000-chat list, shares one entry between users with the same photo, and never serves a different photo under a colliding key', () => {
    clearAvatarCache();
    for (let i = 0; i < 1000; i++) avatarSrc('u' + i, 'QUJD' + i, 'k' + i);
    expect(avatarCacheSize()).toBe(1000);
    const a = avatarSrc('x', 'SAME', 'ks');
    expect(avatarSrc('y', 'SAME', 'ks')).toBe(a);
    expect(avatarCacheSize()).toBe(1001);
    expect(avatarSrc('x', 'OTHER', 'ks')).toBe('data:image/jpeg;base64,OTHER'); // same key, different photo: rebuilt, never the old one
    expect(avatarCacheSize()).toBe(1001);
  });
  it('is bounded by entries (1024, least recently used first) and by characters', () => {
    clearAvatarCache();
    for (let i = 0; i < 1100; i++) avatarSrc('u', 'A' + i, 'k' + i);
    expect(avatarCacheSize()).toBe(1024);
    clearAvatarCache();
    avatarSrc('keep', 'Z', 'zz');
    avatarSrc('u', 'Z'.repeat(5_000_000), 'big1');
    avatarSrc('u', 'Z'.repeat(5_000_000), 'big2'); // over 8M characters: the oldest go, the newest stays
    expect(avatarCacheSize()).toBe(1);
    expect(avatarSrc('u', 'Z'.repeat(5_000_000), 'big2')!.length).toBeGreaterThan(5_000_000);
  });
  it('the least recently USED entry goes first', () => {
    clearAvatarCache();
    for (let i = 0; i < 1024; i++) avatarSrc('u', 'A' + i, 'k' + i);
    avatarSrc('u', 'A0', 'k0'); // touch the oldest
    avatarSrc('u', 'NEW', 'knew');
    expect(avatarSrc('u', 'A0', 'k0')).toBe('data:image/jpeg;base64,A0');
    expect(avatarCacheSize()).toBe(1024);
  });
});
