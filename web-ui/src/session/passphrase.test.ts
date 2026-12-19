import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../store/memory';
import { passphraseProblem } from './passphrase';
import { Session } from './session';

describe('passphraseProblem', () => {
  it('accepts long, ordinary phrases', () => {
    for (const p of ['correct horse battery', 'twelve chars!', 'мой длинный пароль', 'a1b2c3d4e5f6g7']) expect(passphraseProblem(p), p).toBeNull();
  });
  it('rejects fewer than 12 code points (after NFKC)', () => {
    expect(passphraseProblem('')).toBe('short');
    expect(passphraseProblem('elevenchars')).toBe('short');
    expect(passphraseProblem('twelve chars')).toBeNull();
    expect(passphraseProblem('😀😀😀😀😀😀😀😀😀😀😀a')).toBeNull(); // 12 code points, not 12 UTF-16 units: 11 emoji + a = 12 points
    expect(passphraseProblem('😀😀😀😀😀😀😀😀😀😀😀')).toBe('short');
    expect(passphraseProblem('ｐａｓｓ')).toBe('short'); // full-width folds to 4 chars
  });
  it('rejects one repeated character', () => {
    expect(passphraseProblem('aaaaaaaaaaaa')).toBe('repeat');
    expect(passphraseProblem('１１１１１１１１１１１１')).toBe('repeat');
    expect(passphraseProblem('aaaaaaaaaaab')).toBeNull();
  });
  it('rejects the built-in common list, case-insensitively and trimmed', () => {
    expect(passphraseProblem('qwertyuiopasdf')).toBe('common');
    expect(passphraseProblem('  QwertyUiopAsdf ')).toBe('common');
    expect(passphraseProblem('1234567890123')).toBe('common');
    expect(passphraseProblem('Ｐａｓｓｗｏｒｄｐａｓｓｗｏｒｄ')).toBe('common');
  });
});

describe('Session checkSecret for passphrases', () => {
  const open = async () => {
    const s = await Session.open(new MemoryStore(), { origin: 'http://x', lockIterations: 1000, minIterations: 1000, pinIterations: 1000 });
    await s.createKeys();
    return s;
  };
  it('enableAppLock and changeAppLock refuse weak passphrases and store nothing', async () => {
    const s = await open();
    await expect(s.enableAppLock('short one')).rejects.toMatchObject({ code: 'BAD_ARGUMENT', data: { reason: 'pass-short' } });
    await expect(s.enableAppLock('aaaaaaaaaaaa')).rejects.toMatchObject({ data: { reason: 'pass-repeat' } });
    await expect(s.enableAppLock('qwertyuiopasdf', { kind: 'passphrase' })).rejects.toMatchObject({ data: { reason: 'pass-common' } });
    expect(s.lockKind).toBeUndefined();
    await s.enableAppLock('a fine long phrase');
    await expect(s.changeAppLock('a fine long phrase', 'tiny', 'passphrase')).rejects.toMatchObject({ data: { reason: 'pass-short' } });
    await s.unlock('a fine long phrase'); // the old one still works
  });
});
