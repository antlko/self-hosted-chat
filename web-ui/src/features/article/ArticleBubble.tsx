import './article.css';
import { useMemo } from 'preact/hooks';
import type { ArticleBody, MessageView } from '../../engine';
import { IconMore } from '../../ui/Icons';
import { cs } from '../cards/ui/strings';
import { useCards } from '../cards/ui/use';
import { type Block, blockChars, parseMarkdown, plainOf } from './md/parse';
import { Markdown } from './md/render';

const PREVIEW_SRC = 4096;
const PREVIEW_BLOCKS = 12;
const PREVIEW_CHARS = 600;
const PREVIEW_ROWS = 6;
/** A preview shows at most a few table rows (the 4 KB of source could hold thousands of cells). */
const capTable = (b: Block): Block => (b.t === 'table' && b.rows.length > PREVIEW_ROWS ? { ...b, rows: b.rows.slice(0, PREVIEW_ROWS) } : b);

/** The first 4 KB of the text as blocks, cut at 12 blocks or about 600 characters. */
export function previewBlocks(md: string): { blocks: Block[] | null; more: boolean } {
  let head = md.slice(0, PREVIEW_SRC);
  const last = head.charCodeAt(head.length - 1);
  if (head.length === PREVIEW_SRC && last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  const all = parseMarkdown(head)?.map(capTable) ?? null;
  if (!all) return { blocks: null, more: true };
  const out: Block[] = [];
  let chars = 0;
  for (const b of all) {
    if (out.length >= PREVIEW_BLOCKS || chars >= PREVIEW_CHARS) break;
    out.push(b);
    chars += blockChars(b);
  }
  return { blocks: out, more: out.length < all.length || md.length > head.length || chars >= PREVIEW_CHARS };
}

/** A cheap content tag (djb2) so an edited article does not reuse the reader's cached parse of the old text. */
const hashOf = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

export async function openReader(title: string, md: string, key: string): Promise<void> {
  const [{ openOverlay }, { Reader }] = await Promise.all([import('../../ui/overlays'), import('./Reader')]);
  const opener = document.activeElement as HTMLElement | null;
  openOverlay({
    id: 'article-reader',
    label: title || cs('artUntitled'),
    render: (close) => <Reader title={title} md={md} cacheKey={key} close={close} />,
    onClose: () => setTimeout(() => opener?.isConnected && opener.focus({ preventScroll: true }), 0),
  });
}

/** The article bubble: title, a faded preview (max 280 px), a "Read" button that opens the reader and, for the author, a 3-dots button that edits it. */
export function ArticleBubble({ msg }: { msg: MessageView }) {
  const sent = msg.body as ArticleBody | null;
  const v = useCards(msg.chatId)?.article(msg) ?? null;
  // the author's newest edit (feature state) replaces the sent text
  const b = sent && sent.t === 'article' ? { ...sent, title: v?.title ?? sent.title, md: v?.md ?? sent.md } : null;
  const pv = useMemo(() => {
    if (!b) return null;
    const p = previewBlocks(b.md);
    // the title is shown above: a leading heading with the same text would repeat it
    const h = p.blocks?.[0];
    if (p.blocks && h && h.t === 'h' && plainOf(h.c).trim() === b.title.trim()) return { ...p, blocks: p.blocks.slice(1) };
    return p;
  }, [b?.md ?? '', b?.title ?? '']);
  if (!b || !pv) return <span class="muted-text">{cs('article')}</span>;
  const read = () => void openReader(b.title, b.md, `${msg.chatId}:${msg.senderUserId}:${msg.clientMsgId}:${v?.edited ? hashOf(b.md) : ''}`);
  const edit = () => void import('./ArticleEditor').then((m) => m.openArticleEditor(msg.chatId, b.title, { msg, md: b.md }));
  return (
    <div class={`ab${v?.pending ? ' pending' : ''}`} data-testid="article-card">
      <div class="ab-head">
        <div class="ab-title">
          <bdi>{b.title}</bdi>
        </div>
        {v?.canEdit && msg.seq !== null && (
          <button type="button" class="ab-edit" aria-label={cs('artEdit')} onClick={edit}>
            <IconMore />
          </button>
        )}
      </div>
      <div class={`ab-prev${pv.more ? ' cut' : ''}`} dir="auto">
        <Markdown md={b.md.slice(0, 600)} ast={pv.blocks} />
      </div>
      <button type="button" class="ab-read" onClick={read} onMouseEnter={() => void import('./Reader')}>
        {cs('artRead')}
      </button>
      {v?.edited && <span class="ab-edited">{cs('artEdited')}</span>}
    </div>
  );
}
