import { wakeSearch } from './wake';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChatSummary } from '../../engine';
import { lang } from '../../i18n';
import { IconSearch } from './icons';
import { type Jump, jump } from './state';
import { ts } from './strings';

/** Header icon (headerActions) that opens the in-chat search view over the message area of THIS chat. */
export function ChatSearchButton({ chat }: { chat: ChatSummary }) {
  void lang.value;
  const btn = useRef<HTMLButtonElement>(null);
  const host = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState<Jump | 'plain' | null>(null);
  const j = jump.value;

  // a tapped global result for this chat opens the view at that message
  useEffect(() => {
    const cur = jump.value;
    if (cur && cur.chatId === chat.chatId) {
      setOpen({ ...cur });
      jump.value = null;
    }
  }, [j, chat.chatId]);

  const close = (): void => {
    setOpen(null);
    btn.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const view = btn.current?.closest<HTMLElement>('.chatview');
    if (!view) return;
    let live = true;
    const el = document.createElement('div');
    el.className = 'cs-host';
    host.current = el;
    view.appendChild(el);
    void import('./ChatSearchPane').then((m) => {
      if (!live) return;
      const header = view.querySelector<HTMLElement>('header');
      el.style.insetBlockStart = `${header?.offsetHeight ?? 56}px`;
      render(<m.ChatSearchPane chat={chat} seed={open === 'plain' ? null : open} onClose={close} />, el);
    });
    return () => {
      live = false;
      render(null, el);
      el.remove();
      host.current = null;
    };
  }, [open, chat.chatId]);

  // switching chats closes the view
  useEffect(() => () => setOpen(null), [chat.chatId]);

  if (chat.state !== 'active' && !chat.lastMessage) return null;
  return (
    <button ref={btn} type="button" class={`icon-btn${open ? ' on' : ''}`} aria-label={ts('inChat')} aria-pressed={!!open} onClick={() => {
      wakeSearch();
      if (open) close();
      else setOpen('plain');
    }}>
      <IconSearch />
    </button>
  );
}
