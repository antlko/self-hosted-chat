import { act, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { composerPlugins, composerTakeover } from '../../ui/extensions';
import { setPicker } from '../actions/pickers';
import { registerAction, resetActionsForTests } from '../actions/registry';
import { Composer } from '../composer/Composer';
import { replies, replyOf } from '../messages/reply';

const sendText = vi.fn();
const setDraft = vi.fn();
const fine = () => vi.stubGlobal('matchMedia', () => ({ matches: true }));

beforeEach(() => {
  fine();
  sendText.mockReset().mockResolvedValue('id');
  setDraft.mockReset().mockResolvedValue(undefined);
  setEngineForTests({ sendText, setDraft } as unknown as Engine);
});
afterEach(() => {
  resetActionsForTests();
  composerPlugins.clear();
  composerTakeover.value = null;
  replies.value = {};
  setPicker('file', null);
  vi.unstubAllGlobals();
});

const mount = (initialDraft = '') => {
  render(<Composer chatId="c" initialDraft={initialDraft} onSent={() => undefined} />);
  return screen.getByLabelText('Message') as HTMLTextAreaElement;
};
const type = (box: HTMLTextAreaElement, v: string) => {
  box.value = v;
  fireEvent.input(box);
};
const withFileInput = () => {
  const el = document.createElement('input');
  const click = vi.spyOn(el, 'click');
  setPicker('file', el);
  return click;
};

describe('slash popup', () => {
  it('typing /fi shows the suggestion at once; the field becomes a combobox owning the listbox; ignoring it sends the text', () => {
    const box = mount();
    expect(screen.queryByRole('listbox')).toBeNull();
    type(box, '/fi');
    const list = screen.getByRole('listbox', { name: 'Commands' });
    const opt = screen.getByRole('option', { name: /\/file/ });
    expect(opt.getAttribute('aria-selected')).toBe('true');
    expect(box.getAttribute('role')).toBe('combobox');
    expect(box.getAttribute('aria-expanded')).toBe('true');
    expect(box.getAttribute('aria-controls')).toBe(list.id);
    expect(box.getAttribute('aria-activedescendant')).toBe(opt.id);
    expect(screen.getByText('Enter to run · Esc to send as text')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('1');
    type(box, '/fiX'); // no longer a command: ordinary text again, the field is a plain textbox
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box.getAttribute('role')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendText).toHaveBeenCalledWith('c', '/fiX');
  });

  it('on a touch device (no fine pointer) the list shows but there is no "Enter / Esc" footer', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false })); // a phone: the pointer is coarse
    const box = mount();
    type(box, '/fi');
    expect(screen.getByRole('option', { name: /\/file/ })).toBeTruthy();
    expect(screen.queryByText(/Enter/)).toBeNull();
    expect(screen.queryByText(/Esc/)).toBeNull();
  });

  it('Enter runs the highlighted command: opens the file chooser, sends NOTHING, clears the field and the draft', () => {
    const click = withFileInput();
    const box = mount();
    type(box, '/fi');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(click).toHaveBeenCalledTimes(1);
    expect(sendText).not.toHaveBeenCalled();
    expect(box.value).toBe('');
    expect(setDraft).toHaveBeenLastCalledWith('c', '');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('Esc closes the popup and the text is then sent as typed; the popup stays away for this field until it is cleared', () => {
    const click = withFileInput();
    const box = mount();
    type(box, '/fi');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    type(box, '/fil'); // still the same token: stays dismissed
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendText).toHaveBeenCalledWith('c', '/fil');
    expect(click).not.toHaveBeenCalled();
    expect(box.value).toBe('');
    type(box, '/fi'); // cleared: works again
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('a space after a partial word makes it text: Enter sends "/fi hello", nothing runs', () => {
    const click = withFileInput();
    const box = mount();
    type(box, '/fi hello');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendText).toHaveBeenCalledWith('c', '/fi hello');
    expect(click).not.toHaveBeenCalled();
  });

  it('"//x", " /file", "a /file" and an unknown /word are ordinary text', () => {
    const box = mount();
    for (const v of ['//x', ' /file', 'a /file', '/nope']) {
      type(box, v);
      expect(screen.queryByRole('listbox')).toBeNull();
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(sendText).toHaveBeenLastCalledWith('c', v.trim());
    }
  });

  it('IME: while composing, Enter / Tab / arrows / Esc neither run nor send nor dismiss', () => {
    const click = withFileInput();
    const box = mount();
    type(box, '/fi');
    fireEvent.compositionStart(box);
    for (const key of ['Enter', 'Tab', 'ArrowDown', 'Escape']) fireEvent.keyDown(box, { key });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(box, { key: 'Process', keyCode: 229 });
    expect(click).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
    expect(box.value).toBe('/fi');
    expect(screen.getByRole('listbox')).toBeTruthy(); // not dismissed
    fireEvent.compositionEnd(box);
  });

  it('Tab runs too; Shift+Enter and Shift+Tab are left alone', () => {
    const click = withFileInput();
    const box = mount();
    type(box, '/fi');
    fireEvent.keyDown(box, { key: 'Tab', shiftKey: true });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(click).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Tab' });
    expect(click).toHaveBeenCalledTimes(1);
    expect(box.value).toBe('');
  });

  it('a tap on a row runs it (no keyboard needed) and keeps the field focused (pointerdown is prevented)', () => {
    const click = withFileInput();
    const box = mount();
    type(box, '/');
    const opt = screen.getByRole('option', { name: /\/file/ });
    expect(fireEvent.pointerDown(opt)).toBe(false); // default prevented: the field keeps its focus and the keyboard
    fireEvent.click(opt);
    expect(click).toHaveBeenCalledTimes(1);
    expect(sendText).not.toHaveBeenCalled();
    expect(box.value).toBe('');
  });

  it('commands whose feature has not registered are not offered; once registered they are (reactively), with args and aliases', () => {
    const box = mount();
    type(box, '/todo');
    expect(screen.queryByRole('listbox')).toBeNull();
    const run = vi.fn();
    act(() => void registerAction({ id: 'todo', run }));
    type(box, '/checklist Groceries ');
    expect(screen.getByRole('option', { name: /\/checklist/ })).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(run).toHaveBeenCalledWith({
      chatId: 'c',
      args: 'Groceries',
      gesture: true,
    });
    expect(sendText).not.toHaveBeenCalled();
    expect(box.value).toBe('');
  });

  it('arrows move the highlight (wrapping) and Enter runs that row', () => {
    const run = vi.fn();
    registerAction({ id: 'todo', run });
    registerAction({ id: 'article', run: vi.fn() });
    const box = mount();
    type(box, '/');
    const opts = () => screen.getAllByRole('option');
    expect(opts().map((o) => o.getAttribute('data-aid'))).toEqual(['file', 'todo', 'article']);
    fireEvent.keyDown(box, { key: 'ArrowUp' }); // wraps to the last
    expect(opts()[2]!.getAttribute('aria-selected')).toBe('true');
    expect(box.getAttribute('aria-activedescendant')).toBe(opts()[2]!.id);
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(opts()[1]!.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('running a command keeps the open reply bar for whatever the action sends', () => {
    const run = vi.fn();
    registerAction({ id: 'poll', run });
    replies.value = {
      c: { ref: { id: 'm1', from: 'u2' }, name: 'Bob', snippet: 'hi' } as never,
    };
    const box = mount();
    type(box, '/vote Lunch?');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(run).toHaveBeenCalledWith({
      chatId: 'c',
      args: 'Lunch?',
      gesture: true,
    });
    expect(replyOf('c')?.ref.id).toBe('m1');
    expect(screen.getByRole('group', { name: /Bob/ })).toBeTruthy();
  });

  it('a draft that is a command is offered when the chat opens (so Enter never runs something the user cannot see)', () => {
    mount('/fi');
    expect(screen.getByRole('listbox')).toBeTruthy();
  });
});

describe('composerPlugins', () => {
  it('onKeyDown runs before Enter-to-send and can consume the key; skipped during IME; onInput and ctx helpers work; Above renders', async () => {
    const seen: string[] = [];
    let consume = true;
    const Above = ({ ctx }: { ctx: { chatId: string } }) => <i data-testid="above">{ctx.chatId}</i>;
    composerPlugins.register('x', 1, {
      onInput: (c) => void seen.push(`in:${c.el.value}`),
      onKeyDown: (e, c) => {
        seen.push(`key:${e.key}`);
        if (e.key === 'Enter' && consume) {
          c.setText('changed');
          return true;
        }
        return false;
      },
      Above,
    });
    const box = mount();
    expect(screen.getByTestId('above').textContent).toBe('c');
    type(box, 'hello');
    expect(seen).toContain('in:hello');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(sendText).not.toHaveBeenCalled();
    expect(box.value).toBe('changed');
    consume = false;
    fireEvent.compositionStart(box);
    seen.length = 0;
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(seen).toEqual([]); // not called while composing
    fireEvent.compositionEnd(box);
    await waitFor(() => {
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(sendText).toHaveBeenCalledWith('c', 'changed');
    });
  });

  it('ctx.clear empties the field and the draft', () => {
    let clear = () => undefined as void;
    composerPlugins.register('y', 1, {
      onInput: (c) => void (clear = c.clear),
    });
    const box = mount();
    type(box, 'abc');
    clear();
    expect(box.value).toBe('');
    expect(setDraft).toHaveBeenLastCalledWith('c', '');
  });
});

describe('composerTakeover', () => {
  it('replaces the pill in place for its chat (the text underneath is kept), closes itself, and gives the field back', () => {
    const box = mount('keep me');
    act(() => {
      composerTakeover.value = {
        chatId: 'c',
        render: (close) => (
          <button type="button" onClick={close}>
            Sheet
          </button>
        ),
      };
    });
    expect(screen.getByTestId('composer-takeover')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull(); // the pill is hidden (display:none), not in the a11y tree
    fireEvent.click(screen.getByRole('button', { name: 'Sheet' }));
    expect(composerTakeover.value).toBeNull();
    expect(screen.queryByTestId('composer-takeover')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box);
    expect(box.value).toBe('keep me');
    expect(document.activeElement).toBe(box); // desktop: focus returns
  });

  it('a submit button or Enter inside the sheet never sends the hidden message text', () => {
    const box = mount('keep me');
    act(() => {
      composerTakeover.value = {
        chatId: 'c',
        render: () => <button>Save</button>,
      }; // a default (submit) button
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(sendText).not.toHaveBeenCalled();
    expect(box.value).toBe('keep me');
  });

  it('is ignored by composers of other chats', () => {
    mount();
    act(() => {
      composerTakeover.value = { chatId: 'other', render: () => <i>Sheet</i> };
    });
    expect(screen.queryByTestId('composer-takeover')).toBeNull();
  });

  it('a stale close() does not close a newer takeover', () => {
    mount();
    let first: () => void = () => undefined;
    act(() => {
      composerTakeover.value = {
        chatId: 'c',
        render: (close) => ((first = close), (<i>One</i>)),
      };
    });
    act(() => {
      composerTakeover.value = { chatId: 'c', render: () => <i>Two</i> };
    });
    first();
    expect(screen.getByText('Two')).toBeTruthy();
  });
});
