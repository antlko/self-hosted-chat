import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../i18n';
import en from '../i18n/en.json';
import ru from '../i18n/ru.json';
import uk from '../i18n/uk.json';
import { PinPad } from './PinPad';

beforeEach(() => setDict(en, 'en'));
afterEach(cleanup);

const dots = (c: Element) => c.querySelectorAll('.pin-dot.on').length;
const click = (d: string) => fireEvent.click(screen.getByRole('button', { name: d }));
const pad = (c: Element) => c.querySelector('.pinpad') as HTMLElement;

describe('PinPad', () => {
  it('marks itself `data-ready` once the key listener is attached, and a key typed after that counts', async () => {
    const { container } = render(<PinPad onComplete={() => undefined} />);
    await waitFor(() => expect(pad(container).getAttribute('data-ready')).toBe('1'));
    fireEvent.keyDown(pad(container), { key: '4' });
    await waitFor(() => expect(dots(container)).toBe(1));
  });

  it('3x4 grid: digits 1-9, a gap, 0 and delete; every key is labelled; the grid is dir=ltr', () => {
    const { container } = render(<PinPad onComplete={() => undefined} />);
    const grid = container.querySelector('.pin-grid') as HTMLElement;
    expect(grid.getAttribute('dir')).toBe('ltr');
    expect([...grid.children].length).toBe(12);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'Delete']);
    expect(grid.children[9]!.getAttribute('aria-hidden')).toBe('true'); // the empty cell
    expect(grid.children[10]!.textContent).toBe('0');
  });

  it('clicks fill the dots; delete removes the last digit', () => {
    const { container } = render(<PinPad onComplete={() => undefined} />);
    click('4');
    click('8');
    click('2');
    expect(dots(container)).toBe(3);
    click('Delete');
    expect(dots(container)).toBe(2);
    click('Delete');
    click('Delete');
    click('Delete'); // nothing left: harmless
    expect(dots(container)).toBe(0);
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('physical digits, Backspace and Enter work', async () => {
    const done = vi.fn();
    const { container } = render(<PinPad onComplete={done} />);
    const root = pad(container);
    for (const k of ['1', '2', '3']) fireEvent.keyDown(root, { key: k });
    expect(dots(container)).toBe(3);
    fireEvent.keyDown(root, { key: 'Backspace' });
    expect(dots(container)).toBe(2);
    fireEvent.keyDown(root, { key: 'x' });
    fireEvent.keyDown(root, { key: '5', ctrlKey: true });
    expect(dots(container)).toBe(2);
    fireEvent.keyDown(root, { key: 'Enter' }); // incomplete: nothing
    expect(done).not.toHaveBeenCalled();
    for (const k of ['4', '5', '6', '7']) fireEvent.keyDown(root, { key: k });
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(done).toHaveBeenCalledWith('124567');
  });

  it('digits typed while the focus is on <body> count, but never keys meant for a text field elsewhere on the page', () => {
    const { container } = render(
      <>
        <input aria-label="name" />
        <PinPad onComplete={() => undefined} />
      </>,
    );
    fireEvent.keyDown(document.body, { key: '3' });
    expect(dots(container)).toBe(1);
    fireEvent.keyDown(screen.getByLabelText('name'), { key: '4' });
    expect(dots(container)).toBe(1);
    fireEvent.keyDown(screen.getByRole('button', { name: '5' }), { key: '5' }); // focus on a pad key counts
    expect(dots(container)).toBe(2);
  });

  it('submits at exactly 6 digits: not at 5, never a 7th', async () => {
    const done = vi.fn();
    const { container } = render(<PinPad onComplete={done} />);
    for (const d of '48291') click(d);
    expect(done).not.toHaveBeenCalled();
    expect(dots(container)).toBe(5);
    for (const d of '57') click(d); // the 6th submits; the 7th arrives while it is being handled
    expect(container.querySelector('[aria-live="polite"]')!.textContent).toContain('6 of 6 digits'); // the 7th press was ignored
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(done).toHaveBeenCalledWith('482915');
    await waitFor(() => expect(dots(container)).toBe(0));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('a wrong answer (false) clears the dots with a shake; any other answer clears without one', async () => {
    const answers = [false, undefined];
    const { container } = render(<PinPad onComplete={async () => answers.shift()} />);
    for (const d of '482915') click(d);
    await waitFor(() => expect(container.querySelector('.pin-dots.shake')).toBeTruthy());
    expect(dots(container)).toBe(0);
    await waitFor(() => expect(container.querySelector('.pin-dots.shake')).toBeNull());
    for (const d of '482915') click(d);
    await waitFor(() => expect(dots(container)).toBe(0));
    expect(container.querySelector('.pin-dots.shake')).toBeNull();
  });

  it('a rejected handler counts as wrong; disabled ignores every input', async () => {
    const { container, rerender } = render(<PinPad onComplete={async () => Promise.reject(new Error('x'))} />);
    for (const d of '482915') click(d);
    await waitFor(() => expect(container.querySelector('.pin-dots.shake')).toBeTruthy());
    const done = vi.fn();
    rerender(<PinPad onComplete={done} disabled />);
    fireEvent.keyDown(pad(container), { key: '1' });
    for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(dots(container)).toBe(0);
  });

  it('the polite live region says "n of 6 digits" in en, ru and uk', () => {
    for (const [d, l, want] of [[en, 'en', '3 of 6 digits'], [ru, 'ru', '3 из 6 цифр'], [uk, 'uk', '3 з 6 цифр']] as const) {
      setDict(d, l);
      const { container, unmount } = render(<PinPad onComplete={() => undefined} />);
      const live = container.querySelector('[aria-live="polite"]') as HTMLElement;
      expect(live.textContent).toContain(d['pin.count']!.replace('{n}', '0'));
      for (const k of ['1', '2', '3']) fireEvent.keyDown(pad(container), { key: k });
      expect(live.textContent).toContain(want);
      expect(screen.getByRole('button', { name: d['pin.delete']! })).toBeTruthy();
      unmount();
    }
  });
});
