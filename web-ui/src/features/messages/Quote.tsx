import { useEffect, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import type { MessageView, ReplyRef } from '../../engine';
import { t } from '../../i18n';
import { avatarColor } from '../../ui/Avatar';
import './reply.css';
import { type Quoted, cachedQuote, jumpToMessage, nameInChat, quoteTick, resolveQuote, snippetOf } from './reply';
import { ms } from './strings';

/** The quote block above a reply's content: resolved from the local store of the SAME chat when rendered, never from the message itself. */
export function QuoteBlock({ chatId, reply }: { chatId: string; reply: ReplyRef }) {
  const tick = quoteTick.value;
  const [q, setQ] = useState<Quoted | null>(() => cachedQuote(chatId, reply) ?? null);
  useEffect(() => {
    let live = true;
    void resolveQuote(chatId, reply).then((r) => live && setQ(r));
    return () => {
      live = false;
    };
  }, [chatId, reply.id, reply.from, tick]);

  const ok = q?.state === 'ok' ? q.msg : null;
  const go = () => {
    if (!ok) return;
    void jumpToMessage(chatId, reply.id).then((found) => {
      if (!found) toast(ms('jumpFail'));
    });
  };
  const name = ok ? nameInChat(chatId, ok.senderUserId) : '';
  const text = !q ? ' ' : q.state === 'ok' ? snippetOf(q.msg) : q.state === 'deleted' ? t('msg.deleted') : ms('unavailable');
  return (
    <div
      class={`quote${ok ? ' go' : ''}${q && !ok ? ' gone' : ''}`}
      style={ok ? { '--q': avatarColor(ok.senderUserId) } : undefined}
      {...(ok
        ? {
            role: 'button',
            tabIndex: 0,
            'aria-label': `${ms('reply')}: ${name}, ${text}`,
            onClick: (e: MouseEvent) => {
              e.stopPropagation();
              go();
            },
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                go();
              }
            },
          }
        : {})}
    >
      {/* while unresolved, the name line is reserved (a blank one): the row must not grow when the quote resolves after the first paint */}
      {(ok || !q) && (
        <span class="quote-name">
          <bdi>{ok ? name : '\u00a0'}</bdi>
        </span>
      )}
      <span class="quote-text">
        <bdi>{text}</bdi>
      </span>
    </div>
  );
}

/** "Forwarded from <name>": a plain text node. The name is whatever the forwarder claimed (docs/SECURITY.md): never a link, never an avatar. */
export function FwdHeader({ name }: { name: string }) {
  return (
    <div class="fwd-h">
      <bdi>{ms('fwdFrom', { name })}</bdi>
    </div>
  );
}

export const extrasOf = (m: MessageView): { reply?: ReplyRef; fwd?: { name: string } } => (m.body && typeof m.body === 'object' ? (m.body as { reply?: ReplyRef; fwd?: { name: string } }) : {});
