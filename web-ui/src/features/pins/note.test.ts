import { describe, expect, it } from 'vitest';
import type { MessageView } from '../../engine';
import { NOTE_MAX, clip, noteTarget } from './note';

const v = (kind: string, body: unknown, over: Partial<MessageView> = {}): MessageView => ({ kind, body, state: 'ok', ...over }) as MessageView;

describe('clip', () => {
  it('keeps short text, collapses whitespace and newlines', () => {
    expect(clip('  my   own\n top\tup ')).toBe('my own top up');
    expect(clip('x'.repeat(NOTE_MAX))).toBe('x'.repeat(NOTE_MAX));
  });
  it('cuts long text with an ellipsis after NOTE_MAX characters', () => {
    const c = clip('a'.repeat(100));
    expect(c).toBe(`${'a'.repeat(NOTE_MAX)}…`);
  });
  it('never splits a surrogate pair or an emoji sequence', () => {
    const c = clip('😀'.repeat(40));
    expect(c).toBe(`${'😀'.repeat(NOTE_MAX)}…`);
    expect(c.replace('…', '')).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    const fam = '👨‍👩‍👧';
    expect(clip(fam.repeat(40))).toBe(`${fam.repeat(NOTE_MAX)}…`);
  });
});

describe('noteTarget', () => {
  it('text: its clipped text', () => {
    expect(noteTarget(v('text', { v: 1, t: 'text', text: 'hello\nworld' }))).toEqual({ k: 'text', text: 'hello world' });
  });
  it('photo / file / voice: the kind only, never the file name or caption', () => {
    expect(noteTarget(v('photo', { caption: 'secret' }))).toEqual({ k: 'photo' });
    expect(noteTarget(v('file', { name: 'passwords.txt' }))).toEqual({ k: 'file' });
    expect(noteTarget(v('voice', {}))).toEqual({ k: 'voice' });
  });
  it('missing, deleted, empty or unknown targets: none', () => {
    expect(noteTarget(null)).toEqual({ k: 'none' });
    expect(noteTarget(undefined)).toEqual({ k: 'none' });
    expect(noteTarget(v('text', { text: 'x' }, { deleted: true }))).toEqual({ k: 'none' });
    expect(noteTarget(v('text', { text: '   ' }))).toEqual({ k: 'none' });
    expect(noteTarget(v('text', null))).toEqual({ k: 'none' });
    expect(noteTarget(v('call', {}))).toEqual({ k: 'none' });
  });
});
