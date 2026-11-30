import { describe, expect, it } from 'vitest';
import type { ChatSummary, MemberView } from '../engine';
import { mergeChats } from './state';

const photo = (seed: string): string => `/9j/${seed.repeat(400)}`;

function member(avatar?: string): MemberView {
  return { userId: 'u2', name: 'Bob', trust: 'verified', left: false, keyChanged: false, newMemberPending: false, role: 'member', avatar } as unknown as MemberView;
}

function chat(avatar: string | undefined, memberAvatar?: string): ChatSummary {
  return {
    chatId: 'avatar-sig-chat', state: 'active', archived: false, title: 'Bob', name: 'Bob', unread: 0, lastActivityTs: 1, waitingForJoin: false,
    blockedBy: [], draft: '', syncStalled: false, role: 'member', lastMessage: null, members: [member(memberAvatar)], avatar,
  } as unknown as ChatSummary;
}

describe('mergeChats avatar signature', () => {
  it('returns a new object when only the chat avatar changes', () => {
    const a = chat(undefined);
    const first = mergeChats([], [a])[0]!;
    expect(mergeChats([first], [chat(undefined)])[0]).toBe(first);
    const withPhoto = mergeChats([first], [chat(photo('a'))])[0]!;
    expect(withPhoto).not.toBe(first);
    const changed = mergeChats([withPhoto], [chat(photo('b'))])[0]!;
    expect(changed).not.toBe(withPhoto);
    expect(mergeChats([changed], [chat(photo('b'))])[0]).toBe(changed);
  });

  it('returns a new object when only a member avatar changes', () => {
    const first = mergeChats([], [chat(undefined, undefined)])[0]!;
    const next = mergeChats([first], [chat(undefined, photo('c'))])[0]!;
    expect(next).not.toBe(first);
  });
});
