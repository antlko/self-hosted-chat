import { cleanup, render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { chats, lockCleanup } from '../../app/state';
import type { ChatSummary } from '../../engine';
import { ChatList } from './ChatList';

const chat = (i: number, ts: number): ChatSummary => ({ chatId: 'c' + i, kind: 'direct', state: 'active', name: null, title: 'C' + i, role: 'admin', unread: 0, lastActivityTs: ts, lastMessage: null, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false });

describe('chat list FLIP', () => {
  it('reads the layout of at most the first rows, however long the list is, and still animates a move at the top', async () => {
    lockCleanup();
    let reads = 0;
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { reads++; return this.parentElement ? [...this.parentElement.children].indexOf(this) * 72 : 0; } });
    const N = 300;
    const rows = Array.from({ length: N }, (_, i) => chat(i, N - i));
    chats.value = rows;
    render(<ChatList />);
    reads = 0;
    chats.value = [rows[5]!, ...rows.filter((_, i) => i !== 5)]; // chat 5 jumps to the top
    await new Promise((r) => setTimeout(r, 30));
    expect(document.querySelectorAll('li[data-id]').length).toBe(N);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(2 * 40);
    expect((document.querySelector('li[data-id="c5"]') as HTMLElement).style.transition).toContain('transform');
    // Unmount now and let preact's deferred effect flush (RAF or a 100 ms timer) run while jsdom is still alive. On a slow runner it fired
    // after the environment was torn down ("removeEventListener is not defined") and failed the whole run as an unhandled error.
    cleanup();
    await new Promise((r) => setTimeout(r, 150));
  });
});
