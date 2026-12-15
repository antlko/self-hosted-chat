import { fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { autogrow, isEnterSend } from './autogrow';
import { Composer } from './Composer';
import { EngineError } from '../../engine';
import { MAX_BODY_BYTES, textBodyBytes } from '../../engine';

describe('autogrow', () => {
  it('sets the height to the content height and caps it, scrolling beyond the cap', () => {
    const el = document.createElement('textarea');
    expect(autogrow(el, 200, () => 80)).toBe(80);
    expect(el.style.blockSize).toBe('80px');
    expect(el.style.overflowY).toBe('hidden');
    expect(autogrow(el, 200, () => 500)).toBe(200);
    expect(el.style.blockSize).toBe('200px');
    expect(el.style.overflowY).toBe('auto');
    expect(autogrow(el, 200, () => 40)).toBe(40); // shrinks again
  });
});

describe('isEnterSend', () => {
  const enter = { key: 'Enter', shiftKey: false };
  it('sends with a fine pointer', () => expect(isEnterSend(enter, true)).toBe(true));
  it('inserts a newline on touch', () => expect(isEnterSend(enter, false)).toBe(false));
  it('never sends with Shift', () => expect(isEnterSend({ ...enter, shiftKey: true }, true)).toBe(false));
  it('respects IME composition', () => {
    expect(isEnterSend({ ...enter, isComposing: true }, true)).toBe(false);
    expect(isEnterSend({ ...enter, keyCode: 229 }, true)).toBe(false);
    expect(isEnterSend(enter, true, true)).toBe(false);
  });
});

describe('Composer', () => {
  afterEach(() => vi.unstubAllGlobals());
  const mk = () => {
    const sendText = vi.fn().mockResolvedValue('id');
    setEngineForTests({ sendText, setDraft: vi.fn().mockResolvedValue(undefined) } as unknown as Engine);
    return sendText;
  };
  it('Enter sends and clears with a fine pointer; the send button appears only with text', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const sendText = mk();
    const onSent = vi.fn();
    render(<Composer chatId="c" initialDraft="" onSent={onSent} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    box.value = 'hello';
    fireEvent.input(box);
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendText).toHaveBeenCalledWith('c', 'hello');
    expect(box.value).toBe('');
    expect(onSent).toHaveBeenCalled();
  });
  it('Enter does not send on touch devices', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const sendText = mk();
    render(<Composer chatId="c" initialDraft="x" onSent={() => undefined} />);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(sendText).not.toHaveBeenCalled();
  });
  it('does not send while composing (IME)', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const sendText = mk();
    render(<Composer chatId="c" initialDraft="x" onSent={() => undefined} />);
    const box = screen.getByRole('textbox');
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendText).not.toHaveBeenCalled();
  });
  it('focuses the field when the chat opens with a fine pointer (caret after the draft)', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    mk();
    render(<Composer chatId="c" initialDraft="abc" onSent={() => undefined} focusOnOpen />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe(3);
  });
  it('does not focus on touch devices (the keyboard would pop up) nor while the chat is covered', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    mk();
    const a = render(<Composer chatId="c" initialDraft="" onSent={() => undefined} focusOnOpen />);
    expect(document.activeElement).not.toBe(screen.getByRole('textbox'));
    a.unmount();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    render(<Composer chatId="c" initialDraft="" onSent={() => undefined} focusOnOpen={false} />);
    expect(document.activeElement).not.toBe(screen.getByRole('textbox'));
  });

  describe('size limit', () => {
    // 3 bytes per character: 18k chars = 54 kB (90 % of the cap), 21k chars = 63 kB (over)
    const near = '\u0436'.repeat(9000); // 2 bytes each: 18 kB: short of the meter
    const warn = '\u20AC'.repeat(17000); // 3 bytes each: 51 kB: meter, not over
    const over = '\u20AC'.repeat(21000);
    it('measures like the engine and skips short text', () => {
      expect(textBodyBytes('abc')).toBe(new TextEncoder().encode('{"v":1,"t":"text","text":"abc"}').length);
      expect(textBodyBytes(over)).toBeGreaterThan(MAX_BODY_BYTES);
      expect(textBodyBytes(warn)).toBeLessThan(MAX_BODY_BYTES);
    });
    it('shows no counter for short or mid-size text, a counter near the cap, and blocks Send over it', async () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      const sendText = mk();
      render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
      const box = screen.getByRole('textbox') as HTMLTextAreaElement;
      box.value = near;
      fireEvent.input(box);
      expect(screen.queryByTestId('size-meter')).toBeNull();
      box.value = warn;
      fireEvent.input(box);
      const meter = await screen.findByTestId('size-meter');
      expect(meter.className).not.toContain('over');
      box.value = over;
      fireEvent.input(box);
      await vi.waitFor(() => expect(screen.getByTestId('size-meter').className).toContain('over'));
      expect(screen.getByTestId('size-meter').textContent).toContain('too long');
      expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(sendText).not.toHaveBeenCalled();
      expect(box.value).toBe(over); // never lost
    });
    it('MESSAGE_TOO_LARGE from the engine restores the text', async () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      const sendText = vi.fn().mockRejectedValue(new EngineError('MESSAGE_TOO_LARGE'));
      setEngineForTests({ sendText, setDraft: vi.fn().mockResolvedValue(undefined) } as unknown as Engine);
      render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
      const box = screen.getByRole('textbox') as HTMLTextAreaElement;
      box.value = 'hi';
      fireEvent.input(box);
      fireEvent.keyDown(box, { key: 'Enter' });
      await vi.waitFor(() => expect(box.value).toBe('hi'));
    });
  });
});
