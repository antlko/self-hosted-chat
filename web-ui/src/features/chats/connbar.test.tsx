import { act, fireEvent, render, screen } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { connection, connectionDiag, setEngineForTests } from '../../app/state';
import { setDict } from '../../i18n';
import { ConnBar, isUnreachable } from './ConnBar';

const retryConnection = vi.fn();
const reconnect = vi.fn();
const diag = (failures: number): void => {
  connectionDiag.value = { failures, lastFailure: failures ? 'socket' : null };
};

beforeEach(() => {
  setDict({});
  retryConnection.mockClear();
  reconnect.mockClear();
  setEngineForTests({ retryConnection, reconnect } as never);
  connection.value = 'connecting';
  diag(0);
});

describe('connection strip', () => {
  it('one failure still says nothing special; two in a row say it calmly with "Try again"', () => {
    diag(1);
    const r = render(<ConnBar offline />);
    expect(r.container.textContent).toBe('');
    act(() => diag(2));
    expect(screen.getByRole('status').textContent).toContain("Can't reach the server. Check the network.");
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('"Try again" connects now, shows "Connecting" until the next failure, then offers the button again', () => {
    diag(3);
    render(<ConnBar offline />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retryConnection).toHaveBeenCalledTimes(1);
    expect(reconnect).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Connecting');
    act(() => diag(4));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('falls back to the normal reconnect path on an engine without retryConnection', () => {
    setEngineForTests({ reconnect } as never);
    diag(2);
    render(<ConnBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('gone when connected; plain "Waiting for network" only where asked (the list), without a button', () => {
    connection.value = 'waiting';
    const a = render(<ConnBar offline />);
    expect(a.container.textContent).toBe('Waiting for network');
    expect(a.container.querySelector('button')).toBeNull();
    a.unmount();
    const b = render(<ConnBar />);
    expect(b.container.textContent).toBe('');
    b.unmount();
    diag(5);
    connection.value = 'connected';
    expect(isUnreachable()).toBe(false);
    expect(render(<ConnBar offline />).container.textContent).toBe('');
  });
});
