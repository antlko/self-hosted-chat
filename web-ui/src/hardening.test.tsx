import { render } from '@testing-library/preact';
import { describe, expect, it, vi } from 'vitest';
import { readEntry, setEngineForTests } from './app/state';
import type { Engine, MessageView } from './engine';
import { Composer } from './features/composer/Composer';
import { Bubble } from './features/messages/Bubble';
import { linkify } from './features/messages/linkify';

describe('readEntry', () => {
  it('reads setup / invite fragments', () => {
    expect(readEntry({ pathname: '/setup', hash: '#tok%20en' })).toEqual({ kind: 'setup', value: 'tok en' });
    expect(readEntry({ pathname: '/j', hash: '#abc' })).toEqual({ kind: 'invite', value: 'abc' });
    expect(readEntry({ pathname: '/', hash: '#abc' }).kind).toBe('none');
    expect(readEntry({ pathname: '/j', hash: '' }).kind).toBe('none');
  });
  it('malformed percent-encoding is an invalid link, not an exception', () => {
    expect(readEntry({ pathname: '/j', hash: '#%' }).kind).toBe('invalid');
    expect(readEntry({ pathname: '/setup', hash: '#%E0%A4' }).kind).toBe('invalid');
    expect(readEntry({ pathname: '/j', hash: '#%20' }).kind).toBe('invalid');
  });
});

describe('linkify bounds', () => {
  it('handles 100k closing parens in linear time and skips absurdly long links', () => {
    const t0 = performance.now();
    linkify(`see https://a.example/x${')'.repeat(100_000)}`);
    linkify(`https://a.example/${'a'.repeat(5000)}`);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(linkify(`https://a.example/${'a'.repeat(5000)}`).every((s) => typeof s === 'string')).toBe(true);
  });
  it('keeps balanced parens and trims unbalanced ones', () => {
    expect(linkify('https://a.example/f(x))')).toEqual([{ href: 'https://a.example/f(x)', text: 'https://a.example/f(x)' }, ')']);
  });
});

describe('bidi isolation', () => {
  const m = { key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'x', senderUserId: 'u', outgoing: false, ts: 1, kind: 'text', body: { v: 1, t: 'text', text: 'go https://a.example/‮x now' }, state: 'ok' } as unknown as MessageView;
  it('wraps sender names and link text in <bdi>', () => {
    const { container } = render(<Bubble msg={m} first last fresh={false} sender={'‮evil'} locale="en" />);
    expect(container.querySelector('.sender bdi')?.textContent).toBe('‮evil');
    expect(container.querySelectorAll('a bdi').length).toBe(1);
  });
});

describe('Composer drafts', () => {
  it('flush on pagehide and when the page becomes hidden', () => {
    const setDraft = vi.fn().mockResolvedValue(undefined);
    setEngineForTests({ setDraft, sendText: vi.fn() } as unknown as Engine);
    render(<Composer chatId="c" initialDraft="half typed" onSent={() => undefined} />);
    window.dispatchEvent(new Event('pagehide'));
    expect(setDraft).toHaveBeenCalledWith('c', 'half typed');
    setDraft.mockClear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(setDraft).toHaveBeenCalledWith('c', 'half typed');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });
});
