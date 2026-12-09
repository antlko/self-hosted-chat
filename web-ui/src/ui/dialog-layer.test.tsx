import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { path } from '../app/router';
import { OverlayHost, initOverlays, openOverlay, overlays } from './overlays';
import { Screen } from './Screen';

beforeEach(() => {
  initOverlays();
  history.replaceState({ depth: 0 }, '', '/');
});
afterEach(() => {
  cleanup();
  overlays.value = [];
  vi.unstubAllGlobals();
});

describe("overlay kind 'dialog'", () => {
  const open = (onClose = vi.fn()) => {
    render(<OverlayHost />);
    act(() => void openOverlay({ id: 'd', kind: 'dialog', label: 'Confirm', onClose, render: (close) => <div><p>Sure?</p><button type="button" onClick={close}>Cancel</button></div> }));
    return onClose;
  };

  it('is a card in a dimmed layer; a backdrop click closes it, a click in the card does not', async () => {
    const onClose = open();
    const layer = screen.getByRole('dialog', { name: 'Confirm' });
    expect(layer.className).toContain('dialog');
    expect(layer.querySelector('.dlg-card')).not.toBeNull();
    expect(layer.getAttribute('aria-modal')).toBe('true');
    fireEvent.pointerDown(screen.getByText('Sure?'));
    fireEvent.click(screen.getByText('Sure?'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(layer);
    fireEvent.click(layer);
    await waitFor(() => expect(overlays.value).toHaveLength(0)); // closes through history.back() (popstate)
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a drag that starts inside the card and ends on the backdrop does not close it', () => {
    open();
    const layer = screen.getByRole('dialog', { name: 'Confirm' });
    fireEvent.pointerDown(screen.getByText('Sure?'));
    fireEvent.click(layer); // the click's target is the common ancestor
    expect(overlays.value).toHaveLength(1);
  });

  it('a full-screen layer has no card and ignores backdrop clicks', () => {
    render(<OverlayHost />);
    act(() => void openOverlay({ id: 'f', label: 'Full', render: () => <p>viewer</p> }));
    const layer = screen.getByRole('dialog', { name: 'Full' });
    expect(layer.querySelector('.dlg-card')).toBeNull();
    fireEvent.pointerDown(layer);
    fireEvent.click(layer);
    expect(overlays.value).toHaveLength(1);
  });
});

describe('side panel (Screen)', () => {
  const setup = (wide: boolean) => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('min-width: 768px') ? wide : false, addEventListener() {}, removeEventListener() {} }));
    history.pushState({ depth: 1 }, '', '/settings');
    path.value = '/settings';
    const onChat = vi.fn();
    render(
      <>
        <main class="main"><button type="button" onClick={onChat}>chat thing</button></main>
        <Screen title="Panel" back="/"><button type="button">inside</button></Screen>
      </>,
    );
    return onChat;
  };

  it('wide: a click on the chat closes the panel (history back) and is not delivered to what was clicked', async () => {
    const onChat = setup(true);
    const back = vi.spyOn(history, 'back');
    fireEvent.click(screen.getByText('inside'));
    expect(back).not.toHaveBeenCalled(); // clicks in the panel are normal
    fireEvent.click(screen.getByText('chat thing'));
    expect(back).toHaveBeenCalledTimes(1);
    expect(onChat).not.toHaveBeenCalled();
  });

  it('phone width: the click is delivered normally and the screen stays', () => {
    const onChat = setup(false);
    const back = vi.spyOn(history, 'back');
    fireEvent.click(screen.getByText('chat thing'));
    expect(onChat).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
  });

  it('wide: a panel that is already sliding out (.leaving) does not swallow the click', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('min-width: 768px'), addEventListener() {}, removeEventListener() {} }));
    const onChat = vi.fn();
    render(
      <>
        <main class="main"><button type="button" onClick={onChat}>chat thing</button></main>
        <div class="screen leaving"><Screen title="Panel" back="/">x</Screen></div>
      </>,
    );
    const back = vi.spyOn(history, 'back');
    fireEvent.click(screen.getByText('chat thing'));
    expect(onChat).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
  });

  it('wide: while a dialog layer is open a click on the chat does not close the panel', () => {
    setup(true);
    const back = vi.spyOn(history, 'back');
    overlays.value = [{ id: 'x', label: 'x', render: () => null }];
    fireEvent.click(screen.getByText('chat thing'));
    expect(back).not.toHaveBeenCalled();
  });
});
