/**
 * Article edit rules (PROTOCOL.md 5k): which `article_op` rows count, and the article derived from the effective ops. Pure.
 *
 * One slot `a`: the author's `set` ops (title + text). Rights: the article's author only. The highest-`seq` effective `set` wins (an op whose `at`
 * does not exceed an earlier effective op of the same sender is dropped by the shared guard), so the result does not depend on arrival order.
 */
import { MAX_ARTICLE_MD, MAX_ARTICLE_TITLE, type ArticleOpBody } from '../../engine/body';
import { ARTICLE_SLOT, senders, type Card, type Op } from './slots';
import type { Target } from './model';

export const EDIT = ARTICLE_SLOT;
export type EditD = { title: string; md: string };

export function acceptArticleOp(b: ArticleOpBody, sender: string, seq: number, t: Extract<Target, { kind: 'article' }>): { slot: string; op: Op } | null {
  return sender === t.author && b.op === 'set' ? { slot: EDIT, op: { seq, at: b.at, d: { title: b.title, md: b.md } satisfies EditD } } : null;
}

/** Storage-form check of an op payload. */
export function validArticleOp(slot: string, d: unknown): boolean {
  const o = d as { title?: unknown; md?: unknown } | null;
  return slot === EDIT && !!o && typeof o === 'object' && typeof o.title === 'string' && o.title.length >= 1 && o.title.length <= MAX_ARTICLE_TITLE && typeof o.md === 'string' && o.md.length >= 1 && o.md.length <= MAX_ARTICLE_MD;
}

export interface ArticleView {
  title: string;
  md: string;
  /** an author's edit is in effect */
  edited: boolean;
}

/** The article as it stands: the newest effective edit of the author, else the sent text. */
export function deriveArticle(card: Card | undefined, body: Pick<{ title: string; md: string }, 'title' | 'md'>, author: string): ArticleView {
  let best: Op | undefined;
  for (const [sender, ops] of senders(card, EDIT)) {
    if (sender !== author) continue;
    const last = ops[ops.length - 1];
    if (last && (!best || last.seq > best.seq)) best = last;
  }
  const d = best?.d as EditD | undefined;
  return d ? { title: d.title, md: d.md, edited: true } : { title: body.title, md: body.md, edited: false };
}
