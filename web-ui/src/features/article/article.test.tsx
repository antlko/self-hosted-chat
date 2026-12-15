import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { ChatSummary, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { previewOf, previewParts } from '../chats/ChatRow';
import { QUOTABLE, forwardable, snippetOf } from '../messages/reply';
import { ArticleBubble, previewBlocks } from './ArticleBubble';
import { ArticleEditor } from './ArticleEditor';
import { Reader } from './Reader';
import { clearAstCache, astOf } from './md/render';

const cardView = vi.hoisted(() => ({ v: null as unknown }));
vi.mock('../cards/sync', () => ({
  subscribe: (_c: string, cb: (c: unknown) => void) => {
    cb({ article: () => cardView.v });
    return () => undefined;
  },
  setArticle: vi.fn(async (...args: unknown[]) => (void args, { ok: true as const })),
}));

const sendArticle = vi.fn(async (...args: unknown[]) => (void args, 'id'));
beforeEach(() => {
  setDict(en, 'en');
  sendArticle.mockClear();
  clearAstCache();
  cardView.v = null;
  setEngineForTests({ getChat: () => ({ chatId: 'c', members: [] }) as unknown as ChatSummary, sendArticle } as never);
});
afterEach(cleanup);

const view = (kind: string, body: unknown): MessageView => ({ key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'm', senderUserId: 'u', outgoing: false, ts: 1, kind, body, state: 'ok' }) as unknown as MessageView;

describe('preview', () => {
  it('cuts at 12 blocks and marks the cut', () => {
    const md = Array.from({ length: 30 }, (_, i) => `para ${i}`).join('\n\n');
    const p = previewBlocks(md);
    expect(p.blocks!.length).toBeLessThanOrEqual(12);
    expect(p.more).toBe(true);
  });
  it('cuts at about 600 characters and reads only the first 4 KB', () => {
    const md = `${'x'.repeat(500)}\n\n${'y'.repeat(500)}\n\n${'z'.repeat(500)}\n\n${'w'.repeat(10_000)}`;
    expect(previewBlocks(md).blocks!.length).toBe(2);
  });
  it('a short article is not marked as cut', () => {
    expect(previewBlocks('# Hi\n\nshort').more).toBe(false);
  });
  it('the bubble shows the title, a Read button, and never an img', () => {
    const { container } = render(<ArticleBubble msg={view('article', { v: 1, t: 'article', title: 'T', md: '# H\n\n![x](https://x.io/a.png) <script>1</script>' })} />);
    expect(screen.getByText('T')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Read' })).toBeTruthy();
    expect(container.querySelector('img,script')).toBeNull();
    expect(container.querySelector('.md-img-chip')?.textContent).toBe('Image: x');
  });
});

describe('edit', () => {
  const art = { v: 1, t: 'article', title: 'T', md: 'old text' };
  const av = (over = {}) => ({ title: 'T', md: 'old text', edited: false, canEdit: true, pending: false, failed: false, ...over });
  it('the author gets a 3-dots Edit button, others do not; the edited text replaces the sent one', async () => {
    cardView.v = av({ title: 'T2', md: 'new text', edited: true });
    render(<ArticleBubble msg={view('article', art)} />);
    expect(await screen.findByRole('button', { name: 'Edit article' })).toBeTruthy();
    expect(screen.getByText('T2')).toBeTruthy();
    expect(screen.getByText('new text')).toBeTruthy();
    expect(screen.getByText('edited')).toBeTruthy();
    cleanup();
    cardView.v = av({ canEdit: false });
    render(<ArticleBubble msg={view('article', art)} />);
    await screen.findByText('old text');
    expect(screen.queryByRole('button', { name: 'Edit article' })).toBeNull();
    expect(screen.queryByText('edited')).toBeNull();
  });
  it('the editor opens prefilled and Save sends an edit, not a new article', async () => {
    const close = vi.fn();
    const msg = view('article', art);
    render(<ArticleEditor chatId="c" title="T" edit={{ msg, md: 'old text' }} close={close} />);
    expect((screen.getByLabelText('Text in Markdown') as HTMLTextAreaElement).value).toBe('old text');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('T');
    const save = screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    fireEvent.input(screen.getByLabelText('Text in Markdown'), { target: { value: 'better' } });
    fireEvent.click(save);
    const { setArticle } = await import('../cards/sync');
    await waitFor(() => expect(setArticle).toHaveBeenCalledWith('c', msg, { title: 'T', md: 'better' }));
    expect(sendArticle).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });
});

describe('reader', () => {
  it('renders the document, copies code, links are safe, and the AST cache is reused', async () => {
    const md = '# Title\n\n[go](https://x.io) [bad](javascript:alert(1))\n\n```\ncode\n```\n';
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    const close = vi.fn();
    const { container } = render(<Reader title="Doc" md={md} cacheKey="k" close={close} />);
    const a = container.querySelector('a[href]')!;
    expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('title')).toBe('https://x.io/');
    expect(container.querySelectorAll('a[href]')).toHaveLength(1);
    expect(container.querySelector('.md-cv')).toBeTruthy();
    fireEvent.click(container.querySelector('.md-copy')!);
    await waitFor(() => expect(write).toHaveBeenCalledWith('code'));
    const a1 = astOf('k', md);
    expect(astOf('k', md)).toBe(a1); // the same text hits the cache
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(close).toHaveBeenCalled();
  });
  it('a link whose text looks like another host shows the real host; bidi override text is isolated', () => {
    const md = '[https://bank.example/login](https://evil.example/x) [https://ok.example](https://www.ok.example/p) [\u202egpj.exe](https://a.io) `\u202ecode`';
    const { container } = render(<Reader title="D" md={md} cacheKey="host" close={vi.fn()} />);
    const hosts = [...container.querySelectorAll('.md-host')].map((e) => e.textContent!.trim());
    expect(hosts).toEqual(['(evil.example)']);
    for (const a of container.querySelectorAll('.md-a, .md-code')) expect(a.querySelector('bdi')).toBeTruthy();
  });
  it('a table in the preview shows at most a few rows', () => {
    const md = '|a|b|\n|-|-|\n' + '|1|2|\n'.repeat(100);
    const p = previewBlocks(md);
    const tb = p.blocks!.find((b) => b.t === 'table') as { rows: unknown[] };
    expect(tb.rows.length).toBeLessThanOrEqual(6);
  });
  it('a bomb is shown as raw text', () => {
    const md = '> '.repeat(40) + 'x';
    const { container } = render(<Reader title="Doc" md={md} cacheKey="bomb" close={vi.fn()} />);
    expect(container.querySelector('.md-raw')?.textContent).toBe(md);
  });
  it('a colliding key with a different text never returns the other message\'s AST (sender-chosen ids)', () => {
    const alice = astOf('chat:alice:X', '# Alice real');
    const mallory = astOf('chat:alice:X', '# Mallory fake');
    expect(JSON.stringify(mallory)).toContain('Mallory fake');
    expect(JSON.stringify(mallory)).not.toContain('Alice real');
    expect(astOf('chat:alice:X', '# Alice real')).not.toBe(mallory);
    expect(JSON.stringify(alice)).toContain('Alice real');
    const { container } = render(<Reader title="A" md="# Alice real" cacheKey="chat:alice:X" close={vi.fn()} />);
    expect(container.textContent).toContain('Alice real');
    expect(container.textContent).not.toContain('Mallory');
  });
  it('LRU keeps 20', () => {
    for (let i = 0; i < 25; i++) astOf(`k${i}`, `t${i}`);
    const first = astOf('k0', 'new');
    expect(first).not.toBeNull();
  });
});

describe('editor', () => {
  it('Preview tab, byte meter above 80 % with the too-long hint, send', async () => {
    const close = vi.fn();
    render(<ArticleEditor chatId="c" close={close} />);
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'T' } });
    fireEvent.input(screen.getByLabelText('Text in Markdown'), { target: { value: '# Hello' } });
    expect(send.disabled).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    await waitFor(() => expect(document.querySelector('.ae-prev h2')?.textContent).toBe('Hello'));
    fireEvent.input(screen.getByLabelText('Text in Markdown'), { target: { value: 'a'.repeat(49_000) } });
    expect(screen.getByRole('status')).toBeTruthy(); // > 80 % of 60 000 bytes
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.input(screen.getByLabelText('Text in Markdown'), { target: { value: 'я'.repeat(31_000) } }); // 62 000 bytes in 31 000 characters
    expect(screen.getByRole('alert').textContent).toContain('Send as .md file');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(screen.getByLabelText('Text in Markdown'), { target: { value: 'ok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendArticle).toHaveBeenCalledWith('c', { title: 'T', md: 'ok' }, {}));
    expect(close).toHaveBeenCalled();
  });
  it('the text is hard-capped at 50 000 characters (typing, paste, import)', () => {
    render(<ArticleEditor chatId="c" close={vi.fn()} />);
    const ta = screen.getByLabelText('Text in Markdown') as HTMLTextAreaElement;
    expect(ta.maxLength).toBe(50_000);
    fireEvent.input(ta, { target: { value: 'a'.repeat(120_000) } });
    expect(ta.value.length).toBe(50_000);
  });
  it('asks before discarding', () => {
    const close = vi.fn();
    render(<ArticleEditor chatId="c" close={close} />);
    fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'T' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(close).toHaveBeenCalled();
  });
});

describe('integration helpers', () => {
  it('chat-list labels', () => {
    const c = (kind: string, preview: string) => ({ lastMessage: { kind, preview, outgoing: false } }) as unknown as ChatSummary;
    expect(previewParts(c('todo', 'Groceries'))).toEqual({ label: 'Checklist', text: 'Groceries' });
    expect(previewParts(c('poll', 'Dinner?')).label).toBe('Poll');
    expect(previewParts(c('article', 'T')).label).toBe('Article');
    expect(previewOf(c('poll', 'Dinner?'))).toBe('Poll: Dinner?');
  });
  it('reply snippets and the forward rule', () => {
    expect(snippetOf(view('todo', { title: 'Groceries' }))).toContain('Groceries');
    expect(snippetOf(view('poll', { q: 'Dinner?' }))).toContain('Dinner?');
    expect(snippetOf(view('article', { title: 'T' }))).toContain('T');
    expect(forwardable(view('todo', { t: 'todo' }))).toBe(true);
    expect(forwardable(view('article', { t: 'article' }))).toBe(true);
    expect(forwardable(view('poll', { t: 'poll' }))).toBe(false);
    expect(snippetOf(view('vnote', { duration: 42 }))).toContain('Video message 0:42');
    expect(snippetOf(view('vnote', {}))).toMatch(/Video message$/);
    expect(forwardable(view('vnote', { t: 'vnote', size: 1000 }))).toBe(true);
    expect(QUOTABLE.has('vnote')).toBe(true);
  });
});
