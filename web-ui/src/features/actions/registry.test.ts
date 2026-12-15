import { afterEach, describe, expect, it, vi } from 'vitest';
import { chats } from '../../app/state';
import { pickFiles, setPicker } from './pickers';
import { availableActions, availableCommands, registerAction, resetActionsForTests } from './registry';

afterEach(() => {
  resetActionsForTests();
  chats.value = [];
  vi.unstubAllGlobals();
});

const ids = (c = 'c1') => availableActions(c).map((a) => a.id);

describe('action registry', () => {
  it('ships Photo and File; Checklist, Poll, Article exist but stay hidden until a feature registers their run; Direct transfer needs a peer', () => {
    expect(ids()).toEqual(['photo', 'file']);
    expect(availableCommands('c1').map((a) => a.cmd)).toEqual(['file']);
  });

  it('Direct transfer appears in an active 1:1 chat with WebRTC only', () => {
    vi.stubGlobal('RTCPeerConnection', class {});
    const chat = (o: object) =>
      ({
        chatId: 'c1',
        kind: 'direct',
        state: 'active',
        blockedBy: [],
        members: [
          { userId: 'me', self: true },
          { userId: 'u2', self: false },
        ],
        ...o,
      }) as never;
    chats.value = [chat({})];
    expect(ids()).toEqual(['photo', 'file', 'transfer']);
    chats.value = [chat({ blockedBy: ['u2'] })];
    expect(ids()).not.toContain('transfer');
    chats.value = [chat({ kind: 'group' })];
    expect(ids()).not.toContain('transfer');
    chats.value = [chat({ state: 'left' })];
    expect(ids()).not.toContain('transfer');
    chats.value = [chat({})];
    vi.stubGlobal('RTCPeerConnection', undefined);
    expect(ids()).not.toContain('transfer');
  });

  it('a later feature completes a built-in row with a run (no edit of the registry) and the row appears in order, with its command and aliases', () => {
    const run = vi.fn();
    const off = registerAction({ id: 'todo', run });
    expect(ids()).toEqual(['photo', 'file', 'todo']);
    const todo = availableCommands('c1').find((a) => a.id === 'todo')!;
    expect([todo.cmd, ...(todo.aliases ?? [])]).toEqual(['todo', 'checklist']);
    todo.run!({ chatId: 'c1', args: 'x', gesture: true });
    expect(run).toHaveBeenCalledWith({
      chatId: 'c1',
      args: 'x',
      gesture: true,
    });
    off();
    expect(ids()).toEqual(['photo', 'file']);
  });

  it('its own available() hides a row per chat; unregistering restores the previous row', () => {
    const off1 = registerAction({
      id: 'poll',
      run: vi.fn(),
      available: (c) => c === 'group',
    });
    expect(ids('c1')).not.toContain('poll');
    expect(ids('group')).toContain('poll');
    const off2 = registerAction({ id: 'poll', labelKey: 'x' });
    off1(); // stale: the row was replaced since, so this must not clobber it
    expect(ids('group')).toContain('poll');
    off2();
    expect(ids('group')).toContain('poll');
  });

  it('a feature can add a brand new row', () => {
    registerAction({
      id: 'demo',
      cmd: 'demo',
      order: 5,
      tone: 'red',
      icon: () => null,
      labelKey: 'x',
      run: vi.fn(),
    });
    expect(ids()[0]).toBe('demo');
  });

  it('file rows open the registered hidden inputs (click inside the call), and do nothing when there is none', () => {
    const el = document.createElement('input');
    const click = vi.spyOn(el, 'click');
    setPicker('file', el);
    availableActions('c1').find((a) => a.id === 'file')!.run!({
      chatId: 'c1',
      args: '',
      gesture: true,
    });
    expect(click).toHaveBeenCalledTimes(1);
    setPicker('file', null);
    expect(() => pickFiles('file')).not.toThrow();
    expect(click).toHaveBeenCalledTimes(1);
  });
});
