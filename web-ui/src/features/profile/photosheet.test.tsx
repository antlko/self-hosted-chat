import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ownProfile } from '../../app/profile';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { PhotoControl } from './PhotoControl';

const setProfile = vi.fn(async () => undefined);
beforeEach(() => {
  setDict(en, 'en');
  initOverlays();
  setProfile.mockClear();
  setEngineForTests({ me: { userId: 'u', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) }, getProfile: async () => ({ name: 'Ann', avatar: 'x' }), setProfile } as unknown as Engine);
});
afterEach(() => {
  overlays.value = [];
  ownProfile.value = null;
  cleanup();
});

const open = () =>
  render(
    <>
      <PhotoControl size={96} actions />
      <OverlayHost />
    </>,
  );

describe('PhotoControl: the Edit photo sheet', () => {
  it('the avatar opens a sheet with Choose and Colour photo rows, no Remove without a photo; Escape closes it', async () => {
    ownProfile.value = { name: 'Ann' };
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Edit photo' }));
    const dlg = await screen.findByRole('dialog', { name: 'Edit photo' });
    expect(dlg.textContent).toContain('Choose photo');
    expect(dlg.textContent).toContain('Colour photo');
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(overlays.value.length).toBe(0));
  });

  it('with a photo the danger row Remove photo shows and removes it after the sheet has closed', async () => {
    ownProfile.value = { name: 'Ann', avatar: 'x' };
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Edit photo' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove photo' }));
    await waitFor(() => expect(setProfile).toHaveBeenCalledWith({ name: 'Ann', avatar: '' }));
  });

  it('Choose photo opens the system picker', async () => {
    ownProfile.value = { name: 'Ann' };
    const { container } = open();
    const click = vi.spyOn(container.querySelector('input[type=file]') as HTMLInputElement, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Edit photo' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose photo' }));
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('without `actions` a tap goes straight to the picker (the side menu)', () => {
    ownProfile.value = { name: 'Ann' };
    const { container } = render(<PhotoControl size={64} />);
    const click = vi.spyOn(container.querySelector('input[type=file]') as HTMLInputElement, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Add photo' }));
    expect(click).toHaveBeenCalledTimes(1);
  });
});
