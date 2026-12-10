import { describe, expect, it } from 'vitest';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import type { ChatSummary } from '../../engine';
import { previewOf } from './ChatRow';

const chat = (outgoing: boolean) => ({ waitingForJoin: false, lastMessage: { kind: 'wallpaper', preview: '', ts: 1, outgoing } }) as unknown as ChatSummary;

describe('chat list preview of a background change', () => {
  it('reads like a message: "Chat background changed" from the other person, "You changed ..." from me', () => {
    setDict(en, 'en');
    expect(previewOf(chat(false))).toBe('Chat background changed');
    expect(previewOf(chat(true))).toBe('You changed the chat background');
  });
});
