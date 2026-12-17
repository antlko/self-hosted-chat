import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { entry, setEngineForTests } from '../../app/state';
import { type Engine, EngineError } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Onboarding } from './Onboarding';
import { MainPage } from './MainPage';
import { REPO_URL, SELFHOST_URL } from './links';
import { navigate, path } from '../../app/router';

type Mode = 'open' | 'invite' | 'closed';
let mode: Mode | Error;
const onboard = vi.fn(async () => ({ userId: 'u', role: 'user' as const }));

beforeEach(() => {
  setDict(en, 'en');
  localStorage.clear();
  mode = 'invite';
  onboard.mockClear();
  setEngineForTests({
    movePending: async () => false,
    previewInvite: async () => undefined,
    registrationMode: async () => {
      if (mode instanceof Error) throw mode;
      return mode;
    },
    onboard,
  } as unknown as Engine);
  entry.value = { kind: 'none', value: '' };
});
afterEach(cleanup);

const start = () => fireEvent.click(screen.getByRole('button', { name: 'Start' }));

describe('landing page', () => {
  it('one clear Start button, the language switch and the existing-account links', () => {
    render(<Onboarding />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Private chat. Yours alone.');
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
    expect(screen.getByRole('group', { name: /Language/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Move from another phone' })).toBeTruthy();
    expect(screen.queryByLabelText('Invite link')).toBeNull(); // nothing is asked before Start
  });

  it('invite-only server: Start asks for the invite link or code', async () => {
    render(<Onboarding />);
    start();
    await screen.findByRole('heading', { name: 'Join by invitation' });
    expect(screen.getByLabelText('Invite link')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByRole('button', { name: 'Start' });
  });

  it('open server: Start asks for a name and registers without an invite', async () => {
    mode = 'open';
    render(<Onboarding />);
    start();
    await screen.findByRole('heading', { name: 'Create your account' });
    fireEvent.input(screen.getByLabelText('Your name'), { target: { value: ' Mia ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(onboard).toHaveBeenCalledWith({ open: true, displayName: 'Mia' }));
  });

  it('closed server: says so plainly and offers no way to register', async () => {
    mode = 'closed';
    render(<Onboarding />);
    start();
    await screen.findByRole('heading', { name: 'Registration is closed' });
    expect(screen.queryByLabelText('Invite link')).toBeNull();
    expect(screen.queryByLabelText('Your name')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByRole('button', { name: 'Start' });
  });

  it('no connection: stays on the landing page with a calm message and can retry', async () => {
    mode = new EngineError('OFFLINE');
    render(<Onboarding />);
    start();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('No connection'));
    mode = 'open';
    start();
    await screen.findByRole('heading', { name: 'Create your account' });
  });
});

describe('self-hosting and project links', () => {
  const selfhost = () => screen.getByRole('link', { name: 'Host your own server' }) as HTMLAnchorElement;
  it('landing: a faded self-host button under Start and a GitHub link in the footer, both opening safely in a new tab', () => {
    render(<Onboarding />);
    expect(selfhost().getAttribute('href')).toBe(SELFHOST_URL);
    expect(selfhost().className).toContain('lp-selfhost');
    const gh = screen.getByRole('link', { name: /GitHub/ }) as HTMLAnchorElement;
    expect(gh.getAttribute('href')).toBe(REPO_URL);
    for (const a of [selfhost(), gh]) expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByText(/self-hosted/)).toBeTruthy();
  });
  it('invite-only and closed steps offer it too', async () => {
    render(<Onboarding />);
    start();
    await screen.findByRole('heading', { name: 'Join by invitation' });
    expect(selfhost()).toBeTruthy();
    cleanup();
    mode = 'closed';
    render(<Onboarding />);
    start();
    await screen.findByRole('heading', { name: 'Registration is closed' });
    expect(selfhost()).toBeTruthy();
  });
});

describe('/main for someone with an account', () => {
  it('shows the page with "Open chat" instead of Start, no account links, and the button returns to the app', () => {
    navigate('/main', { replace: true });
    render(<MainPage />);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move from another phone' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Host your own server' })).toBeNull();
    expect(screen.getByRole('link', { name: /GitHub/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(path.value).toBe('/');
  });
});

