import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import { toasts } from '../../app/toast';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { NameField } from './Settings';

const mount = (setProfile: ReturnType<typeof vi.fn>) => {
  setEngineForTests({ getProfile: async () => ({ name: 'Alice' }), setProfile } as unknown as Engine);
  const r = render(<NameField />);
  return r;
};
const field = async () => {
  const input = (await screen.findByLabelText('Name')) as HTMLInputElement;
  await waitFor(() => expect(input.value).toBe('Alice'));
  return input;
};
const saved = () => toasts.value.filter((x) => x.text === en['settings.saved']).length;

beforeEach(() => {
  setDict(en, 'en');
  toasts.value = [];
});
afterEach(cleanup);

describe('Settings name field', () => {
  it('an edited name is saved when the panel closes', async () => {
    const setProfile = vi.fn().mockResolvedValue(undefined);
    const r = mount(setProfile);
    fireEvent.input(await field(), { target: { value: 'Alicia' } });
    await screen.findByRole('button', { name: 'Save' }); // rendered: the edit is committed
    r.unmount();
    await waitFor(() => expect(setProfile).toHaveBeenCalledWith({ name: 'Alicia' }));
    await waitFor(() => expect(saved()).toBe(1));
  });

  it('Save then close right away saves once, with one "saved" toast', async () => {
    let done!: () => void;
    const setProfile = vi.fn(() => new Promise<void>((res) => (done = res))); // still in flight when the panel closes
    const r = mount(setProfile);
    const input = await field();
    fireEvent.input(input, { target: { value: 'Alicia' } });
    await screen.findByRole('button', { name: 'Save' });
    fireEvent.submit(input.closest('form')!);
    r.unmount();
    done();
    await waitFor(() => expect(saved()).toBe(1));
    await new Promise((res) => setTimeout(res, 50)); // a (wrong) second save would arrive by now
    expect(setProfile).toHaveBeenCalledTimes(1);
    expect(saved()).toBe(1);
  });

  it('a refused save on close stays silent: no "saved" toast', async () => {
    const setProfile = vi.fn().mockRejectedValue(new Error('bad'));
    const r = mount(setProfile);
    fireEvent.input(await field(), { target: { value: 'Alicia' } });
    await screen.findByRole('button', { name: 'Save' }); // rendered: the edit is committed
    r.unmount();
    await waitFor(() => expect(setProfile).toHaveBeenCalledTimes(1));
    await new Promise((res) => setTimeout(res, 20));
    expect(saved()).toBe(0);
  });
});
