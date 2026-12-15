import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogAction } from './Dialog';
import { openConfirm } from './confirm';
import { OverlayHost, initOverlays, openOverlay, overlays } from './overlays';

beforeEach(() => {
  initOverlays();
  history.replaceState({ depth: 0 }, '', '/');
});
afterEach(() => {
  cleanup();
  overlays.value = [];
  document.querySelectorAll('.dlg-ghost').forEach((n) => n.remove());
  vi.unstubAllGlobals();
});

describe('shared Dialog', () => {
  const open = (focus?: 'cancel' | 'first') => {
    render(<OverlayHost />);
    const onYes = vi.fn();
    act(() => void openOverlay({
      id: 'x',
      kind: 'dialog',
      label: 'Sure?',
      render: (close) => (
        <Dialog tone="danger" title="Sure?" description="It is gone." hint="3 selected" note="Files too." focus={focus} onCancel={close}>
          <DialogAction tone="danger" label="Do it" sub="For everyone" onClick={onYes} />
        </Dialog>
      ),
    }));
    return onYes;
  };

  it('renders title, description, hint, note, an action row named by its label and described by its sublabel', () => {
    open();
    const dlg = screen.getByRole('dialog', { name: 'Sure?' });
    expect(dlg.querySelector('.dlg-badge')).not.toBeNull();
    expect(dlg.textContent).toContain('It is gone.');
    expect(dlg.textContent).toContain('3 selected');
    expect(dlg.textContent).toContain('Files too.');
    const row = screen.getByRole('button', { name: 'Do it' });
    expect(row.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(row.getAttribute('aria-describedby')!)!.textContent).toBe('For everyone');
  });

  it('the quiet Cancel has the focus first, never the destructive row', async () => {
    open();
    await waitFor(() => expect(document.activeElement?.className).toContain('dlg-cancel'));
  });

  it('focus="first" starts on the first action row', async () => {
    open('first');
    await waitFor(() => expect(document.activeElement?.className).toContain('dlg-act'));
  });

  it('Cancel and Escape close the dialog', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(overlays.value).toHaveLength(0));
    act(() => void openOverlay({ id: 'y', kind: 'dialog', label: 'Again', render: (close) => <Dialog title="Again" onCancel={close} /> }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Again' }), { key: 'Escape' });
    await waitFor(() => expect(overlays.value).toHaveLength(0));
  });

  it('a closing dialog leaves an inert, unannounced copy that animates out; none under reduced motion', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(overlays.value).toHaveLength(0));
    const ghost = document.querySelector('.dlg-ghost');
    expect(ghost).not.toBeNull();
    expect(ghost!.querySelector('[role="dialog"]')).toBeNull();
    expect(ghost!.hasAttribute('inert')).toBe(true);
    ghost!.remove();
    cleanup();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(overlays.value).toHaveLength(0));
    expect(document.querySelector('.dlg-ghost')).toBeNull();
  });
});

describe('openConfirm', () => {
  it('runs the action, then closes and calls `after` once the layer is gone', async () => {
    render(<OverlayHost />);
    const run = vi.fn(async () => undefined);
    const after = vi.fn();
    act(() => openConfirm({ id: 'c', title: 'Leave?', action: 'Leave', run, after }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(overlays.value).toHaveLength(0));
    expect(run).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('a failing action keeps the dialog open with the error text and no `after`', async () => {
    render(<OverlayHost />);
    const after = vi.fn();
    act(() => openConfirm({ id: 'c', title: 'Leave?', action: 'Leave', run: () => Promise.reject(new Error('x')), errorText: 'Failed', after }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await screen.findByText('Failed');
    expect(overlays.value).toHaveLength(1);
    expect(after).not.toHaveBeenCalled();
  });

  it('Esc while the action is in flight: `after` still runs once the action completes', async () => {
    render(<OverlayHost />);
    let finish!: () => void;
    const run = () => new Promise<void>((res) => (finish = res));
    const after = vi.fn();
    act(() => openConfirm({ id: 'c', title: 'Leave?', action: 'Leave', run, after }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(overlays.value).toHaveLength(0));
    expect(after).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(after).toHaveBeenCalledTimes(1);
  });
});
